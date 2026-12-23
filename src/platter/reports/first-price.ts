import { documentOf } from '../documents/blocks'
import { unreachedSql } from '../mail-outcome'
import { need } from '../model'
import { currentOffers } from '../movein/elsewhere'
import { groupRows } from '../proposal-rows'
import { offerSelection } from '../selection'
import { packageTotal } from '../taxes'
import { minimumSample } from './template-learning'

type Sent = { id: string; revision: number; status: 'open' | 'accepted' | 'withdrawn' | 'expired' | 'unknown'; firstSend: { revision: number | null }; recordedOutcome: 'declined' | 'lost' | 'won' | null }
type Facts = { id: string; first: string; last: string; accepted: string | null; option_id: string | null; total_cents: number | null; reason: string | null; currency: string }
const results = ['acceptedAtFirstPrice', 'acceptedAfterCut', 'acceptedAfterRise', 'acceptedAfterOtherChange', 'lostOverPrice', 'lostOtherReason', 'lostNoReason',
 'withdrawnByFirm', 'wonWithoutSignature', 'expired', 'open', 'unknown'] as const
type Result = typeof results[number]
type Offer = { id: string; currency: string; result: Result; revisionsSent: number; firstFromCents: number; firstToCents: number; lastFromCents: number; lastToCents: number; optionId?: string; agreedCents?: number }

// The words people use for it in the languages the buyer's page speaks. This report never repeats what somebody wrote:
// the overview and the list of changes hold the reason itself.
const money = /\b(pric(e|es|ed|ey|ing)|costs?|costly|expensive|budgets?|afford\w*|cheap(er)?|precios?|car[oa]s?|presupuesto|prix|ch(er|ère)|coûts?|preis\w*|teuer\w*|kosten|preços?|custos?|orçamento)(?![\p{L}])/iu
const notMoney = /\b(not|nothing|isn[’']t|wasn[’']t)\b.{0,12}\b(about|because|to do with|due to|over|the)\b.{0,12}\b(price|pricing|cost|budget)|\b(price|pricing|cost|budget) (is|was) (fine|ok|okay|fair|good|not)\b/i
const lossResult = (reason: string | null): Result => !reason?.trim() ? 'lostNoReason' : money.test(reason) && !notMoney.test(reason) ? 'lostOverPrice' : 'lostOtherReason'

/** The offer without its amounts, in one fixed order, so that two versions differ here only when more than the price does. */
function withoutPrice(value: any): any {
 if (Array.isArray(value)) return value.map(withoutPrice)
 if (!value || typeof value !== 'object') return value
 return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined && !/^cents$|Cents$|discount|^thresholdBps$/i.test(key)).map(key => [key, withoutPrice(value[key])]))
}
const content = (offer: any, optionId: string) => JSON.stringify(withoutPrice([offer.scope, offer.terms ?? '', offer.deposit_bps, offer.payment_terms ?? null, offer.payment_days ?? null, offer.section_conditions ?? {},
 offer.attachments ?? [], documentOf(offer), offer.options.find((option: any) => option.id === optionId)]))
/** What the buyer's own choice cost in one version: the price, and the first year of anything that recurs. */
function asked(offer: any, optionId: string, items: any[]) {
 try {
  const chosen = offerSelection(offer.options, offer.deposit_bps, optionId, items, offer)
  return { cents: chosen.option.cents as number, year: (chosen.fees?.firstYearCents ?? chosen.option.cents) as number }
 } catch (error) {
  // This version never offered what the buyer signed.
  if ((error as { status?: number }).status === 400) return null
  throw error
 }
}
function range(options: any[]) {
 const cents = options.map(packageTotal)
 return [Math.min(...cents), Math.max(...cents)] as const
}

/**
 * What buyers did with the first price they were sent, for the offers of one first-send report. It counts records and
 * advises nothing. The first price is the first revision that went out, whatever the drafts before it said.
 */
