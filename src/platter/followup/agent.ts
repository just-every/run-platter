import { agentAuthority, hash, need, type Actor } from '../model'
import { scope } from '../permissions'
import type { Bindings } from '../../auth.server'
import { limitsGuide, offerLimits } from '../offer-limits'
import { agreementWaitingSinceSql, checkOfferAnswer, saveOfferAnswer, waitingQuestionSql, type OfferReply } from '../questions'
import { reminderOutlooks } from '../reminder-outlook'
import { closedQuestionStatement, saveAgreementAnswer, type AgreementReply } from '../agreement-questions'
import { followupQueue } from './queue'
import { threadStatements, waitingThreads } from './threads'

type PageRequest = { owner?: string; period?: string; limit?: number; cursor?: string }
type DetailRequest = { id: string; revision: number; version: number; followupStamp: string }

export function canReadPrivateFollowups(actor: Actor): boolean {
 return actor.role === 'agent' && Boolean(actor.keyId) &&
  actor.scopes?.includes('proposals.read') === true && actor.scopes.includes('followups.private.read')
}

export const cursorPattern = '^[1-9][0-9]{0,9}[.][a-f0-9]{64}$'

type Offer = {
 id: string; version: number; revision: number; status: string; created_at: number
 sales_owner_id: string | null; ownerTimeZone: string | null; currency: string
 options: string; deposit_bps: number; payment_terms: string | null
 negotiating: number; activeWithdrawal: number; waitingQuestion: number
 sentRevision: number | null; marker: string | null
 agreementWaitingSince: number | null; acceptedAt: number | null
 sentAt: number | null; deadlineAt: number | null; accepted: number
 totalCents: number | null; firstYearCents: number | null
}

