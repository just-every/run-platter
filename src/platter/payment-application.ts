import { hash, need } from './model'

export function add(a: number, b: number) {
 const n = a + b
 need(Number.isSafeInteger(n), 'Recorded revenue exceeds the exact reporting limit', 409)
 return n
}

export type Allocation = {
 id: string; payment_id: string; proposal_id: string; revision: number; currency: string
 agreement_hash: string; row_index: number; row_hash: string; row_json: string; cents: number
}

// The position distinguishes even two identical rows in the same frozen schedule.
// The allocation primary key is a caller-supplied request id. Never publish it.
export function obligationRef(id: string, revision: number, currency: string, index: number | null) {
 return [id, revision, currency, index ?? 'deposit'].join('/')
}

export async function allocationEvidence(row: Omit<Allocation, 'row_index'> & { row_index: number | null }, receiptCents: number, refundedCents: number) {
 return {
  allocationRef: await hash(JSON.stringify(['payment-allocation', row.payment_id, row.id])),
  obligationRef: obligationRef(row.proposal_id, row.revision, row.currency, row.row_index),
  receiptId: row.payment_id, ...appliedAmounts(row.cents, receiptCents, refundedCents),
 }
}

// A return names a receipt, never an allocation. A partial return has an
// exact destination only when the whole receipt has a single destination.
export function appliedAmounts(appliedCents: number, receiptCents: number, refundedCents: number) {
 const reversedCents = !refundedCents || !appliedCents ? 0
  : refundedCents === receiptCents ? appliedCents
  : appliedCents === receiptCents ? refundedCents : null
 return { appliedCents, reversedCents, netCents: reversedCents === null ? null : appliedCents - reversedCents }
}

// Several allocations from one receipt can share a destination. Combine
// them first. Their total can be exact even if individual returns are not.
export function obligationAmounts(entries: { receiptId: string; appliedCents: number }[],
 receipts: Map<string, { cents: number; refundedCents: number }>) {
 const grouped = new Map<string, number>()
 for (const x of entries) grouped.set(x.receiptId, add(grouped.get(x.receiptId) ?? 0, x.appliedCents))
 let appliedCents = 0, reversedCents: number | null = 0
 for (const [id, amount] of grouped) {
  const receipt = receipts.get(id)!
  const share = appliedAmounts(amount, receipt.cents, receipt.refundedCents)
  appliedCents = add(appliedCents, amount)
  reversedCents = reversedCents === null || share.reversedCents === null ? null : add(reversedCents, share.reversedCents)
 }
 return { appliedCents, reversedCents, netCents: reversedCents === null ? null : appliedCents - reversedCents }
}
