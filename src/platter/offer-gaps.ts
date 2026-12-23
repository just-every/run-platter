import { offerTax } from './tax-summary'

/** What the owner has set up and this offer goes out without. Said with the request to send it, while it can still be changed. */
export async function offerGaps(db: D1Database, id: string): Promise<string[]> {
 const tax = await offerTax(db, id)
 return tax && 'ratesSavedFor' in tax && tax.ratesSavedFor?.length ? ['No sales tax is on this offer'] : []
}