export async function firstPrices(db: D1Database, sent: Sent[], undated: string[]) {
 // The revisions of each offer whose link can have reached the buyer, oldest first.
 const reached = groupRows((await db.prepare(`SELECT e.proposal_id,e.revision,MIN(e.occurred_at) AS at FROM p_webhook_events e
   WHERE e.type='proposal.sent' AND e.proposal_id IN (SELECT value FROM json_each(?)) AND NOT ${unreachedSql('e.proposal_id', 'e.revision')}
   GROUP BY e.proposal_id,e.revision ORDER BY at,e.revision`).bind(JSON.stringify(sent.map(row => row.id))).all<{ proposal_id: string; revision: number }>()).results, 'proposal_id')
 const went = new Map(sent.map(row => [row.id, (reached(row.id) as { revision: number }[]).map(send => send.revision).filter(revision => revision <= row.revision)]))
 const notDelivered = sent.filter(row => !went.get(row.id)!.length).map(row => row.id)
 const compared = sent.filter(row => went.get(row.id)!.length).map(row => {
  const revisions = went.get(row.id)!
  return { ...row, first: revisions.includes(row.firstSend.revision!) ? row.firstSend.revision! : revisions[0]!, last: row.status === 'accepted' ? row.revision : revisions.at(-1)!, sends: revisions.length }
 })
 const facts = groupRows((await db.prepare(`SELECT j.value->>'id' AS id,f.snapshot AS first,l.snapshot AS last,a.snapshot AS accepted,a.option_id,a.total_cents,p.currency,COALESCE(o.reason,legacy.reason) AS reason
  FROM json_each(?) j JOIN p_proposals p ON p.id=j.value->>'id'
  JOIN p_revisions f ON f.proposal_id=p.id AND f.revision=j.value->>'first' JOIN p_revisions l ON l.proposal_id=p.id AND l.revision=j.value->>'last'
  LEFT JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=j.value->>'revision'
  LEFT JOIN p_outcome_records o ON o.proposal_id=p.id AND o.revision=j.value->>'revision'
  LEFT JOIN p_outcomes legacy ON legacy.proposal_id=p.id AND legacy.revision=j.value->>'revision'`)
  .bind(JSON.stringify(compared.map(row => ({ id: row.id, revision: row.revision, first: row.first, last: row.last })))).all<Facts>()).results, 'id')
 const offers: Offer[] = [], noPrice: string[] = [], unknownFirst = [...undated]
 for (const row of compared) {
  const [fact] = facts(row.id) as Facts[]
  if (!fact) { unknownFirst.push(row.id); continue }
  const first = JSON.parse(fact.first), last = JSON.parse(fact.last)
  if (!first.options?.length || !last.options?.length) { noPrice.push(row.id); continue }
  const [firstFromCents, firstToCents] = range(first.options), [lastFromCents, lastToCents] = range(last.options)
  const offer = { id: row.id, currency: fact.currency, revisionsSent: row.sends, firstFromCents, firstToCents, lastFromCents, lastToCents }
  if (row.status !== 'accepted') {
   const loss = row.status === 'withdrawn' && (row.recordedOutcome === 'lost' || row.recordedOutcome === 'declined')
   offers.push({ ...offer, result: loss ? lossResult(fact.reason) : row.status === 'withdrawn' ? row.recordedOutcome === 'won' ? 'wonWithoutSignature' : 'withdrawnByFirm' : row.status })
   continue
  }
  const optionId = fact.option_id!, items = JSON.parse(fact.accepted!).selection?.items ?? [], agreedCents = fact.total_cents!
  const before = asked(first, optionId, items), now = asked(last, optionId, items)
  const same = row.revision === row.first
  const steps = before && now ? [Math.sign(now.cents - before.cents), Math.sign(now.year - before.year)] : []
  const result: Result = same ? 'acceptedAtFirstPrice'
   : !before || !now || content(first, optionId) !== content(last, optionId) || steps.includes(1) && steps.includes(-1) ? 'acceptedAfterOtherChange'
   : steps.includes(-1) ? 'acceptedAfterCut' : steps.includes(1) ? 'acceptedAfterRise' : 'acceptedAtFirstPrice'
  const firstCents = same ? agreedCents : before?.cents
  offers.push({ ...offer, result, optionId, agreedCents, ...(firstCents === undefined ? {} : { firstFromCents: firstCents, firstToCents: firstCents }) })
 }
 const add = (rows: Offer[], key: 'firstFromCents' | 'firstToCents' | 'agreedCents') => {
  const total = rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)
  need(Number.isSafeInteger(total), 'Offered value exceeds the exact reporting limit', 409)
  return total
 }
 const currencies = [...new Set(offers.map(offer => offer.currency))].sort().map(currency => {
  const mine = offers.filter(offer => offer.currency === currency), decided = mine.filter(offer => /^(accepted|lost)/.test(offer.result)).length
  return { currency, offers: mine.length, decided, enough: decided >= minimumSample,
   ...(decided >= minimumSample ? {} : { note: `Only ${decided} of these ${mine.length} offers were signed or lost. Under ${minimumSample} that is too few to mean anything about price.` }),
   ...Object.fromEntries(results.map(result => {
    const rows = mine.filter(offer => offer.result === result)
    return [result, { count: rows.length, firstFromCents: add(rows, 'firstFromCents'), firstToCents: add(rows, 'firstToCents'),
     ...(result.startsWith('accepted') ? { agreedCents: add(rows, 'agreedCents') } : {}), ids: rows.map(offer => offer.id) }]
   })) as Record<Result, { count: number; firstFromCents: number; firstToCents: number; agreedCents?: number; ids: string[] }> }
 })
 // Offers brought in from another product have the price of its last report, and nothing says it was the first.
 const imported = (await currentOffers(db)).filter(entry => entry.offer.state !== 'draft').map(entry => entry.offer.documentId)
 return { currencies, offers, noPrice: { count: noPrice.length, ids: noPrice }, unknownFirstPrice: { count: unknownFirst.length, ids: unknownFirst },
  notDelivered: { count: notDelivered.length, ids: notDelivered }, imported: { count: imported.length, documentIds: imported },
  guide: 'Counts, not advice. The first price is the first revision sent to the buyer, not a draft, and not one whose email was refused or held. notDelivered holds offers where no email with the link went out and nothing shows the buyer had it: no count includes them. Signed offers compare the package and quantities the buyer signed. acceptedAfterOtherChange means the scope, terms or package changed too, so its amounts do not compare. ' +
   'Offers with several packages have a from and a to amount until one is signed. lostOverPrice means the recorded reason names price, cost or budget. Read that reason in platter.proposals.overview, with decidedFrom and decidedTo, before you rely on it. withdrawnByFirm has no recorded loss. ' +
   'unknownFirstPrice holds visible offers here with no reliable first send, and imported holds offers brought in from another product, both whatever their date. No first price is guessed for them, and no count above includes them.' }
}
