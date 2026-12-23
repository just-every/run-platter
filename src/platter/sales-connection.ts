import type { Bindings } from '../auth.server'
import { recordExpiries, signature } from './api/webhooks'
import { openCredential, sealCredential } from './connections'
import { currentTime } from './expiry-time'
import { commit, need, text, type Actor } from './model'
import { offerSelection } from './selection'

// CRM-003: Platter's side of one connection to the tool that keeps the deals. Offers, signatures and payments stay
// here; the other tool hears of each change once, in order, however long it was away.
const sealId='sales-connection', dayMs=86_400_000, runMs=20_000, perRun=25

/** `https://sales.example/api/v1/signals/SOURCE#SECRET`, copied from the tool that keeps the deals. */
export function readConnection(value: unknown) {
 const [address, secret, extra] = text(value, 'the connection', 4096).split('#')
 const wrong = 'Paste the whole connection: it starts with https:// and has one # sign in it.'
 need(extra===undefined && secret && /^[\x21-\x7e]{32,512}$/.test(secret) && URL.canParse(address), wrong)
 const url = new URL(address), host = url.hostname
 need(url.protocol==='https:' && !url.username && !url.password && !url.search && !url.port && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) && !/(^|\.)(localhost|local|internal|test|invalid)$/.test(host), wrong)
 return { endpoint: url.href.replace(/\/$/, ''), secret }
}
/** One signed request. No answer is null, so nobody mistakes it for a refusal. */
async function post(endpoint: string, secret: string, value: unknown) {
 try {
  const body = JSON.stringify(value), timestamp = String(Math.floor(Date.now() / 1000))
  const response = await fetch(endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), body,
   headers: { 'content-type': 'application/json', 'x-orbit-timestamp': timestamp, 'x-orbit-signature': await signature(secret, timestamp, body) } })
  return { status: response.status, answer: await response.json().catch(() => null) as { connected?: unknown } | null }
 } catch { return null }
}

// The version a buyer had in front of them, and when it was sent.
const before = (column: string) => `(SELECT s.${column} FROM p_webhook_events s WHERE s.proposal_id=v.subject AND s.type='proposal.sent' AND s.occurred_at<=v.occurred_at ORDER BY s.rowid DESC LIMIT 1)`
// Every fact is already written once, in the transaction that made it true. Each stream reads one such record in the order in which it was written.
const streams = [
 // An offer from its first sending on. Withdrawing also closes a declined, lost or won offer, so there the outcome alone is told.
 { place: 'e.rowid', at: 'e.occurred_at', sql: `SELECT e.rowid AS place,e.occurred_at AS at,e.id AS eventId,substr(e.type,10) AS change,e.proposal_id AS proposalId,e.revision,NULL AS paymentId,NULL AS cents,
   COALESCE((SELECT reason FROM p_outcome_records r WHERE r.proposal_id=e.proposal_id AND r.revision=e.revision AND r.kind=substr(e.type,10)),
    (SELECT reason FROM p_withdrawals r WHERE r.proposal_id=e.proposal_id AND r.revision=e.revision AND e.type='proposal.withdrawn')) AS reason
  FROM p_webhook_events e WHERE e.type NOT IN ('proposal.created','proposal.approved')
   AND NOT (e.type='proposal.revised' AND NOT EXISTS(SELECT 1 FROM p_webhook_events s WHERE s.proposal_id=e.proposal_id AND s.type='proposal.sent' AND s.rowid<e.rowid))
   AND NOT (e.type='proposal.withdrawn' AND EXISTS(SELECT 1 FROM p_outcome_records r WHERE r.proposal_id=e.proposal_id AND r.revision=e.revision))` },
 // The first time a buyer who proved their mailbox opened what was sent. A mail scanner or a colleague proves nothing and is not told.
 { place: 'v.rowid', at: 'v.occurred_at', sql: `SELECT v.rowid AS place,v.occurred_at AS at,v.id AS eventId,'opened' AS change,v.subject AS proposalId,${before('revision')} AS revision,NULL AS paymentId,NULL AS cents,NULL AS reason
  FROM p_audit v WHERE v.action='proposal.view' AND v.actor_role='client' AND ${before('occurred_at')} IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM p_audit w WHERE w.subject=v.subject AND w.action='proposal.view' AND w.actor_role='client' AND w.rowid<v.rowid AND w.occurred_at>=${before('occurred_at')})` },
 { place: 'r.rowid', at: 'r.recorded_at', sql: `SELECT r.rowid AS place,r.recorded_at AS at,'payment:'||r.id AS eventId,'received' AS change,r.proposal_id AS proposalId,r.revision,r.id AS paymentId,r.cents,r.received_on AS reason
  FROM p_payment_records r WHERE 1` },
 // A refund is written before the provider confirms it, so its place is the moment it was confirmed.
 { place: '(f.completed_at*1000+f.rowid%1000)', at: 'f.completed_at', sql: `SELECT f.completed_at*1000+f.rowid%1000 AS place,f.completed_at AS at,'refund:'||f.id AS eventId,'refunded' AS change,r.proposal_id AS proposalId,r.revision,f.id AS paymentId,f.cents,NULL AS reason
  FROM p_refunds f JOIN p_payment_records r ON r.id=f.payment_id WHERE f.status='succeeded' AND f.completed_at IS NOT NULL` },
]
type Change = { stream: number; place: number; at: number; eventId: string; change: string; proposalId: string; revision: number; paymentId: string | null; cents: number | null; reason: string | null
 title: string; name: string; email: string; offered: string | null; signed: string | null; currency: string | null; totalCents: number | null; depositCents: number | null; earlierCents: number }
