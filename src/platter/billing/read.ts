import { addDays, localDate } from '../expiry-time'
import { changedSplit, isCompanyTax, type TaxPart, type TaxSplit } from '../company-tax'
import { mismatchOf } from '../deposit-mismatch'
import { agentAuthority, need, type Actor } from '../model'
import { financeRoles, requiresCompletion, takesAllotment } from '../payment-allocations'
import { upFrontLabel } from '../payment-terms'
import { add, obligationRef, type Allocation } from '../payment-application'
import { methodSql, namedMethod } from '../payment-methods'
import { scope } from '../permissions'
import { agreementEvidence, agreementStatement, prepareSettlements, type Agreement } from '../reports/recorded-revenue'
import { installationZone } from '../reports/report-state'
import { applicationStatements, describes, settlementApplication } from '../reports/settlement-application'
import { collectedDeposit, collectedNote, saleWithPayment } from './collected'
import { moneyByMonth } from './months'
import { moneyReceived } from './received'
import { billFor, billingTool, companyBillTax, creditBeyondChange, signedRate, splitTax, stageIndex, sum, type BillRecord } from './bill'

export const recordScope = 'payments.record'
export const shows = ['open', 'late', 'all', 'to_bill', 'collected', 'by_month', 'received'] as const
const pageSize = 200, billPage = 20
const onlineCollection = 'online collection is on'

type Terms = { id: string; snapshot: string | null; disputed: number }
type Party = { id: string; title: string; optionId: string; clientId: string; name: string; email: string }
type Completion = { proposal_id: string; revision: number; row_index: number; completed_on: string }
type Payment = { proposal_id: string; receiptId: string; paymentId: string | null; method: string; method_name: string | null; reference: string; provider_charge: string | null; provider_intent: string | null }
type Return = { payment_id: string; id: string; cents: number; status: string; refunded_on: string | null; reason: string }
type Bill = { proposal_id: string; revision: number; row_index: number; realm_id: string; document_number: string; total_cents: number; invoice_json: string }
type Collected = { proposal_id: string; how: string }
type Change = { id: string; changes: string; title: string; status: string }

const decimal = (cents: number) => (cents / 100).toFixed(2)
const total = (values: number[]) => values.reduce(add, 0)
const rateLine = ({ treatment, bps, netCents, taxCents }: TaxPart) => ({ treatment, percent: decimal(bps), netCents, taxCents })
/** What the invoice must say about VAT or GST, exactly as the buyer signed it. */
const companyTaxFacts = (tax: any, now?: { cents: number; taxCents?: number }[]) => ({
 name: tax.name, country: tax.country, registrationNumber: tax.registration, charged: tax.charge === 'lines', ...(tax.reason ? { reason: tax.reason } : {}), pricesIncludeTax: tax.pricesIncludeTax,
 netCents: tax.subtotalCents, includedCents: tax.taxCents, totalCents: tax.totalCents, rates: tax.components.map(rateLine),
 ...(now?.every(row => row.taxCents !== undefined) ? { afterChange: { netCents: total(now.map(row => row.cents - row.taxCents!)), includedCents: total(now.map(row => row.taxCents!)), totalCents: total(now.map(row => row.cents)) } } : {}),
 lines: tax.lines.map((line: any) => ({ name: line.label, ...rateLine(line) })),
 note: (tax.charge === 'none' ? `No ${tax.name} is charged, for the reason given. The invoice must print that reason: each ready bill carries it in tax_note.` : `Every obligation amount already includes ${tax.name}. Bill its netCents and taxCents and do not add tax again.`) +
  (now ? ' The price changed after signing: the figures here are as signed' + (now.every(row => row.taxCents !== undefined) ? ', afterChange and each obligation hold what is owed now.' : ', and amounts without netCents have no agreed split, so ask a person how much of them is ' + tax.name + '.') : ''),
})
/** Stripe's own ids for its payment. The books find it inside Stripe's payout by these. A deposit linked by hand has only its charge. */
const stripeIds = (p: Payment) => p.method !== 'stripe' ? {} : { ...(p.provider_intent ? { stripePaymentId: p.provider_intent } : {}), ...(p.provider_charge ? { stripeChargeId: p.provider_charge } : {}) }
const earlier = (a: string | null, b: string | null) => a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1

