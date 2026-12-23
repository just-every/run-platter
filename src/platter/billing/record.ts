import type { Bindings } from '../../auth.server'
import { latestChange } from '../agreement-change-model'
import { agreementPosition } from '../agreement-position'
import { mismatchedSql } from '../deposit-mismatch'
import { localDate, currentTime } from '../expiry-time'
import { fail, hash, need, type Actor } from '../model'
import { allocatableRows, allocatePayment, financeRoles, paymentRequestId, requiresCompletion, takesAllotment } from '../payment-allocations'
import { obligationRef } from '../payment-application'
import { likelySame, offlineMethod, twinColumns, twinWords, type Twin } from '../payment-methods'
import { upFrontLabel } from '../payment-terms'
import { recordReceipt, recordReversal } from '../payments'
import { permitted } from '../permissions'
import { actorById } from '../credentials'
import { installationZone } from '../reports/report-state'
import { stageIndex } from './bill'
import { recordScope } from './read'

type Receipt = { id: string; proposal_id: string; request_id: string | null; method: string; cents: number; version: number; reference: string }

const amount = (cents: number) => (cents / 100).toFixed(2)

export async function recorder(db: D1Database, actor: Actor) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes(recordScope), 'Recording payments needs a key with payments.record', 403)
 const sponsor = await actorById(db, actor.id)
 need(sponsor && financeRoles.includes(sponsor.role), 'Payment access is required', 403)
}

export async function agreementFor(db: D1Database, actor: Actor, input: Record<string, any>) {
 await recorder(db, actor)
 const { id } = await permitted(db, actor, input.id)
 const accepted = await db.prepare(`SELECT a.*,${latestChange('a')} AS change,EXISTS(SELECT 1 FROM p_collection_policy c WHERE c.proposal_id=a.proposal_id) AS collection
  FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id AND p.revision=a.revision AND p.status='accepted' WHERE a.proposal_id=?`).bind(id).first<any>()
 need(accepted, 'This proposal is not signed, so no payment can belong to it', 409)
 need(accepted.revision === input.revision && accepted.currency === input.currency,
  `The signed agreement is revision ${accepted.revision} in ${accepted.currency}. Check the payment belongs to it.`, 409)
 return accepted
}

export async function notFuture(db: D1Database, day: string) {
 const today = localDate(await currentTime(db), await installationZone(db))
 need(day <= today, `Use a date up to today, ${today}`)
}

/**
 * A deposit paid online is Platter's own to record. A bank or billing tool shows the same money, often days after Stripe
 * made the charge, so the same date cannot be what tells them apart. Says what it may repeat, or nothing.
 */
export async function onlineDeposit(db: D1Database, accepted: any, cents: number, receivedOn: string) {
 const found = await db.prepare(`SELECT i.status,r.id,r.received_on FROM p_collection_intents i LEFT JOIN p_payment_records r ON r.id=i.id
  WHERE i.proposal_id=?1 AND i.revision=?2 AND (i.deposit_cents=?3 OR i.cents=?3)
   AND (i.status='processing' AND NOT ${mismatchedSql('i')} OR i.status='succeeded' AND ?4 BETWEEN r.received_on AND date(r.received_on,'+14 days'))`)
  .bind(accepted.proposal_id, accepted.revision, cents, receivedOn).first<{ status: string; id: string | null; received_on: string | null }>()
 if (!found) return null
 return found.id ? { id: found.id, why: `Already recorded? Platter recorded the online deposit of this amount itself as ${found.id}, charged ${found.received_on}.` }
  : { id: null, why: 'The buyer paid a deposit of this amount online and the bank has not confirmed it. Platter records it by itself when it clears.' }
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
 const twin = likelySame({ proposalId: accepted.proposal_id, cents: input.amountCents, receivedOn: input.receivedOn, requestId: paymentId, ...offlineMethod(input), reference: input.reference })
 if (!known && !input.separate) {
  const same = await db.prepare(`SELECT ${twinColumns} ${twin.sql}`).bind(...twin.values).first<Twin>()
  if (same) fail(`${twinWords(same)} Check whether it is the same money. If this is a second payment, send separate: true. Nothing was recorded.`, 409)
  // A bank and a billing tool often put different days on the same money.
  const billed = await db.prepare(`SELECT reference,received_on FROM p_payment_records WHERE proposal_id=? AND cents=? AND request_id LIKE 'bill-%' AND received_on BETWEEN date(?3,'-14 days') AND date(?3,'+14 days')`)
   .bind(accepted.proposal_id, input.amountCents, input.receivedOn).first<{ reference: string; received_on: string }>()
  if (billed) fail(`Already recorded? The billing tool’s payment of this amount is here, dated ${billed.received_on} (reference ${billed.reference}). If this is a second payment, send separate: true. Nothing was recorded.`, 409)
  // An amount named for a later stage is clearly other money.
  const online = /\/(0|deposit)$/.test(input.obligationRef ?? '/0') ? await onlineDeposit(db, accepted, input.amountCents, input.receivedOn) : null
  if (online) fail(`${online.why} If this is other money, send separate: true. Nothing was recorded.`, 409)
 }
 const receipt = await recordReceipt(db, actor, {
  id: accepted.proposal_id, revision: input.revision, currency: input.currency, method: input.method, methodName: input.methodName, reference: input.reference,
  receivedOn: input.receivedOn, amount: amount(input.amountCents), requestId: paymentId, consent: true,
 }, input.separate ? undefined : { sql: `NOT EXISTS(SELECT 1 ${twin.sql})`, values: twin.values })
 const applied = input.obligationRef ? await apply(env, actor, accepted, receipt.id, input) : await applyOnlyFit(env, actor, accepted, receipt.id, input)
 return { id: accepted.proposal_id, paymentId, receiptId: receipt.id, recorded: true, alreadyRecorded: Boolean(known), ...applied }
}

