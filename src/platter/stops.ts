import { stopAddress } from './company-stops'
import { currentTime } from './expiry-time'
import { commit, email, hash, need, text, type Actor } from './model'

// The one list of people who are not emailed: they told the company, or another tool, or the mail service refused them for good.
// Each is one contact record under the address itself, so no import can add a second one or write over it.
// A lifted stop keeps its record and the day it was lifted, so an older stop cannot bring it back. A newer one does.
// Of a person who was erased only a one-way mark of the address remains, and it holds their mail back all the same.
const written = (address: string) => address.trim().toLowerCase()
export const spelled = (address: string) => stopAddress(address) ?? written(address)
export const stopMark = async (address: string) => 'stop:#' + await hash(spelled(address))
const idsOf = async (address: string) => ['stop:' + spelled(address), 'stop:' + written(address), await stopMark(address)]
export const isStop = (contactId: string) => contactId.startsWith('stop:')
export const noStops = "id NOT LIKE 'stop:%'"
/** Every record of the list, by its key. */
export const listed = (contact: string) => `(${contact}.id>='stop:' AND ${contact}.id<'stop;')`
export const active = (contact: string) => `json_extract(${contact}.data_json,'$.do_not_contact')=1`
/** The place of the next record in the order they were made here. */
export const nextPlace = `(SELECT COALESCE(MAX(json_extract(n.data_json,'$.seq')),0)+1 FROM p_contacts n WHERE ${listed('n')})`
/** True when the address held by this SQL expression asked not to be emailed. The transport also knows other spellings and erased people. */
export const stoppedSql = (address: string) => `EXISTS(SELECT 1 FROM p_contacts stopped WHERE stopped.id='stop:'||lower(trim(${address})) AND ${active('stopped')})`

