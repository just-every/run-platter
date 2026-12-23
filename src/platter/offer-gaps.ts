import { depositPayment } from './deposit-payment'
import { offerTax } from './tax-summary'

/** What the owner has set up and this offer goes out without. Said with the request to send it, while it can still be changed. */
export async function offerGaps(db: D1Database, id: string): Promise<string[]> {
 const [tax, deposit] = await Promise.all([offerTax(db, id, true),depositPayment(db, id)])
 return [
  ...(tax && 'ratesSavedFor' in tax && tax.ratesSavedFor?.length ? ['No sales tax is on this offer'] : []),
  ...(deposit?.online === false && deposit.stripeConnected ? ['The client cannot pay the deposit online: Deposit collection is off'] : []),
 ]
}
