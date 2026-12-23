import type { Bindings } from '../auth.server'
import { readStops, RELAY_STOPS, relayStops, STOP_CALLS, STOP_ROUND, STOP_SCOPES, stopAddress, STOPS_AT_ONCE, type Stop } from './company-stops'
import { currentTime } from './expiry-time'
import { heldByStop, heldByStopSql, refusalReason, refusedForGoodSql } from './mail-outcome'
import { mailPurpose } from './mail-purpose'
import { commit, hash, need, type Actor } from './model'
import { active, carrier, knownStops, listed, nextPlace, reachesAnyway, saidStop, saveStops, spelled, stopCommand, stopMark, stopped, team, type HeardStop } from './stops'

// Stops travel between the company's tools: an agent carries them with the two calls below, and where the company's mail
// relay sends the mail, the relay is told each stop heard here and asked before each letter. The list itself is in stops.ts.
/** The two calls as Platter gives them, on both agent endpoints. */
export const stopTools = {
 'platter.stops.read': { title: STOP_CALLS.read.title, scope: STOP_SCOPES.read, description: STOP_CALLS.read.description, input: STOP_CALLS.read.input, output: STOP_CALLS.read.output,
  run: (env: Bindings, _actor: Actor, input: Record<string, any>) => stopsSince(env, input.since) },
 'platter.stops.take': { title: STOP_CALLS.take.title, scope: STOP_SCOPES.take, description: STOP_CALLS.take.description, input: STOP_CALLS.take.input, output: STOP_CALLS.take.output,
  run: (env: Bindings, actor: Actor, input: Record<string, any>) => takeStops(env, actor, input) },
}
export const isStopTool = (name: string): name is keyof typeof stopTools => Object.hasOwn(stopTools, name)

/** What an agent reads about stops before it writes to anybody. An agent with an older grant lacks the round's own call. */
export const stopRound = (env: Bindings) => STOP_ROUND('platter', !!relayStops(env)) + ' Without that call, record it here with platter.clients.stop.'

const relayName = 'The company’s mail relay'
const relayWords = RELAY_STOPS.map(code => refusalReason('refused:' + code))
/** Which relay a stop was told to, or learned from. A company that moves to another relay tells that one too. */
const relayId = async (env: Bindings) => relayStops(env) ? (await hash(env.MAIL_RELAY_URL + '\n' + env.MAIL_API_KEY)).slice(0, 16) : null

/** Records of a release that kept neither order nor place get both once. */
async function placeOlder(env: Bindings) {
 const db = env.DB
 for (;;) {
  const { results } = await db.prepare(`SELECT id,data_json FROM p_contacts c WHERE ${listed('c')} AND json_extract(data_json,'$.seq') IS NULL ORDER BY json_extract(data_json,'$.recorded_at'),id LIMIT ${STOPS_AT_ONCE}`).all<{ id: string; data_json: string }>()
  if (!results.length) return
  const relay = await relayId(env), rows = results.map(({ id, data_json }) => {
   const data = JSON.parse(data_json), refused = relayWords.includes(data.reason)
   return { id, at: new Date(data.recorded_at).toISOString(), said_to: refused ? relayName : ('Platter: ' + data.reason).slice(0, 200), told: refused ? relay : null, elsewhere: refused }
  })
  await db.prepare(`UPDATE p_contacts SET data_json=json_set(data_json,'$.at',json_extract(o.value,'$.at'),'$.said_to',json_extract(o.value,'$.said_to'),'$.told',json_extract(o.value,'$.told'),'$.elsewhere',json(CASE json_extract(o.value,'$.elsewhere') WHEN 1 THEN 'true' ELSE 'false' END),'$.seq',${nextPlace}+o.key)
   FROM json_each(?) o WHERE p_contacts.id=json_extract(o.value,'$.id') AND json_extract(data_json,'$.seq') IS NULL`).bind(JSON.stringify(rows)).run()
 }
}

