import { currentTime } from './expiry-time'
import { commit, need, type Actor } from './model'
import { permitted, scope } from './permissions'

export const opaqueId = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' }
const identifier = new RegExp(opaqueId.pattern)
export function bookingIdentifier(value: unknown) {
 need(typeof value === 'string' && identifier.test(value), 'Use an opaque booking or installation ID')
 return value
}

type Entry = {
 originVersion: number; revision: number; version: number; installationId: string; bookingId: string | null
 actorId: string; role: string; recordedAt: number; afterAcceptance: number
}

// Compare every intervening revision, including switches back to the original client.
const clientChanged = `SELECT 1 FROM p_revisions r
 JOIN p_revisions first ON first.proposal_id=r.proposal_id AND first.revision=o.revision
 WHERE r.proposal_id=o.proposal_id AND r.revision BETWEEN o.revision AND p.revision
 AND json_extract(r.snapshot,'$.client_id') IS NOT json_extract(first.snapshot,'$.client_id')`

export async function findBookingProposals(db: D1Database, actor: Actor, installationId: string, bookingId: string, afterId = '', limit = 50) {
 const visible = scope(actor, 'view')
 // Select the latest entry regardless of its source or pair. A correction,
 // retirement or human replacement must disqualify every earlier match.
 const { results } = await db.prepare(`SELECT p.id, o.origin_version AS originVersion
  FROM p_proposals p JOIN p_proposal_origins o ON o.proposal_id=p.id
  JOIN p_audit a ON a.id=o.audit_id
  WHERE (${visible.sql}) AND p.id>? AND o.installation_id=? AND o.booking_id=?
   AND a.actor_role='agent' AND a.action='proposal.origin' AND a.subject=p.id
   AND o.origin_version=(SELECT max(latest.origin_version) FROM p_proposal_origins latest
    WHERE latest.proposal_id=p.id AND latest.revision<=p.revision)
   AND NOT EXISTS (${clientChanged})
  ORDER BY p.id LIMIT ?`)
  .bind(...visible.values, afterId, installationId, bookingId, limit + 1).all<{ id: string; originVersion: number }>()
 return { proposals: results.slice(0, limit), nextAfterId: results.length > limit ? results[limit - 1].id : null }
}

// Origins belong to one proposal. Carry through edits, but never silently
// associate a booking with a replacement client (even after switching back).
export async function proposalOrigin(db: D1Database, actor: Actor, id: string, revision: number) {
 const visible = scope(actor, 'view')
 const rows = await db.prepare(`SELECT o.origin_version AS originVersion, o.revision, o.proposal_version AS version,
   o.installation_id AS installationId, o.booking_id AS bookingId, o.after_acceptance AS afterAcceptance,
   a.actor_id AS actorId, a.actor_role AS role, a.occurred_at AS recordedAt
  FROM p_proposals p JOIN p_proposal_origins o ON o.proposal_id=p.id JOIN p_audit a ON a.id=o.audit_id
  WHERE p.id=? AND o.revision<=? AND (${visible.sql}) ORDER BY o.origin_version`)
  .bind(id, revision, ...visible.values).all<Entry>()
 const history = rows.results.map(row => ({
  ...row, afterAcceptance: Boolean(row.afterAcceptance),
  source: row.role === 'agent' ? 'integration' : 'human',
  action: row.bookingId === null ? 'retire' : 'link',
 }))
 const last = history.at(-1)
 if (!last) return undefined
 const changed = revision > last.revision && await db.prepare(`WITH
  p(revision) AS (VALUES (?)), o(proposal_id, revision) AS (VALUES (?, ?))
  SELECT 1 FROM p, o WHERE EXISTS (${clientChanged})`).bind(revision, id, last.revision).first()
 return { version: last.originVersion, current: last.bookingId && !changed ? last : null, history }
}

function counter(value: unknown, minimum: number) {
 const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
 need(typeof n === 'number' && Number.isSafeInteger(n) && n >= minimum, 'Supply the proposal revision, version and origin version')
 return n
}

export async function saveOrigin(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await permitted(db, actor, input.id, 'edit')
 need(Object.keys(input).every(k => ['id','revision','version','originVersion','installationId','bookingId','action'].includes(k)), 'Unknown booking field')
 const installation = bookingIdentifier(input.installationId)
 const action = input.action
 need(action === 'link' || (action === 'retire' && input.bookingId === undefined), 'Choose link or retire')
 const booking = action === 'link' ? bookingIdentifier(input.bookingId) : null
 const revision = counter(input.revision, 1), version = counter(input.version, 1), previous = counter(input.originVersion, 0)
 const integration = actor.role === 'agent'
 const actorId = integration ? 'agent:' + actor.keyId : actor.id
 if (integration) {
  need(actor.keyId && await db.prepare(`SELECT 1 FROM p_booking_sources s JOIN p_rest_keys k ON k.key_id=s.key_id
   WHERE s.key_id=? AND s.installation_id=? AND EXISTS (SELECT 1 FROM json_each(k.scopes) WHERE value='proposals.write')`)
   .bind(actor.keyId, installation).first(), 'Use a proposal writer bound to this installation', 403)
 }
 const origin = await proposalOrigin(db, actor, row.id, row.revision)
 const originVersion = previous + 1
 const result = { id: row.id, revision, version, originVersion }
 // The expected predecessor is the idempotency boundary. A delayed replay
 // may acknowledge its original write but cannot reinstate a corrected link.
 const saved = origin?.history.find(e => e.originVersion === originVersion)
 if (saved && saved.actorId === actorId && saved.revision === revision && saved.version === version &&
     saved.installationId === installation && saved.bookingId === booking) return result
 need((origin?.version ?? 0) === previous && revision === row.revision && version === row.version,
  'Proposal or booking link changed. Reload before continuing.', 409)
 if (integration && origin?.current) need(origin.current.installationId === installation, 'A person must correct the installation', 403)
 if (!booking) need(origin?.current?.installationId === installation, 'No matching booking to retire', 409)

 const auditId = crypto.randomUUID(), at = await currentTime(db)
 await commit(db, actor, [
  db.prepare(`INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,'proposal.origin',?,?)`)
   .bind(auditId, actorId, actor.role, row.id, at),
  db.prepare(`INSERT INTO p_proposal_origins(proposal_id,origin_version,revision,proposal_version,installation_id,booking_id,audit_id,after_acceptance)
   VALUES(?,?,?,?,?,?,?,EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=? AND revision=?))`)
   .bind(row.id, originVersion, revision, version, installation, booking, auditId, row.id, revision),
 ], false, {
  sql: `EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=? AND p.revision=? AND p.version=?
    AND NOT EXISTS(SELECT 1 FROM p_negotiations n WHERE n.proposal_id=p.id))`,
  values: [row.id, revision, version],
 })
 return result
}
