import { changeOf, latestChange, openRequestSql, type AgreementChange } from '../agreement-change-model'
import { mismatchedSql, mismatchOf, mismatchSql } from '../deposit-mismatch'
import { proposalOrigin } from '../proposal-origin'
import { actorById } from '../credentials'
import { agentAuthority, need, type Actor } from '../model'
import { add, type Allocation } from '../payment-application'
import { financeRoles } from '../payment-allocations'
import { methodSql, namedMethod } from '../payment-methods'
import { scope } from '../permissions'
import { applicationStatements, settlementApplication } from './settlement-application'
import { billingTool, creditBeyondChange } from '../billing/bill'

export { add }
export const revenueReaders=['owner','admin','manager','sales','viewer','billing']

type Refund = { status: string; amountCents: number; refundedOn: string | null }
type CashReceipt = { on: string | null; cents: number; refunds: Refund[]; refundedCents: number; uncertainRefundCents: number }
type Receipt = Omit<CashReceipt, 'refunds'> & {
 id: string; method: string; method_name: string | null; feeCents: number; recordedAt: number
 version: number; recordedRequest: boolean; boundDeposit: boolean
 refunds: (Refund & { completedAt: number | null })[]
}
export type Agreement = {
 id: string; revision: number; acceptedAt: number; currency: string; totalCents: number; depositCents: number
 invoice: { id: string; number: string; exportedAt: number; amountCents: number; currency: string } | null
 receipts: Receipt[]
 change: AgreementChange | null
 openPaymentRequest: boolean
 /** The deposit a client sent online that Stripe has not confirmed. It is not received, and nobody owes it again meanwhile. */
 processingCents: number
 /** Another sum at Stripe than the accepted one. Until a person settles it, the deposit counts as processing. */
 mismatch: string | null
 /** Credits and write-offs on another tool's bills that go beyond any recorded price cut. Absent when there are none. */
 creditedCents?: number
 /** The part of creditedCents that is off the deposit. */
 creditedDepositCents?: number
}
type EvidenceRow = {
 credits: string
 proposal_id: string; revision: number; accepted_at: number; currency: string; total_cents: number; deposit_cents: number
 change: string | null; open_request: number; processing_cents: number | null; mismatch: string | null
} & ({ invoice_id: null } | { invoice_id: string; number: string; exported_at: number })
  & ({ payment_id: null } | { payment_id: string; method: string; method_name: string | null; received_on: string | null; recorded_at: number; cents: number; fee_cents: number | null; version: number; recorded_request: number; bound_deposit: number })
  & ({ refund_cents: null } | { refund_cents: number; status: string; refunded_on: string | null; completed_at: number | null; provider_refund: string | null })

// One scoped snapshot, including agreements with no export or receipts. A receipt
// can have several refund rows. Never count its gross amount more than once.
export function agreementStatement(db: D1Database, visibility: { sql: string; values: unknown[] }, id?: string) {
 return db.prepare(`SELECT a.proposal_id, a.revision, a.accepted_at, a.currency, a.total_cents, a.deposit_cents, ${latestChange('a')} AS change,
   EXISTS(SELECT 1 FROM p_collection_intents o WHERE o.proposal_id=a.proposal_id AND o.revision=a.revision AND ${openRequestSql('o')}) AS open_request,
   (SELECT o.deposit_cents FROM p_collection_intents o WHERE o.proposal_id=a.proposal_id AND o.revision=a.revision AND o.currency=a.currency AND (o.status='processing' OR ${mismatchedSql('o')})) AS processing_cents,
   (SELECT ${mismatchSql('o')} FROM p_collection_intents o WHERE o.proposal_id=a.proposal_id AND o.revision=a.revision) AS mismatch,
   i.id AS invoice_id, i.number, i.exported_at,
   r.id AS payment_id, ${methodSql} AS method, r.method_name, r.received_on, r.recorded_at, r.cents, c.fee_cents,
   r.version, r.request_id IS NOT NULL AS recorded_request,
   r.method='stripe' AND r.provider_charge IS NOT NULL AND r.cents=a.deposit_cents+COALESCE(c.fee_cents,0)
    AND (c.id IS NULL OR (c.status='succeeded' AND c.cents=r.cents AND c.deposit_cents=a.deposit_cents)) AS bound_deposit,
   f.cents AS refund_cents, f.status, f.refunded_on, f.completed_at, f.provider_refund,
   (SELECT json_group_array(json_array(b.row_index,b.total_cents,json_extract(b.invoice_json,'$.reduced_cents'),
      COALESCE(json_extract(a.snapshot,'$.paymentSchedule.rows['||b.row_index||'].amountCents'),CASE b.row_index WHEN 0 THEN a.deposit_cents ELSE a.total_cents-a.deposit_cents END)))
    FROM p_offline_invoices b WHERE b.proposal_id=a.proposal_id AND b.revision=a.revision AND b.currency=a.currency AND b.realm_id='${billingTool}'
     AND json_extract(b.invoice_json,'$.status')='issued' AND json_extract(b.invoice_json,'$.reduced_cents')>0) AS credits
  FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision
  LEFT JOIN p_invoices i ON i.proposal_id=a.proposal_id AND i.currency=a.currency
  LEFT JOIN p_payment_records r ON r.proposal_id=a.proposal_id AND r.revision=a.revision AND r.currency=a.currency
  LEFT JOIN p_collection_intents c ON c.id=r.id AND c.proposal_id=r.proposal_id AND c.revision=r.revision AND c.currency=r.currency
  LEFT JOIN p_refunds f ON f.payment_id=r.id
  WHERE p.status='accepted' AND json_array_length(p.options)>0 AND (${visibility.sql})${id ? ' AND p.id=?' : ''}
  ORDER BY a.accepted_at, a.proposal_id, r.recorded_at, r.id, f.requested_at, f.id`)
  .bind(...visibility.values, ...(id ? [id] : []))
}

