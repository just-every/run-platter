import type { Bindings } from '../../auth.server'
import { commit, hash, need, type Actor } from '../model'
import { paymentRequestId } from '../payment-allocations'
import { recordReceipt, recordReversal } from '../payments'
import { billingTool, stageIndex, sum, type BillRecord } from './bill'
import { readBilling } from './read'
import { agreementFor, apply, notFuture, onlineDeposit, recorder } from './record'

type Row = Record<string, any>
type Decision = { payment: string; recordedAs: string }
type Receipt = { id: string; request_id: string | null; cents: number; received_on: string | null; reference: string; method: string; provider_charge: string | null; provider_intent: string | null }
type Stored = { realm_id: string; document_number: string; invoice_json: string }

const amount = (cents: number) => (cents / 100).toFixed(2)
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const day = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const words = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : ''
/** A billing tool's word for how the money came, as Platter records money received outside its own card collection. */
const methods: Record<string, string> = { check: 'check', cheque: 'check', ach_credit: 'ach_credit', ach: 'ach_credit', wire: 'wire', wire_transfer: 'wire' }
const methodNames: Record<string, string> = { card_external: 'Card', bank_transfer: 'Bank transfer', other: 'Another way, see the billing tool' }
const statuses = ['proposed', 'approved', 'issued', 'rejected']

/** Read one record into the exact facts kept here, or say what is wrong with it. */
function readRecord(row: Row): Omit<BillRecord, 'payments'> & { payments: Omit<BillRecord['payments'][number], 'receiptId'>[] } {
 const list = (name: string, valid: (entry: Row) => boolean) => {
  const entries = row[name] ?? []
  need(Array.isArray(entries) && entries.length <= 200 && entries.every(e => e && typeof e === 'object' && typeof e.id === 'string' && e.id && whole(e.amount_cents) && e.amount_cents > 0 && valid(e)), `${name} is not in the documented shape`)
  need(new Set(entries.map((e: Row) => e.id)).size === entries.length, `${name} lists one id twice`)
  return entries as Row[]
 }
 need(statuses.includes(row.status), 'status must be proposed, approved, issued or rejected')
 const issued = row.status === 'issued'
 need(whole(row.total_cents) && whole(row.tax_cents ?? 0) && whole(row.balance_cents ?? 0) && whole(row.as_of ?? 0) && (!issued || whole(row.balance_cents) && typeof row.invoice?.id === 'string'), 'total_cents, balance_cents, as_of and invoice are not in the documented shape')
 const payments = list('payments', p => typeof p.payment === 'string' && day(p.received_on)).map(p => ({ id: p.id, payment: p.payment, method: words(p.method, 60), reference: words(p.reference, 120) || p.payment, received_on: p.received_on, amount_cents: p.amount_cents }))
 const refunds = list('refunds', r => typeof r.payment === 'string' && day(r.returned_on)).map(r => ({ id: r.id, payment: r.payment, reference: words(r.reference, 120) || null, returned_on: r.returned_on, amount_cents: r.amount_cents }))
 const credits = list('credits', () => true).map(c => ({ id: c.id, number: words(c.number, 60) || null, on: day(c.on) ? c.on : null, reason: words(c.reason, 300), amount_cents: c.amount_cents, tax_cents: whole(c.tax_cents) ? c.tax_cents : 0 }))
 const balance = issued ? row.balance_cents : row.total_cents
 // Whatever left the balance without being paid was credited or written off.
 const reduced = issued ? row.total_cents - balance - sum(payments) + sum(refunds) : 0
 need(issued || !payments.length && !refunds.length, 'Only an issued bill can have payments')
 need(reduced >= 0 && balance <= row.total_cents, 'The total, balance, payments and refunds do not add up')
 return { reference: row.reference, status: row.status, currency: row.currency, total_cents: row.total_cents, tax_cents: row.tax_cents ?? 0, balance_cents: balance, as_of: row.as_of ?? 0,
  invoice: row.invoice?.id ? { id: words(row.invoice.id, 100), number: words(row.invoice.number, 100) || null, issue_date: day(row.invoice.issue_date) ? row.invoice.issue_date : null, due_date: day(row.invoice.due_date) ? row.invoice.due_date : null } : null,
  payments, refunds, credits, reduced_cents: reduced }
}

const refused = (error: unknown) => error instanceof Error && Number((error as Error & { status?: number }).status) >= 400 && Number((error as Error & { status?: number }).status) < 500

/**
 * Bring what the billing tool says about its bills into the agreements they came
 * from. Each record is the whole current state of one bill, so an old, repeated
 * or lost call changes nothing twice. What does not fit is returned, not forced.
 */
