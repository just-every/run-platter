import type { Bindings } from '../auth.server'
import { highestTotal } from './approvals'
import { currentTime } from './expiry-time'
import { clientLocale, retireInvitations } from './locales'
import { commit, exact, need, type Actor } from './model'
import { permitted, senders } from './permissions'
import { paymentTerms } from './payment-terms'
import { recipientPlan } from './recipients'
import { packageTotal } from './taxes'

/** Closing the client's link is more than suggesting a change, so an agent needs a permission of its own. Only a Business grants it. */
export const holdScope = 'offers.hold'

/** Someone stopped signing on the revision the client has. Its link is closed and no other was made since.
 * It needs no mark of its own, so an earlier version of Platter reads it as a closed link and lets nobody sign either. */
export const heldSql = (p = 'p') => `(${p}.status='sent' AND NOT EXISTS(SELECT 1 FROM p_withdrawals hw WHERE hw.proposal_id=${p}.id AND hw.revision=${p}.revision)
 AND NOT EXISTS(SELECT 1 FROM p_shares hs WHERE hs.proposal_id=${p}.id) AND EXISTS(SELECT 1 FROM p_replaced_links hl WHERE hl.proposal_id=${p}.id AND hl.revision=${p}.revision))`
export const isHeld = async (db: D1Database, id: string) => Boolean(await db.prepare(`SELECT 1 FROM p_proposals p WHERE p.id=? AND ${heldSql()}`).bind(id).first())

