import { hash, type Actor } from '../model'
import { frozenSchedule } from '../payment-allocations'
import { add, allocationEvidence, appliedAmounts, obligationAmounts, obligationRef, type Allocation } from '../payment-application'
import { scope } from '../permissions'
import type { Agreement } from './recorded-revenue'

// Keep the frozen terms and the two one-to-many relations (allocations and
// refunds) separate. All three statements run in the same scoped D1 batch.
export function applicationStatements(db: D1Database, actor: Actor, id: string) {
 const visible = scope(actor, 'view')
 const agreement = `FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision`
 const where = `WHERE p.id=? AND p.status='accepted' AND json_array_length(p.options)>0 AND (${visible.sql})`
 return [
  db.prepare(`SELECT CASE WHEN json_valid(a.snapshot) THEN a.snapshot END AS snapshot ${agreement} ${where}`).bind(id, ...visible.values),
  db.prepare(`SELECT x.id,x.payment_id,x.proposal_id,x.revision,x.currency,x.agreement_hash,x.row_index,x.row_hash,x.row_json,x.cents
   ${agreement} JOIN p_payment_allocations x ON x.proposal_id=p.id
   ${where} ORDER BY x.allocated_at,x.id`).bind(id, ...visible.values),
 ]
}

type Obligation = { kind: string; amountCents: number; rowIndex: number | null; obligationRef: string }
type Entry = Awaited<ReturnType<typeof allocationEvidence>>

export async function settlementApplication(agreement: Agreement, terms: D1Result, records: D1Result) {
 const { id, revision, currency, depositCents, receipts } = agreement
 const { snapshot } = terms.results[0] as { snapshot: string | null }
 const frozen = snapshot && JSON.parse(snapshot)
 const schedule = frozenSchedule(frozen, depositCents)
 const limits = new Set<string>()
 if (!schedule) limits.add(!frozen || frozen.paymentSchedule ? 'invalid_schedule' : 'no_frozen_schedule')
 // The acceptance itself records the deposit even without a schedule.
 const obligations: Obligation[] = (schedule?.rows ?? [{ kind: 'deposit', amountCents: depositCents }])
  .map(({ kind, amountCents }, index) => {
   const rowIndex = schedule ? index : null
   return { kind, amountCents, rowIndex, obligationRef: obligationRef(id, revision, currency, rowIndex) }
  })

 const agreementHash = snapshot && await hash(snapshot)
 const byId = new Map(receipts.map(r => [r.id, r]))
 const allocations: Entry[] = []
 const byReceipt = new Map<string, Entry[]>()
 for (const row of records.results as Allocation[]) {
  const receipt = byId.get(row.payment_id), target = schedule?.rows[row.row_index]
  if (!receipt || receipt.method === 'stripe' || row.revision !== revision || row.currency !== currency ||
      !target || row.agreement_hash !== agreementHash || row.row_json !== JSON.stringify(target) ||
      row.row_hash !== await hash(row.row_json) || !Number.isSafeInteger(row.cents) || row.cents <= 0 ||
      row.cents > receipt.cents || row.cents > target.amountCents) {
   limits.add('inconsistent_allocation')
   continue
  }
  const entry = await allocationEvidence(row, receipt.cents, receipt.refundedCents)
  allocations.push(entry)
  const entries = byReceipt.get(receipt.id) ?? []
  entries.push(entry)
  byReceipt.set(receipt.id, entries)
  if (entry.reversedCents === null) limits.add('unattributed_return')
 }

 const applications: Pick<Entry, 'obligationRef' | 'receiptId' | 'appliedCents'>[] = [...allocations]
 const funds = receipts.map(receipt => {
  const entries = byReceipt.get(receipt.id) ?? [], { cents, refundedCents, uncertainRefundCents } = receipt
  if (uncertainRefundCents) limits.add('uncertain_refund')
  // Both native Stripe paths bind a specific deposit. A fee, if present,
  // is separate. Never manufacture an offline allocation for a charge.
  const linked = receipt.method === 'stripe' && receipt.boundDeposit
  const appliedCents = linked ? depositCents : entries.reduce((sum, x) => add(sum, x.appliedCents), 0)
  // Offline receipts pre-dating native request tracking have no complete
  // application trail. Each later allocation or return advances version once.
  const unknown = receipt.method === 'stripe' ? !linked
   : !receipt.recordedRequest || receipt.version !== 1 + entries.length + receipt.refunds.length
  if (unknown || appliedCents > cents || refundedCents > cents) {
   limits.add('unknown_history')
   return { receiptId: receipt.id, appliedCents: null, reversedCents: null, netCents: null, unappliedCents: null }
  }
  if (linked) applications.push({ obligationRef: obligations[0].obligationRef, receiptId: receipt.id, appliedCents })
  const amounts = appliedAmounts(appliedCents, cents, refundedCents)
  if (amounts.netCents === null) limits.add('unattributed_return')
  const unappliedCents = linked ? 0 : amounts.netCents === null ? null : cents - refundedCents - amounts.netCents
  return { receiptId: receipt.id, ...amounts, unappliedCents, ...(linked ? { linkedDeposit: obligations[0].obligationRef } : {}) }
 })
 const unknown = limits.has('unknown_history') || limits.has('inconsistent_allocation') || limits.has('invalid_schedule')
 const rows = obligations.map(o => {
  const amounts = unknown ? { appliedCents: null, reversedCents: null, netCents: null }
   : obligationAmounts(applications.filter(x => x.obligationRef === o.obligationRef), byId)
  return { ...o, ...amounts, remainingCents: amounts.netCents === null ? null : Math.max(0, o.amountCents - amounts.netCents) }
 })
 const unappliedCents = funds.reduce<number | null>((sum, r) =>
  sum === null || r.unappliedCents === null ? null : add(sum, r.unappliedCents), 0)
 return {
  currency, remainingDepositCents: rows[0].remainingCents, unappliedCents: unknown ? null : unappliedCents,
  obligations: rows, receipts: funds, allocations, limits: [...limits],
 }
}
