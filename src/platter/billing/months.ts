import { add } from '../payment-application'

const ahead = 24

type Row = { kind: string; label: string; status: string; dueOn: string | null; remainingCents: number; returnedCents: number; processingCents?: number }
type Fee = { label: string; interval: string; amountCents: number; term: number; startsOn: string; renewalOn: string }
export type Signed = { title: string; customer: { id: string; name: string }; summary: { id: string; currency: string; review: boolean; remainingCents: number; currentTotalCents?: number }; rows: Row[]; fees: Fee[] }
type Month = { month: string; currency: string; openCents: number; repeatingCents: number; agreements: { id: string; openCents: number }[] }

/**
 * What signed agreements still bring in, by the month each open amount falls due.
 * Money without a date, late, on its way, sent back or under review is never put in a month.
 */
export function moneyByMonth(signed: Signed[], today: string) {
 const months = new Map<string, Month>(), others = new Map<string, Record<string, number | string>>()
 const other = (currency: string, name: string, cents: number) => {
  const row = others.get(currency) ?? { currency, lateCents: 0, processingCents: 0, noDateCents: 0, returnedCents: 0, reviewCents: 0, laterCents: 0 }
  row[name] = add(Number(row[name]), cents)
  others.set(currency, row)
 }
 const [year, first] = today.split('-').map(Number), last = new Date(Date.UTC(year, first - 1 + ahead - 1, 1)).toISOString().slice(0, 7)
 for (const { summary: { id, currency, review, remainingCents }, rows } of signed) {
  if (review) { other(currency, 'reviewCents', remainingCents); continue }
  for (const row of rows) {
   const processing = row.processingCents ?? 0, open = row.remainingCents - row.returnedCents - processing
   if (row.returnedCents) other(currency, 'returnedCents', row.returnedCents)
   if (processing) other(currency, 'processingCents', processing)
   if (!open) continue
   const month = row.dueOn?.slice(0, 7)
   if (row.status === 'late') other(currency, 'lateCents', open)
   else if (!month) other(currency, 'noDateCents', open)
   else if (month > last) other(currency, 'laterCents', open)
   else {
    const key = month + currency, found: Month = months.get(key) ?? { month, currency, openCents: 0, repeatingCents: 0, agreements: [] }
    found.openCents = add(found.openCents, open)
    if (row.kind === 'recurring') found.repeatingCents = add(found.repeatingCents, open)
    const mine = found.agreements.find(a => a.id === id)
    if (mine) mine.openCents = add(mine.openCents, open)
    else found.agreements.push({ id, openCents: open })
    months.set(key, found)
   }
  }
 }
 return {
  months: [...months.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, month]) => month),
  notInAMonth: [...others.values()].sort((a, b) => a.currency < b.currency ? -1 : 1),
  repeating: signed.flatMap(({ title, customer, summary, fees }) => fees.map(fee => ({ id: summary.id, title, customer, currency: summary.currency, label: fee.label, interval: fee.interval, signedCents: fee.amountCents, payments: fee.term, from: fee.startsOn, endsBefore: fee.renewalOn,
   ...(summary.currentTotalCents === undefined ? {} : { changedAfterSigning: true }) }))),
  note: 'Agreed, not received. Only offers signed here are counted. A deal signed in another product, records brought over by a move-in included, is not in these figures: ask the owner which of those still run.',
 }
}
