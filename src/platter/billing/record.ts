import type { Bindings } from '../../auth.server'
import { localDate, currentTime } from '../expiry-time'
import { fail, hash, need, type Actor } from '../model'
import { allocatePayment, allocationBoundary, financeRoles, paymentRequestId, requiresCompletion } from '../payment-allocations'
import { obligationRef } from '../payment-application'
import { recordReceipt, recordReversal } from '../payments'
import { permitted } from '../permissions'
import { actorById } from '../credentials'
import { installationZone } from '../reports/report-state'
import { recordScope } from './read'

type Receipt = { id: string; proposal_id: string; request_id: string | null; method: string; cents: number; version: number; reference: string }

const amount = (cents: number) => (cents / 100).toFixed(2)

async function agreementFor(db: D1Database, actor: Actor, input: Record<string, any>) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes(recordScope), 'Recording payments needs a key with payments.record', 403)
 const sponsor = await actorById(db, actor.id)
 need(sponsor && financeRoles.includes(sponsor.role), 'Payment access is required', 403)
 const { id } = await permitted(db, actor, input.id)
 const accepted = await db.prepare(`SELECT a.*,EXISTS(SELECT 1 FROM p_collection_policy c WHERE c.proposal_id=a.proposal_id) AS collection
  FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id AND p.revision=a.revision AND p.status='accepted' WHERE a.proposal_id=?`).bind(id).first<any>()
 need(accepted, 'This proposal is not signed, so no payment can belong to it', 409)
 need(accepted.revision === input.revision && accepted.currency === input.currency,
  `The signed agreement is revision ${accepted.revision} in ${accepted.currency}. Check the payment belongs to it.`, 409)
 return accepted
}

async function notFuture(db: D1Database, day: string) {
 const today = localDate(await currentTime(db), await installationZone(db))
 need(day <= today, `Use a date up to today, ${today}`)
}

/** Record money a billing tool or bank already shows as received. The billing tool's own payment id makes every retry the same receipt. */
export async function recordPayment(env: Bindings, actor: Actor, input: Record<string, any>) {
 const db = env.DB, accepted = await agreementFor(db, actor, input)
 const paymentId = paymentRequestId(input.paymentId), prefix = obligationRef(accepted.proposal_id, accepted.revision, accepted.currency, 0).slice(0, -1)
 need(input.applyCents === undefined || input.obligationRef && input.applyCents <= input.amountCents, 'applyCents needs an obligationRef and cannot exceed amountCents')
 need(!input.obligationRef || input.obligationRef.startsWith(prefix) && /^(\d+|deposit|balance)$/.test(input.obligationRef.slice(prefix.length)),
  'obligationRef belongs to another agreement. Nothing was recorded.', 409)
 await notFuture(db, input.receivedOn)
 const known = await db.prepare('SELECT 1 FROM p_payment_records WHERE request_id=?').bind(paymentId).first()
 const twin = 'FROM p_payment_records WHERE proposal_id=? AND cents=? AND received_on=? AND request_id IS NOT ?'
 const twinValues = [accepted.proposal_id, input.amountCents, input.receivedOn, paymentId]
 if (!known && !input.separate) {
  const same = await db.prepare(`SELECT id,request_id,reference ${twin}`).bind(...twinValues).first<Receipt>()
  if (same) fail(`Already recorded? ${same.request_id ?? same.id} (reference ${same.reference}) has this amount and date. If this is a second payment, send separate: true. Nothing was recorded.`, 409)
 }
 const receipt = await recordReceipt(db, actor, {
  id: accepted.proposal_id, revision: input.revision, currency: input.currency, method: input.method, reference: input.reference,
  receivedOn: input.receivedOn, amount: amount(input.amountCents), requestId: paymentId, consent: true,
 }, input.separate ? undefined : { sql: `NOT EXISTS(SELECT 1 ${twin})`, values: twinValues })
 const applied = input.obligationRef ? await apply(env, actor, accepted, receipt.id, input) : { appliedCents: 0, why: 'No obligationRef was given. The money counts toward the whole agreement.' }
 return { id: accepted.proposal_id, paymentId, receiptId: receipt.id, recorded: true, alreadyRecorded: Boolean(known), ...applied }
}

