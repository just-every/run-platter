import { agentAuthority, need, type Actor } from '../model'
import { scope } from '../permissions'
import { firstSendPeriod, prepareProposalCohort, utcMidnight } from './proposal-cohort'
import { add as addCents, cashTotals, prepareSettlements, sumCash, type Agreement } from './recorded-revenue'

export function fundingPeriod(firstSentFrom: string, firstSentTo: string, cutoff: string) {
 const period = firstSendPeriod(firstSentFrom, firstSentTo)
 const cutoffEndBefore = utcMidnight(cutoff) + 86400000
 need(period.endBefore <= cutoffEndBefore, 'Cutoff must include the entire first-send period')
 return { ...period, cutoff, cutoffEndBefore }
}

type Dispute = { status: string; amountCents: number }
type Disputes = Map<string, Dispute[]>

// A dispute can be refreshed in place. Only its current status is available.
// Keep this one-to-many relation separate from refunds and omit provider IDs.
function disputeStatement(db: D1Database, actor: Actor) {
 const visibility = scope(actor, 'view')
 return db.prepare(`SELECT d.payment_id, d.status, d.cents AS amountCents
  FROM p_disputes d JOIN p_payment_records r ON r.id=d.payment_id
  JOIN p_proposals p ON p.id=r.proposal_id AND p.revision=r.revision
  WHERE p.status='accepted' AND (${visibility.sql})
  ORDER BY d.payment_id, d.id`).bind(...visibility.values)
}

function indexDisputes(result: D1Result) {
 const disputes: Disputes = new Map()
 for (const { payment_id, status, amountCents } of result.results as (Dispute & { payment_id: string })[]) {
  const items = disputes.get(payment_id) ?? []
  items.push({ status, amountCents })
  disputes.set(payment_id, items)
 }
 return disputes
}

function balance({ receivedCents, refundedCents, netReceivedCents }: ReturnType<typeof cashTotals>) {
 return { receivedCents, refundedCents, netReceivedCents,
  withReceipt: receivedCents > 0, positiveNet: netReceivedCents > 0,
  fullyReturned: receivedCents > 0 && netReceivedCents === 0,
  partiallyReturned: refundedCents > 0 && netReceivedCents > 0 }
}

function funding(agreement: Agreement, disputes: Disputes, through: string | null) {
 const { receipts } = agreement
 const lifetime = cashTotals(receipts)
 const undated = sumCash(receipts, date => !date)
 let firstDatedReceipt = null, disputeCents = 0
 for (const { id, cents, on } of receipts) {
  if (cents > 0 && on && (!firstDatedReceipt || on < firstDatedReceipt.receivedOn ||
   on === firstDatedReceipt.receivedOn && id < firstDatedReceipt.id)) {
   firstDatedReceipt = { id, receivedOn: on, amountCents: cents }
  }
  for (const dispute of disputes.get(id) ?? []) disputeCents = addCents(disputeCents, dispute.amountCents)
 }
 return {
  firstDatedReceipt,
  throughCutoff: through ? balance(cashTotals(receipts, '', through)) : null,
  current: { ...balance(lifetime), uncertainRefundCents: lifetime.uncertainRefundCents, disputeCents,
   undatedReceivedCents: undated.receivedCents, undatedRefundedCents: undated.refundedCents },
  receipts: receipts.map(({ id, cents, on, recordedAt, refunds }) => ({
   id, amountCents: cents, receivedOn: on, recordedAt, refunds, disputes: disputes.get(id) ?? [],
  })),
 }
}

const flags = ['withReceipt', 'positiveNet', 'fullyReturned', 'partiallyReturned'] as const
const amounts = ['receivedCents', 'refundedCents', 'netReceivedCents'] as const
const reviewAmounts = ['uncertainRefundCents', 'disputeCents', 'undatedReceivedCents', 'undatedRefundedCents'] as const

function fundingCounts() {
 return { pricedAccepted: 0, withReceipt: 0, positiveNet: 0, fullyReturned: 0, partiallyReturned: 0 }
}

type CurrencyTotal = ReturnType<typeof fundingCounts> & { currency: string; totalCents: number }
 & Record<typeof amounts[number], number> & Partial<Record<typeof reviewAmounts[number], number>>
type Funding = ReturnType<typeof funding>
type Row = { acceptedByCutoff: boolean; acceptance: { currency: string; totalCents: number | null } | null; funding: Funding | null }

