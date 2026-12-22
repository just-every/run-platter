import { addDays, localDate } from '../expiry-time'
import { isCompanyTax, type TaxPart, type TaxSplit } from '../company-tax'
import { agentAuthority, need, type Actor } from '../model'
import { requiresCompletion } from '../payment-allocations'
import { add, obligationRef, type Allocation } from '../payment-application'
import { scope } from '../permissions'
import { prepareSettlements, type Agreement } from '../reports/recorded-revenue'
import { installationZone } from '../reports/report-state'
import { applicationStatements, settlementApplication } from '../reports/settlement-application'

export const recordScope = 'payments.record'
export const shows = ['open', 'late', 'all'] as const
const pageSize = 200

type Terms = { id: string; snapshot: string | null; disputed: number }
type Party = { id: string; title: string; optionId: string; clientId: string; name: string; email: string }
type Completion = { proposal_id: string; revision: number; row_index: number; completed_on: string }
type Payment = { proposal_id: string; receiptId: string; paymentId: string | null; method: string; reference: string }
type Return = { payment_id: string; id: string; cents: number; status: string; refunded_on: string | null; reason: string }

const decimal = (cents: number) => (cents / 100).toFixed(2)
const rateLine = ({ treatment, bps, netCents, taxCents }: TaxPart) => ({ treatment, percent: decimal(bps), netCents, taxCents })
/** What the invoice must say about VAT or GST, exactly as the buyer signed it. */
const companyTaxFacts = (tax: any, changed: boolean) => ({
 name: tax.name, country: tax.country, registrationNumber: tax.registration, charged: tax.charge === 'lines', ...(tax.reason ? { reason: tax.reason } : {}),
 netCents: tax.subtotalCents, includedCents: tax.taxCents, totalCents: tax.totalCents, rates: tax.components.map(rateLine),
 lines: tax.lines.map((line: any) => ({ name: line.label, ...rateLine(line) })),
 note: (tax.charge === 'none' ? `No ${tax.name} is charged, for the reason given. Print that reason on the invoice.` : `Every obligation amount already includes ${tax.name}. Bill its netCents and taxCents and do not add tax again.`) +
  (changed ? ' The price changed after signing: amounts without netCents have no agreed split, so ask a person how much of them is ' + tax.name + '.' : ''),
})
const total = (values: number[]) => values.reduce(add, 0)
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
async function obligations(agreement: Agreement, terms: Terms, completions: Completion[], allocations: Allocation[], zone: string, today: string) {
 const { id, revision, currency, totalCents, acceptedAt, receipts, change } = agreement
 const frozen = terms.snapshot ? JSON.parse(terms.snapshot) : null
 const application = await settlementApplication(agreement, terms.snapshot, allocations)
 const acceptedOn = localDate(acceptedAt, zone)
 // The company's own VAT or GST was split over every payment when the buyer signed. A price changed since has no agreed split.
 const signedTax = frozen?.selection?.tax, own = isCompanyTax(signedTax) ? signedTax as any : undefined
 const taxOf = (signed: number, now: number, split?: TaxSplit) => own && split && signed === now ? { netCents: split.netCents, taxCents: split.taxCents, taxRates: split.rates.map(rateLine) } : {}
 const rows = application.obligations.filter(o => (o.signedAmountCents ?? o.amountCents) > 0).map(o => {
  const agreed = o.rowIndex === null ? { kind: 'deposit', label: 'Deposit', event: 'Acceptance', netDays: 0 }
   : frozen.paymentSchedule.rows[o.rowIndex]
  const event = requiresCompletion(agreed)
  const completedOn = event ? completions.find(c => c.proposal_id === id && c.revision === revision && c.row_index === o.rowIndex)?.completed_on ?? null : null
  const issueOn: string | null = agreed.date ?? (event ? completedOn : acceptedOn)
  return { obligationRef: o.obligationRef, kind: o.kind, label: agreed.label as string, amountCents: o.amountCents,
   ...(o.signedAmountCents === undefined ? {} : { signedAmountCents: o.signedAmountCents }),
   ...(event ? { event: agreed.event as string, completedOn } : {}),
   ...taxOf(o.signedAmountCents ?? o.amountCents, o.amountCents, o.rowIndex === null ? own?.deposit : agreed.tax),
   issueOn, netDays: agreed.netDays as number | null, dueOn: issueOn && addDays(issueOn, agreed.netDays), appliedCents: o.netCents, reversed: Boolean(o.reversedCents) }
 })
 // A deposit with no schedule leaves a balance the buyer agreed to with no date.
 const undated = application.limits.includes('no_frozen_schedule') ? totalCents - agreement.depositCents : 0
 if (undated > 0) rows.push({ obligationRef: obligationRef(id, revision, currency, null).replace(/deposit$/, 'balance'),
  kind: 'balance', label: 'Balance', amountCents: change ? change.amounts[1] : undated, ...(change ? { signedAmountCents: undated } : {}), ...taxOf(undated, change ? change.amounts[1] : undated, own?.balance), issueOn: null, netDays: null, dueOn: null, appliedCents: 0, reversed: false })

 // Cash with no recorded destination still pays the agreement. Count it against
 // the earliest amounts so a paid job never reads as late. It is not an application.
 const known = rows.every(r => r.appliedCents !== null)
 const credited = total(receipts.map(r => Math.max(0, r.cents - r.feeCents - r.refundedCents)))
 let spare = Math.max(0, credited - (known ? total(rows.map(r => Math.min(r.appliedCents!, r.amountCents))) : 0))
 const covered = new Map<string, number>()
 for (const row of [...rows].sort((a, b) => earlier(a.dueOn, b.dueOn))) {
  const applied = known ? Math.min(row.appliedCents!, row.amountCents) : 0
  const extra = Math.min(spare, row.amountCents - applied)
  spare -= extra
  covered.set(row.obligationRef, applied + extra)
 }
 // Money that went back is a decision, not a late payment. Mark what was once
 // covered and has not been paid again, on the amount it was applied to if known.
 let returned = returnedCredit(agreement)
 const reopened = new Map<string, number>()
 for (const row of [...rows].sort((a, b) => Number(b.reversed) - Number(a.reversed) || earlier(a.dueOn, b.dueOn))) {
  const cents = Math.min(returned, row.amountCents - covered.get(row.obligationRef)!)
  returned -= cents
  reopened.set(row.obligationRef, cents)
 }
 const result = rows.map(({ reversed, ...row }) => {
  const remainingCents = row.amountCents - covered.get(row.obligationRef)!, returnedCents = reopened.get(row.obligationRef)!
  // The event of a cancelled job never comes, so nothing dates what is kept for it.
  const status = !row.amountCents ? 'not_owed' : !remainingCents ? 'paid' : returnedCents === remainingCents ? 'returned'
   : !row.issueOn ? 'event' in row && change?.kind !== 'cancelled' ? 'waiting_for_event' : 'no_agreed_date'
   : today < row.issueOn ? 'upcoming' : today <= row.dueOn! ? 'due' : 'late'
  return { ...row, amount: decimal(row.amountCents), remainingCents, returnedCents, status }
 })
 const of = (status: string) => total(result.filter(r => r.status === status).map(r => r.remainingCents - r.returnedCents))
 const next = result.filter(r => r.status === 'upcoming').sort((a, b) => earlier(a.issueOn, b.issueOn))[0]
 const oldRequest = agreement.openPaymentRequest && change && change.depositCents !== agreement.depositCents
 const limits = [...application.limits, ...(oldRequest ? ['old_payment_request_open'] : [])]
 return { frozen, acceptedOn, rows: result, limits,
  summary: { id, revision, currency, acceptedOn, totalCents,
   ...(change ? { currentTotalCents: change.totalCents, change: { kind: change.kind, agreedOn: change.agreedOn, agreedBy: change.agreedBy, reason: change.reason } } : {}),
   ...(oldRequest ? { oldPaymentRequestOpen: true } : {}), receivedCents: total(receipts.map(r => r.cents)), returnedCents: total(receipts.map(r => r.refundedCents)),
   remainingCents: total(result.map(r => r.remainingCents)), dueCents: of('due'), lateCents: of('late'),
   lateSince: result.filter(r => r.status === 'late').map(r => r.dueOn!).sort()[0] ?? null, returnedOpenCents: total(result.map(r => r.returnedCents)), nextIssueOn: next?.issueOn ?? null,
   overpaidCents: spare, disputed: Boolean(terms.disputed),
   review: Boolean(terms.disputed) || limits.some(l => l !== 'no_frozen_schedule') } }
}

