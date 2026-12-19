/** Stripe supplies Unix seconds. Never substitute the time of a link, retry or response. */
export function stripeEventDate(created: unknown): string | null {
 if (typeof created !== 'number' || !Number.isSafeInteger(created) || created <= 0 || created >= Date.UTC(10000, 0) / 1000) return null
 return new Date(created * 1000).toISOString().slice(0, 10)
}