/** Every stop recorded here after the mark, in the order they were recorded, without those just `given`. One that is later than given is new to the giver. */
export async function stopsSince(env: Bindings, since: string | undefined, given: readonly Stop[] = []) {
 need(/^\d{0,15}$/.test(since ?? ''), 'Give since as this tool returned it in mark, or leave it out')
 await placeOlder(env)
 const db = env.DB, last = await db.prepare(`SELECT ${nextPlace}-1 AS last`).first<number>('last')
 // A mark from after a backup that was restored since names a place this list has not reached.
 const from = Number(since ?? 0) > last! ? 0 : Number(since ?? 0)
 const { results } = await db.prepare(`SELECT id,data_json FROM p_contacts c WHERE ${listed('c')} AND ${active('c')} AND json_extract(data_json,'$.seq')>? ORDER BY json_extract(data_json,'$.seq') LIMIT ${STOPS_AT_ONCE + 1}`).bind(from).all<{ id: string; data_json: string }>()
 const page = results.slice(0, STOPS_AT_ONCE).map(row => ({ id: row.id, ...JSON.parse(row.data_json) }))
 const without = new Map(given.map(stop => [stop.email, stop.at])), names = new Map<string, string>()
 // An erased person who is a client again has a name here again.
 if (page.some(row => !row.email)) {
  for (const { email } of (await db.prepare('SELECT email FROM p_clients').all<{ email: string }>()).results) names.set(await stopMark(email), email)
  for (const { email } of given) names.set(await stopMark(email), email)
 }
 const known = page.map(row => ({ email: row.email ?? names.get(row.id), at: row.at, said_to: row.said_to })).filter(row => !(row.at <= without.get(row.email)!))
 return { stops: known.filter(row => row.email), mark: String(page.at(-1)?.seq ?? from), more: results.length > STOPS_AT_ONCE, address_unknown: known.filter(row => !row.email).length }
}

/** Takes what people said elsewhere. It only adds, and a yes given here after the stop stays. A later stop counts, as the person may have said
 * yes to another tool in between. Today given as a day means now, so the same words again on that day are the same stop. */
export async function takeStops(env: Bindings, actor: Actor, input: { stops?: unknown; since?: string }) {
 need(Array.isArray(input.stops) && input.stops.length <= STOPS_AT_ONCE, `Give at most ${STOPS_AT_ONCE} stops in one call`)
 need(/^\d{0,15}$/.test(input.since ?? ''), 'Give since as this tool returned it in mark, or leave it out')
 const db = env.DB, now = await currentTime(db), { stops, unreadable } = readStops(input.stops as unknown[], now)
 await placeOlder(env)
 const people = stops.map(stop => stop.email), days = new Set((input.stops as any[]).map(row => String(row?.at).length === 10 && stopAddress(row.email)))
 const known = await knownStops(db, people), newer_yes: { email: string; yes_at: string }[] = [], taken: HeardStop[] = []
 for (const stop of stops) {
  const row = known.get(stop.email)
  if (row?.active && (row.at >= stop.at || stop.at === new Date(now).toISOString() && days.has(stop.email) && row.at.slice(0, 10) === stop.at.slice(0, 10) && row.said_to === stop.said_to)) continue
  if (row?.yes_at && row.yes_at > stop.at) newer_yes.push({ email: stop.email, yes_at: row.yes_at })
  else taken.push({ ...stop, elsewhere: true, recordedAt: now, by: carrier(actor) })
 }
 if (taken.length) await commit(db, actor, [await saveStops(db, taken)])
 if (taken.length || [...known.values()].some(row => row.erased && row.active)) await tellGiven(env, people)
 const answer = { taken: taken.length, already: stops.length - taken.length - newer_yes.length, newer_yes, unreadable }
 return input.since === undefined ? answer : { ...answer, ...await stopsSince(env, input.since, stops) }
}

/** Tells the relay each stop heard here, once, with its own time. What it does not take now waits for the schedule.
 * The address of an erased person is known only while somebody names them, in `given`. */
