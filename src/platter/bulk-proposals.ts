import type { Bindings } from '../auth.server'
import { approvalCommand, approvalPlan } from './approvals'
import { recordAudit } from './audit'
import { proposalSendIssues, sendProposal } from './commands'
import { documentOf } from './documents/blocks'
import { currentTime, expiryDeadline } from './expiry-time'
import { dispatchMail } from './mail'
import { commit, email, exact, need, proposal, text, type Actor, type GuardedWrites } from './model'
import { parseBusinessCsv } from './movein/business-csv'
import { editors, scope } from './permissions'
import { recipientInput, recipientPlan, requiredRecipient } from './recipients'
import { ownTemplate, prepareTemplateDraft } from './templates'
import { variableNames } from './variables'
import { batchAuthority, currentOwner, policyVersion } from './bulk-mail'

const minute = 60_000
export const bulkRoles = editors.filter(role => role !== 'agent')

type Batch = {
 id: string; creator_id: string; template_name: string; template_version: number; pace_minutes: number
 created_at: number; approved_at: number | null; next_at: number | null; restored: number
}
type BatchRow = {
 line: number; proposal_id: string | null; proposal_revision: number | null; proposal_version: number | null
 client_label: string; status: 'ready' | 'held' | 'queued' | 'sent'; issue: string | null; sent_at: number | null
 title: string | null; unchanged: number | null; deliveries: string; recipient_plan: string | null; client_email: string | null
}
type QueuedRow = { line: number; proposal_id: string; proposal_revision: number; proposal_version: number; client_email: string | null }
type Owner = { id: string; email: string; version: number }

const reviewSelect = `SELECT b.*,s.next_at,s.batch_id IS NULL AS restored
 FROM p_bulk_proposals b LEFT JOIN p_bulk_proposal_schedule s ON s.batch_id=b.id`

export function bulkTemplateColumns(content: any) {
 const merge = documentOf(content).merge
 const variables = merge ? [...new Set([...variableNames(Object.values(merge.patterns)), ...(merge.conditions ?? [])])] : variableNames(content)
 return {
  variables: variables.map(name => ({ name, column: 'var:' + name })),
  recipients: recipientPlan(content).filter(r => r.role !== 'countersigner')
   .map(r => ({ name: r.name, column: 'recipient:' + r.id, required: requiredRecipient(r) })),
 }
}

async function getBatch(db: D1Database, a: Actor, value: unknown) {
 const id = text(value, 'a batch')
 const batch = await db.prepare(reviewSelect+' WHERE b.id=? AND (? OR b.creator_id=?)')
  .bind(id, a.role === 'owner' ? 1 : 0, a.id).first<Batch>()
 need(batch, 'Batch not found', 404)
 return batch
}

export async function bulkProposalState(db: D1Database, a: Actor, id: string | null) {
 need(bulkRoles.includes(a.role), 'Your role cannot review proposal batches', 403)
 if (!id) return { batches: (await db.prepare(reviewSelect+' WHERE (? OR b.creator_id=?) ORDER BY b.created_at DESC,b.id LIMIT 100')
  .bind(a.role === 'owner' ? 1 : 0, a.id).all<Batch>()).results, batch: null, rows: [] }
 const batch = await getBatch(db, a, id), access = scope(a, 'view')
 const rows = (await db.prepare(`SELECT r.*,p.title,p.recipient_plan,
  p.version=r.proposal_version AND p.revision=r.proposal_revision AND (r.client_email IS NULL OR r.client_email=(SELECT email FROM p_clients WHERE id=p.client_id)) AS unchanged
  FROM p_bulk_proposal_rows r LEFT JOIN p_proposals p ON p.id=r.proposal_id AND (${access.sql}) WHERE r.batch_id=? ORDER BY r.line`).bind(...access.values, batch.id).all<BatchRow>()).results
 return { batches: [], batch, rows: rows.map(({ recipient_plan, client_email, deliveries, ...row }) => {
  const restoredDraft = batch.restored && ['ready', 'queued'].includes(row.status)
  return {
   ...row,
   ...(row.proposal_id && !row.title ? { proposal_id: null, client_label: 'Client row' } : {}),
   status: restoredDraft ? 'held' as const : row.status,
   issue: restoredDraft ? 'Restored draft. Review and send it individually.' : row.issue,
   deliveries: row.title ? (JSON.parse(deliveries) as string[]).map(status =>
    batch.restored && ['pending', 'sending'].includes(status) ? 'interrupted' : status) : [],
   recipients: row.unchanged ? client_email ? [{ name: 'Client signer', email: client_email }] : recipientPlan({ recipient_plan }) : [],
  }
 }) }
}

