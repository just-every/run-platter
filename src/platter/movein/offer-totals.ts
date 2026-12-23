export type OfferTotals = Record<string, { documents: number; withoutTotal: number; amounts: Record<string, { documents: number; cents: number }> }>
/** Offers counted by where they stand, with their money by currency. */
export function offerTotals(offers: { state: string; cents: number | null; currency: string }[]) {
 const totals: OfferTotals = {}
 for (const offer of offers) {
  const total = totals[offer.state] ??= { documents: 0, withoutTotal: 0, amounts: {} }
  total.documents++
  if (offer.cents === null) { total.withoutTotal++; continue }
  const amount = total.amounts[offer.currency] ??= { documents: 0, cents: 0 }
  amount.documents++; amount.cents += offer.cents
 }
 return totals
}
