import { agentAuthority, hash, need, type Actor } from '../model'
import { scope } from '../permissions'
import { waitingQuestionSql } from '../questions'
import { followupQueue } from './queue'

type PageRequest = { owner?: string; period?: string; limit?: number; cursor?: string }
export const cursorPattern = '^[1-9][0-9]{0,9}[.][a-f0-9]{64}$'

type Offer = {
 id: string; version: number; revision: number; status: string; created_at: number
 sales_owner_id: string | null; ownerTimeZone: string | null; currency: string
 options: string; deposit_bps: number; payment_terms: string | null
 negotiating: number; activeWithdrawal: number; waitingQuestion: number
 sentAt: number | null; deadlineAt: number | null; accepted: number
 totalCents: number | null; firstYearCents: number | null
}

// Read only the facts the queue needs. A pending negotiation supplies the working
// revision and pricing, while withdrawal and question history refer to the sent offer.
function offers(db: D1Database, actor: Actor) {
 const visible = scope(actor, 'view')
 return db.prepare(`SELECT p.id, p.version, p.status, p.created_at, p.sales_owner_id, m.time_zone AS ownerTimeZone,
   n.proposal_id IS NOT NULL AS negotiating, COALESCE(n.revision,p.revision) AS revision,
   COALESCE(json_extract(n.snapshot,'$.currency'),p.currency) AS currency,
   CASE WHEN a.proposal_id IS NOT NULL THEN '[]'
        ELSE COALESCE(json_extract(n.snapshot,'$.options'),p.options) END AS options,
   COALESCE(json_extract(n.snapshot,'$.deposit_bps'),p.deposit_bps) AS deposit_bps,
   CASE WHEN n.proposal_id IS NULL THEN p.payment_terms ELSE json_extract(n.snapshot,'$.payment_terms') END AS payment_terms,
   EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision) AS activeWithdrawal,
   ${waitingQuestionSql} AS waitingQuestion, e.sent_at AS sentAt, e.deadline_at AS deadlineAt,
   a.proposal_id IS NOT NULL AS accepted, a.total_cents AS totalCents,
   CASE WHEN json_valid(a.snapshot) THEN json_extract(a.snapshot,'$.selection.fees.firstYearCents') END AS firstYearCents
  FROM p_proposals p
  LEFT JOIN p_members m ON m.operator_id=p.sales_owner_id
  LEFT JOIN p_negotiations n ON n.proposal_id=p.id
  LEFT JOIN p_expiry e ON e.proposal_id=p.id
  LEFT JOIN p_acceptances a ON a.proposal_id=p.id
  WHERE ${visible.sql}`).bind(...visible.values)
}

// Check the grant, clock, zones and all scoped queue inputs in one D1 batch.
// No workspace state hydration, tracking reads, staff text or per-offer queries.
async function currentQueue(db: D1Database, actor: Actor, filters: PageRequest) {
 const guard = agentAuthority(actor), visible = scope(actor, 'view')
 const related = (fields: string, table: string) => db.prepare(
  `SELECT ${fields} FROM ${table} f JOIN p_proposals p ON p.id=f.proposal_id WHERE ${visible.sql}`
 ).bind(...visible.values)
 const [access, proposals, records, notices, renewals] = await db.batch([
  db.prepare(`SELECT MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AS now,
   COALESCE((SELECT time_zone FROM p_installation_settings WHERE singleton=1),'UTC') AS defaultZone,
   (SELECT time_zone FROM p_members WHERE operator_id=?) AS personalZone WHERE ${guard.sql}`)
   .bind(Date.now(), actor.id, ...guard.values),
  offers(db, actor),
  related('f.proposal_id,f.revision,f.due_date,f.closed_at', 'p_followups'),
  related('f.proposal_id,f.closed_at', 'p_bounce_notices'),
  related('f.proposal_id,f.due_date,f.closed_at,f.term_end', 'p_renewal_followups'),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const { now, defaultZone, personalZone } = access.results[0] as { now: number; defaultZone: string; personalZone: string | null }
 const inputs = (proposals.results as Offer[]).map(p => ({
  ...p, options: JSON.parse(p.options), ownerTimeZone: p.ownerTimeZone ?? defaultZone,
  expiry: { sentAt: p.sentAt, deadlineAt: p.deadlineAt },
  acceptance: p.accepted ? { totalCents: p.totalCents, selection: { fees: { firstYearCents: p.firstYearCents } } } : undefined,
 }))
 return followupQueue(inputs, records.results, notices.results, personalZone ?? defaultZone, now, renewals.results, filters)
}

export async function readAgentFollowups(db: D1Database, actor: Actor, input: PageRequest) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const { owner, period, limit = 50, cursor } = input
 const { rows: native, count, totals, today, timeZone } = await currentQueue(db, actor, { owner, period })
 // Whitelist the projection before paging. In particular, action is free text.
 const rows = native.map(({ id, revision, version, ownerId, ownerToday, dueDate, period, timeZone,
  scheduled, reason, engagement, termEnd, currency, valueCents }) => ({
  id, revision, version, ownerId, ownerToday, dueDate, period, timeZone, scheduled, reason, engagement,
  ...(reason === 'renewal' ? { termEnd } : {}), currency, valueCents,
 }))

 if (!cursor && count <= limit) return { rows, count, totals, today, timeZone, nextCursor: null }

 // A position is valid only in the same ordered, filtered projection. Include
 // local dates even when midnight leaves a row in the same period.
 const stamp = await hash(JSON.stringify(['followups-v1', actor.id, actor.keyId, owner, period, limit, today, timeZone, rows]))
 const cursorAt = async (offset: number) => offset + '.' + await hash(JSON.stringify([stamp, offset]))
 const start = cursor ? Number(cursor.split('.')[0]) : 0
 if (cursor) need(start < count && cursor === await cursorAt(start),
  'Follow-ups changed or cursor invalid. Discard prior pages and restart without a cursor.', 409)
 const end = start + limit
 return { rows: rows.slice(start, end), count, totals, today, timeZone, nextCursor: end < count ? await cursorAt(end) : null }
}