const types: Record<string, string> = { sent: 'proposal.sent', opened: 'proposal.opened', revised: 'proposal.changed', signed: 'proposal.signed', declined: 'proposal.declined', withdrawn: 'proposal.withdrawn', lost: 'proposal.withdrawn',
 won: 'proposal.withdrawn', expired: 'proposal.expired', received: 'payment.received', refunded: 'payment.refunded' }
const whole = (value: unknown) => Number.isSafeInteger(value) ? value as number : undefined
/** The tax as it was frozen with the signature. */
const signedTax = (change: Change) => change.signed ? JSON.parse(change.signed).selection?.tax : undefined

/** What is known about the price: the signed choice, or an offer with exactly one price. Anything else is left out, never told as zero. */
function price(change: Change) {
 if (change.change==='signed') return change.totalCents ? { amountMinor: change.totalCents, taxMinor: whole(signedTax(change)?.taxCents), depositMinor: change.depositCents ?? undefined, currency: change.currency } : {}
 const offer = change.offered ? JSON.parse(change.offered) : null, options = offer?.options ?? []
 if (options.length!==1 || options[0].optionalItems?.length) return {}
 let selected: any
 // An old offer that today's rules cannot price again is told without its price. It must not hold up what comes after it.
 try { selected = offerSelection(options, offer.deposit_bps, options[0].id, [], offer) } catch { return {} }
 return { amountMinor: selected.option.cents, taxMinor: whole(selected.tax?.taxCents), depositMinor: selected.deposit, currency: offer.currency }
}
/** One change as the other tool hears it. The link opens the offer for a teammate; a buyer's private link never leaves Platter. */
export function salesEvent(change: Change, origin: string) {
 const { proposalId, revision, reason } = change, url = `${origin}/app/proposal?id=${encodeURIComponent(proposalId)}`
 const head = { eventId: change.eventId, type: types[change.change], occurredAt: new Date(change.at).toISOString(), email: change.email }
 if (!change.paymentId) return { ...head, data: { name: change.name, offer: { id: proposalId, title: change.title, revision, ...price(change),
  ...(change.change==='won' ? { reason: 'Closed as won without a signature. '+(reason ?? '') } : reason ? { reason } : {}), url } } }
 const deposit = change.depositCents ?? 0, isDeposit = change.change==='received' && change.earlierCents<deposit
 return { ...head, data: { name: change.name, payment: { id: change.paymentId, offerId: proposalId, title: reason ? `${change.title}, received ${reason}` : change.title, kind: isDeposit ? 'deposit' : 'payment',
  amountMinor: change.cents, taxMinor: isDeposit && change.cents===deposit ? whole(signedTax(change)?.deposit?.taxCents) : undefined, currency: change.currency ?? undefined, url } } }
}