export async function syncBills(env: Bindings, actor: Actor, input: { billed: Row[]; decisions?: Decision[] }) {
 const db = env.DB, unresolved: { reference: string; why: string }[] = [], touched = new Set<string>()
 const recorded = { bills: 0, payments: 0, returns: 0 }
 let unchanged = 0, notOurs = 0
 need(input.billed.length > 0 && input.billed.length <= 40, 'Send 1 to 40 records in billed')
 need((input.decisions ?? []).every(d => d && typeof d.payment === 'string' && typeof d.recordedAs === 'string' && d.recordedAs), 'Each decision needs payment and recordedAs')
 // The key and its owner's rights are checked once for the call, so ended access is an answer and not a list of misfits.
 await recorder(db, actor)
 for (const row of input.billed) {
  const reference = typeof row?.reference === 'string' ? row.reference.slice(0, 200) : ''
  const parts = reference.match(/^([^/]+)\/(\d+)\/([A-Z]{3})\/(\d+|deposit|balance)$/)
  if (!parts) { notOurs++; continue }
  try {
   const result = await syncOne(env, actor, parts[1], Number(parts[2]), parts[3], row, input.decisions ?? [])
   touched.add(parts[1])
   if (!result) unchanged++
   else { recorded.bills++; recorded.payments += result.payments; recorded.returns += result.returns }
  } catch (error) {
   if (!refused(error)) throw error
   // A withdrawn, paused or stopped key ends the call. It is not a fault of the record.
   if ((error as Error & { status?: number }).status === 401) throw error
   unresolved.push({ reference, why: (error as Error).message })
  }
 }
 const agreements = []
 for (const id of touched) {
  const { title, revision, currency, totalCents, receivedCents, returnedCents, creditedCents, remainingCents, obligations } = await readBilling(db, actor, { id }) as Row
  agreements.push({ id, title, revision, currency, totalCents, receivedCents, returnedCents, creditedCents, remainingCents,
   amounts: obligations.map((o: Row) => ({ obligationRef: o.obligationRef, label: o.label, amountCents: o.amountCents, remainingCents: o.remainingCents, status: o.status, ...(o.billed ? { billed: o.billed } : {}) })) })
 }
 return { recorded, unchanged, ...(notOurs ? { notFromPlatter: notOurs } : {}), unresolved, agreements }
}

/** This side's own id for the billing tool's record: the same every time, whatever characters the tool uses. */
const localId = async (id: string) => paymentRequestId('bill-' + (/^[A-Za-z0-9_-]{1,90}$/.test(id) ? id : await hash(id)))

/** The money in these records that is not kept here yet, by currency. Company policy counts it once, however often it is sent. */
export async function newMoney(db: D1Database, billed: Row[]) {
 const totals = new Map<string, number>()
 for (const row of billed) {
  const parts = String(row?.reference).match(/^([^/]+)\/(\d+)\/([A-Z]{3})\/(?:\d+|deposit|balance)$/)
  if (!parts) continue
  const saved = await db.prepare('SELECT invoice_json FROM p_offline_invoices WHERE proposal_id=? AND revision=? AND row_index=? AND realm_id=?').bind(parts[1], Number(parts[2]), stageIndex(row.reference), billingTool).first<{ invoice_json: string }>()
  const before: BillRecord | null = saved && JSON.parse(saved.invoice_json), known = new Set([...before?.payments ?? [], ...before?.refunds ?? []].map(x => x.id))
  for (const entry of [row.payments, row.refunds].flatMap(x => Array.isArray(x) ? x : [])) if (whole(entry?.amount_cents) && !known.has(entry.id)) totals.set(parts[3], (totals.get(parts[3]) ?? 0) + entry.amount_cents)
 }
 return totals
}

