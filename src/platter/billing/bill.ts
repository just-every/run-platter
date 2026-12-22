import { addDays } from '../expiry-time'

// The plain shape one agreed amount leaves Platter in, and the plain record a
// billing tool hands back for it. Neither names a product. Any tool that keeps a
// bill under the caller's own reference can take the first and give the second.
export const billingTool = 'billing-tool'

const decimal = (cents: number) => (cents / 100).toFixed(2)

/** The signed totals, split into what is taxed, what is not, and the tax itself. */
type SignedTax = { subtotalCents: number; taxableCents: number; taxCents: number; components: { jurisdiction: string; level: string; bps: number }[] }

/** value × part ÷ whole, rounded half up in the smallest unit. */
const share = (value: number, part: number, whole: number) =>
 whole ? Number((2n * BigInt(value) * BigInt(part) + BigInt(whole)) / (2n * BigInt(whole))) : 0

/**
 * Agreed stages are shares of a total that already holds the tax, so each one is
 * taken apart again. Rounding the running total, not each stage, makes the stages
 * add up to exactly the signed subtotal and the signed tax.
 */
export function splitTax(stages: number[], tax: SignedTax, changed = false) {
 const total = tax.subtotalCents + tax.taxCents, untaxed = tax.subtotalCents - tax.taxableCents
 // A price cut recorded after signing keeps the rate, but only where everything was taxed is each share still certain.
 if (changed ? untaxed !== 0 : stages.reduce((sum, cents) => sum + cents, 0) !== total) return null
 const upTo = (gross: number) => {
  const taxCents = share(tax.taxCents, gross, total), untaxedCents = share(untaxed, gross, total)
  return { taxCents, untaxedCents, taxableCents: gross - taxCents - untaxedCents }
 }
 let gross = 0, before = upTo(0)
 return stages.map(cents => {
  const after = upTo(gross += cents)
  const part = { taxCents: after.taxCents - before.taxCents, untaxedCents: after.untaxedCents - before.untaxedCents, taxableCents: after.taxableCents - before.taxableCents }
  before = after
  return part
 })
}

/** One amount as the billing tool takes it: the net it taxes, the net it does not, the signed tax at its one rate, and any words about it the bill must print. */
export type BillTax = { taxableCents: number; untaxedCents: number; taxCents: number; rate?: { label: string; bps: number }; note?: string }

/** US sales tax or a national rate, as signed on the whole selection. */
export const signedRate = (tax: SignedTax) => ({ label: [...new Set(tax.components.map(c => c.level === 'country' ? c.jurisdiction : 'Sales tax'))].join(', '),
 bps: tax.components.reduce((sum, c) => sum + c.bps, 0) })

/** VAT or GST was split over every amount at signing. The billing tool takes one rate on one bill, so two are not merged. */
export function companyBillTax(tax: { name: string; charge: string; reason?: string }, amountCents: number, rates?: { percent: string; netCents: number; taxCents: number }[]): { part: BillTax } | { why: string } {
 if (tax.charge === 'none') return { part: { taxableCents: 0, untaxedCents: amountCents, taxCents: 0, ...(tax.reason ? { note: `No ${tax.name} is charged: ${tax.reason}` } : {}) } }
 if (!rates) return { why: `The price changed after signing, so no split of ${tax.name} is agreed for this amount. Finance makes this invoice.` }
 const charged = rates.filter(rate => Number(rate.percent) > 0), percents = new Set(charged.map(rate => rate.percent))
 if (percents.size > 1) return { why: `This amount mixes two ${tax.name} rates and the billing tool takes one rate on a bill. Finance makes this invoice.` }
 const taxableCents = charged.reduce((sum, rate) => sum + rate.netCents, 0), taxCents = charged.reduce((sum, rate) => sum + rate.taxCents, 0)
 return { part: { taxableCents, taxCents, untaxedCents: amountCents - taxableCents - taxCents,
  ...(charged.length ? { rate: { label: tax.name, bps: Math.round(Number(charged[0].percent) * 100) } } : {}) } }
}

type Stage = { obligationRef: string; label: string; amountCents: number; issueOn: string | null; dueOn: string | null }
type Signed = { id: string; revision: number; currency: string; title: string; signedOn: string; changes?: string; customer: { id: string; name: string; email: string } }

/** Without tax in what was signed, the one line says so: it is not taxable, and the bill asks exactly the agreed amount. */
export function billFor(signed: Signed, stage: Stage, taxed: BillTax | null, today: string, payDays?: number | null) {
 const description = `${signed.title}: ${stage.label}`.slice(0, 300)
 const lines = taxed ? [
  { cents: taxed.taxableCents, taxable: true, description },
  { cents: taxed.untaxedCents, taxable: false, description: taxed.taxableCents ? `${description.slice(0, 280)} (not taxed)` : description },
 ].filter(line => line.cents).map(({ cents, ...line }) => ({ description: line.description, amount: decimal(cents), taxable: line.taxable }))
  : [{ description, amount: decimal(stage.amountCents), taxable: false }]
 return {
  reference: stage.obligationRef,
  source: { agreement: signed.id, revision: signed.revision, stage: stage.label, title: signed.title, signed_on: signed.signedOn, ...(signed.changes ? { changes: signed.changes } : {}) },
  customer: { external_id: signed.customer.id, name: signed.customer.name, billing_email: signed.customer.email },
  currency: signed.currency, lines,
  ...(taxed?.rate ? { tax: { label: taxed.rate.label, rate: decimal(taxed.rate.bps), amount: decimal(taxed.taxCents) } } : {}),
  ...(taxed?.note ? { tax_note: taxed.note } : {}),
  total: decimal(stage.amountCents),
  ...(stage.issueOn && stage.dueOn ? { service_date: stage.issueOn, due_date: stage.dueOn < today ? today : stage.dueOn }
   // An amount agreed without a date has no service date. The days to pay the client signed count from its bill.
   : payDays != null ? { due_date: addDays(today, payDays) } : {}),
 }
}

/** The latest a billing tool said about the bill for one agreed amount. */
export type BillRecord = {
 reference: string; status: 'proposed' | 'approved' | 'issued' | 'rejected'
 currency: string; total_cents: number; tax_cents: number; balance_cents: number; as_of: number
 invoice: { id: string; number: string | null; issue_date: string | null; due_date: string | null } | null
 payments: { id: string; payment: string; method: string; reference: string; received_on: string; amount_cents: number; receiptId: string }[]
 refunds: { id: string; payment: string; reference: string | null; returned_on: string; amount_cents: number }[]
 credits: { id: string; number: string | null; on: string | null; reason: string; amount_cents: number; tax_cents: number }[]
 /** What the bill no longer asks for although nobody paid it: credits, write-offs and the like. */
 reduced_cents: number
}

export const sum = (rows: { amount_cents: number }[]) => rows.reduce((total, row) => total + row.amount_cents, 0)

/**
 * A credit often is the billing tool's side of a price cut already recorded here. Only the part of the credits that
 * goes further than that cut takes anything more off what is owed, so one reduction is never counted twice.
 */
export const creditBeyondChange = (billTotalCents: number, creditedCents: number, agreedCents: number) =>
 Math.max(0, creditedCents - Math.max(0, billTotalCents - agreedCents))

/** Where an obligation sits in the frozen schedule. Without one the deposit is 0 and the undated balance 1. */
export const stageIndex = (reference: string) => {
 const last = reference.split('/').at(-1)!
 return last === 'deposit' ? 0 : last === 'balance' ? 1 : Number(last)
}