export async function bulkProposalCommand(env: Bindings, a: Actor, name: string, input: Record<string, unknown>) {
 const db = env.DB, at = await currentTime(db)
 need(bulkRoles.includes(a.role), 'Your role cannot prepare proposal batches', 403)
 if (name === 'bulk-proposal.prepare') return prepareBatch(env, a, input, at)
 need(name === 'bulk-proposal.approve', 'Unknown bulk proposal action', 404)
 need(a.role === 'owner', 'Only the owner approves a proposal batch', 403)
 need(input.consent === 'yes' || input.consent === true, 'Confirm the reviewed drafts, recipients and send pace')
 const batch = await getBatch(db, a, input.id)
 need(!batch.restored, 'Restored batches cannot be scheduled. Review the drafts individually.', 409)
 need(batch.approved_at === null, 'This batch was already approved', 409)
 const owner = await db.prepare(`SELECT o.version FROM oa_operators o WHERE o.id=? AND ${currentOwner}`).bind(a.id).first<Pick<Owner, 'version'>>()
 need(owner, 'Only the current owner approves a proposal batch', 403)
 const policy = (await db.prepare('SELECT '+policyVersion+' AS version').first<{ version: number }>())!.version
 await commit(db, a, [
  db.prepare(`UPDATE p_bulk_proposal_rows AS r SET status='held',issue='Draft changed after batch preparation. Review it individually.'
   WHERE batch_id=? AND status='ready' AND NOT EXISTS(SELECT 1 FROM p_proposals p JOIN p_clients c ON c.id=p.client_id
    WHERE p.id=r.proposal_id AND p.version=r.proposal_version AND p.revision=r.proposal_revision AND p.status='draft'
    AND (r.client_email IS NULL OR r.client_email=c.email))`).bind(batch.id),
  db.prepare("UPDATE p_bulk_proposal_rows SET status='queued' WHERE batch_id=? AND status='ready'").bind(batch.id),
  db.prepare('UPDATE p_bulk_proposals SET approved_at=?,owner_id=? WHERE id=?').bind(at, a.id, batch.id),
  db.prepare(`UPDATE p_bulk_proposal_schedule SET owner_version=?,policy_version=?,
   next_at=CASE WHEN EXISTS(SELECT 1 FROM p_bulk_proposal_rows WHERE batch_id=? AND status='queued') THEN ? END WHERE batch_id=?`)
   .bind(owner.version, policy, batch.id, at, batch.id),
 ], true, {
  sql: `EXISTS(SELECT 1 FROM p_bulk_proposals WHERE id=? AND approved_at IS NULL) AND EXISTS(SELECT 1 FROM p_bulk_proposal_rows WHERE batch_id=? AND status='ready') AND ${policyVersion}=? AND EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=? AND o.version=? AND ${currentOwner})`,
  values: [batch.id, batch.id, policy, a.id, owner.version],
 })
 return { id: batch.id }
}