export async function tellRelay(env: Bindings, given: readonly string[] = []) {
 const relay = relayStops(env)
 if (!relay) return
 try {
  await placeOlder(env)
  const db = env.DB, id = await relayId(env), names = new Map(await Promise.all(given.map(async email => [await stopMark(email), spelled(email)] as const))), marks = JSON.stringify([...names.keys()])
  for (let batch = 0; batch < 10; batch++) {
   const { results } = await db.prepare(`SELECT id,version,json_extract(data_json,'$.email') AS email,json_extract(data_json,'$.at') AS at FROM p_contacts c
    WHERE ${listed('c')} AND ${active('c')} AND (email IS NOT NULL OR c.id IN (SELECT value FROM json_each(?))) AND json_extract(data_json,'$.told') IS NOT ? ORDER BY email IS NOT NULL,json_extract(data_json,'$.seq') LIMIT ${STOPS_AT_ONCE}`).bind(marks, id).all<{ id: string; version: number; email: string | null; at: string }>()
   if (!results.length) return
   const answer = await relay.tell(results.map(row => ({ email: row.email ?? names.get(row.id)!, at: row.at })))
   if ('problem' in answer) return answer.problem
   // An address the relay cannot read is not offered again.
   await db.prepare(`UPDATE p_contacts SET data_json=json_set(data_json,'$.told',?) FROM json_each(?) t WHERE p_contacts.id=json_extract(t.value,'$.id') AND p_contacts.version=json_extract(t.value,'$.version')`)
    .bind(id, JSON.stringify(results.map(({ id, version }) => ({ id, version })))).run()
  }
 } catch (error) {
  console.error('The mail relay was not told who said stop', error)
  return 'unreachable'
 }
}

/** Tells the relay about people just named. The schedule cannot repeat it for one who was erased, so whoever named them is asked to. */
async function tellGiven(env: Bindings, given: readonly string[]) {
 const problem = await tellRelay(env, given)
 if (problem !== 'unreachable' && problem !== 'wait') return
 const relay = await relayId(env), untold = [...(await knownStops(env.DB, given)).values()].some(row => row.erased && row.active && row.told !== relay)
 need(!untold, 'Every stop you gave is recorded here and holds. One is of a person who was erased, so their address is not kept, and the company’s mail relay could not be told just now. Give the same again in a few minutes.', 409)
}

/** What the owner or an agent records about one person here. A stop is on the list first and told after, so it stands whatever the relay answers. */
export async function stopHere(env: Bindings, actor: Actor, name: string, input: Record<string, unknown>) {
 await placeOlder(env)
 const result = await stopCommand(env.DB, actor, name, input)
 if (result.stopped) await tellGiven(env, result.stopped)
 return result
}

/** A person's stop has to reach the relay before only a one-way mark of it is left here. */
export async function toldBeforeErasure(env: Bindings, address: string) {
 await placeOlder(env)
 const stop = await stopped(env.DB, address)
 const problem = stop && !stop.erased && await tellRelay(env)
 need(problem !== 'unreachable' && problem !== 'wait', 'This person asked not to be emailed, and the company’s mail relay could not be told just now. Nothing was erased. Try again in a few minutes.', 409)
}

/** `at` is null where the relay names no day. Then nobody knows whether a yes given here is newer, so the yes stays and the relay goes on refusing.
 * Without a day a stop that stands stays as it is. */
async function learned(env: Bindings, address: string, reason: string, at?: string | null) {
 await placeOlder(env)
 const row = (await knownStops(env.DB, [address])).get(spelled(address))
 if (!at && row?.active || at === null && row?.yes_at) return
 const now = await currentTime(env.DB), said = Math.min(at ? Date.parse(at) : now, now)
 await (await saveStops(env.DB, [{ email: address, reason, said_to: relayName, elsewhere: true, at: new Date(said).toISOString(), recordedAt: now, told: await relayId(env) }])).run()
}

/** The transport's own check on every message a person or a key sends. Verification codes carry no sender.
 * A stop ends letters. What a person's own agreement needs still reaches them: the notice that their payment failed, and the
 * request to complete it. So does their signed copy, unless they said stop to Platter itself: a person then hands it over. */
export async function stopAuthority(db: D1Database, mail: { id: string; recipient: string; sender_id: string | null }) {
 const stop = await stopped(db, mail.recipient)
 if (!stop || await reachesAnyway(db, mail)) return
 const own = (await mailPurpose(db, mail)).kind === 'transactional'
 if (own && (stop.elsewhere || !await db.prepare('SELECT 1 FROM p_completion_mail WHERE mail_id=?').bind(mail.id).first())) return
 throw Object.assign(new Error(saidStop(stop)), { status: 403, held: heldByStop(stop) })
}