/** What the person deciding reads beside the amount: which part of the payment this call allots, and to what. */
export async function paymentPart(db: D1Database, input: Record<string, any>): Promise<string[]> {
 const accepted = await db.prepare(`SELECT a.*,${latestChange('a')} AS change,EXISTS(SELECT 1 FROM p_collection_policy c WHERE c.proposal_id=a.proposal_id) AS collection FROM p_acceptances a WHERE a.proposal_id=?`).bind(input.id).first<any>()
 if (!accepted) return []
 const known = await db.prepare(`SELECT cents-(SELECT COALESCE(SUM(cents),0) FROM p_payment_allocations WHERE payment_id=r.id)-(SELECT COALESCE(SUM(cents),0) FROM p_refunds WHERE payment_id=r.id) AS free
  FROM p_payment_records r WHERE r.proposal_id=? AND r.request_id=?`).bind(input.id, input.paymentId).first<{ free: number }>()
 const same = known ? ['This payment is already recorded once. No second payment is added.'] : []
 if (!input.obligationRef) return same
 const agreed = allocatableRows(accepted), index = stageIndex(input.obligationRef), row = agreed?.rows[index]
 if (!row) return [...same, 'For the agreement as a whole: the amount named has no date or cannot take payments one by one.']
 const applied = (await db.prepare('SELECT COALESCE(SUM(cents),0) AS cents FROM p_payment_allocations WHERE proposal_id=? AND revision=? AND row_index=?').bind(input.id, accepted.revision, index).first<number>('cents'))!
 const cents = input.applyCents ?? Math.min(known?.free ?? input.amountCents, Math.max(0, agreed!.owed[index] - applied))
 const label = row.kind === 'deposit' ? upFrontLabel(row.amountCents, accepted.total_cents) : row.label, code = accepted.currency
 const when = row.date ? new Date(row.date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : row.event === 'Acceptance' ? 'due on signing' : row.event
 return [`${code} ${amount(cents)} of it for ${label}, ${when} (${code} ${amount(agreed!.owed[index])} agreed)`, ...same]
}

/** Why no payment can be applied to one amount of this agreement, in its own case. */
function untied(accepted: any) {
 const frozen = JSON.parse(accepted.snapshot)
 const cause = accepted.collection ? 'its deposit is collected on the offer itself' : frozen.recipient_plan?.length ? 'several people signed it' : takesAllotment(frozen) ? 'it has no deposit or schedule' : 'it has sales tax'
 return `No payment is applied to one amount of this agreement, because ${cause}. The money counts toward the whole agreement, and nobody has to do more.`
}

/** Without a named amount, apply the payment only where one agreed amount can be meant. Otherwise name the choices and who decides. */
async function applyOnlyFit(env: Bindings, actor: Actor, accepted: any, receiptId: string, input: Record<string, any>) {
 const db = env.DB, agreed = allocatableRows(accepted), none = (why: string) => ({ appliedCents: 0, why })
 if (!agreed) return none(untied(accepted))
 const refOf = (index: number) => obligationRef(accepted.proposal_id, accepted.revision, accepted.currency, agreed.scheduled ? index : null)
 const [mine, all, receipt] = await db.batch<any>([
  db.prepare('SELECT row_index,cents FROM p_payment_allocations WHERE payment_id=? ORDER BY allocated_at,id').bind(receiptId),
  db.prepare('SELECT row_index,SUM(cents) AS cents FROM p_payment_allocations WHERE proposal_id=? AND revision=? GROUP BY row_index').bind(accepted.proposal_id, accepted.revision),
  db.prepare(`SELECT cents-(SELECT COALESCE(SUM(cents),0) FROM p_refunds WHERE payment_id=r.id) AS free,
   EXISTS(SELECT 1 FROM p_payment_records WHERE proposal_id=r.proposal_id AND method='stripe') AS card FROM p_payment_records r WHERE id=?`).bind(receiptId),
 ])
 if (mine.results.length) return { ...(mine.results.length === 1 ? { obligationRef: refOf(mine.results[0].row_index) } : {}),
  appliedCents: mine.results.reduce((sum: number, row: any) => sum + row.cents, 0) }
 const { free, card } = receipt.results[0]
 const open = agreed.rows.map((row, index) => ({ ref: refOf(index), label: row.label,
  cents: (row.date || row.event) ? agreed.owed[index] - (all.results.find((x: any) => x.row_index === index)?.cents ?? 0) : 0 })).filter(row => row.cents > 0)
 // The balance of an unscheduled agreement has no date and cannot be applied to, but the money may be meant for it.
 const balance = agreed.scheduled ? 0 : agreed.owed[1] ?? accepted.total_cents - accepted.deposit_cents
 if (balance > 0) open.push({ ref: '', label: 'the undated balance', cents: balance })
 const counts = 'The money already counts toward the whole agreement.'
 if (!open.some(row => row.ref)) return none(`No agreed amount is open to apply this payment to. ${counts}`)
 const exact = open.filter(row => row.cents === free), only = exact.length === 1 ? exact[0] : !exact.length && open.length === 1 && free <= open[0].cents ? open[0] : undefined
 // A card payment may already cover the deposit without an allocation.
 if (only?.ref && free > 0 && !card) return apply(env, actor, accepted, receiptId, { ...input, obligationRef: only.ref })
 return none(`More than one use fits, or none exactly: ${open.map(row => `${row.label} ${amount(row.cents)}${row.ref ? ` (${row.ref})` : ''}`).join(', ')}. ` +
  `Ask the owner, an administrator or billing which one this payment is for. Then repeat this exact call with its obligationRef. ${counts}`)
}

// The receipt stands even when it cannot be tied to one agreed amount. Say why.
export async function apply(env: Bindings, actor: Actor, accepted: any, receiptId: string, input: Record<string, any>) {
 const db = env.DB, ref: string = input.obligationRef, agreed = allocatableRows(accepted), last = ref.split('/').at(-1)!
 const index = agreed && !agreed.scheduled && last === 'deposit' ? 0 : agreed?.scheduled ? Number(last) : NaN, row = agreed?.rows[index]
 const none = (why: string) => ({ appliedCents: 0, why })
 if (!row || row.amountCents <= 0) return none(agreed ? 'This amount has no agreed date or event, so a payment cannot be applied to it. The money counts toward the whole agreement.' : untied(accepted))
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
 const remainingCents = agreed!.owed[index] - money.applied, cents = input.applyCents ?? Math.min(money.available, remainingCents)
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
 const { remainingCents } = (await agreementPosition(db, accepted.proposal_id))!
 return { id: accepted.proposal_id, returnId, paymentId: receipt.request_id ?? receipt.id, receiptId: receipt.id, recorded: true, alreadyRecorded: Boolean(known), remainingCents,
  ...(remainingCents ? { next: `${accepted.currency} ${amount(remainingCents)} still reads as owed. If the job was cancelled or a lower price was agreed, record that with platter.agreements.change if this grant lists it, or a person does under Payments and refunds. Otherwise a person decides whether this money is owed again.` } : {}) }
}
