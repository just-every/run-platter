import { collectionPolicy } from './collection-policy'
import { isUnpriced, proposal } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'

/** How the client can pay the deposit of an offer that is not out yet. Whoever sends it learns here that it cannot be paid online. */
export async function depositPayment(db: D1Database, id: string) {
 const offer = await proposal(db, id), row = negotiatedView(offer, await pendingNegotiation(db, offer.id))
 if (isUnpriced(row) || !row.deposit_bps || !['draft', 'approved'].includes(row.status)) return undefined
 const { enabled, completion, methods } = await collectionPolicy(db, row.id)
 if (enabled) return { online: true as const, completion, methods }
 const connected = Boolean(await db.prepare("SELECT 1 FROM p_connections WHERE id='workspace:stripe' AND status='connected' AND broken_at IS NULL").first())
 return { online: false as const, stripeConnected: connected, note: 'The client sees the deposit but no way to pay it on the offer. '
  + (row.currency !== 'USD' ? 'Platter collects deposits online in US dollars only.'
   : (connected ? '' : 'The owner or an admin first connects Stripe in Settings. ') + 'To take it by card, the owner or an admin turns on Deposit collection on the proposal before it is sent. It cannot be turned on afterwards. Workspace defaults in Settings turn it on for every new offer.')
  + ' Otherwise put in terms how the firm takes it, with the account details, in the firm’s own words, before the offer goes out. If you were not told them, ask the owner now and wait with the request for review until they answer: an approved offer needs a new approval to change.' }
}