/** The oldest changes that were not told yet, over all streams. */
async function nextChanges(db: D1Database, places: number[]) {
 const results = await db.batch<Change>(streams.map((stream, i) => db.prepare(`SELECT ${i} AS stream,x.*,p.title,c.name,c.email,v.snapshot AS offered,CASE WHEN x.change='signed' OR x.paymentId IS NOT NULL THEN a.snapshot END AS signed,
   a.currency,a.total_cents AS totalCents,a.deposit_cents AS depositCents,
   (SELECT COALESCE(SUM(e.cents),0) FROM p_payment_records e WHERE x.change='received' AND e.proposal_id=x.proposalId AND e.rowid<x.place) AS earlierCents
  FROM (${stream.sql} AND ${stream.place}>? ORDER BY 1 LIMIT ${perRun}) x JOIN p_proposals p ON p.id=x.proposalId JOIN p_clients c ON c.id=p.client_id
  LEFT JOIN p_revisions v ON v.proposal_id=x.proposalId AND v.revision=x.revision LEFT JOIN p_acceptances a ON a.proposal_id=x.proposalId AND a.revision=x.revision ORDER BY x.place`).bind(places[i])))
 // The earliest head of the streams goes next. Inside a stream the order of writing stands, whatever the times say: an offer
 // that ran out is written after its deadline, and a place that jumped over or back would lose a change or tell it twice.
 // A tie goes to the earlier stream: an offer is sent before it is opened, and signed before it is paid.
 const waiting = results.map(result => result.results), changes: Change[] = []
 while (changes.length<perRun) {
  const heads = waiting.flatMap(rows => rows.slice(0, 1))
  if (!heads.length) break
  const next = heads.reduce((first, head) => head.at<first.at ? head : first)
  waiting[next.stream].shift()
  changes.push(next)
 }
 return changes
}
/** Where each stream starts for a new connection: just before the first change since then, or after everything when there is none. */
const startPlaces = async (db: D1Database, since: number) => (await db.batch<{ place: number }>(streams.map(stream =>
 db.prepare(`SELECT COALESCE(MIN(CASE WHEN at>=? THEN place END)-1,MAX(place),0) AS place FROM (${stream.sql})`).bind(since)))).map(result => result.results[0].place)