// Read only the facts the queue needs. A pending negotiation supplies the working
// revision and pricing, while withdrawal and question history refer to the sent offer.
function offers(db: D1Database, visible: { sql: string; values: unknown[] }, privateAccess: boolean) {
 return db.prepare(`SELECT p.id, p.version, p.status, p.created_at, p.sales_owner_id, m.time_zone AS ownerTimeZone,
   CASE WHEN p.status='sent' THEN p.revision END AS sentRevision,
   ${privateAccess ? '(SELECT marker FROM p_followup_changes WHERE proposal_id=p.id)' : 'NULL'} AS marker,
   ${privateAccess ? agreementWaitingSinceSql : 'NULL'} AS agreementWaitingSince,
   a.accepted_at AS acceptedAt,
   n.proposal_id IS NOT NULL AS negotiating, COALESCE(n.revision,p.revision) AS revision,
   COALESCE(json_extract(n.snapshot,'$.currency'),p.currency) AS currency,
   CASE WHEN a.proposal_id IS NOT NULL THEN '[]'
        ELSE COALESCE(json_extract(n.snapshot,'$.options'),p.options) END AS options,
   COALESCE(json_extract(n.snapshot,'$.deposit_bps'),CASE WHEN p.no_deposit=1 AND p.deposit_bps=1 THEN 0 ELSE p.deposit_bps END) AS deposit_bps,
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
// Listing never selects private text. A guarded detail reads it in this
// same snapshot, with the live grant and folder predicate on the exact ID.
async function currentQueue(db: D1Database, actor: Actor, filters: PageRequest, id?: string) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const privateAccess = canReadPrivateFollowups(actor)
 const guard = agentAuthority(actor), view = scope(actor, 'view')
 if (id !== undefined) need(privateAccess, 'This grant cannot read follow-up detail', 403)
 const visible = id === undefined ? view : {
  sql: `p.id=? AND (${view.sql}) AND ${guard.sql}`, values: [id, ...view.values, ...guard.values],
 }
 const related = (fields: string, table: string) => db.prepare(
  `SELECT ${fields} FROM ${table} f JOIN p_proposals p ON p.id=f.proposal_id WHERE ${visible.sql}`
 ).bind(...visible.values)
 const [access, proposals, records, notices, renewals, questions, answers] = await db.batch([
  db.prepare(`SELECT MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AS now,
   COALESCE((SELECT time_zone FROM p_installation_settings WHERE singleton=1),'UTC') AS defaultZone,
   (SELECT time_zone FROM p_members WHERE operator_id=?) AS personalZone WHERE ${guard.sql}`)
   .bind(Date.now(), actor.id, ...guard.values),
  offers(db, visible, privateAccess),
  related('f.proposal_id,f.revision,f.due_date,f.closed_at' + (id === undefined ? '' : ',f.action'), 'p_followups'),
  related('f.proposal_id,f.closed_at', 'p_bounce_notices'),
  related('f.proposal_id,f.due_date,f.closed_at,f.term_end', 'p_renewal_followups'),
  ...(id === undefined ? [] : threadStatements(db, visible)),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 if (id !== undefined) need(proposals.results.length, 'Proposal not found', 404)
 const { now: live, defaultZone, personalZone } = access.results[0] as { now: number; defaultZone: string; personalZone: string | null }
 // The stamp names its day. An answer that waited for a yes is matched on the day it was asked, against today's records.
 const now = actor.askedAt ?? live
 const inputs = (proposals.results as Offer[]).map(p => ({
  ...p, options: JSON.parse(p.options), ownerTimeZone: p.ownerTimeZone ?? defaultZone,
  expiry: { sentAt: p.sentAt, deadlineAt: p.deadlineAt },
  acceptance: p.accepted ? { totalCents: p.totalCents, selection: { fees: { firstYearCents: p.firstYearCents } } } : undefined,
 }))
 const queue = followupQueue(inputs, records.results, notices.results, personalZone ?? defaultZone, now, renewals.results, filters)
 const summaries = queue.rows.map(publicRow)
 if (!privateAccess) return { ...queue, rows: summaries, detail: undefined }
 const byId = new Map(inputs.map(p => [p.id, p]))
 const rows = await Promise.all(summaries.map(async summary => {
  if (summary.reason === 'renewal' || summary.period === 'upcoming') return summary
  const { sentRevision, waitingQuestion, marker, agreementWaitingSince, acceptedAt } = byId.get(summary.id)!
  const due = agreementWaitingSince != null
   ? { ...summary, sentRevision: summary.revision, waitingQuestion: true, acceptedAt }
   : { ...summary, sentRevision, waitingQuestion: Boolean(waitingQuestion) }
  const followupStamp = await hash(JSON.stringify(['due-v1', actor.id, actor.keyId, queue.today, queue.timeZone, due, marker]))
  return { ...due, followupStamp }
 }))
 const detail = id === undefined ? undefined : {
  marker: byId.get(id)?.marker,
  action: queue.rows.find(row => row.reason !== 'renewal' && row.scheduled)?.action ?? null,
  questions: waitingThreads(questions, answers),
 }
 return { ...queue, rows, detail }
}

// Explicit projection for both grants. Never spread a native queue row.
function publicRow({ id, revision, version, ownerId, ownerToday, dueDate, period, timeZone,
 scheduled, reason, engagement, termEnd, currency, valueCents }: ReturnType<typeof followupQueue>['rows'][number]) {
 return { id, revision, version, ownerId, ownerToday, dueDate, period, timeZone, scheduled, reason, engagement,
  ...(reason === 'renewal' ? { termEnd } : {}), currency, valueCents }
}

async function currentDetail(db: D1Database, actor: Actor, input: DetailRequest) {
 const { rows, detail } = await currentQueue(db, actor, { period: 'due' }, input.id)
 const row = rows.find(r => 'followupStamp' in r)
 need(detail && row && 'followupStamp' in row && row.revision === input.revision && row.version === input.version &&
  row.followupStamp === input.followupStamp, 'Follow-up changed. Discard prior pages and restart without a cursor.', 409)
 return { row, detail }
}

export async function readAgentFollowup(env: Bindings, actor: Actor, input: DetailRequest) {
 const { row, detail } = await currentDetail(env.DB, actor, input), [told] = await withReminders(env, actor, [row])
 const limits = (await offerLimits(env.DB, actor, [row.id])).get(row.id)
 return { ...told!, action: detail.action, questions: detail.questions, ...(limits ? { limits: { ...limits, guide: limitsGuide } } : {}) }
}

type HistoryRequest = Pick<DetailRequest, 'id' | 'revision' | 'version'> & Pick<PageRequest, 'limit' | 'cursor'>

export async function readClosedQuestions(db: D1Database, actor: Actor, input: HistoryRequest) {
 need(canReadPrivateFollowups(actor), 'This grant cannot read follow-up detail', 403)
 const { id, revision, version, limit = 50, cursor } = input
 const start = cursor ? Number(cursor.split('.')[0]) : 0
 const view = scope(actor, 'view'), guard = agentAuthority(actor)
 const visible = `p.id=? AND (${view.sql}) AND ${guard.sql}`
 const values = [id, ...view.values, ...guard.values]
 const [access, history] = await db.batch([
  db.prepare(`SELECT p.revision,p.version,p.sales_owner_id,ch.marker FROM p_proposals p
   LEFT JOIN p_followup_changes ch ON ch.proposal_id=p.id WHERE ${visible}`).bind(...values),
  closedQuestionStatement(db, {
   sql: `${visible} AND p.sales_owner_id=? AND p.revision=? AND p.version=?`,
   values: [...values, actor.id, revision, version],
  }, start, limit),
 ])
 const proposal = access.results[0] as Pick<Offer, 'revision' | 'version' | 'sales_owner_id' | 'marker'> | undefined
 need(proposal, 'Proposal not found', 404)
 need(proposal.sales_owner_id === actor.id, 'Only the assigned sales owner can read this history', 403)
 need(proposal.revision === revision && proposal.version === version, 'Proposal changed. Refresh before inspecting this revision.', 409)

 // The marker covers discussion edits, but receipts can change without
 // touching it or changing which questions qualify. Bind both to the cursor.
 const rows = history.results as {
  id: string; created_at: number; text: string | null; receipts: string; currentReceipts: string | null
 }[]
 const count = rows.length, end = start + limit
 const closedQuestions = rows.slice(start, end).map(({ id, created_at, text }) => ({ id, created_at, text }))
 const page = { id, revision, version, closedQuestions, count }
 if (!cursor && end >= count) return { ...page, nextCursor: null }
 const stamp = await hash(JSON.stringify(['closed-v1', actor.id, actor.keyId, id, revision, version, limit,
  proposal.marker, rows[0]?.currentReceipts, rows.map(row => [row.id, row.receipts])]))
 const cursorAt = async (offset: number) => offset + '.' + await hash(JSON.stringify([stamp, offset]))
 if (cursor) need(start < count && cursor === await cursorAt(start),
  'History changed or cursor invalid. Discard prior pages and restart without a cursor.', 409)
 return { ...page, nextCursor: end < count ? await cursorAt(end) : null }
}

/** Every refusal of an answer that can be known now. The door asks before it puts the answer to a person. */
export async function openAgreementQuestion(db: D1Database, actor: Actor, input: AgreementReply) {
 const { row, detail } = await currentDetail(db, actor, input)
 need(row.ownerId === actor.id, 'Only the assigned sales owner can answer', 403)
 need('acceptedAt' in row, 'This question is on an unsigned offer' + (actor.scopes?.includes('offers.answer') ? '. Use platter.offers.answer.'
  : ' and this key cannot answer it. Give the sales owner a suggested reply'+(actor.scopes?.includes('offers.suggest')?' with platter.offers.suggest.':'.')+' platter.offers.answer needs a key the owner gave offers.answer.'), 409)
 need(row.acceptedAt === input.acceptedAt && detail.marker &&
  detail.questions.some(q => q.id === input.questionId && q.revision === input.revision && q.status === 'open'),
  'Read the current agreement and open question before answering.', 409)
 return detail.marker
}
export const answerAgreementQuestion = async (db: D1Database, actor: Actor, input: AgreementReply) => saveAgreementAnswer(db, actor, input, await openAgreementQuestion(db, actor, input))

export async function openOfferQuestion(env: Bindings, actor: Actor, input: OfferReply) {
 const { row, detail } = await currentDetail(env.DB, actor, input)
 need(row.ownerId === actor.id, 'Only the assigned sales owner can answer', 403)
 need(!('acceptedAt' in row), 'This agreement is signed' + (actor.scopes?.includes('questions.answer') ? '. Use platter.questions.answer for its payment questions.'
  : ' and this key cannot answer its payment questions. Give the sales owner a suggested reply.'), 409)
 need(detail.marker && detail.questions.some(q => q.id === input.questionId && q.status === 'open'),
  'Read the current offer and open question before answering.', 409)
 await checkOfferAnswer(env, actor, input)
 return detail.marker
}
export const answerOfferQuestion = async (env: Bindings, actor: Actor, input: OfferReply) => saveOfferAnswer(env, actor, input, await openOfferQuestion(env, actor, input))

/** Reminders stay out of the page stamp: a sent one must not restart paging. */
export async function readAgentFollowups(env: Bindings, actor: Actor, input: PageRequest) {
 const page = await followupPage(env.DB, actor, input)
 return { ...page, rows: await withReminders(env, actor, page.rows) }
}
async function withReminders<Row extends { id: string; reason: string }>(env: Bindings, actor: Actor, rows: Row[]) {
 const offers = rows.filter(row => row.reason !== 'renewal' && !('acceptedAt' in row)), outlook = await reminderOutlooks(env, offers.map(row => row.id), actor)
 return Promise.all(rows.map(async row => {
  const reminders = offers.includes(row) ? await outlook(row.id) : null
  return reminders ? { ...row, reminders } : row
 }))
}
async function followupPage(db: D1Database, actor: Actor, input: PageRequest) {
 const { owner, period, limit = 50, cursor } = input
 const { rows, count, totals, today, timeZone } = await currentQueue(db, actor, { owner, period })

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
