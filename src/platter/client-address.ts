import { currentTime } from './expiry-time'
import { commit, email, need, text, type Actor } from './model'
import { administrators } from './permissions'
import { carrier, saveStops, stopped } from './stops'

/** Corrects a client's saved address. Drafts use the new one from now on. An offer that went out, signed or not, stays with
 * the address it went to: its link was opened and verified there, so a person replaces the signer on it. A stop goes along. */
export async function correctClient(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 need(administrators.includes(actor.role), 'Only the owner or an admin corrects a client’s address', 403)
 const client = await db.prepare('SELECT id,email FROM p_clients WHERE id=?').bind(text(input.id, 'a client')).first<{ id: string; email: string }>()
 need(client, 'Client not found', 404)
 need(input.from === client.email, 'This client’s address changed. Reload before correcting it.', 409)
 const address = email(input.email)
 need(address !== client.email, 'This is the address already saved')
 need(!await db.prepare('SELECT 1 FROM p_clients WHERE lower(email)=lower(?) AND id<>?').bind(address, client.id).first(), 'Another client already has this address. Nothing was changed.', 409)
 // Named signers carry their own address, so a person changes it there first and approves the offer again.
 const named = (await db.prepare(`SELECT p.title FROM p_proposals p WHERE p.client_id=? AND p.status IN ('draft','approved') AND EXISTS(SELECT 1 FROM json_each(p.recipient_plan) r WHERE lower(json_extract(r.value,'$.email'))=lower(?)) ORDER BY p.id LIMIT 5`).bind(client.id, client.email).all<{ title: string }>()).results
 need(!named.length, 'The signers of an offer that is not sent yet still name the old address. Change it there first: ' + named.map(offer => offer.title).join(', '), 409)
 const stop = await stopped(db, client.email), sent = `SELECT id FROM p_proposals WHERE client_id=? AND status IN ('sent','accepted')`
 await commit(db, actor, [
  db.prepare(`UPDATE p_shares SET recipient=? WHERE slot_id='client' AND recipient IS NULL AND proposal_id IN (${sent})`).bind(client.email, client.id),
  // A yes to reminders named the old mailbox.
  db.prepare(`DELETE FROM p_reminder_authority WHERE proposal_id IN (SELECT id FROM p_proposals WHERE client_id=? AND status IN ('draft','approved'))`).bind(client.id),
  // A send being prepared for the old address has to be read again.
  db.prepare(`UPDATE p_proposals SET version=version+1 WHERE client_id=? AND status IN ('draft','approved')`).bind(client.id),
  db.prepare('UPDATE p_clients SET email=?,version=version+1 WHERE id=?').bind(address, client.id),
  ...(stop ? [await saveStops(db, [{ email: address, at: stop.at, said_to: stop.said_to, ...(stop.elsewhere ? { elsewhere: true as const } : {}), reason: 'Said for the address saved before', recordedAt: await currentTime(db), by: carrier(actor) }])] : []),
 ], false, { sql: 'EXISTS(SELECT 1 FROM p_clients WHERE id=? AND email=?)', values: [client.id, client.email] })
 return { id: client.id, email: address, ...(stop ? { stopped: true } : {}) }
}
