import { agentAuthority, need, type Actor } from './model'
import { scope } from './permissions'

type Evidence = {
 method: string | null
 hostedMethod: string | null
 hostedWithoutCode: number | null
 verifiedAt: number | null
 signedAt: number | null
 revision: number
 withdrawn: number
 voided: number
 acceptedAt: number | null
 paper: number
 named: number | null
 configured: number
 role: string | null
 slot: string | null
}

function verification(row: Evidence, acceptedAt: number) {
 const unknown = { signingMethod: null, verificationStatus: 'unknown', verificationMethod: null }
 if (row.paper) return { signingMethod: 'upload', verificationStatus: 'unverified', verificationMethod: null }
 const { method, verifiedAt, signedAt } = row
 if (signedAt === null || !Number.isSafeInteger(signedAt) || signedAt <= 0 || signedAt > acceptedAt) return unknown
 const hosted = method === 'in person'
 if (hosted && row.hostedWithoutCode && verifiedAt === null)
  return { signingMethod: 'in person', verificationStatus: 'unverified', verificationMethod: null }
 const channel = hosted ? row.hostedMethod : method
 if ((channel !== 'mailbox code' && channel !== 'SMS code') ||
  verifiedAt === null || !Number.isSafeInteger(verifiedAt) || verifiedAt <= 0 || verifiedAt > signedAt) return unknown
 return { signingMethod: hosted ? 'in person' : 'electronic', verificationStatus: 'channel_verified', verificationMethod: channel }
}

// For a configured plan p_signature_facts describes only the first signer.
// Use the frozen plan as the roster, including slots with missing evidence.
// Only select the presence of a name and the recorded verification facts.
async function signerEvidence(db: D1Database, actor: Actor, id: string, revision: number) {
 const view = scope(actor, 'view'), grant = agentAuthority(actor)
 const { results } = await db.prepare(`WITH offer AS (
   SELECT p.id, p.revision, w.id IS NOT NULL AS withdrawn, v.proposal_id IS NOT NULL AS voided,
    a.accepted_at, length(trim(a.name))>0 AS named, a.snapshot,
    paper.proposal_id IS NOT NULL AS paper, f.method, f.verified_at, f.context,
    (p.recipient_plan<>'[]' OR json_type(a.snapshot,'$.signatures') IS NOT NULL
     OR COALESCE(json_array_length(a.snapshot,'$.recipient_plan'),0)>0) AS configured
   FROM p_proposals p
   LEFT JOIN p_withdrawals w ON w.proposal_id=p.id AND w.revision=p.revision
   LEFT JOIN p_void_signatures v ON v.proposal_id=p.id AND v.revision=p.revision
   LEFT JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision AND a.revision=?
    AND p.status='accepted' AND w.id IS NULL AND v.proposal_id IS NULL
    AND json_extract(a.snapshot,'$.id')=p.id AND json_extract(a.snapshot,'$.revision')=p.revision
    AND json_extract(a.snapshot,'$.client_id')=p.client_id
   LEFT JOIN p_paper_acceptances paper ON paper.proposal_id=a.proposal_id
   LEFT JOIN p_signature_facts f ON f.proposal_id=a.proposal_id AND f.revision=a.revision
   WHERE p.id=? AND p.sales_owner_id=? AND (${view.sql}) AND ${grant.sql}
    AND NOT EXISTS(SELECT 1 FROM p_proposal_filing pf JOIN p_proposal_folders folder ON folder.id=pf.folder_id
     WHERE pf.proposal_id=p.id AND folder.owner_id<>p.sales_owner_id)
  ), participants AS (
   SELECT o.revision, o.withdrawn, o.voided, o.accepted_at AS acceptedAt, o.paper, o.configured,
    slot.key AS position, json_extract(slot.value,'$.id') AS slot, json_extract(slot.value,'$.role') AS role,
    CASE WHEN o.configured THEN length(trim(s.name))>0 ELSE o.named END AS named,
    CASE WHEN o.configured THEN s.signed_at ELSE o.accepted_at END AS signedAt,
    CASE WHEN o.configured THEN s.method ELSE o.method END AS method,
    CASE WHEN o.configured THEN s.verified_at ELSE o.verified_at END AS verifiedAt,
    CASE WHEN o.configured THEN json_extract(s.snapshot,'$.context') ELSE o.context END AS context
   FROM offer o LEFT JOIN json_each(o.snapshot,'$.recipient_plan') slot
   LEFT JOIN p_recipient_signatures s ON s.proposal_id=o.id AND s.revision=o.revision
    AND s.slot_id=json_extract(slot.value,'$.id') AND s.role=json_extract(slot.value,'$.role')
    AND json_extract(s.snapshot,'$.content.id')=o.id AND json_extract(s.snapshot,'$.content.revision')=o.revision
  )
  SELECT revision, withdrawn, voided, acceptedAt, paper, configured, slot, role, named, signedAt, method, verifiedAt,
   CASE WHEN json_valid(context) THEN json_extract(context,'$.verificationMethod') END AS hostedMethod,
   CASE WHEN json_valid(context) THEN json_type(context,'$.verificationMethod')='null' END AS hostedWithoutCode
  FROM participants ORDER BY position`).bind(revision, id, actor.id, ...view.values, ...grant.values).all<Evidence>()
 return results
}

export async function readSignerVerification(db: D1Database, actor: Actor, id: string, revision: number) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('signers.verification.read'),
  'Signer verification access is required', 403)
 const results = await signerEvidence(db, actor, id, revision)
 const offer = results[0]
 need(offer, 'Proposal not found', 404)
 need(offer.revision === revision, 'Proposal revision changed. Check the accepted revision.', 409)
 need(!offer.withdrawn, 'This revision was withdrawn.', 409)
 need(!offer.voided, 'Signatures on this revision were voided.', 409)
 const { acceptedAt } = offer
 need(acceptedAt !== null && Number.isSafeInteger(acceptedAt) && acceptedAt > 0, 'No completed acceptance for this revision.', 409)
 const seen = new Set<string>()
 const participants = results.flatMap(row => {
  const role = row.configured ? row.role : 'signer'
  if (role === 'viewer' || role === 'cc') return []
  need(role === 'signer' || role === 'approver' || role === 'countersigner', 'Incomplete recipient plan.', 409)
  if (row.configured) {
   need(row.slot && !seen.has(row.slot), 'Incomplete recipient plan.', 409)
   seen.add(row.slot)
  }
  return [{ role, nameStatus: row.named ? row.paper ? 'owner_recorded' : 'claimed' : 'unknown',
   ...verification(row, acceptedAt), identityStatus: 'unproven' }]
 })
 need(participants.some(p => p.role === 'signer'), 'Incomplete recipient plan.', 409)
 return { id, revision, status: 'accepted', acceptedAt, participants }
}
