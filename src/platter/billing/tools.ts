import type { Bindings } from '../../auth.server'
import type { Actor } from '../model'
import { readBilling, shows } from './read'
import { recordPayment, recordReturn } from './record'
import { syncBills } from './sync'

const string = { type: 'string', minLength: 1, maxLength: 200 }
const identifier = { type: 'string', minLength: 1, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' }
const date = { type: 'string', format: 'date', minLength: 10, maxLength: 10 }
const cents = { type: 'integer', minimum: 1, maximum: 1_000_000_000 }
const schema = (properties: Record<string, any>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const agreement = { id: string, revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, currency: { type: 'string', minLength: 3, maxLength: 3 } }
const separate = { type: 'boolean', description: 'Only after a refusal names a record with the same amount and date and you have checked that both are real.' }

export const billingTools = [
 {
  name: 'platter.billing.read', annotations: { readOnlyHint: true },
  description: 'What to bill for signed agreements, and what is paid, credited, due or late. Without id, lists agreements with money open (show: late or all; pass nextAfter as after for more). ' +
   'show: to_bill returns every bill that is ready now. Hand its bills to the billing tool unchanged, all in one call if it takes a list. Each bill has the customer, lines before tax, the tax with its rate and amount, the total the buyer signed and a reference that must stay on it, so one amount is never billed twice. notBilled says why another amount has none. ' +
   'Without due_date, ask a person when it is payable. Without taxable on a line, no tax was signed: ask the company. A different total in the billing tool goes to a person, never round it yourself. ' +
   'With id, returns the customer, what the buyer chose, any discount, the tax already inside the amounts, change orders, and every agreed amount with its obligationRef, exact amount, issueOn, dueOn, status, bill and what the billing tool last said in billed. ' +
   'Use one way to bill each agreement. If Platter collects a deposit by card or issued the invoice through its own QuickBooks or Xero connection, do not bill that amount in another tool. ' +
   'For a billing tool that takes no such list, copy amounts exactly, one charge per obligationRef, and carry the obligationRef there. ' +
   'due means bill now, upcoming means not yet, late means past the agreed date, waiting_for_event means the owner has not recorded the event, no_agreed_date means ask a person when to bill, returned means the money went back: ask a person before billing or chasing it again. ' +
   'Status follows money recorded here. It proves nothing about another tool or a bank. With review true, take limits to finance.',
  inputSchema: schema({ id: string, show: { type: 'string', enum: [...shows], default: 'open' }, after: string }),
 },
 {
  name: 'platter.billing.sync', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description: 'Bring bills, payments, credits and refunds from the billing tool into the signed agreements they belong to, so what is still to come here is true. Pass the billing tool’s records unchanged, for one agreement or for all that changed since syncedUpTo in platter.billing.read. ' +
   'Each record is the whole current state of the bill for one reference, so repeating a call records nothing twice and an older record never replaces a newer one. ' +
   'Returns the new figures per agreement. unresolved lists each record that does not fit and why: nothing of it changes what is still to come until it is settled and sent again. When it asks whether a payment is one already recorded by hand, look at both and answer in decisions. ' +
   'Send only what the billing tool itself shows. Moves no money and messages nobody. For these bills use this instead of platter.payments.record and platter.payments.return.',
  inputSchema: schema({
   billed: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', required: ['reference', 'status', 'currency', 'total_cents'], properties: {
    reference: { ...string, description: 'The obligationRef the bill was made with' }, status: { type: 'string', description: 'proposed, approved, issued or rejected' }, currency: string,
    total_cents: { type: 'integer', description: 'With tax, in the smallest unit, like every amount here' }, tax_cents: { type: 'integer' }, balance_cents: { type: 'integer', description: 'Still open on the bill' },
    as_of: { type: 'integer', description: 'A number that grows with each change to the bill' }, invoice: { description: 'id, number, issue_date, due_date, or null before issue' },
    payments: { type: 'array', items: { type: 'object' }, description: 'id, payment (id of the whole payment), method, reference, received_on, amount_cents for this bill' },
    refunds: { type: 'array', items: { type: 'object' }, description: 'id, payment, reference, returned_on, amount_cents' }, credits: { type: 'array', items: { type: 'object' }, description: 'id, number, on, reason, amount_cents, tax_cents' } } } },
   decisions: { type: 'array', maxItems: 40, items: schema({ payment: { ...string, description: 'The payment id named in unresolved' }, recordedAs: { ...string, description: 'The record here that is the same money, or separate' } }, ['payment', 'recordedAs']) },
  }, ['billed']),
 },
 {
  name: 'platter.payments.record', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description: 'Record on a signed agreement money that the billing tool or bank already shows as received. Never record an invoice, a promise or a pending payment. Moves no money and messages nobody. ' +
   'paymentId is the billing tool’s own payment id: repeating it returns the same receipt. reference is the bank or check reference. obligationRef applies it to that agreed amount, for the whole payment or applyCents of it. ' +
   'Without obligationRef it is applied only when one agreed amount fits, and why otherwise names the choices and who decides. For one payment covering several amounts, repeat with the same details and each obligationRef. For one payment covering several agreements, record each share under paymentId plus a suffix such as -2. appliedCents 0 with why means the receipt is kept but not tied to one amount. ' +
   'Card payments cannot be recorded here: tell finance.',
  inputSchema: schema({ ...agreement, paymentId: identifier, amountCents: cents, method: { type: 'string', enum: ['check', 'wire', 'ach_credit'] }, reference: string, receivedOn: date,
   obligationRef: string, applyCents: cents, separate }, ['id', 'revision', 'currency', 'paymentId', 'amountCents', 'method', 'reference', 'receivedOn']),
 },
 {
  name: 'platter.payments.return', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description: 'Record on a signed agreement money that has already gone back to the buyer, such as a refund paid out or a bounced check. Refunds nothing and messages nobody. ' +
   'returnId is the billing tool’s own refund id: repeating it returns the same record. paymentId is the one used in platter.payments.record. The amount then reads returned, never late: a person decides whether it is owed again.',
  inputSchema: schema({ ...agreement, returnId: identifier, paymentId: identifier, amountCents: cents, reason: { type: 'string', minLength: 1, maxLength: 1000 }, returnedOn: date, separate },
   ['id', 'revision', 'currency', 'returnId', 'paymentId', 'amountCents', 'reason', 'returnedOn']),
 },
]

export const isBillingTool = (name: string) => billingTools.some(tool => tool.name === name)

export function callBillingTool(env: Bindings, actor: Actor, name: string, input: Record<string, any>) {
 return name === 'platter.billing.read' ? readBilling(env.DB, actor, input)
  : name === 'platter.billing.sync' ? syncBills(env, actor, input as Parameters<typeof syncBills>[2])
  : name === 'platter.payments.record' ? recordPayment(env, actor, input) : recordReturn(env, actor, input)
}
