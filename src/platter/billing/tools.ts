import type { Bindings } from '../../auth.server'
import type { Actor } from '../model'
import { readBilling, shows } from './read'
import { recordPayment, recordReturn } from './record'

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
  description: 'What to bill for signed agreements, and what is paid, due or late. Without id, lists agreements with money open (show: late or all; pass nextAfter as after for more). ' +
   'With id, returns the customer, what the buyer chose, tax already inside the amounts, and every agreed amount with its obligationRef, exact amount, issueOn, dueOn and status. ' +
   'Copy amounts exactly into the billing tool, one charge per obligationRef, and carry the obligationRef there so a retry can be recognised. ' +
   'due means bill now, upcoming means not yet, late means past the agreed date, waiting_for_event means the owner has not recorded the event, no_agreed_date means ask a person when to bill, returned means the money went back: ask a person before billing or chasing it again. ' +
   'Status follows money recorded here. It proves nothing about another tool or a bank. With review true, take limits to finance.',
  inputSchema: schema({ id: string, show: { type: 'string', enum: [...shows], default: 'open' }, after: string }),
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
  : name === 'platter.payments.record' ? recordPayment(env, actor, input) : recordReturn(env, actor, input)
}
