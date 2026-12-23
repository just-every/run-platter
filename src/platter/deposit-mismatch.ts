import { openRequestSql } from './agreement-change-model'
import { heldCharge } from './payment-evidence'

type Sum = { cents: number; currency: string }
/** The accepted total that was asked online and the other sum Stripe reports for it. Nothing is recorded for either. */
export type DepositMismatch = {
 askedCents: number; askedCurrency: string; reportedCents: number; reportedCurrency: string; seenAt: number; next: string
 /** Stripe's own id, for whoever records money by hand. */
 stripePaymentId?: string
}

/**
 * What Stripe reported is a line in the audit log and no money, so no reader can count it. Its id starts with the
 * payment's own and ends with the moment Stripe was asked, so the last answer stands however late a line is written.
 */
const other = 'payment.mismatch.', same = 'payment.matched'
const lastSeen = (i: string) => `(SELECT e.action||'.'||e.occurred_at FROM p_audit e WHERE e.id>${i}.id||':sum:' AND e.id<${i}.id||':sum;' ORDER BY e.id DESC LIMIT 1)`
/** True while the request is open and Stripe's last answer named another sum. */
export const mismatchedSql = (i: string) => `(${openRequestSql(i)} AND COALESCE(${lastSeen(i)} LIKE '${other}%',0))`
/** The mismatch of one p_collection_intents row as JSON, or null. Read it with mismatchOf. */
export const mismatchSql = (i: string) => `CASE WHEN ${mismatchedSql(i)} THEN json_object('cents',${i}.cents,'currency',${i}.currency,'payment',${i}.provider_intent,'seen',${lastSeen(i)}) END`

const zeroDecimal = /^(BIF|CLP|DJF|GNF|JPY|KMF|KRW|MGA|PYG|RWF|VND|VUV|XAF|XOF|XPF)$/, threeDecimal = /^(BHD|JOD|KWD|OMR|TND)$/
/** Stripe counts in each currency's smallest unit, which is not always a hundredth. */
export const sumText = (cents: number, currency: string) => {
 const digits = zeroDecimal.test(currency) ? 0 : threeDecimal.test(currency) ? 3 : 2
 return (cents / 10 ** digits).toFixed(digits) + ' ' + currency
}

export function mismatchOf(value: string | null | undefined, withPaymentId = false): DepositMismatch | null {
 if (!value) return null
 const { cents, currency, payment, seen } = JSON.parse(value), [reported, unit, at] = seen.slice(other.length).split('.')
 const reportedCurrency = unit.toUpperCase(), id = withPaymentId ? payment : 'its Stripe payment id'
 return { askedCents: cents, askedCurrency: currency, reportedCents: Number(reported), reportedCurrency, seenAt: Number(at), ...(withPaymentId ? { stripePaymentId: payment } : {}),
  next: Number(reported) === 0 ? `Nothing is recorded. The buyer’s bank contests this payment, so the firm does not hold it now. Do not record it, and do not ask the buyer for it again yet. The owner answers the dispute in Stripe. ${reportedCurrency === currency
   ? `Only if the firm wins, record by hand the sum Stripe then holds, with method other and ${id} as the reference, and this notice ends` : `Money in another currency cannot be recorded here`}. This deposit cannot be paid online again.` : `Nothing is recorded. Do not ask the buyer for it again yet. The owner opens this payment in Stripe. ${reportedCurrency === currency
   ? `To keep the money, record by hand the sum Stripe holds, with method other and ${id} as the reference, and this notice ends. To give it back, refund it` : `Money in another currency cannot be recorded here, so refund it`
  } in full there, or cancel it there if it is unpaid: this notice ends within a day. This deposit cannot be paid online again, so agree another way to pay what is still due.` }
}

const sum = (cents: unknown, currency: unknown): Sum | null =>
 Number.isSafeInteger(cents) && typeof currency === 'string' && /^[a-z]{3}$/.test(currency) ? { cents: cents as number, currency } : null

/** The first sum Stripe states for this payment that is not the accepted one: what it took, then what it asks. */
export function otherSum(saved: { cents: number; currency: string; provider_intent: string }, intent: any): Sum | null {
 const charge = intent.latest_charge
 const taken = intent.status !== 'succeeded' ? [] : [
  charge?.paid === true && (charge.payment_intent ?? intent.id) === intent.id ? sum(charge.amount_captured ?? charge.amount, charge.currency) : null,
  sum(intent.amount_received, intent.currency),
 ]
 const found = [...taken, sum(intent.amount, intent.currency)].find(x => x && (x.cents !== saved.cents || x.currency !== saved.currency.toLowerCase())) ?? null
 // A person records by hand the sum named here, so it is what the firm still holds: without what went back, and nothing while the bank contests it.
 if (!found || !taken[0] || heldCharge(charge)) return found
 return { ...taken[0], cents: charge.disputed ? 0 : taken[0].cents - charge.amount_refunded }
}

/** Stripe has nothing of it any more, and never will: it was cancelled, or all of it went back. */
export const nothingHeld = (intent: any) => intent.status === 'canceled' || intent.status === 'succeeded' && intent.latest_charge?.refunded === true

/** Keep what Stripe answered when it was asked at `asked`. The same answer again adds nothing, and an older one never hides a newer. */
export async function noteSum(db: D1Database, intentId: string, found: Sum | null, asked: number) {
 const action = found ? `${other}${found.cents}.${found.currency}` : same
 await db.prepare(`INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at)
  SELECT i.id||':sum:'||?4,'scheduler','owner',?2,i.proposal_id,?1 FROM p_collection_intents i
  WHERE i.id=?3 AND ${found ? `${openRequestSql('i')} AND i.updated_at<=?1 AND COALESCE(${lastSeen('i')},'') NOT LIKE ?2||'.%'` : mismatchedSql('i')}
  ON CONFLICT(id) DO NOTHING`).bind(asked, action, intentId, String(asked)).run()
}

/** The open mismatches of these offers, by offer. */
export async function depositMismatches(db: D1Database, ids: string[], withPaymentId: boolean) {
 const { results } = await db.prepare(`SELECT i.proposal_id AS id,${mismatchSql('i')} AS mismatch FROM p_collection_intents i JOIN p_acceptances a ON a.proposal_id=i.proposal_id AND a.revision=i.revision
  WHERE i.proposal_id IN (SELECT value FROM json_each(?)) AND ${mismatchedSql('i')}`).bind(JSON.stringify(ids)).all<{ id: string; mismatch: string }>()
 return new Map(results.map(row => [row.id, mismatchOf(row.mismatch, withPaymentId)!]))
}

/** Money recorded by hand under Stripe's own payment id is the money that did not fit, so the online request is over. */
export const settledByHand = (db: D1Database, proposalId: string, revision: number, reference: string) =>
 db.prepare(`UPDATE p_collection_intents AS i SET status='canceled',updated_at=? WHERE i.proposal_id=? AND i.revision=? AND i.provider_intent=? AND ${mismatchedSql('i')}`)
  .bind(Date.now(), proposalId, revision, reference)