/** Each credited bill as [row, billed, credited, signed]. A credit that answers a recorded price cut is not taken off twice. */
function credits(value: string, change: AgreementChange | null) {
 let creditedCents = 0, creditedDepositCents = 0
 for (const [index, billed, reduced, signed] of JSON.parse(value) as [number, number, number, number][]) {
  const extra = creditBeyondChange(billed, reduced, change?.amounts[index] ?? signed)
  creditedCents += extra
  if (index === 0) creditedDepositCents += extra
 }
 return creditedCents ? { creditedCents, ...(creditedDepositCents ? { creditedDepositCents } : {}) } : {}
}

export function agreementEvidence(rows: D1Result, perAgreement = false) {
 const agreements = new Map<string, Agreement>(), payments = new Map<string, Receipt>()
 const confirmedRefunds = new Set<string>()
 for (const row of rows.results as EvidenceRow[]) {
  let agreement = agreements.get(row.proposal_id)
  if (!agreement) {
   // A batch of exact reads must deduplicate within each agreement just as
   // read_settlements({id}) does. The aggregate report deduplicates globally.
   if (perAgreement) confirmedRefunds.clear()
   agreement = {
    id: row.proposal_id, revision: row.revision, acceptedAt: row.accepted_at, currency: row.currency,
    totalCents: row.total_cents, depositCents: row.deposit_cents,
    invoice: row.invoice_id ? { id: row.invoice_id, number: row.number, exportedAt: row.exported_at, amountCents: row.deposit_cents, currency: row.currency } : null,
    receipts: [], change: changeOf(row.change), openPaymentRequest: Boolean(row.open_request), processingCents: row.processing_cents ?? 0, mismatch: row.mismatch,
    ...credits(row.credits, changeOf(row.change)),
   }
   agreements.set(agreement.id, agreement)
  }
  if (!row.payment_id) continue
  let receipt = payments.get(row.payment_id)
  if (!receipt) {
   receipt = {
    version: row.version, recordedRequest: Boolean(row.recorded_request), boundDeposit: Boolean(row.bound_deposit),
    id: row.payment_id, method: row.method, method_name: row.method_name, recordedAt: row.recorded_at, on: row.received_on, cents: row.cents, feeCents: row.fee_cents ?? 0, refundedCents: 0, uncertainRefundCents: 0, refunds: [] }
   payments.set(receipt.id, receipt)
   agreement.receipts.push(receipt)
  }
  if (row.refund_cents !== null) {
   // Prior releases could confirm two reservations with the same provider response.
   // Preserve the second reservation for review without deducting its amount again.
   let status = row.status
   if (status === 'succeeded' && row.provider_refund) {
    if (confirmedRefunds.has(row.provider_refund)) status = 'needs_review'
    else confirmedRefunds.add(row.provider_refund)
   }
   const key = status === 'succeeded' ? 'refundedCents' : 'uncertainRefundCents'
   receipt[key] = add(receipt[key], row.refund_cents)
   receipt.refunds.push({ status, completedAt: row.completed_at, amountCents: row.refund_cents, refundedOn: status === 'succeeded' ? row.refunded_on : null })
  }
 }
 return agreements
}