// Aggregate once per proposal, never once per receipt or return. A later
// acceptance cannot qualify through the cutoff, even with a backdated receipt.
function summarize(rows: Row[], window: 'current' | 'throughCutoff') {
 const counts = { ...fundingCounts(), unpricedAccepted: 0 }
 const review = { withUndatedCash: 0, withUncertainRefund: 0, withDispute: 0 }
 const totals = new Map<string, CurrencyTotal>()
 for (const row of rows) {
  if (!row.acceptance || window === 'throughCutoff' && !row.acceptedByCutoff) continue
  const { currency, totalCents } = row.acceptance
  if (totalCents === null) {
   counts.unpricedAccepted++
   continue
  }
  const cash = row.funding?.[window]
  need(cash, 'Missing settlement for a priced agreement', 409)
  const total: CurrencyTotal = totals.get(currency) ?? { currency, ...fundingCounts(),
   totalCents: 0, receivedCents: 0, refundedCents: 0, netReceivedCents: 0 }
  counts.pricedAccepted++
  total.pricedAccepted++
  for (const key of flags) if (cash[key]) {
   counts[key]++
   total[key]++
  }
  total.totalCents = addCents(total.totalCents, totalCents)
  for (const key of amounts) total[key] = addCents(total[key], cash[key])
  // These observations cannot be attributed to a historical day.
  if ('disputeCents' in cash) {
   if (cash.undatedReceivedCents || cash.undatedRefundedCents) review.withUndatedCash++
   if (cash.uncertainRefundCents) review.withUncertainRefund++
   if (cash.disputeCents) review.withDispute++
   for (const key of reviewAmounts) total[key] = addCents(total[key] ?? 0, cash[key])
  }
  totals.set(currency, total)
 }
 return { counts: window === 'current' ? { ...counts, ...review } : counts,
  totals: [...totals.values()].sort((a,b) => a.currency.localeCompare(b.currency)) }
}

export async function readFundedProposalCohort(db: D1Database, actor: Actor, period: ReturnType<typeof fundingPeriod>) {
 const proposals = await prepareProposalCohort(db, actor, period)
 const settlements = await prepareSettlements(db, actor)
 // Use both reports' authorized queries and reducers in one D1 transaction.
 // Folder changes cannot split the denominator from the payment evidence.
 const guard = agentAuthority(actor)
 const [access, offers, money, disputes] = await db.batch([
  db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values),
  proposals.statement, settlements.statement, disputeStatement(db, actor),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const cohort = proposals.project(offers), agreements = settlements.project(money), byReceipt = indexDisputes(disputes)
 const observedDay = new Date(cohort.observedAt).toISOString().slice(0, 10)
 const datedThrough = period.cutoff < observedDay ? period.cutoff : observedDay
 const rows = cohort.rows.map(({ id, revision, firstSend, status, acceptance }) => {
  const acceptedByCutoff = acceptance?.acceptedAt != null && acceptance.acceptedAt < period.cutoffEndBefore
  const row = { id, revision, firstSend, currentStatus: status, acceptance, acceptedByCutoff }
  if (acceptance?.totalCents == null) return { ...row, funding: null }
  const agreement = agreements.get(id)
  need(agreement && agreement.revision === acceptance.revision && agreement.currency === acceptance.currency &&
   agreement.acceptedAt === acceptance.acceptedAt && agreement.totalCents === acceptance.totalCents,
   'Cannot reconcile a priced acceptance with its settlement', 409)
  return { ...row, funding: funding(agreement, byReceipt, acceptedByCutoff ? datedThrough : null) }
 })
 const current = summarize(rows, 'current')
 return {
  period, observedAt: cohort.observedAt, datedThrough, cutoffComplete: cohort.observedAt >= period.cutoffEndBefore,
  basis: 'Current decisions and lifetime records at observation. Through cutoff uses acceptance time and dated receipts minus dated confirmed returns, including later entries. ' +
   'Historical knowledge and dispute states cannot be reconstructed. Uncertain returns and disputes never reduce recorded net. ' +
   'These records cannot establish cause, bank settlement, invoicing, earned revenue or independent verification of funds.',
  current: { counts: { ...cohort.counts, ...current.counts }, totals: current.totals },
  throughCutoff: summarize(rows, 'throughCutoff'), rows, undated: cohort.undated,
 }
}