export async function readBilling(db: D1Database, actor: Actor, { id, show = 'open', after }: { id?: string; show?: string; after?: string }) {
 need(actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 need(!id || (show === 'open' && !after), 'Read one agreement with only id')
 const source = await prepareSettlements(db, actor, id), guard = agentAuthority(actor), visible = scope(actor, 'view')
 const recorder = Boolean(id && actor.scopes?.includes(recordScope))
 const where = `p.status='accepted' AND (${visible.sql})${id ? ' AND p.id=?' : ''}`, values = [...visible.values, ...(id ? [id] : [])]
 const [access, money, terms, records, parties, completions, payments, returns] = await db.batch([
  db.prepare(`SELECT MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AS now WHERE ${guard.sql}`).bind(Date.now(), ...guard.values),
  source.statement, ...applicationStatements(db, actor, id),
  db.prepare(`SELECT p.id,p.title,a.option_id AS optionId,c.id AS clientId,c.name,c.email FROM p_proposals p JOIN p_clients c ON c.id=p.client_id JOIN p_acceptances a ON a.proposal_id=p.id WHERE ${where}`).bind(...values),
  db.prepare(`SELECT e.proposal_id,e.revision,e.row_index,e.completed_on FROM p_payment_milestone_events e JOIN p_proposals p ON p.id=e.proposal_id WHERE ${where}`).bind(...values),
  ...(recorder ? [
   db.prepare(`SELECT r.proposal_id,r.id AS receiptId,r.request_id AS paymentId,r.method,r.reference FROM p_payment_records r JOIN p_proposals p ON p.id=r.proposal_id WHERE ${where}`).bind(...values),
   db.prepare(`SELECT f.payment_id,f.id,f.cents,f.status,f.refunded_on,f.reason FROM p_refunds f JOIN p_payment_records r ON r.id=f.payment_id JOIN p_proposals p ON p.id=r.proposal_id WHERE ${where} ORDER BY f.requested_at,f.id`).bind(...values),
  ] : []),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const zone = await installationZone(db), today = localDate((access.results[0] as { now: number }).now, zone)
 const agreements = [...source.project(money, true).values()]
 const party = new Map((parties.results as Party[]).map(p => [p.id, p])), byId = new Map((terms.results as Terms[]).map(t => [t.id, t]))
 const view = (a: Agreement) => obligations(a, byId.get(a.id)!, completions.results as Completion[],
  (records.results as Allocation[]).filter(x => x.proposal_id === a.id), zone, today)

 if (id) {
  need(agreements.length, 'No signed, priced agreement with this id is visible to you', 404)
  const [agreement] = agreements, { title, optionId, clientId, name, email } = party.get(id)!
  const { frozen, rows, limits, summary } = await view(agreement)
  const chosen = frozen?.selection, option = frozen?.options?.find((o: any) => o.id === optionId)
  const tax = chosen?.tax
  return {
   today, timeZone: zone, title, ...summary,
   customer: { id: clientId, name: frozen?.clientName ?? name, email: frozen?.clientEmail ?? email,
    ...(frozen?.clientEmail && frozen.clientEmail !== email || frozen?.clientName && frozen.clientName !== name ? { now: { name, email } } : {}) },
   bought: { option: option?.label ?? null,
    lines: (option?.tables ?? []).flatMap((t: any) => t.lines).map((l: any) => ({ name: l.name, quantity: l.quantity, unit: l.unit, amountCents: l.lineTotalCents, ...(l.recurrence ? { recurrence: l.recurrence } : {}) })),
    chosenItems: (chosen?.items ?? []).map((i: any) => ({ name: i.label, quantity: i.quantity, unitCents: i.unitCents, amountCents: i.totalCents })) },
   tax: isCompanyTax(tax) ? companyTaxFacts(tax, Boolean(agreement.change)) : tax ? { includedCents: tax.taxCents, components: tax.components.map((c: any) => ({ jurisdiction: c.jurisdiction, percent: decimal(c.bps), taxCents: c.taxCents })),
    note: 'Every amount below already includes this tax. Do not add tax again.' } : { includedCents: 0, note: 'No tax is included or stated in what the buyer signed.' },
   obligations: rows, limits,
   ...(recorder ? { payments: (payments.results as Payment[]).map(p => {
    const receipt = agreement.receipts.find(r => r.id === p.receiptId)
    return { paymentId: p.paymentId, receiptId: p.receiptId, method: p.method, reference: p.reference, amountCents: receipt?.cents ?? null, receivedOn: receipt?.on ?? null,
     returns: (returns.results as Return[]).filter(f => f.payment_id === p.receiptId).map(f => ({ returnId: f.id, amountCents: f.cents, returnedOn: f.refunded_on, status: f.status, reason: f.reason })) }
   }) } : {}),
  }
 }

 const start = after ? agreements.findIndex(a => a.id === after) + 1 : 0
 need(!after || start, 'The agreement in after is no longer visible. Start again without it.', 409)
 const rows = []
 let last = null
 for (const agreement of agreements.slice(start)) {
  if (rows.length === pageSize) return { today, timeZone: zone, agreements: rows, nextAfter: last }
  const { summary } = await view(agreement)
  last = agreement.id
  if (show === 'attention' ? !summary.lateCents && !summary.returnedOpenCents && !summary.overpaidCents && !summary.oldPaymentRequestOpen : show === 'late' ? !summary.lateCents
   : show === 'open' && !summary.remainingCents && !summary.overpaidCents && !summary.review) continue
  const { title, clientId, name } = party.get(agreement.id)!
  rows.push({ title, customer: { id: clientId, name }, ...summary })
 }
 return { today, timeZone: zone, agreements: rows, nextAfter: null }
}

export type SignedMoney = { currency: string; lateCents: number; lateSince: string | null; returnedOpenCents: number; overpaidCents: number; oldPaymentRequestOpen?: true; review: boolean }

/** Late, returned and overpaid amounts for the day's overview, by agreement, exactly as the billing read reports them. */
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