/** Before a letter: did this person say stop to any tool of the company? False when the relay gave no answer. */
export async function askRelay(env: Bindings, mail: { id: string; recipient: string; sender_id: string | null }): Promise<boolean> {
 const relay = relayStops(env), address = stopAddress(mail.recipient)
 if (!relay || !address || !mail.sender_id || (await mailPurpose(env.DB, mail)).kind || await reachesAnyway(env.DB, mail) || await stopped(env.DB, mail.recipient)) return true
 const answer = await relay.ask([address])
 if ('problem' in answer) return answer.problem !== 'unreachable' && answer.problem !== 'wait'
 if (answer.stopped.has(address)) await learned(env, mail.recipient, 'Said stop to another tool of the company', answer.stopped.get(address))
 return true
}

/** The mail service refused this person for good, so they join the list, with the day the relay names where it names one. */
export async function recordRefusedStop(env: Bindings, address: string, held: string) {
 if (await env.DB.prepare('SELECT 1 WHERE ' + team('?')).bind(address).first()) return
 const asked = stopAddress(address), answer = asked ? await relayStops(env)?.ask([asked]) : undefined
 await learned(env, address, refusalReason(held)!, !answer ? undefined : 'stopped' in answer ? answer.stopped.get(asked!) : null)
}

/** Somebody who marks an email as spam, or uses the mail service's own way out, has said stop. The service's signed event says so, and when.
 * A yes the owner recorded after that stays. */
export async function stopReported(env: Bindings) {
 const db = env.DB, { results } = await db.prepare(`SELECT lower(trim(e.recipient)) AS email,MAX(e.occurred_at) AS at,MAX(e.status='complained') AS spam FROM p_delivery_events e
  JOIN rer_mail_event_receipts r ON r.provider=e.provider AND r.event_id=e.event_id AND r.tenant_id=? AND r.event_namespace='platter-mail-v1'
  WHERE (e.status='complained' OR json_extract(r.event_json,'$.type') IN ('unsubscribe','group_unsubscribe')) AND NOT ${team('e.recipient')}
   AND NOT EXISTS(SELECT 1 FROM p_contacts c WHERE c.id='stop:'||lower(trim(e.recipient))
    AND COALESCE(json_extract(c.data_json,'$.lifted_at'),json_extract(c.data_json,'$.at'),'')>=strftime('%Y-%m-%dT%H:%M:%fZ',e.occurred_at/1000.0,'unixepoch'))
  GROUP BY 1 LIMIT 500`).bind(env.AUTH_ORIGIN).all<{ email: string; at: number; spam: number }>()
 if (!results.length) return
 await placeOlder(env)
 const now = await currentTime(db)
 await (await saveStops(db, results.map(({ email, at, spam }) => {
  const reason = spam ? 'Marked an email as spam' : 'Unsubscribed at the mail service'
  return { email, reason, said_to: 'The mail service: ' + reason, elsewhere: true, at: new Date(Math.min(at, now)).toISOString(), recordedAt: now }
 }))).run()
}

/** The scheduled part: refusals recorded by a release that had no list join it once, and the relay hears what it has not heard. */
export async function runStops(env: Bindings) {
 await stopReported(env)
 const { results } = await env.DB.prepare(`SELECT lower(trim(m.recipient)) AS email,m.held_reason AS held,MAX(m.created_at) AS recordedAt FROM p_mail m
  WHERE ${refusedForGoodSql()} AND NOT ${heldByStopSql()} AND NOT ${team('m.recipient')}
   AND NOT EXISTS(SELECT 1 FROM p_contacts c WHERE c.id='stop:'||lower(trim(m.recipient))) GROUP BY 1 LIMIT 500`).all<{ email: string; held: string; recordedAt: number }>()
 const known = await knownStops(env.DB, results.map(row => row.email)), relay = await relayId(env)
 const missing = results.filter(row => !known.has(spelled(row.email))).map(({ email, held, recordedAt }) => ({ email, recordedAt, reason: refusalReason(held)!, at: new Date(recordedAt).toISOString(), said_to: relayName, elsewhere: true as const, told: relay }))
 if (missing.length) await (await saveStops(env.DB, missing)).run()
 await tellRelay(env)
}
