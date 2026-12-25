import type { Bindings } from '../auth.server'
import { carriesLink } from './agent-words'
import { namesAccount } from './inputs/ask'
import { actorRow, hiddenCharacters, plain } from './inputs/model'
import { dispatchMail, queueMail } from './mail'
import { isRefused, mailStatusSql, notSentSql, refusalNext, refusalReason } from './mail-outcome'
import { agentAuthority, commit, hash, need, needKnown, text, type Actor } from './model'
import { mailLeaves } from './no-mail'
import { permitted, scope } from './permissions'
import { currentTime } from './expiry-time'
import { saidStop, stopped } from './stops'

/** Writing first is more than answering, so it is a permission of its own. Only a Business grants it, where a person can be asked. */
export const messageScope = 'messages.send'
const event = 'client.message'
type Signed = { id: string; status: string }

/** Its words, exactly as the client gets them. An agent's carry no link and no bank details. */
export function messageWords(input: Record<string, unknown>, agent: boolean): [string, string] {
 const read = (value: unknown, label: string, max: number) => {
  if (agent) return plain(value, label, max)
  const words = text(value, label, max).replace(/\r\n/g, '\n')
  need(!hiddenCharacters.test(words), 'Remove control or direction characters from ' + label)
  return words
 }
 const subject = read(input.subject, 'the subject', 200), body = read(input.text, 'the message', 5000)
 need(!subject.includes('\n'), 'Write the subject on one line')
 need(!agent || !carriesLink(subject + '\n' + body), 'Leave links and website addresses out of this message. A person sends those from the proposal page, under Write to the client.')
 need(!agent || !namesAccount(subject + '\n' + body), 'Take the account details out of this message. A person sends those from the proposal page, under Write to the client.')
 return [subject, body]
}

/** The address on the signature. A later change to the client's own record does not redirect a message. Only an emailed code proved it. */
export const signerOf = (db: D1Database, id: string) => db.prepare(`SELECT p.title,a.name,a.email,COALESCE(f.method='mailbox code',0) AS proved FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision
 LEFT JOIN p_signature_facts f ON f.proposal_id=a.proposal_id AND f.revision=a.revision WHERE p.id=? AND p.status='accepted'`).bind(id).first<{ title: string; name: string; email: string; proved: number }>()

/** Who a message on this offer would reach, or why none can go now. Sending and the list of options ask this. */
export async function messageStanding(env: Bindings, actor: Actor, row: Signed) {
 const signer = await signerOf(env.DB, row.id)
 needKnown(signer, 'Not everyone has signed this offer, and a plain message goes only to the person who signed a complete agreement. Nothing was sent.',
  { code: 'not_signed', next: 'Read platter.buyers.options with this id for what can go to this buyer now.' })
 needKnown(await mailLeaves(env, actor.id), 'Email is off for this company, so nothing was sent. A person tells the client another way, or the owner turns on email first.',
  { code: 'mail_off', next: 'Do not call again while email is off. Give the person you work for the words, so they can tell the client another way.' })
 const stop = await stopped(env.DB, signer.email)
 needKnown(!stop, saidStop(stop) + ' Nothing was sent. The owner can lift that on Clients if they asked for email again.',
  { code: 'client_stopped_email', next: 'Stop here and tell the person you work for. Do not send by another route.' })
 return signer
}

/** A message and its history entry share one id, made from who asks, the offer and the request. */
async function messageIdFor(actor: Actor, id: string, requestId: unknown) {
 const key = await hash([event, actorRow(actor).id, id, text(requestId, 'a request id')].join('\n'))
 return `${key.slice(0, 8)}-${key.slice(8, 12)}-${key.slice(12, 16)}-${key.slice(16, 20)}-${key.slice(20, 32)}` as const
}

/** The same words to the same person under another request: with no time limit while they may have left, and for a day once the mail service took them. */
const sameWords = (id: string, recipient: string, [subject, body]: [string, string], mailId: string) => ({
 sql: `FROM p_mail m JOIN p_audit e ON e.id=m.id AND e.action='${event}' WHERE m.proposal_id=? AND m.recipient=? AND m.subject=? AND m.body=? AND m.id<>?
  AND NOT ${notSentSql()} AND (m.status<>'accepted' OR m.created_at>?)`, values: [id, recipient, subject, body, mailId, Date.now() - 86400000] })

/** An agent that lost an answer may ask again under a new key. The client still gets those words once. A person sees each message on the page and decides. */
async function notRepeated(db: D1Database, same: ReturnType<typeof sameWords>) {
 const earlier = await db.prepare(`SELECT m.id,m.status ${same.sql} ORDER BY m.status='accepted' LIMIT 1`).bind(...same.values).first<{ id: string; status: string }>()
 needKnown(!earlier || earlier.status !== 'accepted', `These exact words already went to this client within the last day (message ${earlier?.id}). Nothing was sent again.`,
  { code: 'already_sent', next: 'Do not send them again. If the client should get them twice, a person sends them from the proposal page.' })
 needKnown(!earlier, `These exact words may already have been sent to this client (message ${earlier?.id}): how that ended is not known. Nothing was sent again.`,
  { code: 'may_have_been_sent', uncertain: true, next: 'Do not repeat it, also in other words. Tell the owner: they look at the message on the proposal page, under Write to the client, and at the mail service’s own log.' })
}

