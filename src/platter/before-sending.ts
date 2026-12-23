import { collectionPolicy } from './collection-policy'
import { isUnpriced, proposal } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'

/** What a buyer meets after reading the offer, told while its words can still change. Undefined once nothing waits to go out. */
export async function beforeSending(db: D1Database, id: string) {
 const offer = await proposal(db, id), row = negotiatedView(offer, await pendingNegotiation(db, offer.id))
 if (isUnpriced(row) || !['draft', 'approved'].includes(row.status)) return
 const online = (await collectionPolicy(db, id)).enabled
 const expiry = await db.prepare('SELECT mode,period_days AS days,expires_on AS date FROM p_expiry WHERE proposal_id=?').bind(id).first<{ mode: string; days: number | null; date: string | null }>()
 const after = expiry?.mode === 'days' ? `${expiry.days} day${expiry.days === 1 ? '' : 's'} after it is sent` : expiry?.mode === 'date' ? `on ${expiry.date}` : null
 return {
  ...(row.deposit_bps && !online ? { deposit: { payOnline: false,
   note: 'The buyer cannot pay the deposit on their page, and nothing there says how to pay it unless terms or scope does. Put in terms how the firm takes it, with the account details, in the firm’s own words. If you were not told them, ask the owner now and wait with the request for review until they answer: an approved offer needs a new approval to change. A line that says they follow later leaves a buyer who signed waiting for a person.' } } : {}),
  closes: { after, note: (after ? `Unsigned, this offer closes ${after}, and the buyer’s page gives that date.` : 'This offer has no closing date.') + ' A person changes that on the proposal. Ask before it goes out if the firm’s own terms say something else.' },
 }
}