export interface KnownStop { id: string; active: boolean; erased: boolean; at: string; said_to: string; elsewhere: boolean; told: string | null; yes_at: string | null }
const iso = (time: number) => new Date(time).toISOString()
/** What the list holds about these people, by their one spelling. */
export async function knownStops(db: D1Database, addresses: readonly string[]): Promise<Map<string, KnownStop>> {
 const asked = new Map<string, string>(), found = new Map<string, KnownStop>()
 for (const address of addresses) for (const id of await idsOf(address)) asked.set(id, spelled(address))
 const { results } = await db.prepare('SELECT id,data_json FROM p_contacts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...asked.keys()])).all<{ id: string; data_json: string }>()
 for (const { id, data_json } of results) {
  // A record of an earlier release has only its reason and the time it was made.
  const data = JSON.parse(data_json), at = data.at ?? iso(data.recorded_at), address = asked.get(id)!, on = data.do_not_contact === true
  if (!found.get(address)?.active) found.set(address, { id, active: on, erased: !data.email, at, said_to: data.said_to ?? 'Platter: ' + data.reason, elsewhere: data.elsewhere === true, told: data.told ?? null, yes_at: on ? null : data.lifted_at ?? at })
 }
 return found
}
export async function stopped(db: D1Database, address: string): Promise<KnownStop | null> {
 const stop = (await knownStops(db, [address])).get(spelled(address))
 return stop?.active ? stop : null
}
/** Which of these people are stopped, by the address as given. It also finds a person who was erased, whom `listStops` cannot name. */
export async function stoppedAmong(db: D1Database, addresses: readonly string[]): Promise<Map<string, KnownStop>> {
 const known = await knownStops(db, addresses)
 return new Map(addresses.flatMap(address => { const stop = known.get(spelled(address)); return stop?.active ? [[address, stop] as const] : [] }))
}
/** How many people are stopped, erased ones too. */
export const countStops = async (db: D1Database) => await db.prepare(`SELECT COUNT(*) AS n FROM p_contacts c WHERE ${listed('c')} AND ${active('c')}`).first<number>('n') ?? 0
/** Who said stop, in words for a person or an agent: when, and where they said it. */
export const saidStop = (stop: Pick<KnownStop, 'at' | 'said_to'> | null, who = 'This person') => stop ? `${who} asked not to be emailed on ${stop.at.slice(0, 10)} (${stop.said_to}).` : ''
/** Refuses a person's send before anything is saved. The transport checks again. */
export async function mayEmail(db: D1Database, address: string) {
 const stop = await stopped(db, address)
 need(!stop, saidStop(stop, address) + ' Nothing was sent. Lift that on Clients only if they asked for email again.', 409)
}

export async function listStops(db: D1Database): Promise<{ email: string; reason: string; recordedAt: number; at: string }[]> {
 return (await db.prepare(`SELECT data_json FROM p_contacts c WHERE ${listed('c')} AND ${active('c')} AND json_extract(data_json,'$.email') IS NOT NULL ORDER BY id`).all<{ data_json: string }>()).results.map(row => {
  const { email, reason, recorded_at, at } = JSON.parse(row.data_json)
  return { email, reason, recordedAt: recorded_at, at: at ?? iso(recorded_at) }
 })
}
/** How many people are stopped under a one-way mark alone. */
export const erasedStops = async (db: D1Database) => await db.prepare(`SELECT COUNT(*) AS n FROM p_contacts c WHERE ${listed('c')} AND ${active('c')} AND json_extract(data_json,'$.email') IS NULL`).first<number>('n') ?? 0

/** `elsewhere` marks a stop said to another tool or to the mail service, not to Platter. */
export interface HeardStop { email: string; at: string; said_to: string; elsewhere?: true; reason?: string; recordedAt: number; by?: string; told?: string | null }
const erasedWords = 'Platter, before their record was erased'
/** One client can have two addresses here: the one saved now, and the one an offer went to before it was corrected. A stop said for
 * either holds for both. A signer who took over from the client is another person. */
async function otherAddresses(db: D1Database, heard: readonly HeardStop[]): Promise<HeardStop[]> {
 const pairs = `SELECT c.id,lower(c.email) AS saved,lower(s.recipient) AS sent FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_clients c ON c.id=p.client_id
  WHERE s.slot_id='client' AND p.recipient_plan='[]' AND lower(s.recipient)<>lower(c.email) AND NOT EXISTS(SELECT 1 FROM p_signer_replacements x WHERE x.proposal_id=p.id AND x.revision=s.revision)`
 const { results } = await db.prepare(`WITH same AS (${pairs}) SELECT DISTINCT * FROM same WHERE id IN (SELECT id FROM same WHERE saved IN (SELECT value FROM json_each(?1)) OR sent IN (SELECT value FROM json_each(?1)))`)
  .bind(JSON.stringify(heard.map(stop => written(stop.email)))).all<{ id: string; saved: string; sent: string }>()
 const given = new Set(heard.map(stop => spelled(stop.email))), also = new Map<string, HeardStop>()
 for (const { email: address, at, said_to, recordedAt, by } of heard) {
  const ids = new Set(results.filter(row => [row.saved, row.sent].includes(written(address))).map(row => row.id))
  for (const other of results.filter(row => ids.has(row.id)).flatMap(row => [row.saved, row.sent])) {
   const before = also.get(spelled(other))
   if (!given.has(spelled(other)) && (!before || before.at < at)) also.set(spelled(other), { email: other, at, said_to, reason: 'Said for another address of this person', recordedAt, by })
  }
 }
 return [...also.values()]
}
/** Adds stops. One that stands moves to a later time and a new place, since a yes to another tool may lie between. The same or an earlier
 * time changes nothing. A stop that was said to Platter itself stays one. One that was lifted starts again, unless the person said it before the yes. */
export async function saveStops(db: D1Database, heard: readonly HeardStop[]) {
 const people = [...heard, ...await otherAddresses(db, heard)]
 const known = await knownStops(db, people.map(person => person.email))
 const rows = people.map(({ email: address, at, said_to, elsewhere, reason, recordedAt, by, told }) => {
  const row = known.get(spelled(address)), names = row?.erased ? { said_to: erasedWords } : { email: spelled(address), reason: reason ?? said_to, said_to }
  return { id: row?.id ?? 'stop:' + spelled(address), company_id: null, version: 1, do_not_contact: true, recorded_at: recordedAt, at, ...names, elsewhere, by, told }
 })
 return db.prepare(`INSERT INTO p_contacts(id,data_json,version) SELECT json_extract(value,'$.id'),json_set(value,'$.seq',${nextPlace}+key),1 FROM json_each(?) WHERE true
  ON CONFLICT(id) DO UPDATE SET version=p_contacts.version+1,data_json=json_set(excluded.data_json,'$.version',p_contacts.version+1,
   '$.elsewhere',json(CASE WHEN json_extract(excluded.data_json,'$.elsewhere')=1 AND NOT (${active('p_contacts')} AND json_extract(p_contacts.data_json,'$.elsewhere') IS NOT 1) THEN 'true' ELSE 'false' END))
  WHERE CASE WHEN ${active('p_contacts')} THEN json_extract(p_contacts.data_json,'$.at')<json_extract(excluded.data_json,'$.at')
   ELSE COALESCE(json_extract(p_contacts.data_json,'$.lifted_at'),json_extract(p_contacts.data_json,'$.at'),'')<=json_extract(excluded.data_json,'$.at') END`).bind(JSON.stringify(rows))
}

/** Leaves only the one-way mark of a person whose record is erased. `erase` keeps their old record out of later restores. */
export async function eraseStop(db: D1Database, address: string, erase: (id: string) => Promise<D1PreparedStatement[]>) {
 const mark = await stopMark(address), ids = JSON.stringify((await idsOf(address)).filter(id => id !== mark))
 const { results } = await db.prepare(`SELECT id FROM p_contacts c WHERE id IN (SELECT value FROM json_each(?)) ORDER BY ${active('c')} DESC`).bind(ids).all<{ id: string }>()
 const left = await Promise.all(results.map(async ({ id }) => [
  db.prepare(`INSERT INTO p_contacts(id,data_json,version) SELECT ?1,json_set(json_remove(data_json,'$.email','$.reason','$.by'),'$.id',?1,'$.said_to',?2),version FROM p_contacts WHERE id=?3 ON CONFLICT(id) DO NOTHING`).bind(mark, erasedWords, id),
  db.prepare('DELETE FROM p_contacts WHERE id=?').bind(id), ...await erase(id),
 ]))
 return left.flat()
}

export const team = (address: string) => `EXISTS(SELECT 1 FROM oa_operators team WHERE lower(team.email)=lower(trim(${address})) AND team.status='active')`
/** An answer to a person's own question still reaches them, and so does mail to the team. */
export const reachesAnyway = async (db: D1Database, mail: { id: string; recipient: string }) =>
 Boolean(await db.prepare(`SELECT 1 WHERE ${team('?')} OR EXISTS(SELECT 1 FROM p_question_answers WHERE id=?)`).bind(mail.recipient, mail.id).first())

/** Who recorded a stop: the person, or the agent that carried it. */
export const carrier = (actor: Actor) => actor.keyId ? 'agent:' + actor.keyId : actor.id
export async function stopCommand(db: D1Database, actor: Actor, name: string, input: Record<string, unknown>) {
 const now = await currentTime(db)
 if (name === 'client.stop') {
  need(actor.role === 'owner' || actor.role === 'agent' && actor.scopes?.includes('clients.write'), 'Only the owner or an agent that adds clients records this', 403)
  const given = [input.emails ?? input.email].flat()
  need(given.length > 0 && given.length <= 100, 'Name 1 to 100 email addresses')
  const emails = [...new Set(given.map(value => email(value).toLowerCase()))], reason = text(input.reason || 'Asked not to be emailed', 'a reason', 300)
  const said_to = `Platter, recorded ${actor.role === 'agent' ? 'by an agent' : 'on Clients'}: ${reason}`.replace(/\s+/g, ' ').slice(0, 200)
  await commit(db, actor, [await saveStops(db, emails.map(email => ({ email, reason, said_to, at: iso(now), recordedAt: now, by: carrier(actor) })))])
  return { stopped: emails }
 }
 need(name === 'client.unstop', 'Unknown client action', 404)
 need(actor.role === 'owner', 'Only the owner records that a person wants email again', 403)
 need(input.confirm === true || input.confirm === 'yes', 'Confirm that this person asked for email again')
 const address = email(input.email).toLowerCase()
 await commit(db, actor, [db.prepare(`UPDATE p_contacts SET version=version+1,data_json=json_set(data_json,'$.version',version+1,'$.do_not_contact',json('false'),'$.lifted_at',?) WHERE id IN (SELECT value FROM json_each(?)) AND ${active('p_contacts')}`).bind(iso(now), JSON.stringify(await idsOf(address)))])
 return { allowed: address }
}
