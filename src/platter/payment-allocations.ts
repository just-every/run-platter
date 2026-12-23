import { changeOf, latestChange } from './agreement-change-model'
import { isCompanyTax } from './company-tax'
import { calendarDate, currentTime, localDate } from './expiry-time'
import { installationZone } from './reports/report-state'
import type { Bindings } from '../auth.server'
import { commit, dollars, hash, need, text, type Actor } from './model'
import { allocationEvidence, obligationAmounts, obligationRef, type Allocation } from './payment-application'
import { permitted, scope } from './permissions'

export const financeRoles = ['owner', 'admin', 'billing']
// An owner can grant the narrower right to record received and returned money.
export const recordsPayments = (actor: Actor) => financeRoles.includes(actor.role) ||
 actor.role === 'agent' && Boolean(actor.keyId && actor.scopes?.includes('payments.record'))
export function paymentRequestId(value: unknown) {
 const id = text(value, 'a payment request id', 100)
 need(/^[A-Za-z0-9_-]+$/.test(id), 'Use an opaque payment request id')
 return id
}

type ScheduleRow = {
 kind: 'deposit' | 'milestone' | 'balance' | 'recurring' | 'retainer'
 label: string; amountCents: number; event?: string; date?: string; netDays: number
}

export function frozenSchedule(frozen: any, depositCents: number): { rows: ScheduleRow[] } | null {
 const schedule = frozen?.paymentSchedule, rows = schedule?.rows
 if (!Array.isArray(rows) || rows[0]?.kind !== 'deposit' || rows[0].amountCents !== depositCents ||
     rows[0].event !== 'Acceptance') return null
 return rows.every((row, index) => Number.isSafeInteger(row?.amountCents) && row.amountCents >= 0 &&
  (!index || ['milestone', 'balance', 'recurring', 'retainer'].includes(row.kind))) ? schedule : null
}

/** US sales tax is agreed on the whole selection only. VAT or GST is inside every agreed amount, so those take payments like any other. */
const salesTax = (frozen: any) => Boolean(frozen.tax || frozen.selection?.tax && !isCompanyTax(frozen.selection.tax))

/** Whether a person can apply received money to one amount of this agreement. */
export const takesAllotment = (frozen: any) => !frozen.recipient_plan?.length && !salesTax(frozen)

export function allocationBoundary(agreement: any) {
 const frozen = JSON.parse(agreement.snapshot)
 // Installments already subtract the deposit credit. Keep that separate
 // from an explicit allocation to the deposit itself.
 return !agreement.collection && takesAllotment(frozen)
  ? frozenSchedule(frozen, agreement.deposit_cents) : null
}

/** With sales tax or several signers nothing is allocated here. The event stages still need the owner's word before they fall due. */
function eventBoundary(agreement: any) {
 const frozen = JSON.parse(agreement.snapshot)
 return !agreement.collection && !takesAllotment(frozen) ? frozenSchedule(frozen, agreement.deposit_cents) : null
}

/** Without a schedule the signed deposit is still one exact amount, due on acceptance. */
export function agreedRows(frozen: any, depositCents: number): ScheduleRow[] | null {
 return frozenSchedule(frozen, depositCents)?.rows
  ?? (frozen && !frozen.paymentSchedule && depositCents > 0 ? [{ kind: 'deposit', label: 'Deposit', amountCents: depositCents, event: 'Acceptance', netDays: 0 }] : null)
}

/** Every amount a received payment can be applied to, under the same limits as a schedule. */
export function allocatableRows(agreement: any) {
 const frozen = JSON.parse(agreement.snapshot)
 if (agreement.collection || !takesAllotment(frozen)) return null
 const rows = agreedRows(frozen, agreement.deposit_cents)
 return rows && { rows, owed: owedNow(agreement, rows), scheduled: Boolean(frozen.paymentSchedule) }
}

/** What is owed on each agreed amount now. The rows themselves stay as signed, because allocations bind to them. */
const owedNow = (agreement: { change: string | null }, rows: ScheduleRow[]) => changeOf(agreement.change)?.amounts ?? rows.map(row => row.amountCents)

