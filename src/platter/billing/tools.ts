import type { Bindings } from '../../auth.server'
import { recordAgreementChange } from '../agreement-changes'
import type { Actor } from '../model'
import { offlineMethods } from '../payment-methods'
import { readBilling, shows } from './read'
import { recordPayment, recordReturn } from './record'

const string = { type: 'string', minLength: 1, maxLength: 200 }
const identifier = { type: 'string', minLength: 1, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' }
const date = { type: 'string', format: 'date', minLength: 10, maxLength: 10 }
const cents = { type: 'integer', minimum: 1, maximum: 1_000_000_000 }
const schema = (properties: Record<string, any>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const agreement = { id: string, revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, currency: { type: 'string', minLength: 3, maxLength: 3 } }
const separate = { type: 'boolean', description: 'Only after a refusal names a record that may be the same money and you have checked that both are real.' }

export const billingTools = [
 {
  name: 'platter.billing.read', annotations: { readOnlyHint: true },
  description: 'What to bill for signed agreements, and what is paid, due or late. Without id, lists agreements with money open (show: late or all; pass nextAfter as after for more). ' +
   'With id, returns the customer, what the buyer chose, tax already inside the amounts, and every agreed amount with its obligationRef, exact amount, issueOn, dueOn and status. ' +
   'Copy amounts exactly into the billing tool, one charge per obligationRef, and carry the obligationRef there so a retry can be recognised. ' +
   'due means bill now, upcoming means not yet, late means past the agreed date, waiting_for_event means the owner has not recorded the event, no_agreed_date means ask a person when to bill, returned means the money went back: ask a person before billing or chasing it again, not_owed means a later change took it off. ' +
   'If the client agreed to pay less after signing, or the job was cancelled, these amounts still count as owed until that is recorded with platter.agreements.change if this grant lists it, or by a person under Payments and refunds. Afterwards amountCents and remainingCents follow the change, signedAmountCents and totalCents stay as signed, currentTotalCents is the whole price now, and overpaidCents is money to give back if a person decides so. ' +
   'Status follows money recorded here. It proves nothing about another tool or a bank. With review true, take limits to finance.',
  inputSchema: schema({ id: string, show: { type: 'string', enum: [...shows], default: 'open' }, after: string }),
 },
 {
  name: 'platter.payments.record', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description: 'Record on a signed agreement money that the billing tool or bank already shows as received. Never record an invoice, a promise or a pending payment. Moves no money and messages nobody. ' +
   'paymentId is the billing tool’s own payment id: repeating it returns the same receipt. reference is the bank, check, terminal or receipt reference.obligationRef applies it to that agreed amount, for the whole payment or applyCents of it. ' +
   'Without obligationRef it is applied only when one agreed amount fits, and why otherwise names the choices and who decides. For one payment covering several amounts, repeat with the same details and each obligationRef. For one payment covering several agreements, record each share under paymentId plus a suffix such as -2. appliedCents 0 with why means the receipt is kept but not tied to one amount. ' +
   'A card payment taken outside Platter (a terminal, a payment link, another processor), cash or a bank transfer outside the US is method other with methodName. Never record a payment through Platter’s own Stripe checkout: it records itself. ' +
   'If a recorded payment may be the same money, it asks and records nothing. The QuickBooks sync has no matching method for other, so a person enters that one in the books.',
  inputSchema: schema({ ...agreement, paymentId: { ...identifier, description: 'The other tool’s own payment id, or your own for a payment that has none, such as a cash receipt number' }, amountCents: cents, method: { type: 'string', enum: offlineMethods, description: 'other for anything that is not a check, a US wire or an ACH credit' },
   methodName: { type: 'string', minLength: 1, maxLength: 60, description: 'Required with method other and only then: how it was paid in plain words, such as Card terminal, Cash or SEPA transfer. Never a card or account number.' }, reference: string, receivedOn: date,
   obligationRef: string, applyCents: cents, separate }, ['id', 'revision', 'currency', 'paymentId', 'amountCents', 'method', 'reference', 'receivedOn']),
 },
 {
  name: 'platter.payments.return', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description: 'Record on a signed agreement money that has already gone back to the buyer, such as a refund paid out or a bounced check. Refunds nothing and messages nobody. ' +
   'returnId is the billing tool’s own refund id: repeating it returns the same record. paymentId is the one used in platter.payments.record. A return alone does not lower the price: the amount then reads returned, never late, and a person decides whether it is owed again. ' +
   'If the job was cancelled or a lower price was agreed, record that too with platter.agreements.change if this grant lists it, or a person does under Payments and refunds, before or after the return.',
  inputSchema: schema({ ...agreement, returnId: identifier, paymentId: identifier, amountCents: cents, reason: { type: 'string', minLength: 1, maxLength: 1000 }, returnedOn: date, separate },
   ['id', 'revision', 'currency', 'returnId', 'paymentId', 'amountCents', 'reason', 'returnedOn']),
 },
 {
  name: 'platter.agreements.change', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description: 'Record that a signed agreement now costs less, or was cancelled: a goodwill credit or credit note, a line taken off, a job cancelled before or after money came in, or cancelled in part. Only what the firm and client already agreed, with the date and who agreed. ' +
   'newTotalCents is the whole price now, tax included, counting what is already paid. It is not the reduction. Signed 288000 with 18000 taken off is 270000. For kind cancelled it is what the firm keeps for the job, or 0. A job cancelled in part goes on, so use reduced. ' +
   'The signed document stays as it is and the change stands beside it. Balances, what to bill, reports and the client’s page then follow the new total, and an open online request for the old deposit is closed or the answer says why not. The client sees the date, who agreed and the amounts, but not the reason. ' +
   'It charges, refunds and messages nobody. Money already paid beyond the new total comes back as owedBackCents: a person decides whether to return it. ' +
   'currentTotalCents is currentTotalCents from platter.billing.read, or totalCents if there is none. Less comes off the last amounts first, or off obligationRef if you name one. changeId is your own id, such as the credit note number: repeating it records nothing twice and tries again to close the online request. It cannot raise a price: more work needs a change order the client signs, and only a person corrects a mistaken change. It works only on an agreement signed in Platter. A document moved in from another product is read-only here: record its change in that product, and keep it here with notes on a new move-in preview of its report.',
  inputSchema: schema({ ...agreement, changeId: identifier, kind: { type: 'string', enum: ['reduced', 'cancelled'] }, currentTotalCents: { ...cents, minimum: 0 }, newTotalCents: { ...cents, minimum: 0 },
   agreedOn: date, agreedBy: { ...string, description: 'Who agreed on both sides, by name. The client sees it.' }, reason: { type: 'string', minLength: 1, maxLength: 1000 }, obligationRef: string },
   ['id', 'revision', 'currency', 'changeId', 'kind', 'currentTotalCents', 'newTotalCents', 'agreedOn', 'agreedBy', 'reason']),
 },
]

export const isBillingTool = (name: string) => billingTools.some(tool => tool.name === name)

export function callBillingTool(env: Bindings, actor: Actor, name: string, input: Record<string, any>) {
 return name === 'platter.billing.read' ? readBilling(env.DB, actor, input)
  : name === 'platter.payments.record' ? recordPayment(env, actor, input)
   : name === 'platter.agreements.change' ? recordAgreementChange(env, actor, input as Parameters<typeof recordAgreementChange>[2]) : recordReturn(env, actor, input)
}
