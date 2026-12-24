import { add } from '../payment-application'
import { namedMethod } from '../payment-methods'
import type { Agreement } from '../reports/recorded-revenue'

const shown = 500

export type Paid = { agreement: Agreement; title: string; customer: { id: string; name: string } }

/**
 * Money that came in between two days, both included, as it is recorded on signed agreements. What went back stands on
 * its own day, also when it was received before. Money without a day is named and never put in a total.
 */
export function moneyReceived(paid: Paid[], from: string, to: string) {
 const inside = (on: string) => on >= from && on <= to, byDay = <Row extends { on: string }>(rows: Row[]) => rows.sort((a, b) => a.on < b.on ? -1 : a.on > b.on ? 1 : 0)
 const all = paid.flatMap(({ agreement: { id, currency, receipts }, title, customer }) => receipts.map(receipt => ({ receipt, about: { id, title, customer, currency } })))
 const payments = byDay(all.flatMap(({ receipt, about }) => receipt.on && inside(receipt.on) ? [{ on: receipt.on, ...about, receiptId: receipt.id, amountCents: receipt.cents, method: receipt.method, ...namedMethod(receipt), ...(receipt.feeCents ? { surchargeCents: receipt.feeCents } : {}) }] : []))
 const returns = all.flatMap(({ receipt, about }) => receipt.refunds.map(refund => ({ refund, about, receipt })))
 const givenBack = byDay(returns.flatMap(({ refund, about, receipt }) => refund.status === 'succeeded' && refund.refundedOn && inside(refund.refundedOn) ? [{ on: refund.refundedOn, ...about, receiptId: receipt.id, amountCents: refund.amountCents, receivedOn: receipt.on }] : []))
 const totals = [...new Set([...payments, ...givenBack].map(row => row.currency))].sort().map(currency => {
  const sum = (rows: { currency: string; amountCents: number }[]) => rows.filter(row => row.currency === currency).map(row => row.amountCents).reduce(add, 0)
  return { currency, payments: payments.filter(row => row.currency === currency).length, receivedCents: sum(payments), givenBackCents: sum(givenBack), netCents: sum(payments) - sum(givenBack) }
 })
 const notCounted = [
  ...all.flatMap(({ receipt, about }) => receipt.on ? [] : [{ ...about, receiptId: receipt.id, amountCents: receipt.cents, why: 'This payment is recorded without the day it came in.' }]),
  ...returns.flatMap(({ refund, about, receipt }) => refund.status === 'succeeded' ? refund.refundedOn ? [] : [{ ...about, receiptId: receipt.id, amountCents: refund.amountCents, why: 'This went back to the client on a day that is not recorded.' }]
   : [{ ...about, receiptId: receipt.id, amountCents: refund.amountCents, why: 'It is not confirmed yet that this went back to the client.' }]),
  ...paid.flatMap(({ agreement: { id, currency, processingCents, mismatch }, title, customer }) => processingCents ? [{ id, title, customer, currency, amountCents: processingCents, why: mismatch ? 'The client paid another sum online than was agreed. A person settles it first.' : 'The client paid online and the bank has not confirmed it.' }] : []),
 ]
 const listed = <Row>(rows: Row[]) => rows.slice(0, shown), left = Math.max(0, payments.length - shown) + Math.max(0, givenBack.length - shown) + Math.max(0, notCounted.length - shown)
 return { from, to, totals, payments: listed(payments), givenBack: listed(givenBack), notCounted: listed(notCounted), ...(left ? { notListed: left } : {}),
  note: 'Give the totals as they stand here and never add amounts up yourself. They hold the payments recorded on agreements signed in Platter. Money on contracts signed elsewhere, such as in the product the company used before, is not in them, even where a note here mentions it: name that beside the total and do not add it.' }
}
