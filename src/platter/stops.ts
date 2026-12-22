import { currentTime } from './expiry-time'
import { commit, email, need, text, type Actor } from './model'

// People who told the company to stop emailing them. They need not be clients, and most were told to another product.
// Each is one contact record under the address itself, so no import can add a second one or write over it.
const id = (address: string) => 'stop:' + address.trim().toLowerCase()
export const isStop = (contactId: string) => contactId.startsWith('stop:')
export const noStops = "id NOT LIKE 'stop:%'"
/** True when the address held by this SQL expression asked not to be emailed. */
export const stoppedSql = (address: string) => `EXISTS(SELECT 1 FROM p_contacts stopped WHERE stopped.id='stop:'||lower(trim(${address})))`
export const stopped = async (db: D1Database, address: string) => Boolean(await db.prepare('SELECT 1 FROM p_contacts WHERE id=?').bind(id(address)).first())
export type Stop = { email: string; reason: string; recordedAt: number }
export async function readStops(db: D1Database): Promise<Stop[]> {
 return (await db.prepare("SELECT data_json FROM p_contacts WHERE id LIKE 'stop:%' ORDER BY id").all<{ data_json: string }>()).results.map(row => {
  const { email, reason, recorded_at } = JSON.parse(row.data_json)
  return { email, reason, recordedAt: recorded_at }
 })
}
export async function stopCommand(db: D1Database, actor: Actor, name: string, input: Record<string, unknown>) {
 if (name === 'client.stop') {
  need(actor.role === 'owner' || actor.role === 'agent' && actor.scopes?.includes('clients.write'), 'Only the owner or an agent that adds clients records this', 403)
  const given = input.emails ?? [input.email]
  need(Array.isArray(given) && given.length > 0 && given.length <= 100, 'Name 1 to 100 email addresses')
  const emails = [...new Set((given as unknown[]).map(value => email(value).toLowerCase()))], reason = text(input.reason || 'Asked not to be emailed', 'a reason', 300), at = await currentTime(db)
  const rows = emails.map(address => ({ id: id(address), company_id: null, version: 1, email: address, do_not_contact: true, reason, recorded_at: at }))
  await commit(db, actor, [db.prepare("INSERT INTO p_contacts(id,data_json,version) SELECT json_extract(value,'$.id'),value,1 FROM json_each(?) WHERE true ON CONFLICT(id) DO NOTHING").bind(JSON.stringify(rows))])
  return { stopped: emails }
 }
 need(name === 'client.unstop', 'Unknown client action', 404)
 need(actor.role === 'owner', 'Only the owner records that a person wants email again', 403)
 need(input.confirm === true || input.confirm === 'yes', 'Confirm that this person asked for email again')
 const address = email(input.email).toLowerCase()
 await commit(db, actor, [db.prepare('DELETE FROM p_contacts WHERE id=?').bind(id(address))])
 return { allowed: address }
}