export function requiresCompletion(row: Pick<ScheduleRow, 'kind' | 'date' | 'event'>) {
 return !row.date && !(row.event === 'Acceptance' && ['deposit', 'balance'].includes(row.kind))
}

export async function allocationState(env: Bindings, actor: Actor) {
 if (!financeRoles.includes(actor.role)) return { paymentAllocations: [], paymentSchedules: [], taxedSchedules: [] }
 const db = env.DB, visibility = scope(actor, 'view')
 const agreements = (await db.prepare(`SELECT a.*,${latestChange('a')} AS change,EXISTS(SELECT 1 FROM p_collection_policy c WHERE c.proposal_id=a.proposal_id) AS collection FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id WHERE (${visibility.sql}) AND p.status='accepted' AND p.revision=a.revision ORDER BY a.proposal_id`).bind(...visibility.values).all<any>()).results
 const records = (await db.prepare(`SELECT x.*, r.cents AS receiptCents,
  (SELECT COALESCE(SUM(f.cents),0) FROM p_refunds f WHERE f.payment_id=r.id AND f.status='succeeded') AS refundedCents
  FROM p_payment_allocations x JOIN p_proposals p ON p.id=x.proposal_id
  JOIN p_payment_records r ON r.id=x.payment_id AND r.proposal_id=p.id AND r.revision=x.revision AND r.currency=x.currency
  WHERE (${visibility.sql}) ORDER BY x.allocated_at,x.id`).bind(...visibility.values)
   .all<Allocation & { receiptCents: number; refundedCents: number }>()).results
 const receipts = new Map(records.map(r => [r.payment_id, { cents: r.receiptCents, refundedCents: r.refundedCents }]))
 const allocations = await Promise.all(records.map(async ({ receiptCents, refundedCents, ...x }) => ({
  ...x, ...await allocationEvidence(x, receiptCents, refundedCents),
 })))
 const completions = (await db.prepare(`SELECT e.* FROM p_payment_milestone_events e
  JOIN p_proposals p ON p.id=e.proposal_id AND p.revision=e.revision WHERE (${visibility.sql})`)
  .bind(...visibility.values).all<any>()).results
 const paymentSchedules = [], taxedSchedules = []
 for (const a of agreements) {
  const untaxed = allocationBoundary(a), schedule = untaxed ?? eventBoundary(a)
  if (!schedule) continue
  const agreementHash = await hash(a.snapshot), rows = [], owed = owedNow(a, schedule.rows)
  let deposit
  for (const [index, row] of schedule.rows.entries()) {
   if ((!row.date && !row.event) || row.amountCents <= 0) continue
   const rowHash = await hash(JSON.stringify(row)), ref = obligationRef(a.proposal_id, a.revision, a.currency, index)
   const entries = allocations.filter(x => x.obligationRef === ref && x.row_hash === rowHash && x.agreement_hash === agreementHash)
   const amounts = obligationAmounts(entries, receipts)
   const allocatedCents = amounts.appliedCents, amountCents = owed[index]
   if (!amountCents && !entries.length) continue
   const netRemainingCents = amounts.netCents === null ? null : Math.max(0, amountCents - amounts.netCents)
   const completion = completions.find(x => x.proposal_id === a.proposal_id && x.revision === a.revision && x.row_index === index && x.row_hash === rowHash && x.agreement_hash === agreementHash)
   const ready = !requiresCompletion(row) || Boolean(completion)
   const status = !ready ? 'awaiting completion' : amounts.reversedCents !== 0 ? 'review return'
    : allocatedCents >= amountCents ? 'paid' : allocatedCents ? 'partially paid' : 'unpaid'
   const item = { ...row, amountCents, ...(amountCents === row.amountCents ? {} : { signedAmountCents: row.amountCents }), index, rowHash, obligationRef: ref, ready, completion, ...amounts, netRemainingCents, allocatedCents,
    remainingCents: Math.max(0, amountCents - allocatedCents), status }
   // Keep the installment list and the accounting/invoice boundary unchanged.
   if (row.kind === 'deposit') deposit = item
   else rows.push(item)
  }
  if (!deposit && !rows.length) continue
  const agreed = { proposalId: a.proposal_id, revision: a.revision, currency: a.currency, agreementHash, deposit, rows }
  if (untaxed) paymentSchedules.push(agreed)
  else taxedSchedules.push({ ...agreed, withTax: salesTax(JSON.parse(a.snapshot)) })
 }
 return { paymentAllocations: allocations, paymentSchedules, taxedSchedules }
}

