import { currentTime } from './expiry-time'
import { recipientStopped, refusalReason, refusedForGoodSql } from './mail-outcome'
import { commit, email, need, text, type Actor } from './model'

// The one list of people who are not emailed: they told the company, or another product, or the mail service refused them for good.
// Each is one contact record under the address itself, so no import can add a second one or write over it.
// A lifted stop keeps its record, so an old refusal cannot bring it back. A new refusal does.
const id = (address: string) => 'stop:' + address.trim().toLowerCase()
export const isStop = (contactId: string) => contactId.startsWith('stop:')
export const noStops = "id NOT LIKE 'stop:%'"
const active = (contact: string) => `json_extract(${contact}.data_json,'$.do_not_contact')=1`
/** True when the address held by this SQL expression asked not to be emailed. */
export const stoppedSql = (address: string) => `EXISTS(SELECT 1 FROM p_contacts stopped WHERE stopped.id='stop:'||lower(trim(${address})) AND ${active('stopped')})`
export const stopped = async (db: D1Database, address: string) => Boolean(await db.prepare('SELECT 1 WHERE ' + stoppedSql('?')).bind(address).first())
/** Refuses a person's send before anything is saved. The transport checks again. */
export async function mayEmail(db: D1Database, address: string) {
 need(!await stopped(db, address), address + ' asked not to be emailed. Lift that on Clients only if they asked for email again.', 409)
}
export type Stop = { email: string; reason: string; recordedAt: number }
export async function readStops(db: D1Database): Promise<Stop[]> {
 return (await db.prepare(`SELECT data_json FROM p_contacts c WHERE id LIKE 'stop:%' AND ${active('c')} ORDER BY id`).all<{ data_json: string }>()).results.map(row => {
  const { email, reason, recorded_at } = JSON.parse(row.data_json)
  return { email, reason, recordedAt: recorded_at }
 })
}

function save(db: D1Database, people: Stop[], conflict: string) {
 const rows = people.map(person => ({ id: id(person.email), company_id: null, version: 1, email: person.email.trim().toLowerCase(), do_not_contact: true, reason: person.reason, recorded_at: person.recordedAt }))
 return db.prepare(`INSERT INTO p_contacts(id,data_json,version) SELECT json_extract(value,'$.id'),value,1 FROM json_each(?) WHERE true ON CONFLICT(id) ${conflict}`).bind(JSON.stringify(rows))
}
// A stop that stands keeps its first reason and date. One that was lifted starts again.
const again = `DO UPDATE SET version=p_contacts.version+1,data_json=json_set(excluded.data_json,'$.version',p_contacts.version+1) WHERE NOT ${active('p_contacts')}`
export const team = (address: string) => `EXISTS(SELECT 1 FROM oa_operators team WHERE lower(team.email)=lower(trim(${address})) AND team.status='active')`

/** The transport's own check on every message a person or a key sends. Verification codes carry no sender.
 * An answer to a person's own question still reaches them, and so does mail to the team. */
export async function stopAuthority(db: D1Database, mail: { id: string; recipient: string }) {
 if (!await stopped(db, mail.recipient)) return
 if (await db.prepare(`SELECT 1 WHERE ${team('?')} OR EXISTS(SELECT 1 FROM p_question_answers WHERE id=?)`).bind(mail.recipient, mail.id).first()) return
 throw Object.assign(new Error('This person asked not to be emailed'), { status: 403, held: recipientStopped })
}

/** The mail service refused this person for good, so they join the list. */
export async function recordRefusedStop(db: D1Database, address: string, held: string) {
 if (await db.prepare('SELECT 1 WHERE ' + team('?')).bind(address).first()) return
 await save(db, [{ email: address, reason: refusalReason(held)!, recordedAt: await currentTime(db) }], again).run()
}

/** Refusals recorded by a release that had no list join it once. */
export async function collectRefusedStops(db: D1Database) {
 const { results } = await db.prepare(`SELECT lower(trim(m.recipient)) AS email,m.held_reason AS held,MAX(m.created_at) AS recordedAt FROM p_mail m
  WHERE ${refusedForGoodSql()} AND m.held_reason<>'${recipientStopped}' AND NOT ${team('m.recipient')}
   AND NOT EXISTS(SELECT 1 FROM p_contacts c WHERE c.id='stop:'||lower(trim(m.recipient))) GROUP BY 1 LIMIT 500`).all<{ email: string; held: string; recordedAt: number }>()
 if (results.length) await save(db, results.map(({ held, ...row }) => ({ ...row, reason: refusalReason(held)! })), 'DO NOTHING').run()
}

export async function stopCommand(db: D1Database, actor: Actor, name: string, input: Record<string, unknown>) {
 if (name === 'client.stop') {
  need(actor.role === 'owner' || actor.role === 'agent' && actor.scopes?.includes('clients.write'), 'Only the owner or an agent that adds clients records this', 403)
  const given = [input.emails ?? input.email].flat()
  need(given.length > 0 && given.length <= 100, 'Name 1 to 100 email addresses')
  const emails = [...new Set(given.map(value => email(value).toLowerCase()))], reason = text(input.reason || 'Asked not to be emailed', 'a reason', 300), recordedAt = await currentTime(db)
  await commit(db, actor, [save(db, emails.map(email => ({ email, reason, recordedAt })), again)])
  return { stopped: emails }
 }
 need(name === 'client.unstop', 'Unknown client action', 404)
 need(actor.role === 'owner', 'Only the owner records that a person wants email again', 403)
 need(input.confirm === true || input.confirm === 'yes', 'Confirm that this person asked for email again')
 const address = email(input.email).toLowerCase()
 await commit(db, actor, [db.prepare(`UPDATE p_contacts SET version=version+1,data_json=json_set(data_json,'$.version',version+1,'$.do_not_contact',json('false')) WHERE id=? AND ${active('p_contacts')}`).bind(id(address))])
 return { allowed: address }
}
