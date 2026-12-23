import { isUnpriced, proposal } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'

/** When an offer that is not out yet will close unsigned, told while a person can still change it. Undefined once nothing waits to go out. */
export async function closingDate(db: D1Database, id: string) {
 const offer = await proposal(db, id), row = negotiatedView(offer, await pendingNegotiation(db, offer.id))
 if (isUnpriced(row) || !['draft', 'approved'].includes(row.status)) return undefined
 const expiry = await db.prepare('SELECT mode,period_days AS days,expires_on AS date FROM p_expiry WHERE proposal_id=?').bind(id).first<{ mode: string; days: number | null; date: string | null }>()
 const after = expiry?.mode === 'days' ? `${expiry.days} day${expiry.days === 1 ? '' : 's'} after it is sent` : expiry?.mode === 'date' ? `on ${expiry.date}` : null
 return { after, note: (after ? `Unsigned, this offer closes ${after}, at the start of that day, and the buyer’s page names the day before as the last day to accept.` : 'This offer has no closing date.') + ' A person changes that on the proposal, under Expiry and reopening. Ask before it goes out if the firm’s own terms say something else.' }
}