/** Everything that would refuse this message, read before a person is asked and again when it is sent. */
export async function checkMessage(env: Bindings, actor: Actor, input: Record<string, unknown>, requestId: unknown) {
 const agent = actor.role === 'agent'
 need(!agent || actor.keyId && actor.scopes?.includes(messageScope), 'No grant for this action', 403)
 const row = await permitted(env.DB, actor, input.id, agent ? 'view' : 'send')
 need(!agent || row.sales_owner_id === actor.id, 'Another person sells this offer. They write to this client.', 403)
 const words = messageWords(input, agent), signer = await messageStanding(env, actor, row)
 const same = agent ? sameWords(row.id, signer.email, words, await messageIdFor(actor, row.id, requestId)) : null
 if (same) await notRepeated(env.DB, same)
 return { row, words, signer, same }
}

/** What must still hold in the write that saves it and again as it leaves: the same signer and, for an agent, its live access, folders and sales owner. */
function stillHolds(actor: Pick<Actor, 'id' | 'role' | 'keyId'>, id: string, recipient: string) {
 const signed = "p.id=? AND p.status='accepted' AND EXISTS(SELECT 1 FROM p_acceptances s WHERE s.proposal_id=p.id AND s.revision=p.revision AND s.email=?)"
 if (actor.role !== 'agent') return { sql: `EXISTS(SELECT 1 FROM p_proposals p WHERE ${signed})`, values: [id, recipient] }
 const agent: Actor = { ...actor, email: '' }, live = agentAuthority(agent), visible = scope(agent, 'view')
 return { sql: `EXISTS(SELECT 1 FROM p_proposals p WHERE ${signed} AND p.sales_owner_id=? AND (${visible.sql})) AND ${live.sql}`, values: [id, recipient, actor.id, ...visible.values, ...live.values] }
}

/** A message can wait in the outbox. It leaves only while what let it in still holds. */
export async function messageAuthority(env: Bindings, mail: { id: string; proposal_id: string; recipient: string; sender_id: string }) {
 const by = await env.DB.prepare(`SELECT actor_id,actor_role FROM p_audit WHERE id=? AND action='${event}'`).bind(mail.id).first<{ actor_id: string; actor_role: Actor['role'] }>()
 if (!by) return
 const holds = stillHolds({ id: mail.sender_id, role: by.actor_role, ...(by.actor_role === 'agent' ? { keyId: by.actor_id.slice(6) } : {}) }, mail.proposal_id, mail.recipient)
 need(await env.DB.prepare('SELECT 1 WHERE ' + holds.sql).bind(...holds.values).first(), 'This message may no longer go to this client', 403)
}

const statusSql = `CASE WHEN m.held_reason='sender_not_authorized' THEN 'withheld' ELSE ${mailStatusSql()} END`
type Outcome = { status: string; held_reason: string | null }
/** What became of it, in words for a person and an agent. */
export const messageOutcome = ({ status, held_reason }: Outcome) => isRefused(held_reason) ? ['Not sent.', refusalReason(held_reason), refusalNext(held_reason)].filter(Boolean).join(' ')
 : status === 'accepted' ? 'Sent. The mail service took it, which does not prove that it arrived or was read.'
 : status === 'withheld' ? 'Not sent. The right to send it ended before it left.'
 : status === 'local' ? 'Kept in the local outbox. Nothing was emailed.'
 : status === 'pending' ? 'Not sent yet. It is saved and may still leave. Do not send it again.'
 : 'It may have been sent: Platter has no answer from the mail service on record. Do not send it again. A person looks at the mail service’s own log or asks the client first.'

/** One message to the person who signed, once for each request. */
export async function sendMessage(env: Bindings, actor: Actor, input: Record<string, unknown>, requestId: unknown) {
 const db = env.DB, by = actorRow(actor), id = text(input.id, 'a proposal'), mailId = await messageIdFor(actor, id, requestId)
 const saved = () => db.prepare(`SELECT m.recipient,m.subject,m.body,m.held_reason,${statusSql} AS status FROM p_mail m WHERE m.id=?`).bind(mailId).first<Outcome & { recipient: string; subject: string; body: string }>()
 if (!await saved()) {
  const { signer, words, same } = await checkMessage(env, actor, input, requestId), holds = stillHolds(actor, id, signer.email)
  if (same) { holds.sql += ` AND NOT EXISTS(SELECT 1 ${same.sql})`; holds.values.push(...same.values) }
  try {
   await commit(db, actor, [
    queueMail(env, id, signer.email, ...words, actor.id, null, mailId),
    db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(mailId, by.id, by.role, event, id, await currentTime(db)),
   ], false, holds)
  } catch (error) {
   // The same request came twice at once, and the other one saved it. The same words under another request are refused by name.
   if (!await saved()) { if (same) await notRepeated(db, same); throw error }
  }
 }
 const [subject, body] = messageWords(input, actor.role === 'agent'), asked = (await saved())!
 need(asked.subject === subject && asked.body === body, 'This request already sent other words. Reload before writing again.', 409)
 // The message is saved. A mail problem is reported as its recorded status, not as a failed call.
 try { await dispatchMail(env, id, mailId) } catch { /* The row below holds the outcome. */ }
 const sent = (await saved())!
 return { id, messageId: mailId, to: sent.recipient, status: sent.status, message: messageOutcome(sent) }
}

/** Every plain message on these offers, for the people who work on them. */
export async function clientMessages(db: D1Database, ids: string[]) {
 return (await db.prepare(`SELECT m.id,m.proposal_id,m.recipient,m.subject,m.body,m.created_at,m.held_reason,${statusSql} AS status,a.actor_role FROM p_mail m JOIN p_audit a ON a.id=m.id AND a.action='${event}'
  WHERE m.proposal_id IN (SELECT value FROM json_each(?)) ORDER BY m.created_at DESC,m.rowid DESC`).bind(JSON.stringify(ids)).all<Outcome & { id: string; proposal_id: string; recipient: string; subject: string; body: string; created_at: number; actor_role: string }>()).results
}
export type ClientMessage = Awaited<ReturnType<typeof clientMessages>>[number]
