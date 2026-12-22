import type { Bindings } from '../auth.server'
import { cancelPaymentRequest } from './collection'
import { actorById } from './credentials'
import { calendarDate, currentTime, localDate } from './expiry-time'
import { commit, isUnpriced, need, text, type Actor } from './model'
import { changeOf, kinds, latestChange, spread, type ChangeKind } from './agreement-change-model'
import { agreementPosition } from './agreement-position'
import { agreedRows, financeRoles, paymentRequestId } from './payment-allocations'
import { permitted } from './permissions'
import { installationZone } from './reports/report-state'

export const changeScope = 'agreements.change'
const money = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`

type Input = {
 id: string; changeId: string; revision: number; currency: string; kind: ChangeKind
 currentTotalCents: number; newTotalCents: number; agreedOn: string; agreedBy: string; reason: string; obligationRef?: string
}

/**
 * Record what the firm and client already agreed after signing. The signed acceptance stays as it is and the change
 * stands beside it. Nothing is charged, returned or sent. An agent can only record that the client owes less.
 */
export async function recordAgreementChange(env: Bindings, actor: Actor, input: Input) {
 const db = env.DB, agent = actor.role === 'agent'
 if (agent) {
  need(actor.keyId && actor.scopes?.includes(changeScope), 'Recording an agreed change needs a key with ' + changeScope, 403)
  const sponsor = await actorById(db, actor.id)
  need(sponsor && financeRoles.includes(sponsor.role), 'Payment access is required', 403)
 } else need(financeRoles.includes(actor.role), 'Only owner, admins and billing record what a client owes after a change', 403)
 const { id } = await permitted(db, actor, input.id), changeId = paymentRequestId(input.changeId)
 const accepted = await db.prepare(`SELECT a.*,${latestChange('a')} AS change FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id AND p.revision=a.revision AND p.status='accepted'
  WHERE a.proposal_id=?`).bind(id).first<any>()
 need(accepted, 'This proposal is not signed. Revise or withdraw the offer instead.', 409)
 const frozen = JSON.parse(accepted.snapshot), { revision, currency } = accepted
 need(!isUnpriced(frozen), 'This document has no agreed payment', 409)
 need(input.revision === revision && input.currency === currency, `The signed agreement is revision ${revision} in ${currency}. Check the change belongs to it.`, 409)
 need(kinds.includes(input.kind) && (!agent || input.kind !== 'corrected'), 'Choose reduced or cancelled')
 const agreedOn = calendarDate(input.agreedOn), agreedBy = text(input.agreedBy, 'who agreed', 200), reason = text(input.reason, 'the reason', 1000)
 const { currentTotalCents: from, newTotalCents: to, kind } = input
 need(Number.isSafeInteger(to) && to >= 0, 'newTotalCents is the whole new price in cents')

 const previous = await db.prepare('SELECT * FROM p_agreement_changes WHERE id=?').bind(changeId).first<any>()
 if (previous) {
  need(previous.proposal_id === id && previous.revision === revision && previous.kind === kind && previous.previous_cents === from && previous.total_cents === to &&
   previous.agreed_on === agreedOn && previous.agreed_by === agreedBy && previous.reason === reason, 'This change id already names a different change', 409)
  return outcome(env, accepted, changeId, true)
 }
 const last = changeOf(accepted.change), signed = [accepted.deposit_cents, accepted.total_cents - accepted.deposit_cents]
 const rows = agreedRows(frozen, accepted.deposit_cents)?.map(row => row.amountCents)
 const original = frozen.paymentSchedule && rows ? rows : signed, now = last?.amounts ?? original, total = last?.totalCents ?? accepted.total_cents
 need(original.reduce((sum, cents) => sum + cents, 0) === accepted.total_cents, 'The signed schedule does not add up to the signed total. Finance has to settle this one.', 409)
 need(from === total, `The client owes ${money(total, currency)} in all today, not ${money(from, currency)}. Read the agreement again.`, 409)
 if (kind === 'corrected') need(to !== total && to <= accepted.total_cents, `A correction sets another total up to the signed ${money(accepted.total_cents, currency)}. More work needs a change order.`, 409)
 else {
  need(to <= total, `This would raise what the client owes above ${money(total, currency)}. ${agent ? 'Only a person can correct a recorded change' : 'Use a correction'}, and more work needs a change order the client signs.`, 409)
  need(to < total || kind === 'cancelled' && last?.kind !== 'cancelled', `Already recorded: the client owes ${money(total, currency)} in all.`, 409)
  need(kind === 'cancelled' || last?.kind !== 'cancelled', 'This job is already recorded as cancelled. Use kind cancelled for what is kept now.', 409)
  need(to > 0 || kind === 'cancelled', 'Use kind cancelled when nothing is owed any more')
 }
 const zone = await installationZone(db), today = localDate(await currentTime(db), zone)
 need(agreedOn <= today && agreedOn >= localDate(accepted.accepted_at, zone), `Use a date from the signing through today, ${today}`)
 const prefix = [id, revision, currency, ''].join('/'), named = input.obligationRef?.startsWith(prefix) ? input.obligationRef.slice(prefix.length) : undefined
 const index = named === 'deposit' ? 0 : named === 'balance' && !frozen.paymentSchedule ? 1 : named && /^\d+$/.test(named) ? Number(named) : -1
 need(input.obligationRef === undefined || index >= 0 && index < original.length, 'obligationRef is not an agreed amount of this agreement', 409)
 const amounts = spread(original, now, to, input.obligationRef === undefined ? undefined : index)

 await commit(db, actor, [
  db.prepare(`INSERT INTO p_agreement_changes(id,proposal_id,revision,sequence,currency,kind,previous_cents,total_cents,deposit_cents,amounts,agreed_on,agreed_by,reason,recorded_by,recorded_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(changeId, id, revision, (last?.sequence ?? 0) + 1, currency, kind, total, to, amounts[0], JSON.stringify(amounts), agreedOn, agreedBy, reason, actor.id, Date.now()),
  // A person's own step is audited by its form. The entry for an agent names its key.
  ...(agent ? [db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)')
   .bind(crypto.randomUUID(), 'agent:' + actor.keyId, actor.role, 'payment.change', id, Date.now())] : []),
 ], false, { sql: "EXISTS(SELECT 1 FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id AND p.status='accepted' WHERE a.proposal_id=? AND a.revision=? AND a.snapshot=?)", values: [id, revision, accepted.snapshot] })
 return outcome(env, accepted, changeId, false)
}