const within = (date: string | null, from: string, to: string) => !from && !to || Boolean(date && (!from || date >= from) && (!to || date <= to))

// A later reversal belongs to its own day, even if the receipt is undated
// or outside the selected range.
export function sumCash(receipts: CashReceipt[], include: (date: string | null) => boolean) {
 let receivedCents = 0, refundedCents = 0, uncertainRefundCents = 0
 for (const receipt of receipts) {
  if (include(receipt.on)) receivedCents = add(receivedCents, receipt.cents)
  for (const refund of receipt.refunds) {
   if (!include(refund.refundedOn)) continue
   if (refund.status === 'succeeded') refundedCents = add(refundedCents, refund.amountCents)
   else uncertainRefundCents = add(uncertainRefundCents, refund.amountCents)
  }
 }
 return { receivedCents, refundedCents, uncertainRefundCents }
}

export function cashTotals(receipts: CashReceipt[], from = '', to = '') {
 const cash = sumCash(receipts, date => within(date, from, to))
 return { ...cash, netReceivedCents: cash.receivedCents - cash.refundedCents }
}

function reportedRefunds(receipt: Receipt) {
 return receipt.refunds.map(({ status, amountCents, refundedOn }) => ({ status, amountCents, refundedOn }))
}

/** Native reports retain amounts and dates without payment identifiers or references. */
export async function recordedRevenue(db: D1Database, actor: Actor) {
 const result = new Map<string, ReturnType<typeof cashTotals> & { exportedDepositCents: number; receipts: CashReceipt[] }>()
 if (!revenueReaders.includes(actor.role)) return result
 for (const { id, invoice, receipts } of agreementEvidence(await agreementStatement(db, scope(actor, 'view')).all()).values()) {
  if (!invoice && !receipts.length) continue
  result.set(id, {
   ...cashTotals(receipts), exportedDepositCents: invoice?.amountCents ?? 0,
   receipts: receipts.map(r => ({ on: r.on, cents: r.cents, refundedCents: r.refundedCents, uncertainRefundCents: r.uncertainRefundCents, refunds: reportedRefunds(r) })),
  })
 }
 return result
}

/** totalCents and depositCents stay as signed. What is owed counts from the change recorded since, if there is one. */
export function settlement({ receipts, change, openPaymentRequest: _request, processingCents, mismatch, creditedDepositCents = 0, ...agreement }: Agreement) {
 // A card surcharge contributes to cash separately from the agreed price.
 const credited = receipts.reduce((n, r) => add(n, Math.max(0, r.cents - r.feeCents - r.refundedCents)), 0)
 const { totalCents, depositCents } = change ?? agreement, asked = totalCents - (agreement.creditedCents ?? 0)
 return {
  ...agreement, ...(change ? { currentTotalCents: totalCents, change: { kind: change.kind, agreedOn: change.agreedOn } } : {}),
  exportedDepositCents: agreement.invoice?.amountCents ?? 0, ...cashTotals(receipts),
  outstandingCents: Math.max(0, asked - credited),
  // Nobody is chased for a deposit that a credit took off.
  depositShortfallCents: Math.max(0, Math.min(depositCents - creditedDepositCents, asked) - credited), ...(processingCents ? { processingCents } : {}), ...(mismatch ? { depositMismatch: mismatchOf(mismatch)! } : {}),
  overpaidCents: Math.max(0, credited - asked),
  receipts:receipts.map(r => ({
   id: r.id, method: r.method, ...namedMethod(r), currency: agreement.currency, amountCents: r.cents, receivedOn: r.on,
   feeCents: r.feeCents, refundedCents: r.refundedCents, uncertainRefundCents: r.uncertainRefundCents, refunds: reportedRefunds(r),
  })),
 }
}

const settlementAmounts = [
 'totalCents', 'depositCents', 'exportedDepositCents', 'receivedCents', 'refundedCents',
 'uncertainRefundCents', 'netReceivedCents', 'outstandingCents', 'depositShortfallCents', 'overpaidCents',
] as const

type SettlementQuery = { id?: string; receivedFrom?: string; receivedTo?: string }