async function prepareBatch(env: Bindings, a: Actor, input: Record<string, unknown>, at: number) {
 const db = env.DB, template = await ownTemplate(db, a, input.templateId)
 exact(template, { version: input.templateVersion })
 const pace = Number(input.paceMinutes)
 need(Number.isInteger(pace) && pace >= 15 && pace <= 1440 && pace % 15 === 0, 'Choose a send interval of 15 to 1,440 minutes in 15-minute steps')
 const { headers, rows } = parseBusinessCsv(input.csv, ',')
 need(rows.length <= 100, 'Prepare up to 100 clients per batch')
 const clientColumn = headers.includes('client_id') ? 'client_id' : 'client_email'
 need(headers.includes(clientColumn), 'Include a client_email or client_id column for existing clients')
 const { variables, recipients } = bulkTemplateColumns(JSON.parse(template.snapshot))
 const allowed = new Set([clientColumn, ...variables.map(v => v.column), ...recipients.map(r => r.column)])
 for (const header of headers) need(allowed.has(header), 'Unknown CSV column: ' + header)
 const owner = await db.prepare(`SELECT o.id,o.email,o.version FROM oa_operators o WHERE ${currentOwner}`).first<Owner>()
 need(owner, 'An active owner is required before preparing a batch', 409)
 const id = crypto.randomUUID(), clients = new Set<string>(), writes = [
  db.prepare('INSERT INTO p_bulk_proposals(id,creator_id,template_name,template_version,pace_minutes,created_at) VALUES(?,?,?,?,?,?)')
   .bind(id, a.id, template.name, template.version, pace, at),
 ]
 let ready = 0
 for (const { cells, line } of rows) {
  const values = Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
  const key = values[clientColumn].trim()
  let label = 'Client row', draftId: string | null = null, clientEmail: string | null = null, issue: string | null = null
  try {
   need(key, 'Choose an existing client')
   const client = await db.prepare('SELECT id FROM p_clients WHERE '+(clientColumn === 'client_id' ? 'id' : 'email')+'=?')
    .bind(clientColumn === 'client_id' ? key : key.toLowerCase()).first<{ id: string }>()
   need(client, 'Existing client not found', 404)
   need(!clients.has(client.id), 'This client already appears in the batch')
   clients.add(client.id)
   const bindings = Object.fromEntries(variables.filter(v => values[v.column]?.trim()).map(v => [v.name, values[v.column]]))
   const draft = await prepareTemplateDraft(env, a, { id: template.id, version: template.version, clientId: client.id }, at, {
    variables: bindings,
    recipients: plan => plan.map(slot => ({
     ...slot, email: slot.role === 'countersigner' ? owner.email.toLowerCase() : values['recipient:' + slot.id]?.trim().toLowerCase() || null,
    })),
   })
   const slots = recipientPlan(draft.row), missing = slots.filter(r => requiredRecipient(r) && !r.email).map(r => r.name)
   const issues = proposalSendIssues(draft.row)
   if (missing.length) issues.push('Missing recipient: ' + missing.join(', '))
   need(!issues.length, issues.join(' '), 409)
   if (slots.length) recipientInput(slots, { id: owner.id, email: owner.email, role: 'owner' })
   else clientEmail = email(draft.client.email)
   writes.push(db.prepare('INSERT INTO p_guard(ok) VALUES(('+draft.guard.sql+'))').bind(...draft.guard.values), ...draft.writes)
   draftId = draft.result.id
   label = draft.client.name
   ready++
  } catch (error) {
   if (!isRefusal(error)) throw error
   issue = (error as Error).message
  }
  writes.push(db.prepare('INSERT INTO p_bulk_proposal_rows(batch_id,line,client_label,proposal_id,proposal_revision,proposal_version,status,issue,client_email) VALUES(?,?,?,?,?,?,?,?,?)')
   .bind(id, line, label, draftId, draftId ? 1 : null, draftId ? 1 : null, draftId ? 'ready' : 'held', issue, clientEmail))
 }
 writes.push(db.prepare('INSERT INTO p_bulk_proposal_schedule(batch_id) VALUES(?)').bind(id))
 await commit(db, a, writes, false, {
  sql: `EXISTS(SELECT 1 FROM p_personal_templates WHERE id=? AND version=?) AND EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=? AND o.version=? AND ${currentOwner})`,
  values: [template.id, template.version, owner.id, owner.version],
 })
 return { id, ready, held: rows.length - ready }
}

