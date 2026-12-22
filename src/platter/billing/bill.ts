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

type Stage = { obligationRef: string; label: string; amountCents: number; issueOn: string | null; dueOn: string | null }
type Signed = { id: string; revision: number; currency: string; title: string; signedOn: string; changes?: string; customer: { id: string; name: string; email: string }; tax?: SignedTax | null }

export function billFor(signed: Signed, stage: Stage, part: ReturnType<typeof splitTax> extends (infer P)[] | null ? P | null : never, today: string) {
 const { tax } = signed, description = `${signed.title}: ${stage.label}`.slice(0, 300)
 const lines = tax && part ? [
  { cents: part.taxableCents, taxable: true, description },
  { cents: part.untaxedCents, taxable: false, description: part.taxableCents ? `${description.slice(0, 280)} (not taxed)` : description },
 ].filter(line => line.cents).map(({ cents, ...line }) => ({ description: line.description, amount: decimal(cents), taxable: line.taxable }))
  : [{ description, amount: decimal(stage.amountCents) }]
 return {
  reference: stage.obligationRef,
  source: { agreement: signed.id, revision: signed.revision, stage: stage.label, title: signed.title, signed_on: signed.signedOn, ...(signed.changes ? { changes: signed.changes } : {}) },
  customer: { external_id: signed.customer.id, name: signed.customer.name, billing_email: signed.customer.email },
  currency: signed.currency, lines,
  ...(tax && part ? { tax: { label: [...new Set(tax.components.map(c => c.level === 'country' ? c.jurisdiction : 'Sales tax'))].join(', '),
   rate: decimal(tax.components.reduce((sum, c) => sum + c.bps, 0)), amount: decimal(part.taxCents) } } : {}),
  total: decimal(stage.amountCents),
  ...(stage.issueOn && stage.dueOn ? { service_date: stage.issueOn, due_date: stage.dueOn < today ? today : stage.dueOn } : {}),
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