/** After a change and every fifteen minutes. The first change that gets no answer stops the run and is told again, word for word. */
export async function runSales(env: Bindings) {
 if (env.RER_DEMO==='1') return
 const db = env.DB, started = Date.now()
 const row = await db.prepare('UPDATE p_sales_connection SET lease_until=? WHERE singleton=1 AND (lease_until IS NULL OR lease_until<=?) RETURNING *').bind(started+2*runMs, started).first<any>()
 if (!row) return
 const problem = (status: number | undefined) => db.prepare('UPDATE p_sales_connection SET problem_since=COALESCE(problem_since,?),problem=? WHERE singleton=1 AND generation=?')
  .bind(Date.now(), status===401||status===403 ? 'refused' : 'unreachable', row.generation).run()
 try {
  await recordExpiries(db, await currentTime(db))
  const places: number[] = JSON.parse(row.places)
  let changes = await nextChanges(db, places)
  // While something is wrong, an empty check also finds out that it is mended.
  if (!changes.length && !row.problem) return
  // A changed installation key makes the stored one unreadable: the owner has to connect again.
  const opened = await openCredential(env, sealId, row.sealed).catch(() => null)
  if (!opened) return await problem(401)
  if (!changes.length) {
   const answer = await post(row.endpoint, opened.secret, {})
   return answer?.status===200 ? await db.prepare('UPDATE p_sales_connection SET problem=NULL,problem_since=NULL WHERE singleton=1 AND generation=?').bind(row.generation).run() : await problem(answer?.status)
  }
  // Look again after telling: another request may have changed something meanwhile, and this run held its turn.
  for (let told = 0; changes.length && told<perRun; changes = await nextChanges(db, places)) for (const change of changes) {
   told++
   const status = (await post(row.endpoint, opened.secret, salesEvent(change, env.AUTH_ORIGIN)))?.status
   // 409: this event is already there. 400 and 413: it will never be accepted, so it must not hold up the rest.
   const refused = status===400 || status===413
   if (!refused && status!==200 && status!==201 && status!==409) return await problem(status)
   places[change.stream] = change.place
   const kept = await db.prepare('UPDATE p_sales_connection SET places=?,last_told_at=?,problem=NULL,problem_since=NULL,refused_events=refused_events+? WHERE singleton=1 AND generation=?')
    .bind(JSON.stringify(places), Date.now(), refused ? 1 : 0, row.generation).run()
   if (!kept.meta.changes || Date.now()-started>runMs) return
  }
 } finally { await db.prepare('UPDATE p_sales_connection SET lease_until=NULL WHERE singleton=1 AND generation=?').bind(row.generation).run() }
}

export async function salesConnectionState(env: Bindings, a: Actor) {
 if (a.role!=='owner') return undefined
 const row = await env.DB.prepare('SELECT endpoint,connected_at,last_told_at,problem,problem_since,refused_events FROM p_sales_connection WHERE singleton=1').first<any>()
 return row ? { connected: true, host: new URL(row.endpoint).host, connectedAt: row.connected_at, lastToldAt: row.last_told_at, problem: row.problem, problemSince: row.problem_since, refusedEvents: row.refused_events } : { connected: false }
}
export async function salesConnectionCommand(env: Bindings, a: Actor, name: string, p: Record<string, unknown>) {
 need(a.role==='owner', 'Only the owner connects the tool that keeps your deals', 403)
 const db = env.DB
 if (name==='sales.disconnect') {
  await commit(db, a, [db.prepare('DELETE FROM p_sales_connection WHERE singleton=1')], true)
  return { id: 'sales', connected: false }
 }
 need(name==='sales.connect', 'Unknown command')
 const { endpoint, secret } = readConnection(p.connection), tried = await post(endpoint, secret, {})
 need(tried && tried.status<500, 'That address did not answer. Check that the other tool is running, then connect again.')
 need(tried!.status!==400, 'The other tool answered, but it is too old to take offers and payments. Update it, then connect again.')
 need(tried!.status===200 && tried!.answer?.connected===true, 'The other tool did not accept this connection. Copy a new one there and paste it here.')
 // A new key for the same tool goes on where the old one stopped, so nothing in between is lost or told twice.
 const at = Date.now(), old = await db.prepare('SELECT endpoint,places FROM p_sales_connection WHERE singleton=1').first<{ endpoint: string; places: string }>()
 const same = old && new URL(old.endpoint).origin===new URL(endpoint).origin
 const places = same ? old.places : JSON.stringify(await startPlaces(db, p.recent==='yes'||p.recent===true ? at-30*dayMs : at))
 await commit(db, a, [db.prepare(`INSERT INTO p_sales_connection(singleton,generation,endpoint,sealed,places,connected_at,connected_by) VALUES(1,?1,?2,?3,?4,?5,?6)
  ON CONFLICT(singleton) DO UPDATE SET generation=?1,endpoint=?2,sealed=?3,places=?4,connected_at=?5,connected_by=?6,problem=NULL,problem_since=NULL,refused_events=0,lease_until=NULL`)
  .bind(crypto.randomUUID(), endpoint, await sealCredential(env, sealId, { secret }), places, at, a.id)], true)
 return { id: 'sales', connected: true }
}
