import type { Agreement } from '../reports/recorded-revenue'
import type { billFor } from './bill'

type Paid = { receiptId: string; stripePaymentId?: string; stripeChargeId?: string; returns: { returnId: string; amountCents: number; returnedOn: string | null; status: string }[] }

/** The client's payment of the deposit through Platter's own Stripe checkout. The money is in, and no bill for it was ever ready to hand over. */
export const collectedDeposit = (agreement: Agreement) => agreement.receipts.find(receipt => receipt.boundDeposit)

/** The sale as the books take it, with the payment that already settled it. */
export const saleWithPayment = (sale: ReturnType<typeof billFor>, receipt: Agreement['receipts'][number], paid: Paid) => ({ ...sale, payment: {
 id: receipt.id, method: 'card_or_bank_through_stripe', reference: paid.stripePaymentId ?? paid.stripeChargeId ?? null, received_on: receipt.on, amount_cents: receipt.cents,
 ...(receipt.feeCents ? { surcharge_cents: receipt.feeCents } : {}),
 ...(paid.returns.length ? { returns: paid.returns.map(({ returnId, amountCents, returnedOn, status }) => ({ id: returnId, amount_cents: amountCents, returned_on: returnedOn, status })) } : {}),
} })

export const collectedNote = 'Clients paid these deposits through Platter, so no bill is listed for them. The books need each sale and its payment once: read show collected.'
