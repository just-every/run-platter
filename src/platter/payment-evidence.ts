/** Stripe supplies Unix seconds. Never substitute the time of a link, retry or response. */
export function stripeEventDate(created: unknown): string | null {
 if (typeof created !== 'number' || !Number.isSafeInteger(created) || created <= 0 || created >= Date.UTC(10000, 0) / 1000) return null
 return new Date(created * 1000).toISOString().slice(0, 10)
}

/** A successful authorization alone does not establish receipt of the full amount. */
export function paidCharge(charge: Record<string, unknown> | null | undefined) {
 return typeof charge?.id === 'string' && charge.id.trim().length > 0 && charge.id.length <= 200 &&
  charge.paid === true && charge.status === 'succeeded' && typeof charge.currency === 'string' &&
  (charge.captured === undefined || charge.captured === true) &&
  (charge.amount_captured === undefined || charge.amount_captured === charge.amount)
}

/** The firm still holds all of a successful charge: nothing went back to the buyer, and their bank has not contested it. */
export function heldCharge(charge: Record<string, unknown>) {
 return !charge.refunded && !charge.amount_refunded && !charge.disputed
}