function settlementPeriod(evidence: Agreement[], currencies: string[], { receivedFrom, receivedTo }: SettlementQuery) {
 if (!receivedFrom && !receivedTo) return {}
 const totals = currencies.map(currency => {
  const receipts = evidence.filter(a => a.currency === currency).flatMap(a => a.receipts)
  // Pending and duplicate returns have no confirmed date. Show the evidence
  // without assigning it to this period or subtracting it from net cash.
  return { currency, ...cashTotals(receipts, receivedFrom, receivedTo), undated: sumCash(receipts, date => !date) }
 })
 return { period: { receivedFrom: receivedFrom ?? null, receivedTo: receivedTo ?? null, totals } }
}

export async function prepareSettlements(db: D1Database, actor: Actor, id?: string) {
 // The key owner must have payment access. Keep the agent's narrower folder scope.
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('settlements.read'), 'Settlement access is required', 403)
 const sponsor = await actorById(db, actor.id)
 need(sponsor && financeRoles.includes(sponsor.role), 'Payment access is required', 403)
 return { statement: agreementStatement(db, scope(actor, 'view'), id), project: agreementEvidence }
}

export async function readSettlements(db: D1Database, actor: Actor, query: SettlementQuery) {
 const { id } = query
 const source = await prepareSettlements(db, actor, id)
 const guard = agentAuthority(actor)
 const [access, cash, terms, allocations] = await db.batch([
  db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values),
  source.statement, ...(id ? applicationStatements(db, actor, id) : []),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const evidence = [...source.project(cash).values()]
 const agreements = evidence.map(settlement)
 need(!id || agreements.length, 'Accepted agreement not found', 404)
 const currencies = [...new Set(agreements.map(a => a.currency))].sort()
 const totals = currencies.map(currency => {
  const rows = agreements.filter(a => a.currency === currency)
  const sums = Object.fromEntries(settlementAmounts.map(key => [key, rows.reduce((n, row) => add(n, row[key]), 0)]))
  return { currency, count: rows.length, ...sums,
   ...(rows.some(row => row.change) ? { currentTotalCents: rows.reduce((n, row) => add(n, row.currentTotalCents ?? row.totalCents), 0) } : {}) }
 })
 const period = settlementPeriod(evidence, currencies, query)
 // Keep origin history out of list reads, report exports and the receipt join.
 if (id) {
  const agreement = agreements[0]
  const { snapshot } = terms.results[0] as { snapshot: string | null }
  const application = await settlementApplication(evidence[0], snapshot, allocations.results as Allocation[])
  return { agreements: [{ ...agreement, application, origin: await proposalOrigin(db, actor, id, agreement.revision) }], totals, ...period }
 }
 return { agreements, totals, ...period }
}

export const revenueKeys=['oneOffCents','firstYearCents','receivedCents','refundedCents','netReceivedCents','uncertainRefundCents','exportedDepositCents'] as const
export const revenueLabels=['Booked one-off value','Booked first-year value','Received payments','Confirmed refunds','Net received','Unconfirmed refunds','Exported deposit CSV value']

/** Booking and cash windows are independent and inclusive. */
export function revenuePeriods(params:URLSearchParams){
 const dates=Object.fromEntries(['bookedFrom','bookedTo','receivedFrom','receivedTo'].map(key=>{
  const value=params.get(key)||'',at=new Date(value+'T00:00:00Z')
  need(!value||(/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(at.getTime())&&at.toISOString().slice(0,10)===value),'Choose a valid report date')
  return [key,value]
 }))
 need(!dates.bookedFrom||!dates.bookedTo||dates.bookedFrom<=dates.bookedTo,'Booking start exceeds booking end')
 need(!dates.receivedFrom||!dates.receivedTo||dates.receivedFrom<=dates.receivedTo,'Receipt start exceeds receipt end')
 return dates
}
export function periodRevenue(p: any, dates: Record<string, string>) {
 const bookedOn = new Date(p.acceptance.acceptedAt).toISOString().slice(0, 10)
 const booked = within(bookedOn, dates.bookedFrom, dates.bookedTo), fees = p.acceptance.selection?.fees
 const cash = cashTotals(p.recordedRevenue?.receipts ?? [], dates.receivedFrom, dates.receivedTo)
 const included = booked || cash.receivedCents > 0 || cash.refundedCents > 0 || cash.uncertainRefundCents > 0
 return { included, bookedOn, valueCents: booked ? p.acceptance.totalCents : 0, recordedRevenue: {
  oneOffCents: booked ? (fees?.oneOffCents ?? p.acceptance.totalCents) : 0,
  firstYearCents: booked ? (fees?.firstYearCents ?? p.acceptance.totalCents) : 0,
  ...cash, exportedDepositCents: booked ? (p.recordedRevenue?.exportedDepositCents ?? 0) : 0,
 }}
}
