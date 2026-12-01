import type { Bindings } from '../../auth.server'
import { expiryOpenSql } from '../expiry'
import { currentTime } from '../expiry-time'
import { commit, need, text, type Actor } from '../model'

type Reading = { section: string; label: string; milliseconds: number }
type Engagement = {
 views: { id: string; revision: number; recipient: string; reading: Reading[] }[]
 recipients: { recipient: string; revision: number; reading: Reading[] }[]
}
type DraftProposal = {
 id: string; revision: number; title: string; status: string; canSend: boolean
 acceptance?: unknown; negotiating?: unknown; engagementDetails?: Engagement
}
type DraftRow = {
 proposal_id: string; revision: number; recipient: string
 view_id: string | null; section: string | null; version: number | null
 subject: string | null; body: string | null
}
export type FollowupDraft = {
 recipient: string; revision: number; viewId: string; section: string; sectionLabel: string
 subject: string; body: string; version: number
}

const inviteRecipient = 'COALESCE(s.recipient,c.email)'
const unsignedInvites = `FROM p_proposals p JOIN p_clients c ON c.id=p.client_id
 JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision
 WHERE p.status='sent' AND NOT EXISTS (
  SELECT 1 FROM p_recipient_signatures sig
  WHERE sig.proposal_id=p.id AND sig.revision=p.revision AND sig.slot_id=s.slot_id
 )`
export const followupDraftSubjectLimit = 240
export const followupDraftBodyLimit = 10000

export async function followupDrafts(db: D1Database, proposals: DraftProposal[]) {
 const result = new Map<string, FollowupDraft[]>()
 const eligible = new Map(proposals.filter(p => p.status === 'sent' && p.canSend && !p.acceptance &&
  !p.negotiating && p.engagementDetails?.recipients.length).map(p => [p.id, p]))
 if (!eligible.size) return result
 const rows = (await db.prepare(`SELECT DISTINCT invites.*,d.view_id,d.section,d.subject,d.body,d.version
  FROM (SELECT p.id AS proposal_id,p.revision,${inviteRecipient} AS recipient
   ${unsignedInvites} AND p.id IN (SELECT value FROM json_each(?))) invites
  LEFT JOIN p_followup_drafts d USING(proposal_id,revision,recipient)
  ORDER BY invites.recipient`).bind(JSON.stringify([...eligible.keys()])).all<DraftRow>()).results
 for (const row of rows) {
  const proposal = eligible.get(row.proposal_id)!
  if (row.revision !== proposal.revision) continue
  const engagement = proposal.engagementDetails!
  const summary = engagement.recipients.find(r => r.revision === row.revision && r.recipient === row.recipient)
  const views = engagement.views.filter(v => v.revision === row.revision && v.recipient === row.recipient)
  const savedReading = views.find(v => v.id === row.view_id)?.reading.find(r => r.section === row.section && r.milliseconds > 0)
  const reading = savedReading ?? summary?.reading.filter(r => r.milliseconds > 0)
   .sort((a, b) => b.milliseconds - a.milliseconds || a.section.localeCompare(b.section))[0]
  if (!reading) continue
  const source = savedReading ? row.view_id : views.findLast(v =>
   v.reading.some(r => r.section === reading.section && r.milliseconds > 0))?.id
  if (!source) continue
  const title = proposal.title.replace(/[\r\n]+/g, ' ')
  const drafts = result.get(proposal.id) ?? []
  drafts.push({
   recipient: row.recipient, revision: row.revision, viewId: source,
   section: reading.section, sectionLabel: reading.label, version: savedReading ? row.version! : 0,
   subject: savedReading ? row.subject! : ('Following up on ' + title).slice(0, followupDraftSubjectLimit),
   body: savedReading ? row.body! : `Hello,\n\nDo you have any questions about the “${reading.label}” section of ${title}? I’d be happy to talk it through or clarify the next steps.\n\nThanks!`,
  })
  result.set(proposal.id, drafts)
 }
 return result
}

export async function saveFollowupDraft(env: Bindings, a: Actor, current: {id: string; version: number; drafts?: FollowupDraft[]},
 input: Record<string, unknown>) {
 const db = env.DB, id = current.id
 const draft = current.drafts?.find(d => d.recipient === input.recipient)
 need(
  draft && draft.revision === Number(input.revision) && draft.version === Number(input.draftVersion) &&
   draft.viewId === input.viewId && draft.section === input.section,
  'This draft or its reading activity changed. Reload before continuing.', 409,
 )
 const subject = text(input.subject, 'an email subject', followupDraftSubjectLimit)
 need(!/[\r\n]/.test(subject), 'Use one line for the email subject')
 const body = text(input.body, 'an email message', followupDraftBodyLimit), at = await currentTime(db)
 await commit(db, a, [db.prepare(`INSERT INTO p_followup_drafts
  (proposal_id,revision,recipient,view_id,section,subject,body,version) VALUES(?,?,?,?,?,?,?,?)
  ON CONFLICT(proposal_id,revision,recipient) DO UPDATE SET
   view_id=excluded.view_id,section=excluded.section,subject=excluded.subject,body=excluded.body,version=excluded.version`)
  .bind(id, draft.revision, draft.recipient, draft.viewId, draft.section, subject, body, draft.version + 1)], true, {
  sql: `EXISTS(SELECT 1 ${unsignedInvites} AND p.id=? AND p.revision=? AND p.version=? AND ${inviteRecipient}=?
   AND ${expiryOpenSql('p')}
   AND NOT EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=p.id)
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=p.id AND revision=p.revision)
   AND NOT EXISTS(SELECT 1 FROM p_negotiations WHERE proposal_id=p.id)
   AND NOT EXISTS(SELECT 1 FROM p_followups WHERE proposal_id=p.id AND revision=p.revision AND closed_at IS NOT NULL))
  AND EXISTS(SELECT 1 FROM p_tracking_authority WHERE singleton=1)
  AND EXISTS(SELECT 1 FROM p_tracking_reading WHERE view_id=? AND section=? AND milliseconds>0)
  AND COALESCE((SELECT version FROM p_followup_drafts WHERE proposal_id=? AND revision=? AND recipient=?),0)=?`,
  values: [id, draft.revision, current.version, draft.recipient, at, draft.viewId, draft.section,
   id, draft.revision, draft.recipient, draft.version],
 })
 return { id, draftVersion: draft.version + 1 }
}