function isRefusal(error: unknown) {
 const status = (error as { status?: number })?.status
 return status !== undefined && status >= 400 && status < 500
}

function rowGuard(batch: Batch, row: QueuedRow, at: number): GuardedWrites['guard'] {
 return {
  sql: `EXISTS(SELECT 1 FROM p_bulk_proposals b JOIN p_bulk_proposal_schedule s ON s.batch_id=b.id JOIN p_bulk_proposal_rows r ON r.batch_id=b.id
   WHERE b.id=? AND s.next_at<=? AND r.line=? AND r.status='queued' AND r.proposal_version=? AND ${batchAuthority})`,
  values: [batch.id, at, row.line, row.proposal_version],
 }
}

async function processRow(env: Bindings, batch: Batch, row: QueuedRow, owner: Actor, at: number) {
 const db = env.DB, id = row.proposal_id
 try {
  let draft = await proposal(db, id)
  need(draft.version === row.proposal_version && draft.revision === row.proposal_revision && ['draft', 'approved'].includes(draft.status),
   'Draft changed after batch preparation. Review it individually.', 409)
  if (row.client_email) need(await db.prepare('SELECT 1 FROM p_clients WHERE id=? AND email=?').bind(draft.client_id, row.client_email).first(),
   'The client email changed after batch preparation. Review this draft individually.', 409)
  const expiry = await db.prepare('SELECT mode,period_days,expires_on,time_zone FROM p_expiry WHERE proposal_id=?').bind(id)
   .first<{ mode: string; period_days: number | null; expires_on: string | null; time_zone: string }>()
  if (expiry) {
   const deadline = expiryDeadline(expiry.mode, expiry.period_days, expiry.expires_on, at, expiry.time_zone).deadlineAt
   need(deadline === null || deadline > at, 'The reviewed expiry date has passed. Review this draft individually.', 409)
  }
  while (true) {
   const plan = await approvalPlan(db, draft, owner)
   need(!plan.rejected, 'The reviewed draft was rejected under the approval policy', 409)
   if (plan.complete) break
   const step = plan.steps.find(s => s.canApprove)
   need(step, 'The approval policy requires another approver. Review this draft individually.', 409)
   await approvalCommand(env, { ...owner }, 'proposal.approve', { id, version: draft.version, revision: draft.revision, step: step.id }, {
    guard: rowGuard(batch, row, at),
    writes: [db.prepare('UPDATE p_bulk_proposal_rows SET proposal_version=proposal_version+1 WHERE batch_id=? AND line=?').bind(batch.id, row.line)],
   })
   row.proposal_version++
   draft = await proposal(db, id)
   need(draft.version === row.proposal_version, 'Draft changed after batch preparation. Review it individually.', 409)
  }
  await sendProposal(env, owner, { id, version: row.proposal_version }, {
   recipient: row.client_email,
   guard: rowGuard(batch, row, at),
   writes: [
    db.prepare(`INSERT INTO p_bulk_proposal_mail(mail_id) SELECT id FROM p_mail
     WHERE proposal_id=? AND proposal_revision=? AND requires_approval=1 AND status IN ('local','pending')`).bind(id, row.proposal_revision),
    db.prepare(`UPDATE p_bulk_proposal_rows SET status='sent',sent_at=?,deliveries=(
     SELECT json_group_array(status) FROM (
      SELECT m.status FROM p_bulk_proposal_mail bm JOIN p_mail m ON m.id=bm.mail_id WHERE m.proposal_id=? ORDER BY m.rowid
     )) WHERE batch_id=? AND line=?`).bind(at, id, batch.id, row.line),
    db.prepare('UPDATE p_bulk_proposal_schedule SET next_at=? WHERE batch_id=?').bind(at + batch.pace_minutes * minute, batch.id),
    db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,'owner','proposal.send',?,?)").bind(crypto.randomUUID(), owner.id, id, at),
   ],
  })
  await dispatchBatchMail(env, batch.id, id)
 } catch (error) {
  if (!isRefusal(error)) throw error
  // A competing trigger or a committed send may have already advanced this row.
  const guard = rowGuard(batch, row, at)
  await db.prepare("UPDATE p_bulk_proposal_rows SET status='held',issue=? WHERE batch_id=? AND line=? AND "+guard.sql)
   .bind((error as Error).message, batch.id, row.line, ...guard.values).run()
 }
}