// The receipt stands even when it cannot be tied to one agreed amount. Say why.
async function apply(env: Bindings, actor: Actor, accepted: any, receiptId: string, input: Record<string, any>) {
 const db = env.DB, ref: string = input.obligationRef, index = Number(ref.split('/').at(-1))
 const schedule = allocationBoundary(accepted), row = schedule?.rows[index]
 const none = (why: string) => ({ appliedCents: 0, why })
 if (!row || row.amountCents <= 0) return none('This agreement has no separate amount to apply to (no schedule, tax, several signers or card collection). The money counts toward the whole agreement.')
 const requestId = 'bill-' + await hash(JSON.stringify([receiptId, ref]))
 const before = await db.prepare('SELECT cents FROM p_payment_allocations WHERE id=?').bind(requestId).first<{ cents: number }>()
 if (before) {
  need(input.applyCents === undefined || input.applyCents === before.cents, `This payment already has ${before.cents} cents applied to ${ref}`, 409)
  return { obligationRef: ref, appliedCents: before.cents }
 }
 const agreementHash = await hash(accepted.snapshot), rowHash = await hash(JSON.stringify(row))
 if (requiresCompletion(row) && !await db.prepare('SELECT 1 FROM p_payment_milestone_events WHERE proposal_id=? AND revision=? AND row_index=? AND agreement_hash=? AND row_hash=?')
  .bind(accepted.proposal_id, accepted.revision, index, agreementHash, rowHash).first())
  return none(`The owner has not recorded “${row.event}” as done. Repeat this exact call afterwards to apply it.`)
 const money = (await db.prepare(`SELECT r.version, r.cents-(SELECT COALESCE(SUM(cents),0) FROM p_payment_allocations WHERE payment_id=r.id)
   -(SELECT COALESCE(SUM(cents),0) FROM p_refunds WHERE payment_id=r.id) AS available,
  (SELECT COALESCE(SUM(cents),0) FROM p_payment_allocations WHERE proposal_id=r.proposal_id AND revision=r.revision AND row_index=?) AS applied
  FROM p_payment_records r WHERE r.id=?`).bind(index, receiptId).first<{ version: number; available: number; applied: number }>())!
 const remainingCents = row.amountCents - money.applied, cents = input.applyCents ?? Math.min(money.available, remainingCents)
 if (cents <= 0 || cents > remainingCents || cents > money.available)
  return none(`${ref} has ${Math.max(0, remainingCents)} cents without a payment applied and this payment has ${Math.max(0, money.available)} cents free. The money still counts toward the whole agreement.`)
 await allocatePayment(env, actor, { id: accepted.proposal_id, requestId, paymentId: receiptId, revision: accepted.revision, currency: accepted.currency,
  agreementHash, rowIndex: index, rowHash, amount: amount(cents), paymentVersion: money.version, remainingCents, consent: true })
 return { obligationRef: ref, appliedCents: cents }
}

/** Record money the billing tool or bank already shows as sent back. Moves nothing. */
export async function recordReturn(env: Bindings, actor: Actor, input: Record<string, any>) {
 const db = env.DB, accepted = await agreementFor(db, actor, input), returnId = paymentRequestId(input.returnId)
 const receipt = await db.prepare('SELECT * FROM p_payment_records WHERE proposal_id=? AND revision=? AND (request_id=? OR id=?)')
  .bind(accepted.proposal_id, accepted.revision, input.paymentId, input.paymentId).first<Receipt>()
 need(receipt, 'That payment is not recorded on this agreement. Record the payment first, then its return.', 409)
 need(receipt.method !== 'stripe', 'This card payment came through the connected Stripe account. A person refunds it there or in Payments.', 409)
 await notFuture(db, input.returnedOn)
 const known = await db.prepare('SELECT 1 FROM p_refunds WHERE id=?').bind(returnId).first()
 const twin = 'FROM p_refunds WHERE payment_id=? AND cents=? AND refunded_on=? AND id<>?', twinValues = [receipt.id, input.amountCents, input.returnedOn, returnId]
 if (!known && !input.separate) {
  const same = await db.prepare(`SELECT id ${twin}`).bind(...twinValues).first<{ id: string }>()
  if (same) fail(`Already recorded? Return ${same.id} has this amount and date. If this is a second return, send separate: true with a reason that tells them apart. Nothing was recorded.`, 409)
 }
 await recordReversal(db, actor, { id: accepted.proposal_id, requestId: returnId, paymentId: receipt.id, revision: accepted.revision, currency: accepted.currency,
  amount: amount(input.amountCents), reason: input.reason, reversedOn: input.returnedOn, consent: true },
  input.separate ? undefined : { sql: `NOT EXISTS(SELECT 1 ${twin})`, values: twinValues })
 return { id: accepted.proposal_id, returnId, paymentId: receipt.request_id ?? receipt.id, receiptId: receipt.id, recorded: true, alreadyRecorded: Boolean(known) }
}