// The highest credit this agreement ever held, less what it holds now. A change
// agreed after a return already answers whether that money is owed again.
function returnedCredit({ receipts, change }: Agreement) {
 const events = receipts.flatMap(r => {
  const returns = r.refunds.filter(f => f.status === 'succeeded').map(f => ({ on: f.refundedOn, at: f.completedAt ?? r.recordedAt, cents: -f.amountCents }))
  const settled = returns.filter(f => change && f.at <= change.recordedAt)
  return [{ on: r.on, at: r.recordedAt, cents: Math.max(0, r.cents - r.feeCents + total(settled.map(f => f.cents))) }, ...returns.filter(f => !settled.includes(f))]
 }).sort((a, b) => (a.on && b.on ? earlier(a.on, b.on) : 0) || a.at - b.at)
 let held = 0, peak = 0
 for (const { cents } of events) {
  held = Math.max(0, add(held, cents))
  peak = Math.max(peak, held)
 }
 return peak - held
}

/**
 * What the buyer agreed to pay, when, and what is recorded against it. Amounts
 * come from the frozen acceptance and the latest change recorded beside it. Dates
 * count from acceptance, the agreed date or the recorded completion, in the
 * installation's time zone.
 */
async function obligations(agreement: Agreement, terms: Terms, completions: Completion[], allocations: Allocation[], bills: Bill[], zone: string, today: string, withPaymentId: boolean) {
 const { id, revision, currency, totalCents, acceptedAt, change } = agreement
 const frozen = terms.snapshot ? JSON.parse(terms.snapshot) : null
 const billOf = (ref: string) => bills.find(b => b.proposal_id === id && b.revision === revision && b.row_index === stageIndex(ref))
 const recordOf = (ref: string): BillRecord | null => { const bill = billOf(ref); return bill?.realm_id === billingTool ? JSON.parse(bill.invoice_json) : null }
 // An issued bill in the billing tool states its own balance, payments and
 // credits. Its money is spoken for, so it never covers another amount here.
 const issuedOf = (ref: string) => { const record = recordOf(ref); return record?.status === 'issued' ? record : null }
 // Days to pay stand in the offer the buyer signed. An offer without them asks for each amount on its day.
 const payDays: number | null = frozen?.payment_days ?? null
 const application = await settlementApplication(agreement, terms.snapshot, allocations)
 const acceptedOn = localDate(acceptedAt, zone)
 // The company's own VAT or GST was split over every payment when the buyer signed. A price changed since keeps that split less the tax in the difference.
 const signedTax = frozen?.selection?.tax, own = isCompanyTax(signedTax) ? signedTax as any : undefined
 const taxOf = (signed: number, now: number, signedSplit?: TaxSplit) => { const split = own && signedSplit && changedSplit(signedSplit, signed, now); return split ? { netCents: split.netCents, taxCents: split.taxCents, taxRates: split.rates.map(rateLine) } : {} }
 const rows = application.obligations.filter(o => (o.signedAmountCents ?? o.amountCents) > 0).map(o => {
  const agreed = o.rowIndex === null ? { kind: 'deposit', label: 'Deposit', event: 'Acceptance', netDays: payDays ?? 0 }
   : frozen.paymentSchedule.rows[o.rowIndex]
  const event = requiresCompletion(agreed)
  const completedOn = event ? completions.find(c => c.proposal_id === id && c.revision === revision && c.row_index === o.rowIndex)?.completed_on ?? null : null
  const issueOn: string | null = agreed.date ?? (event ? completedOn : acceptedOn)
  return { obligationRef: o.obligationRef, kind: o.kind, label: agreed.kind === 'deposit' ? upFrontLabel(o.signedAmountCents ?? o.amountCents, totalCents) : agreed.label as string, amountCents: o.amountCents,
   ...(o.signedAmountCents === undefined ? {} : { signedAmountCents: o.signedAmountCents }),
   ...(event ? { event: agreed.event as string, completedOn } : {}),
   ...taxOf(o.signedAmountCents ?? o.amountCents, o.amountCents, o.rowIndex === null ? own?.deposit : agreed.tax),
   issueOn, netDays: agreed.netDays as number | null, dueOn: issueOn && addDays(issueOn, agreed.netDays), appliedCents: o.netCents, reversed: Boolean(o.reversedCents) }
 })
 // A deposit with no schedule leaves a balance the buyer agreed to with no date.
 const undated = application.limits.includes('no_frozen_schedule') ? totalCents - agreement.depositCents : 0
 if (undated > 0) rows.push({ obligationRef: obligationRef(id, revision, currency, null).replace(/deposit$/, 'balance'),
  kind: 'balance', label: agreement.depositCents ? 'Balance' : 'Full price', amountCents: change ? change.amounts[1] : undated, ...(change ? { signedAmountCents: undated } : {}), ...taxOf(undated, change ? change.amounts[1] : undated, own?.balance), issueOn: null, netDays: null, dueOn: null, appliedCents: 0, reversed: false })

 // Cash with no recorded destination still pays the agreement. Count it against
 // the earliest amounts so a paid job never reads as late. It is not an application.
 const billed = new Map(rows.flatMap(r => { const record = issuedOf(r.obligationRef); return record ? [[r.obligationRef, record] as const] : [] }))
 const spokenFor = new Set([...billed.values()].flatMap(record => record.payments.map(p => p.receiptId)))
 const receipts = agreement.receipts.filter(r => !spokenFor.has(r.id)), unbilled = rows.filter(r => !billed.has(r.obligationRef))
 const known = unbilled.every(r => r.appliedCents !== null)
 const credited = total(receipts.map(r => Math.max(0, r.cents - r.feeCents - r.refundedCents)))
 // What one bill's own payments still hold, returns recorded here included.
 const heldBy = new Map([...billed].map(([ref, record]) => [ref, total(agreement.receipts.filter(r => record.payments.some(p => p.receiptId === r.id)).map(r => Math.max(0, r.cents - r.refundedCents)))] as const))
 let spare = Math.max(0, credited - (known ? total(unbilled.map(r => Math.min(r.appliedCents!, r.amountCents))) : 0))
 // Money paid on a bill beyond what is agreed now counts for the rest of the agreement.
 spare = add(spare, total(rows.map(r => billed.has(r.obligationRef) ? Math.max(0, heldBy.get(r.obligationRef)! - r.amountCents) : 0)))
 const covered = new Map<string, number>(), unallotted = new Map<string, number>()
 for (const row of [...rows].sort((a, b) => Number(billed.has(a.obligationRef)) - Number(billed.has(b.obligationRef)) || earlier(a.dueOn, b.dueOn))) {
  const record = billed.get(row.obligationRef)
  if (record) {
   // Agreed but not on the bill is still to come, whatever the bill's balance is. A price cut the billing tool has not
   // credited yet is already off what is owed.
   const open = Math.max(0, Math.min(row.amountCents - heldBy.get(row.obligationRef)!, record.balance_cents + Math.max(0, row.amountCents - record.total_cents))), extra = Math.min(spare, open)
   spare -= extra
   covered.set(row.obligationRef, row.amountCents - open + extra)
   continue
  }
  const applied = known ? Math.min(row.appliedCents!, row.amountCents) : 0
  const extra = Math.min(spare, row.amountCents - applied)
  spare -= extra
  covered.set(row.obligationRef, applied + extra)
  if (known) unallotted.set(row.obligationRef, extra)
 }
 // Money that went back is a decision, not a late payment. Mark what was once
 // covered and has not been paid again, on the amount it was applied to if known.
 let returned = returnedCredit({ ...agreement, receipts })
 // Money never put on an amount cannot reopen one that was not asked for yet when it went back, such as the next
 // monthly fee after a payment made twice. That amount still falls due on its own day.
 const wentBackOn = receipts.flatMap(r => r.refunds.filter(f => f.status === 'succeeded').map(f => f.refundedOn ?? localDate(f.completedAt ?? r.recordedAt, zone))).sort().at(-1)
 const notAskedYet = (row: { kind: string; issueOn: string | null }) => row.issueOn === null ? row.kind !== 'balance' : row.issueOn > wentBackOn!
 const reopened = new Map<string, number>()
 for (const row of [...rows].sort((a, b) => Number(b.reversed) - Number(a.reversed) || earlier(a.dueOn, b.dueOn))) {
  const open = row.amountCents - covered.get(row.obligationRef)!, record = billed.get(row.obligationRef)
  // Money that went back with a credit or a recorded price cut is no longer asked for. Without one a person decides.
  const cents = record ? Math.min(open, Math.max(0, sum(record.refunds) - sum(record.credits) - Math.max(0, record.total_cents - row.amountCents))) : !returned || !row.reversed && notAskedYet(row) ? 0 : Math.min(returned, open)
  if (!record) returned -= cents
  reopened.set(row.obligationRef, cents)
 }
 // A payment the bank still works on is not money received, and what it will cover is not late.
 let sent = agreement.processingCents
 const onItsWay = new Map<string, number>()
 for (const row of [...rows].sort((a, b) => earlier(a.dueOn, b.dueOn))) {
  const cents = Math.min(sent, row.amountCents - covered.get(row.obligationRef)! - reopened.get(row.obligationRef)!)
  sent -= cents
  onItsWay.set(row.obligationRef, cents)
 }
 const allots = known && unbilled.some(r => r.appliedCents! > 0)
 const result = rows.map(({ reversed, ...row }) => {
  const remainingCents = row.amountCents - covered.get(row.obligationRef)!, returnedCents = reopened.get(row.obligationRef)!, processingCents = onItsWay.get(row.obligationRef)!
  const free = unallotted.get(row.obligationRef) ?? 0
  const bill = billOf(row.obligationRef), record = recordOf(row.obligationRef), issued = billed.get(row.obligationRef)
  const dueOn = issued?.invoice?.due_date ?? row.dueOn, issueOn = issued?.invoice?.issue_date ?? row.issueOn
  // The event of a cancelled job never comes, so nothing dates what is kept for it.
  const status = !row.amountCents ? 'not_owed' : !remainingCents ? issued && issued.reduced_cents && !sum(issued.payments) ? 'credited' : free && allots ? 'covered' : 'paid' : returnedCents === remainingCents ? 'returned'
   : processingCents && processingCents === remainingCents - returnedCents ? 'processing'
   : !issueOn ? 'event' in row && change?.kind !== 'cancelled' ? 'waiting_for_event' : 'no_agreed_date'
   : today < issueOn ? 'upcoming' : today <= dueOn! ? 'due' : 'late'
  // A bill already handed over is never made again. It fits while what it asks, less its credits, is what is agreed now.
  const misfit = (billCents: number, credited: number) => billCents < row.amountCents || billCents - credited > row.amountCents
  const differs = (billCents: number) => `The bill is ${decimal(billCents)} and ${change ? `${decimal(row.amountCents)} is agreed now, after the change agreed on ${change.agreedOn}. Do not bill it again: finance changes or credits this bill in the billing tool.` : `the buyer signed ${decimal(row.amountCents)}. Tell finance.`}`
  return { ...row, issueOn, dueOn, amount: decimal(row.amountCents), remainingCents, returnedCents, ...(processingCents ? { processingCents } : {}), status,
   ...(free ? { unallottedCents: free, note: frozen && !takesAllotment(frozen) ? `${decimal(free)} of the money received is counted here. It pays the agreement as a whole: with several signers or sales tax no payment is allotted to one amount, so nobody has to do that.` : `${decimal(row.appliedCents!)} of this is allotted. ${decimal(free)} is money received that nobody has allotted to an amount yet, counted here so that nothing reads as late. The owner's page shows it as unallocated, with ${decimal(row.amountCents - row.appliedCents!)} open on this amount. Say both; a person allots it on that page.` } : {}),
   ...(record ? { billed: { status: record.status, number: record.invoice?.number ?? null, totalCents: record.total_cents, taxCents: record.tax_cents,
     paidCents: sum(record.payments), returnedCents: sum(record.refunds), creditedCents: record.reduced_cents, balanceCents: record.balance_cents,
     ...(record.status !== 'rejected' && misfit(record.total_cents, record.reduced_cents) ? { differs: differs(record.total_cents) } : {}) } }
    : bill ? { billed: { status: 'issued', by: 'platter', number: bill.document_number, ...(change && bill.total_cents > row.amountCents ? { differs: differs(bill.total_cents) } : {}) } } : {}) }
 })
 const of = (status: string) => total(result.filter(r => r.status === status).map(r => r.remainingCents - r.returnedCents - (r.processingCents ?? 0)))
 const waitingCents = of('waiting_for_event')
 const next = result.filter(r => r.status === 'upcoming').sort((a, b) => earlier(a.issueOn, b.issueOn))[0]
 const oldRequest = agreement.openPaymentRequest && change && change.depositCents !== agreement.depositCents
 const limits = [...application.limits, ...(oldRequest ? ['old_payment_request_open'] : [])]
 const creditedCents = total(result.map(r => { const record = billed.get(r.obligationRef); return record ? creditBeyondChange(record.total_cents, record.reduced_cents, r.amountCents) : 0 }))
 const billsNotFitting = result.filter(r => 'billed' in r && 'differs' in r.billed!).length
 return { frozen, acceptedOn, rows: result, limits,
  summary: { id, revision, currency, acceptedOn, totalCents,
   ...(change ? { currentTotalCents: change.totalCents, change: { kind: change.kind, agreedOn: change.agreedOn, agreedBy: change.agreedBy, reason: change.reason } } : {}),
   ...(oldRequest ? { oldPaymentRequestOpen: true } : {}), receivedCents: total(agreement.receipts.map(r => r.cents)), returnedCents: total(agreement.receipts.map(r => r.refundedCents)),
   creditedCents, ...(billsNotFitting ? { billsNotFitting } : {}),
   remainingCents: total(result.map(r => r.remainingCents)), dueCents: of('due'), lateCents: of('late'), ...(agreement.processingCents ? { processingCents: agreement.processingCents } : {}),
   ...(agreement.mismatch ? { depositMismatch: mismatchOf(agreement.mismatch, withPaymentId)! } : {}),
   lateSince: result.filter(r => r.status === 'late').map(r => r.dueOn!).sort()[0] ?? null, returnedOpenCents: total(result.map(r => r.returnedCents)), nextIssueOn: next?.issueOn ?? null,
   overpaidCents: spare, disputed: Boolean(terms.disputed),
   // Nothing else is still to come: the rest falls due only once the owner says the work is finished.
   ...(waitingCents && waitingCents === total(result.map(r => r.remainingCents)) ? { waitingForWorkCents: waitingCents } : {}),
   review: Boolean(terms.disputed) || !limits.every(describes) } }
}