/** What is true once the change is saved, and what is still a person's to do. */
async function outcome(env: Bindings, accepted: any, changeId: string, alreadyRecorded: boolean) {
 const paymentRequest = await cancelPaymentRequest(env, accepted.proposal_id, accepted.revision)
 const { signedTotalCents, currentTotalCents, remainingCents, owedBackCents, changes } = (await agreementPosition(env.DB, accepted.proposal_id))!
 const next = [
  ...(owedBackCents ? [`${money(owedBackCents, accepted.currency)} was received beyond the new total. A person decides whether to send it back. Record it only once the bank or billing tool shows it left: a refund on a bill made in the billing tool with platter.billing.sync, otherwise with platter.payments.return.`] : []),
  ...(paymentRequest && !paymentRequest.closed ? [paymentRequest.why] : []),
  'Change, credit or void any bill for the old amount in the billing tool. Platter does not do that. For a bill made from platter.billing.read, then bring it back with platter.billing.sync: the same reduction is counted once.',
 ]
 return { id: accepted.proposal_id, changeId, recorded: true, alreadyRecorded, kind: changes.at(-1)!.kind, signedTotalCents, currentTotalCents, ...(changes.at(-1)!.tax ? { currentTax: changes.at(-1)!.tax } : {}), remainingCents, owedBackCents,
  ...(paymentRequest ? { paymentRequest } : {}), next }
}

/** The same step from a person's form, with amounts in the agreement's currency instead of cents. */
export function changeFromForm(env: Bindings, actor: Actor, p: Record<string, unknown>) {
 need(p.consent === true || p.consent === 'yes', 'Confirm that the firm and client agreed this')
 const written = String(p.newTotal ?? '').trim().replace(/[$,\s]/g, '')
 need(/^\d{1,8}(\.\d{1,2})?$/.test(written), 'Enter the whole new total, with at most two decimal places')
 return recordAgreementChange(env, actor, { id: String(p.id), changeId: String(p.requestId), revision: Number(p.revision), currency: String(p.currency), kind: String(p.kind) as ChangeKind,
  currentTotalCents: Number(p.currentTotalCents), newTotalCents: Math.round(Number(written) * 100), agreedOn: String(p.agreedOn), agreedBy: String(p.agreedBy ?? ''), reason: String(p.reason ?? ''),
  ...(p.obligationRef ? { obligationRef: String(p.obligationRef) } : {}) })
}