const amount = (currency: string, cents: number) => `${currency} ${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
type Retainer = { bps: number; months: number }
/** As the payment schedule works each retainer payment out. */
const monthly = (option: any, retainer: Retainer) => Math.round(packageTotal(option) * retainer.bps / 10000)
/** Everything the buyer agrees to pay for one package without optional items: the whole term of its fees, and every payment of a separate retainer. */
export const wholePrice = (option: any, retainer?: Retainer | null): number => packageTotal(option) + (retainer ? monthly(option, retainer) * retainer.months : 0)
/** Each package at the price the buyer reads. An approval weighs the most the offer could come to, so a higher amount says what it is. */
export function offeredPrices({ options, currency, cents, retainer }: { options: any[]; currency: string; cents: number; retainer?: Retainer | null }) {
 const whole = options.map(option => wholePrice(option, retainer))
 const prices = options.map((option, i) => `${String(option.label).slice(0, 80)}: ${amount(currency, whole[i]!)}` + (retainer
  ? ` (${amount(currency, packageTotal(option))} and ${retainer.months} monthly retainer payment${retainer.months === 1 ? '' : 's'} of ${amount(currency, monthly(option, retainer))})` : ''))
 return { prices, ...(cents > Math.max(0, ...whole)
  ? { most: `The amount, ${amount(currency, cents)}, is not the price offered. It is the most this offer could come to, with every optional item and before any discount` } : {}) }
}

export type ClientOffer = {
 /** The revision the client was sent, and whether they can sign it now. */
 revision: number; canSign: boolean; state: 'open' | 'stopped' | 'expired' | 'withdrawn' | 'no_link'
 prices: string[]; most?: string; says: string; howToStop?: string
}
/** While a changed offer waits, or signing is stopped: what the client can still sign, and at what sum. An offer stands until the firm takes it back. */
export async function clientOffers(db: D1Database, ids: string[], actor?: Actor): Promise<Map<string, ClientOffer>> {
 if (!ids.length) return new Map()
 const at = await currentTime(db), rows = (await db.prepare(`SELECT p.id,p.revision,p.options,p.currency,p.payment_terms,n.revision AS next,
   COALESCE(e.deadline_at<=?,0) AS expired,EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision) AS withdrawn,
   EXISTS(SELECT 1 FROM p_shares s WHERE s.proposal_id=p.id AND s.revision=p.revision) AS live,${heldSql()} AS held
  FROM p_proposals p LEFT JOIN p_negotiations n ON n.proposal_id=p.id LEFT JOIN p_expiry e ON e.proposal_id=p.id
  WHERE p.status='sent' AND p.id IN (SELECT value FROM json_each(?))`).bind(at, JSON.stringify(ids)).all<any>()).results
 return new Map(rows.filter(row => row.next !== null || row.held).map(row => {
  const options = JSON.parse(row.options), { revision, currency } = row, next = `revision ${row.next}`
  const state = row.withdrawn ? 'withdrawn' : row.held ? 'stopped' : !row.live ? 'no_link' : row.expired ? 'expired' : 'open'
  const { prices, most } = offeredPrices({ options, currency, cents: Number(highestTotal(options, row)), retainer: paymentTerms(row)?.retainer })
  const says = { open: `Until ${next} is sent, the client can still sign revision ${revision}${prices.length ? ' at its price: ' + prices.join('; ') : ''}.${most ? ' ' + most + '.' : ''}`,
   stopped: row.next === null ? `Signing is stopped and no new version is waiting. The client can sign nothing until a person sends a fresh client link to revision ${revision}, prepares a new version or withdraws the offer.`
    : `Signing is stopped. The client cannot sign revision ${revision} and reads that a new version is coming, until ${next} is sent.`,
   expired: `Revision ${revision} has expired, so the client can sign nothing until ${next} is sent.`,
   withdrawn: `Revision ${revision} is withdrawn, so the client can sign nothing until ${next} is sent.`,
   no_link: `The client has no working link to revision ${revision}, so they can sign nothing until ${next} is sent.` }[state]
  return [row.id, { revision, canSign: state === 'open', state, prices, ...(most ? { most } : {}), says,
   ...(state === 'open' && actor?.role === 'agent' ? { howToStop: `If the client must not sign revision ${revision} any more, a person stops signing on the proposal page, or an agent with the ${holdScope} permission uses platter.offers.hold. Otherwise it stands.` } : {}) }]
 }))
}
export const clientOffer = async (db: D1Database, id: string, actor?: Actor) => (await clientOffers(db, [id], actor)).get(id)

/** Where the closed links went. A corrected or replaced address is kept only on the link, so the email that carried it says. */
export async function heldRecipients(db: D1Database, row: any): Promise<{ email: string; client_locale: string }[]> {
 if (!await isHeld(db, row.id)) return []
 const locale = clientLocale(row), plan = recipientPlan(row)
 if (plan.length) return plan.flatMap(person => person.email ? [{ email: person.email, client_locale: locale }] : [])
 const sent = await db.prepare(`SELECT m.recipient AS email,COALESCE(l.client_locale,?) AS client_locale FROM p_mail m JOIN p_replaced_links l ON l.proposal_id=m.proposal_id AND l.revision=? AND instr(m.body,l.token)>0
  WHERE m.proposal_id=? ORDER BY m.created_at DESC,m.rowid DESC LIMIT 1`).bind(locale, row.revision, row.id).first<{ email: string; client_locale: string }>()
 // A link passed on by hand left no email. A change order goes to whoever signed the agreement.
 const client = sent ?? await db.prepare('SELECT COALESCE((SELECT a.email FROM p_change_orders o JOIN p_acceptances a ON a.proposal_id=o.agreement_id WHERE o.proposal_id=?),c.email) AS email,? AS client_locale FROM p_clients c WHERE c.id=?').bind(row.id, locale, row.client_id).first<{ email: string; client_locale: string }>()
 return client ? [client] : []
}

/** Everything that would refuse the stop, read before a person is asked and again in the write. */
export async function checkHold(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 const db = env.DB, agent = actor.role === 'agent'
 need(agent ? actor.keyId && actor.scopes?.includes(holdScope) : senders.includes(actor.role), agent ? 'No grant for this action' : 'Only a person who may send or withdraw this offer stops signing', 403)
 const row = await permitted(db, actor, input.id, agent ? 'view' : 'send')
 need(!agent || row.sales_owner_id === actor.id, 'Another person sells this offer. They decide whether to stop signing.', 403)
 exact(row, input)
 need(row.status === 'sent', row.status === 'accepted' ? 'The client has already signed. Nothing was stopped.' : 'Only an open offer the client has can be stopped', 409)
 const next = await db.prepare('SELECT revision FROM p_negotiations WHERE proposal_id=?').bind(row.id).first<number>('revision')
 need(next !== null, 'No new version is waiting. Prepare one first, or withdraw the offer.', 409)
 need(input.revision === undefined || Number(input.revision) === next, 'Read the exact current revision and version first.', 409)
 need(!await isHeld(db, row.id), `Signing on revision ${row.revision} is already stopped`, 409)
 need(await db.prepare('SELECT 1 FROM p_shares WHERE proposal_id=?').bind(row.id).first(), 'The client has no working link, so there is nothing to stop', 409)
 return { row, next }
}

/** Close the client's links until the new version is sent. The offer is not withdrawn, and no email goes. */
export async function holdOffer(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 const { row, next } = await checkHold(env, actor, input), db = env.DB, at = await currentTime(db), agent = actor.role === 'agent'
 // Signing needs the live link and an unsigned offer. This needs the same offer unsigned at the same version. So one of the two happens.
 await commit(db, actor, [
  db.prepare("UPDATE p_sms_runs SET status='cancelled' WHERE proposal_id=? AND status='queued'").bind(row.id),
  db.prepare('DELETE FROM p_sms_authority WHERE proposal_id=?').bind(row.id),
  retireInvitations(db, row.id),
  db.prepare('DELETE FROM p_shares WHERE proposal_id=?').bind(row.id),
  db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(row.id),
  db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,'proposal.hold',?,?)").bind(crypto.randomUUID(), agent ? 'agent:' + actor.keyId : actor.id, actor.role, row.id, at),
 ], false, { sql: `EXISTS(SELECT 1 FROM p_proposals p JOIN p_negotiations n ON n.proposal_id=p.id WHERE p.id=? AND p.version=? AND p.status='sent' AND n.revision=?${agent ? ' AND p.sales_owner_id=?' : ''}
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision))`, values: [row.id, row.version, next, ...(agent ? [actor.id] : [])] })
 return { id: row.id, revision: next, version: row.version + 1, stopped: true, clientHas: await clientOffer(db, row.id, actor),
  next: `Nothing was emailed. The client’s link now says that a new version is coming. Signing opens again only when revision ${next} is sent, so send it soon or withdraw the offer.` }
}

/** What a client reads behind a link closed this way. Null for any other closed link. */
export async function comingVersion(db: D1Database, id: string) {
 return db.prepare(`SELECT COALESCE((SELECT email FROM oa_operators WHERE id=p.sales_owner_id AND status='active'),(SELECT email FROM oa_operators WHERE role='owner' AND status='active' ORDER BY id LIMIT 1)) AS contact
  FROM p_proposals p WHERE p.id=? AND ${heldSql()} AND EXISTS(SELECT 1 FROM p_negotiations n WHERE n.proposal_id=p.id)`).bind(id).first<{ contact: string | null }>()
}
