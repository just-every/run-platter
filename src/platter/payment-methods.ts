import { need, text } from './model'

/** Money that reached the firm outside Platter's own Stripe checkout. `other` always carries its name in plain words. */
export const offlineMethods = ['check', 'wire', 'ach_credit', 'other']
export const isOffline = (method: string) => offlineMethods.includes(method)
type Named = { method: string; method_name?: string | null }
/**
 * The method column's CHECK has no `other`, and rewriting it would lock out older archives (0139). A named receipt
 * stores this value there and is read as `other`: in SQL over p_payment_records r, or on a whole row.
 */
export const storedMethod = (method: string) => method === 'other' ? 'wire' : method
export const methodSql = "CASE WHEN r.method_name IS NULL THEN r.method ELSE 'other' END"
export const readMethod = <T extends Named>(row: T): T => row.method_name ? { ...row, method: 'other' } : row
export const methodLabel = (receipt: Named) => receipt.method === 'other' ? receipt.method_name ?? 'other' : receipt.method
/** The name beside the method, for readers that keep them apart. */
export const namedMethod = (receipt: Named) => receipt.method === 'other' ? { methodName: receipt.method_name ?? null } : {}

/** The sync matches a payment method by its known QuickBooks name. A guess would file the money wrongly. */
export const noBooksMethod = (name: string) => `Platter has no matching QuickBooks method for ${name}, so it sends nothing there. Enter this payment in QuickBooks yourself, then refresh the invoice balance here.`

const listed:[RegExp, string][] = [[/^(paper )?che(ck|que)$/i, 'check'], [/^wire( transfer)?$/i, 'wire'], [/^ach( credit)?$/i, 'ach_credit']]
export function offlineMethod(input: Record<string, unknown>) {
 const method = String(input.method), given = input.methodName === undefined || input.methodName === '' ? undefined : text(input.methodName, 'how it was paid in plain words', 60)
 need(isOffline(method), 'Choose check, wire, ACH credit or other')
 if (method !== 'other') { need(given === undefined, 'methodName goes only with method other'); return { method, methodName: null } }
 need(given && !/[\r\n]/.test(given), 'With method other, say in methodName how it was paid, such as Card terminal, Cash or SEPA transfer')
 need(!/\d([ -]?\d){7,}/.test(given), 'Name only the kind of payment, never a card or account number')
 // The books know these by name, so they keep their own method.
 const own = listed.find(([pattern]) => pattern.test(given))
 need(!own, `Use method ${own?.[1]} for this`)
 return { method, methodName: given }
}

/** Card money settles, and a billing tool reports, days after the client paid. */
const nearDays = 7
type Money = { proposalId: string; cents: number; receivedOn: string; requestId: string; method: string; methodName: string | null; reference: string }
/**
 * Receipts that may be this same money: the amount again on that day, or within a week or with the same reference
 * under another method. A Stripe surcharge is left out of its amount. `person` asks a person at the screen only where
 * one side was not typed there as a check, wire or ACH credit: Stripe’s own, a named other way, or an agent’s record.
 */
export function likelySame({ proposalId, cents, receivedOn, requestId, method, methodName, reference }: Money, person = false) {
 const typed = person && method !== 'other' && method !== 'stripe'
  ? " AND (r.method='stripe' OR r.method_name IS NOT NULL OR EXISTS(SELECT 1 FROM p_audit u WHERE u.subject=r.id AND u.action='payment.record' AND u.actor_role='agent'))" : ''
 const differs = `(${methodSql}<>? OR COALESCE(r.method_name,'')<>? COLLATE NOCASE)`, kind = [method, methodName ?? '']
 return { sql: `FROM p_payment_records r WHERE r.proposal_id=? AND r.request_id IS NOT ? AND r.cents-COALESCE((SELECT c.fee_cents FROM p_collection_intents c WHERE c.id=r.id),0)=?
  AND (${person ? '' : 'r.received_on=? OR '}(${differs} AND (r.received_on IS NULL OR ABS(julianday(r.received_on)-julianday(?))<=${nearDays} OR r.reference=? COLLATE NOCASE)))${typed}`,
  values: [proposalId, requestId, cents, ...(person ? [] : [receivedOn]), ...kind, receivedOn, reference] as unknown[] }
}
export type Twin = Named & { id: string; request_id: string | null; reference: string; received_on: string | null }
export const twinColumns = `r.id,r.request_id,r.reference,${methodSql} AS method,r.method_name,r.received_on`
export const twinWords = (same: Twin) => same.method === 'stripe'
 ? `Already recorded? Platter’s own Stripe payment has this amount, received ${same.received_on ?? 'on a date Stripe has not given'}.`
 : `Already recorded? ${same.request_id ?? same.id} (${methodLabel(same)}, reference ${same.reference}, received ${same.received_on}) has this amount and the same or a near date.`