/** Run at most one new proposal per due batch and never catch up by sending a burst. */
export async function runBulkProposals(env: Bindings, scheduledAt: number) {
 const db = env.DB, at = Math.max(scheduledAt, await currentTime(db))
 const batches = (await db.prepare(reviewSelect+' WHERE s.next_at<=? ORDER BY s.next_at,b.id LIMIT 10').bind(at).all<Batch>()).results
 for (const batch of batches) {
  const owner = await db.prepare(`SELECT o.id,o.email FROM p_bulk_proposals b JOIN p_bulk_proposal_schedule s ON s.batch_id=b.id JOIN oa_operators o ON o.id=b.owner_id WHERE b.id=? AND ${batchAuthority}`).bind(batch.id).first<Omit<Owner, 'version'>>()
  if (!owner) {
   await db.batch([
    db.prepare("UPDATE p_bulk_proposal_rows SET status='held',issue='Owner authorization or approval policy changed. Review this draft individually.' WHERE batch_id=? AND status='queued'").bind(batch.id),
    db.prepare(`UPDATE p_mail SET status='uncertain',held_reason='batch_authorization_changed' WHERE status='pending'
     AND id IN (SELECT bm.mail_id FROM p_bulk_proposal_mail bm JOIN p_mail m ON m.id=bm.mail_id
      JOIN p_bulk_proposal_rows r ON r.proposal_id=m.proposal_id WHERE r.batch_id=?)`).bind(batch.id),
    db.prepare('UPDATE p_bulk_proposal_schedule SET next_at=NULL WHERE batch_id=?').bind(batch.id),
   ])
   continue
  }
  const pending = await pendingBatchMail(db, batch.id)
  if (pending.length) {
   const claimed = await db.prepare('UPDATE p_bulk_proposal_schedule SET next_at=? WHERE batch_id=? AND next_at<=?').bind(at + batch.pace_minutes * minute, batch.id, at).run()
   if (claimed.meta.changes) await dispatchBatchMail(env, batch.id)
   continue
  }
  const row = await db.prepare("SELECT line,proposal_id,proposal_revision,proposal_version,client_email FROM p_bulk_proposal_rows WHERE batch_id=? AND status='queued' ORDER BY line LIMIT 1").bind(batch.id).first<QueuedRow>()
  if (row) await processRow(env, batch, row, { ...owner, role: 'owner' }, at)
  else await db.prepare('UPDATE p_bulk_proposal_schedule SET next_at=NULL WHERE batch_id=? AND next_at<=?').bind(batch.id, at).run()
 }
}

async function pendingBatchMail(db: D1Database, batchId: string, proposalId: string | null = null) {
 return (await db.prepare(`SELECT m.id,m.proposal_id FROM p_bulk_proposal_mail bm JOIN p_mail m ON m.id=bm.mail_id
  JOIN p_bulk_proposal_rows r ON r.proposal_id=m.proposal_id WHERE r.batch_id=? AND m.status='pending' AND (? IS NULL OR m.proposal_id=?)`)
  .bind(batchId, proposalId, proposalId).all<{ id: string; proposal_id: string }>()).results
}

async function dispatchBatchMail(env: Bindings, batchId: string, proposalId?: string) {
 for (const mail of await pendingBatchMail(env.DB, batchId, proposalId)) {
  try { await dispatchMail(env, mail.proposal_id, mail.id) } catch (error) { if (!isRefusal(error)) throw error }
 }
}
