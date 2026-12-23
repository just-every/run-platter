import { netTerms } from './payment-terms'

const percent = { type: 'number', exclusiveMinimum: 0, maximum: 100 }
const name = { type: 'string', minLength: 1, maxLength: 200 }

/** The payment plan an agent may write into a draft. `scheduleInput` checks it, and people approve it with the rest of the offer. */
export const agentPaymentTerms = {
 type: ['object', 'null'], additionalProperties: false, required: ['netDays', 'milestones'],
 description: 'When the one-off part is paid, if the firm does not simply take a share of the whole total at signing. depositFixed is the amount due at signing, up to 2 places, in place of depositPercent. Where the company adds VAT or GST, it includes that tax. ' +
  'milestones share what is left of the one-off amount: label, percent (together 100) and either a date or the event that makes it due, such as "Set-up finished", which a person records in Platter when it happens. netDays, 14, 15 or 30, is how long the client has to pay each milestone and each recurring installment; paymentDays says it for the deposit, which is otherwise due at once. ' +
  'For half of a 900.00 set-up at signing and half when it is done, beside a monthly fee in pricingTables: {"depositFixed":"450.00","netDays":15,"milestones":[{"label":"Second half of set-up","percent":100,"event":"Set-up finished"}]}. Use milestones [] when only the deposit or the days differ. Omit on a revision to keep the plan, null removes it.',
 properties: {
  depositFixed: { type: 'string', pattern: '^[0-9]{1,8}(\\.[0-9]{1,2})?$' }, netDays: { type: 'integer', enum: netTerms },
  milestones: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['label', 'percent'],
   properties: { label: name, percent, event: name, date: { type: 'string', format: 'date', minLength: 10, maxLength: 10 } } } },
 },
}