export async function readBilling(db: D1Database, actor: Actor, { id, show = 'open', after, from, to }: { id?: string; show?: string; after?: string; from?: string; to?: string }) {
 // A signed-in person who handles money reads the same figures on the proposal page.
 const person = actor.role !== 'agent' && financeRoles.includes(actor.role)
 need(person || actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 need(!id || (show === 'open' && !after), 'Read one agreement with only id')
 need(show === 'received' ? from : !from && !to, 'from and to go with show received, which needs from: the first day, YYYY-MM-DD')
 need(show !== 'collected' || actor.scopes?.includes(recordScope), 'Reading collected payments needs the right to record payments', 403)
 const visible = scope(actor, 'view'), source = person ? { statement: agreementStatement(db, visible, id), project: agreementEvidence } : await prepareSettlements(db, actor, id)
 const guard = person ? { sql: '1=1', values: [] } : agentAuthority(actor)
 const recorder = Boolean((id || show === 'collected') && actor.scopes?.includes(recordScope))
 const where = `p.status='accepted' AND (${visible.sql})${id ? ' AND p.id=?' : ''}`, values = [...visible.values, ...(id ? [id] : [])]
 const [access, money, terms, records, parties, completions, bills, collected, changes, payments, returns] = await db.batch([
  db.prepare(`SELECT MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AS now WHERE ${guard.sql}`).bind(Date.now(), ...guard.values),
  source.statement, ...applicationStatements(db, actor, id),
  db.prepare(`SELECT p.id,p.title,a.option_id AS optionId,c.id AS clientId,c.name,c.email FROM p_proposals p JOIN p_clients c ON c.id=p.client_id JOIN p_acceptances a ON a.proposal_id=p.id WHERE ${where}`).bind(...values),
  db.prepare(`SELECT e.proposal_id,e.revision,e.row_index,e.completed_on FROM p_payment_milestone_events e JOIN p_proposals p ON p.id=e.proposal_id WHERE ${where}`).bind(...values),
  db.prepare(`SELECT i.proposal_id,i.revision,i.row_index,i.realm_id,i.document_number,i.total_cents,i.invoice_json FROM p_offline_invoices i JOIN p_proposals p ON p.id=i.proposal_id WHERE ${where}`).bind(...values),
  db.prepare(`SELECT x.proposal_id,x.how FROM (SELECT proposal_id,'${onlineCollection}' AS how FROM p_collection_policy UNION ALL SELECT proposal_id,'its Xero invoice was requested here' FROM p_xero_jobs
   UNION ALL SELECT proposal_id,'its deposit invoice was exported here' FROM p_invoices) x JOIN p_proposals p ON p.id=x.proposal_id WHERE ${where}`).bind(...values),
  db.prepare(`SELECT p.id,o.agreement_id AS changes,p.title,p.status FROM p_change_orders o JOIN p_proposals p ON p.id=o.proposal_id WHERE (${visible.sql})${id ? ' AND (p.id=? OR o.agreement_id=?)' : ''} ORDER BY p.id`).bind(...visible.values, ...(id ? [id, id] : [])),
  ...(recorder ? [
   db.prepare(`SELECT r.proposal_id,r.id AS receiptId,r.request_id AS paymentId,${methodSql} AS method,r.method_name,r.reference,r.provider_charge,c.provider_intent FROM p_payment_records r JOIN p_proposals p ON p.id=r.proposal_id
    LEFT JOIN p_collection_intents c ON c.id=r.id AND c.proposal_id=r.proposal_id WHERE ${where}`).bind(...values),
   db.prepare(`SELECT f.payment_id,f.id,f.cents,f.status,f.refunded_on,f.reason FROM p_refunds f JOIN p_payment_records r ON r.id=f.payment_id JOIN p_proposals p ON p.id=r.proposal_id WHERE ${where} ORDER BY f.requested_at,f.id`).bind(...values),
  ] : []),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const zone = await installationZone(db), today = localDate((access.results[0] as { now: number }).now, zone)
 const agreements = [...source.project(money, true).values()]
 const party = new Map((parties.results as Party[]).map(p => [p.id, p])), byId = new Map((terms.results as Terms[]).map(t => [t.id, t]))
 const view = (a: Agreement) => obligations(a, byId.get(a.id)!, completions.results as Completion[],
  (records.results as Allocation[]).filter(x => x.proposal_id === a.id), bills.results as Bill[], zone, today, recorder)
 type Row = Awaited<ReturnType<typeof view>>['rows'][number]
 // Once a change moves the deposit, Platter can no longer collect it online, so it is billed like any other amount.
 const depositHere = (a: Agreement, rows: Row[]) => {
  const moved = rows.some(r => r.kind === 'deposit' && ('signedAmountCents' in r ? r.signedAmountCents : r.amountCents) !== r.amountCents)
  return (collected.results as Collected[]).find(c => c.proposal_id === a.id && !(moved && c.how === onlineCollection))
 }
 const dueNow = (a: Agreement, rows: Row[]): SignedMoney['due'] => rows.filter(row => row.status === 'due').map(row => ({
  cents: row.remainingCents - row.returnedCents - (row.processingCents ?? 0), on: row.dueOn!,
  asked: 'billed' in row && (row.billed as { status: string }).status !== 'rejected' || row.kind === 'deposit' && Boolean(depositHere(a, rows)) }))
 /** The bill for each agreed amount that is ready, or why there is none to send. */
 const toBill = (a: Agreement, { frozen, rows, summary }: Awaited<ReturnType<typeof view>>) => {
  const { title, clientId, name, email } = party.get(a.id)!, tax = frozen?.selection?.tax ?? null
  const signed = { id: a.id, revision: a.revision, currency: a.currency, title: frozen?.title ?? title, signedOn: summary.acceptedOn,
   changes: (changes.results as Change[]).find(c => c.id === a.id)?.changes, customer: { id: clientId, name: frozen?.clientName ?? name, email: frozen?.clientEmail ?? email } }
  const own = isCompanyTax(tax) ? tax : null, parts = tax && !own ? splitTax(rows.map(r => r.amountCents), tax, Boolean(a.change)) : null
  /** The tax on one agreed amount as the billing tool takes it, or why no true split of it exists. */
  const taxed = (row: Row, index: number): Parameters<typeof billFor>[2] | { why: string } => {
   if (own) {
    const split = companyBillTax(own, row.amountCents, (row as { taxRates?: Parameters<typeof companyBillTax>[2] }).taxRates)
    return 'why' in split ? split : split.part
   }
   if (!tax) return null
   return parts ? { ...parts[index], rate: signedRate(tax) } : { why: a.change ? 'The price changed after signing and only part of it was taxed. Ask finance which part the change came off before billing.' : 'The agreed amounts do not add up to the signed total with tax. Ask finance.' }
  }
  const here = depositHere(a, rows)
  return rows.map((row, index) => {
   const billed = 'billed' in row ? row.billed as { status: string; by?: string; number: string | null; differs?: string } : null
   if (billed && billed.status !== 'rejected') return billed.differs ? { bill: null, whyNoBill: billed.differs } : {}
   // An invoice Platter exported or sent to Xero is already on its way to the books.
   if (row.kind === 'deposit' && collectedDeposit(a) && !(collected.results as Collected[]).some(c => c.proposal_id === a.id && c.how !== onlineCollection)) {
    if (a.change || summary.review) return { sale: null, whyNoSale: 'The client paid this deposit through Platter. ' + (a.change ? 'The price changed after signing' : 'The agreement is under review') + ', so ask finance how the books show it.' }
    const split = taxed(row, index)
    return split && 'why' in split ? { sale: null, whyNoSale: split.why } : { sale: billFor(signed, row, split, row.issueOn!) }
   }
   if (!['due', 'late', 'no_agreed_date'].includes(row.status)) return {}
   const why = summary.review ? 'Finance reviews this agreement first: see limits and disputed.'
    : here && row.kind === 'deposit' ? `Platter collects this deposit itself: ${here.how}. Do not bill it in another tool.`
    : row.processingCents ? 'A payment the bank has not confirmed yet counts toward this amount. Do not bill it until that clears or fails.'
    : row.remainingCents !== row.amountCents ? 'Money recorded here already counts toward this amount, although no bill is known. Ask finance before billing it.' : null
   const split = why ? null : taxed(row, index)
   return why ? { bill: null, whyNoBill: why } : split && 'why' in split ? { bill: null, whyNoBill: split.why } : { bill: billFor(signed, row, split, today, frozen?.payment_days) }
  })
 }

 /** Every payment recorded on an agreement, with Stripe's own ids and what went back of it. */
 const paidOn = (a: Agreement) => (payments.results as Payment[]).filter(p => p.proposal_id === a.id).map(p => {
  const receipt = a.receipts.find(r => r.id === p.receiptId)
  return { paymentId: p.paymentId, receiptId: p.receiptId, method: p.method, ...namedMethod(p), reference: p.reference, ...stripeIds(p), amountCents: receipt?.cents ?? null, receivedOn: receipt?.on ?? null,
    returns: (returns.results as Return[]).filter(f => f.payment_id === p.receiptId).map(f => ({ returnId: f.id, amountCents: f.cents, returnedOn: f.refunded_on, status: f.status, reason: f.reason })) }
 })

 if (id) {
  need(agreements.length, 'No signed, priced agreement with this id is visible to you', 404)
  const [agreement] = agreements, { title, optionId, clientId, name, email } = party.get(id)!
  const viewed = await view(agreement), { frozen, rows, limits, summary } = viewed, ready = toBill(agreement, viewed)
  const chosen = frozen?.selection, option = frozen?.options?.find((o: any) => o.id === optionId)
  const tax = chosen?.tax
  return {
   today, timeZone: zone, title, ...summary,
   customer: { id: clientId, name: frozen?.clientName ?? name, email: frozen?.clientEmail ?? email,
    ...(frozen?.clientEmail && frozen.clientEmail !== email || frozen?.clientName && frozen.clientName !== name ? { now: { name, email } } : {}) },
   bought: { option: option?.label ?? null,
    lines: (option?.tables ?? []).flatMap((t: any) => t.lines).map((l: any) => ({ name: l.name, quantity: l.quantity, unit: l.unit, amountCents: l.lineTotalCents, ...(l.recurrence ? { recurrence: l.recurrence } : {}) })),
    chosenItems: (chosen?.items ?? []).map((i: any) => ({ name: i.label, quantity: i.quantity, unitCents: i.unitCents, amountCents: i.totalCents })),
    ...(chosen?.discountCents ? { discount: { beforeCents: chosen.grossCents, offCents: chosen.discountCents, ...(chosen.concealDiscount ? { hiddenFromBuyer: true } : {}) } } : {}) },
   tax: isCompanyTax(tax) ? companyTaxFacts(tax, agreement.change ? rows.map(row => ({ cents: row.amountCents, taxCents: (row as { taxCents?: number }).taxCents })) : undefined) : tax ? { includedCents: tax.taxCents, pricesIncludeTax: false, components: tax.components.map((c: any) => ({ jurisdiction: c.jurisdiction, percent: decimal(c.bps), taxCents: c.taxCents })),
    note: 'Every amount below already includes this tax. Do not add tax again. Each bill states its own share of it.' }
    : { includedCents: 0, note: 'No tax is included or stated in what the buyer signed, so each bill line says taxable false and the bill asks exactly the agreed amount. If the company\'s tax must go on top, ask the company first: set taxable true on the lines and send tax_on_top true.' },
   changes: (changes.results as Change[]).map(c => c.id === id ? { changes: c.changes } : { changedBy: c.id, title: c.title, status: c.status }),
   obligations: rows.map((row, index) => ({ ...row, ...ready[index] })), limits,
   ...(recorder ? { payments: paidOn(agreement) } : {}),
  }
 }

 if (show === 'by_month') {
  need(!after, 'by_month answers for every agreement at once: leave after out')
  const signed = await Promise.all(agreements.map(async agreement => {
   const { frozen, summary, rows } = await view(agreement), { title, clientId, name } = party.get(agreement.id)!
   return { title, customer: { id: clientId, name }, summary, rows, fees: frozen?.selection?.fees?.recurring ?? [] }
  }))
  return { today, timeZone: zone, ...moneyByMonth(signed, today) }
 }

 if (show === 'received') {
  const last = to ?? today
  need([from!, last].every(day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))), 'Write from and to as days, YYYY-MM-DD')
  need(from! <= last, 'from is after to')
  need(!after, 'received answers for every agreement at once: leave after out')
  return { today, timeZone: zone, ...moneyReceived(agreements.map(agreement => { const { title, clientId, name } = party.get(agreement.id)!; return { agreement, title, customer: { id: clientId, name } } }), from!, last) }
 }

 const start = after ? agreements.findIndex(a => a.id === after) + 1 : 0
 need(!after || start, 'The agreement in after is no longer visible. Start again without it.', 409)
 const rows = [], billing = show === 'to_bill', books = show === 'collected'
 let last = null, ready = 0, collectedCount = 0
 // Where the last platter.billing.sync ended, so any session can carry on from it.
 const syncedUpTo = Math.max(0, ...(bills.results as Bill[]).filter(b => b.realm_id === billingTool).map(b => (JSON.parse(b.invoice_json) as BillRecord).as_of))
 const collectedHere = () => collectedCount ? { collectedOnline: { count: collectedCount, note: collectedNote } } : {}
 for (const agreement of agreements.slice(start)) {
  if (rows.length === pageSize || ready >= billPage) return { today, timeZone: zone, agreements: rows, nextAfter: last, syncedUpTo, ...collectedHere() }
  const viewed = await view(agreement), { summary } = viewed
  if (books) {
   const found = toBill(agreement, viewed), receipt = collectedDeposit(agreement), paid = paidOn(agreement).find(p => p.receiptId === receipt?.id)
   const sales = found.flatMap(x => x.sale ? [saleWithPayment(x.sale, receipt!, paid!)] : []), asking = viewed.rows.flatMap((row, i) => found[i].whyNoSale ? [{ obligationRef: row.obligationRef, why: found[i].whyNoSale }] : [])
   last = agreement.id
   ready += sales.length
   if (sales.length || asking.length) rows.push({ id: agreement.id, title: party.get(agreement.id)!.title, sales, ...(asking.length ? { notReady: asking } : {}) })
   continue
  }
  if (billing) {
   const found = toBill(agreement, viewed), sending = found.flatMap(x => x.bill ? [x.bill] : []), asking = viewed.rows.flatMap((row, i) => found[i].whyNoBill ? [{ obligationRef: row.obligationRef, why: found[i].whyNoBill }] : [])
   if (ready && ready + sending.length > billPage) return { today, timeZone: zone, agreements: rows, nextAfter: last, syncedUpTo, ...collectedHere() }
   last = agreement.id
   collectedCount += found.filter(x => x.sale || x.whyNoSale).length
   ready += sending.length
   if (sending.length || asking.length) rows.push({ id: agreement.id, title: party.get(agreement.id)!.title, bills: sending, ...(asking.length ? { notBilled: asking } : {}) })
   continue
  }
  last = agreement.id
  if (show === 'attention' ? !summary.dueCents && !summary.lateCents && !summary.returnedOpenCents && !summary.overpaidCents && !summary.oldPaymentRequestOpen && !summary.waitingForWorkCents : show === 'late' ? !summary.lateCents
   : show === 'open' && !summary.remainingCents && !summary.overpaidCents && !summary.processingCents && !summary.billsNotFitting && !summary.review) continue
  const { title, clientId, name } = party.get(agreement.id)!
  rows.push({ title, customer: { id: clientId, name }, ...summary, ...(show === 'attention' ? { due: dueNow(agreement, viewed.rows) } : {}) })
 }
 return { today, timeZone: zone, agreements: rows, nextAfter: null, syncedUpTo, ...collectedHere() }
}

/** What one signed agreement still owes, for the person who opens its page. */
export async function agreedMoney(db: D1Database, actor: Actor, id: string) {
 const read = await readBilling(db, actor, { id }) as { currency: string; overpaidCents: number; receivedCents: number; review: boolean
  obligations: { label: string; amountCents: number; remainingCents: number; status: string; dueOn: string | null }[] }
 return { currency: read.currency, receivedCents: read.receivedCents, overpaidCents: read.overpaidCents, review: read.review,
  rows: read.obligations.map(({ label, amountCents, remainingCents, status, dueOn }) => ({ label, amountCents, remainingCents, status, dueOn })) }
}

/** `asked` means a bill was made, or Platter collects the amount itself. Otherwise nothing here shows the buyer was asked. */
export type SignedMoney = { currency: string; dueCents: number; due: { cents: number; on: string; asked: boolean }[]; lateCents: number; lateSince: string | null; returnedOpenCents: number; overpaidCents: number; oldPaymentRequestOpen?: true; waitingForWorkCents?: number; review: boolean }

/** Due, late, returned and overpaid amounts for the day's overview, by agreement, exactly as the billing read reports them. */
export async function signedMoney(db: D1Database, actor: Actor) {
 const found = new Map<string, SignedMoney>()
 let after: string | undefined
 do {
  const page = await readBilling(db, actor, { show: 'attention', after }) as { agreements: (SignedMoney & { id: string })[]; nextAfter: string | null }
  for (const row of page.agreements) found.set(row.id, row)
  after = page.nextAfter ?? undefined
 } while (after)
 return found
}