async function syncOne(env: Bindings, actor: Actor, id: string, revision: number, currency: string, row: Row, decisions: Decision[]) {
 const db = env.DB
 need(row.currency === currency, `The bill is in ${words(row.currency, 3)} and the agreed amount is in ${currency}. Currencies are never mixed.`, 409)
 const accepted = await agreementFor(db, actor, { id, revision, currency }), index = stageIndex(row.reference)
 const frozen = JSON.parse(accepted.snapshot), stages = frozen.paymentSchedule?.rows
 need(stages ? /\d$/.test(row.reference) && index < stages.length : /(deposit|balance)$/.test(row.reference), 'The signed agreement has no such amount', 409)
 const next = readRecord(row), stage = stages?.[index] ?? { kind: index ? 'balance' : 'deposit' }
 const saved = await db.prepare('SELECT realm_id,document_number,invoice_json FROM p_offline_invoices WHERE proposal_id=? AND revision=? AND row_index=?').bind(id, revision, index).first<Stored>()
 need(!saved || saved.realm_id === billingTool, `Platter already issued invoice ${saved?.document_number} for this amount through its own accounting link. Two tools billed it: tell finance.`, 409)
 const before: BillRecord | null = saved ? JSON.parse(saved.invoice_json) : null
 if (before && (before.as_of > next.as_of || JSON.stringify({ ...before, payments: before.payments.map(({ receiptId: _here, ...p }) => p) }) === JSON.stringify(next))) return null

 const receipts = (await db.prepare(`SELECT r.id,r.request_id,r.cents,r.received_on,r.reference,r.method,r.provider_charge,c.provider_intent FROM p_payment_records r
  LEFT JOIN p_collection_intents c ON c.id=r.id AND c.proposal_id=r.proposal_id WHERE r.proposal_id=? AND r.revision=? ORDER BY r.recorded_at,r.id`).bind(id, revision).all<Receipt>()).results
 const others = (await db.prepare('SELECT invoice_json FROM p_offline_invoices WHERE proposal_id=? AND realm_id=? AND row_index<>?').bind(id, billingTool, index).all<{ invoice_json: string }>()).results
 const taken = new Set(others.flatMap(o => (JSON.parse(o.invoice_json) as BillRecord).payments.map(p => p.receiptId)))
 // Decide every payment before writing any, so a bill is recorded whole or listed.
 const ids = new Map(await Promise.all([...next.payments, ...next.refunds].map(async x => [x.id, await localId(x.id)] as const)))
 // Money for a deposit Platter collects online is Platter's own to record, whatever date the billing tool gives it.
 const online = new Map(await Promise.all(stage.kind === 'deposit' ? next.payments.map(async p => [p.id, await onlineDeposit(db, accepted, p.amount_cents, p.received_on)] as const) : []))
 const plan = next.payments.map(p => {
  const requestId = ids.get(p.id)!, decision = decisions.find(d => d.payment === p.id)?.recordedAs
  const kept = before?.payments.find(x => x.id === p.id)?.receiptId
  const found = receipts.find(r => r.id === kept) ?? receipts.find(r => r.request_id === requestId) ?? receipts.find(r => !taken.has(r.id) && (r.request_id === p.payment || r.request_id === p.id))
   // Stripe's own id on the billing tool's payment is the payment Platter collected, whatever each side calls it.
   ?? receipts.find(r => !taken.has(r.id) && [r.provider_intent, r.provider_charge].includes(p.reference))
   ?? (decision && decision !== 'separate' ? receipts.find(r => !taken.has(r.id) && (r.id === decision || r.request_id === decision)) : undefined)
  need(!decision || decision === 'separate' || found, `No payment ${decision} is free on this agreement`, 409)
  if (found) {
   need(found.cents === p.amount_cents, `Payment ${p.id} is ${amount(p.amount_cents)} in the billing tool and ${amount(found.cents)} here. Tell finance.`, 409)
   taken.add(found.id)
   return { ...p, requestId, receiptId: found.id }
  }
  const collected = decision ? null : online.get(p.id)
  need(!collected || collected.id && taken.has(collected.id), `${collected?.why} Answer with decisions [{"payment":"${p.id}","recordedAs":"${collected?.id ?? 'separate'}"}] ${collected?.id ? 'if it is the same money, or "separate" if both are real' : 'only if it is other money, and otherwise sync again after it clears'}.`, 409)
  // Someone may have entered it here by hand under another id, dated by the bank rather than the billing tool.
  const twin = decision ? undefined : receipts.find(r => !taken.has(r.id) && !r.request_id?.startsWith('bill-') && r.cents === p.amount_cents && Math.abs(Date.parse(r.received_on ?? '') - Date.parse(p.received_on)) <= 14 * 86400000)
  need(!twin, `Already recorded? ${twin?.request_id ?? twin?.id} (reference ${twin?.reference}, dated ${twin?.received_on}) has the amount of payment ${p.id}, within two weeks of its date. Repeat with decisions [{"payment":"${p.id}","recordedAs":"${twin?.request_id ?? twin?.id}"}] if it is the same money, or "separate" if both are real.`, 409)
  return { ...p, requestId, receiptId: null as string | null }
 })
 for (const refund of next.refunds) need(plan.some(p => p.payment === refund.payment), `Refund ${refund.id} names a payment this bill does not list`, 409)
 for (const on of [...next.payments.map(p => p.received_on), ...next.refunds.map(r => r.returned_on)]) await notFuture(db, on)

 const agreement = { id, revision, currency, consent: true }
 let payments = 0, returns = 0
 for (const p of plan) {
  if (p.receiptId) continue
  // A card or other way of paying keeps its name, so it is never filed in the books as a wire. A bank transfer is a US wire only in US dollars.
  const method = methods[p.method] ?? (p.method === 'bank_transfer' && currency === 'USD' ? 'wire' : 'other')
  const methodName = method === 'other' ? (Object.hasOwn(methodNames, p.method) ? methodNames[p.method] : p.method.replaceAll('_', ' ')) : undefined
  p.receiptId = (await recordReceipt(db, actor, { ...agreement, method, methodName, reference: p.reference, receivedOn: p.received_on, amount: amount(p.amount_cents), requestId: p.requestId })).id
  payments++
 }
 // Tie each payment to its agreed amount where the agreement allows it. Where it does not, the money still counts here through the bill.
 for (const p of plan) await apply(env, actor, accepted, p.receiptId!, { obligationRef: row.reference })
 const { results: known } = await db.prepare(`SELECT f.id,f.payment_id,f.cents,f.refunded_on FROM p_refunds f JOIN p_payment_records r ON r.id=f.payment_id WHERE r.proposal_id=?`).bind(id).all<{ id: string; payment_id: string; cents: number; refunded_on: string | null }>()
 for (const refund of next.refunds) {
  const requestId = ids.get(refund.id)!
  if (known.some(k => k.id === requestId || k.id === refund.id)) continue
  const from = plan.filter(p => p.payment === refund.payment)
  const free = (p: typeof plan[number]) => p.amount_cents - known.filter(k => k.payment_id === p.receiptId).reduce((n, k) => n + k.cents, 0)
  const receipt = from.find(p => free(p) >= refund.amount_cents)
  need(receipt, `Refund ${refund.id} is more than payment ${refund.payment} still holds here. It may already be recorded by hand: tell finance.`, 409)
  await recordReversal(db, actor, { ...agreement, requestId, paymentId: receipt.receiptId, amount: amount(refund.amount_cents), reason: `Returned in the billing tool, ${refund.reference ?? refund.id}`.slice(0, 1000), reversedOn: refund.returned_on })
  known.push({ id: requestId, payment_id: receipt.receiptId!, cents: refund.amount_cents, refunded_on: refund.returned_on })
  returns++
 }
 const record: BillRecord = { ...next, payments: plan.map(({ requestId, receiptId, ...p }) => ({ ...p, receiptId: receiptId! })) }, json = JSON.stringify(record)
 if (saved?.invoice_json === json) return null
 const values = [record.invoice?.id ?? 'reference:' + record.reference, record.invoice?.number ?? '', record.total_cents, record.balance_cents, record.invoice?.due_date ?? '', json, Date.now(), actor.id]
 await commit(db, actor, [
  db.prepare(`INSERT INTO p_offline_invoices(provider_invoice,document_number,total_cents,balance_cents,due_on,invoice_json,observed_at,linked_by,id,proposal_id,revision,row_index,agreement_hash,row_hash,realm_id,customer_id,currency,remittance)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'',?,'') ON CONFLICT(proposal_id,revision,row_index) DO UPDATE SET provider_invoice=excluded.provider_invoice,document_number=excluded.document_number,
    total_cents=excluded.total_cents,balance_cents=excluded.balance_cents,due_on=excluded.due_on,invoice_json=excluded.invoice_json,observed_at=excluded.observed_at,linked_by=excluded.linked_by`)
   .bind(...values, crypto.randomUUID(), id, revision, index, await hash(accepted.snapshot), await hash(JSON.stringify(stage)), billingTool, currency),
  db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,'billing.sync',?,?)").bind(crypto.randomUUID(), actor.keyId ? 'agent:' + actor.keyId : actor.id, actor.role, record.reference, Date.now()),
 ], false, {
  // A reading overtaken by a newer one, or by an invoice issued here, changes nothing.
  sql: 'NOT EXISTS(SELECT 1 FROM p_offline_invoices WHERE proposal_id=? AND revision=? AND row_index=? AND (realm_id<>? OR invoice_json IS NOT ?)) AND EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=? AND revision=? AND snapshot=?)',
  values: [id, revision, index, billingTool, saved?.invoice_json ?? null, id, revision, accepted.snapshot],
 })
 return { payments, returns }
}