export async function allocatePayment(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 need(recordsPayments(actor), 'Only owner, admins and billing allocate received payments', 403)
 const db = env.DB, proposal = await permitted(db, actor, input.id)
 const id = paymentRequestId(input.requestId), paymentId = text(input.paymentId, 'a received payment'), currency = text(input.currency, 'the agreement currency', 3)
 const revision = Number(input.revision), rowIndex = Number(input.rowIndex), paymentVersion = Number(input.paymentVersion ?? input['receiptVersion:' + paymentId]), remainingCents = Number(input.remainingCents)
 need(Number.isSafeInteger(revision) && revision > 0 && Number.isSafeInteger(rowIndex) && rowIndex >= 0 && Number.isSafeInteger(paymentVersion) && paymentVersion > 0 && Number.isSafeInteger(remainingCents) && remainingCents >= 0, 'Reload the agreement and received payment', 409)
 // Only an explicit zero selects the deposit. Reject empty form fields and null before replay.
 need(rowIndex !== 0 || input.rowIndex === 0 || input.rowIndex === '0', 'Choose the exact frozen obligation', 409)
 const agreementHash = text(input.agreementHash, 'the agreement hash', 64), rowHash = text(input.rowHash, 'the schedule row hash', 64), cents = dollars(input.amount)
 need(input.consent === true || input.consent === 'yes', 'Confirm this allocation explicitly')
 const intent = JSON.stringify({ proposalId: proposal.id, paymentId, revision, currency, agreementHash, rowIndex, rowHash, cents, paymentVersion, remainingCents })
 const previous = await db.prepare('SELECT * FROM p_payment_allocations WHERE id=?').bind(id).first<any>()
 if (previous) {
  need(previous.request_json === intent, 'This request id already names a different allocation', 409)
  return { id, proposalId: proposal.id, allocated: true }
 }
 const accepted = await db.prepare(`SELECT a.*,${latestChange('a')} AS change,EXISTS(SELECT 1 FROM p_collection_policy c WHERE c.proposal_id=a.proposal_id) AS collection FROM p_acceptances a WHERE a.proposal_id=?`).bind(proposal.id).first<any>()
 need(accepted && proposal.status === 'accepted' && proposal.revision === revision && accepted.revision === revision && accepted.currency === currency && await hash(accepted.snapshot) === agreementHash, 'The accepted agreement changed. Reload before allocating.', 409)
 const agreed = allocatableRows(accepted), row = agreed?.rows[rowIndex]
 need(row && (row.date || row.event) && row.amountCents > 0 && await hash(JSON.stringify(row)) === rowHash, 'Choose a frozen obligation from a tax-free, single-client agreement with collection off', 409)
 const eventRequired = requiresCompletion(row)
 const eventGuard = {sql:'EXISTS(SELECT 1 FROM p_payment_milestone_events WHERE proposal_id=? AND revision=? AND row_index=? AND agreement_hash=? AND row_hash=?)',values:[proposal.id,revision,rowIndex,agreementHash,rowHash]}
 if(eventRequired)need(await db.prepare('SELECT 1 WHERE '+eventGuard.sql).bind(...eventGuard.values).first(),'The owner must record milestone completion before allocating',409)
 const payment = await db.prepare('SELECT * FROM p_payment_records WHERE id=?').bind(paymentId).first<any>()
 need(payment && ['check', 'wire', 'ach_credit'].includes(payment.method) && payment.proposal_id === proposal.id && payment.revision === revision && payment.currency === currency, 'The receipt must match this agreement revision and currency', 409)
 await commit(db, actor, [
  db.prepare('INSERT INTO p_payment_allocations(id,payment_id,proposal_id,revision,currency,agreement_hash,row_index,row_hash,row_json,cents,request_json,allocated_by,allocated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(id, paymentId, proposal.id, revision, currency, agreementHash, rowIndex, rowHash, JSON.stringify(row), cents, intent, actor.id, Date.now()),
  db.prepare('UPDATE p_payment_records SET version=version+1 WHERE id=?').bind(paymentId),
 ], false, {
  sql: `EXISTS(SELECT 1 FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id WHERE p.id=? AND p.status='accepted' AND p.revision=? AND a.revision=? AND a.currency=? AND a.snapshot=? AND ${latestChange('a')} IS ?) AND NOT EXISTS(SELECT 1 FROM p_collection_policy WHERE proposal_id=?)
   AND EXISTS(SELECT 1 FROM p_payment_records r WHERE r.id=? AND r.version=? AND r.proposal_id=? AND r.revision=? AND r.currency=?
    AND ?<=r.cents-(SELECT COALESCE(SUM(cents),0) FROM p_payment_allocations WHERE payment_id=r.id)
                  -(SELECT COALESCE(SUM(cents),0) FROM p_refunds WHERE payment_id=r.id))
   AND ?=?-(SELECT COALESCE(SUM(cents),0) FROM p_payment_allocations WHERE proposal_id=? AND revision=? AND row_index=?) AND ?<=?${eventRequired?' AND '+eventGuard.sql:''}`,
  values: [proposal.id, revision, revision, currency, accepted.snapshot, accepted.change, proposal.id, paymentId, paymentVersion, proposal.id, revision, currency, cents, remainingCents, agreed!.owed[rowIndex], proposal.id, revision, rowIndex, cents, remainingCents,...(eventRequired?eventGuard.values:[])],
 })
 return { id, proposalId: proposal.id, allocated: true }
}

export async function completePaymentMilestone(env: Bindings, actor: Actor, input: Record<string,unknown>){
 need(actor.role==='owner','Only the owner marks an event milestone complete',403)
 const proposal=await permitted(env.DB,actor,input.id),db=env.DB
 need(input.consent===true||input.consent==='yes','Confirm this completion explicitly')
 const requestId=paymentRequestId(input.requestId),completedOn=calendarDate(input.completedOn),note=text(input.note,'the completion record',1000)
 need(completedOn<=localDate(await currentTime(db),await installationZone(db)),'Completion cannot be in the future',409)
 const {paymentSchedules,taxedSchedules}=await allocationState(env,actor),schedule=[...paymentSchedules,...taxedSchedules].find(x=>x.proposalId===proposal.id),row=schedule?.rows.find(x=>x.index===Number(input.rowIndex))
 need(schedule&&row&&row.kind==='milestone'&&row.event&&!row.date&&schedule.agreementHash===input.agreementHash&&row.rowHash===input.rowHash,'Choose the exact frozen event milestone',409)
 const previous=await db.prepare('SELECT * FROM p_payment_milestone_events WHERE request_id=?').bind(requestId).first<any>()
 if(previous){need(previous.proposal_id===proposal.id&&previous.revision===schedule.revision&&previous.row_index===row.index&&previous.agreement_hash===schedule.agreementHash&&previous.row_hash===row.rowHash&&previous.completed_on===completedOn&&previous.note===note,'This request already names another completion',409);return {id:requestId,proposalId:proposal.id}}
 const accepted=await db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(proposal.id).first<any>()
 need(accepted&&await hash(accepted.snapshot)===schedule.agreementHash,'The accepted agreement changed. Reload.',409)
 await commit(db,actor,[db.prepare('INSERT INTO p_payment_milestone_events(request_id,proposal_id,revision,row_index,agreement_hash,row_hash,completed_on,note,completed_by,completed_at) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(requestId,proposal.id,schedule.revision,row.index,schedule.agreementHash,row.rowHash,completedOn,note,actor.id,Date.now())],false,{sql:"EXISTS(SELECT 1 FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id WHERE p.id=? AND p.status='accepted' AND p.revision=? AND a.revision=? AND a.snapshot=?) AND NOT EXISTS(SELECT 1 FROM p_collection_policy WHERE proposal_id=?)",values:[proposal.id,schedule.revision,schedule.revision,accepted.snapshot,proposal.id]})
 return {id:requestId,proposalId:proposal.id}
}
