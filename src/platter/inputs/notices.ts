import type { Bindings } from '../../auth.server'
import { currentTime, localDate } from '../expiry-time'
import { clientText, recipientMailLocale } from '../locales'
import { dispatchMail, queueMail } from '../mail'
import { heldAsDraft, isRefused, mailStatusSql, refusalNext, refusalReason } from '../mail-outcome'
import { commit, need, type Actor } from '../model'
import { senders } from '../permissions'
import { recipientPlan } from '../recipients'
import { installationZone } from '../reports/report-state'
import { saidStop, stopped } from '../stops'
import { inputProposal } from './ask'
import { actorRow, auditInput, isOpen, plain, proposalInputs } from './model'

async function owedItems(db: D1Database, id: string) {
 const owed = (await proposalInputs(db, id)).filter(item => isOpen(item) && item.stillNeeds[0]?.from === 'buyer')
 need(owed.length, 'The buyer owes nothing right now', 409)
 return owed
}

const optedOut = 'SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=? AND recipient=?'
const sentToday = "SELECT 1 FROM p_input_notices WHERE proposal_id=? AND status='sent' AND sent_on=?"
type Row = { id: string; revision: number; recipient_plan: string }

/** Who a reminder would go to and what about, or why none can go to this buyer. Drafting, sending and the list of options ask this. */
export async function reminderStanding(db: D1Database, row: Row) {
 const owed = await owedItems(db, row.id), signer = recipientPlan(row).find(recipient => recipient.role === 'signer')?.id ?? null
 const share = await db.prepare(`SELECT s.token,s.slot_id,COALESCE(s.recipient,c.email) AS recipient FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id
  JOIN p_clients c ON c.id=p.client_id WHERE p.id=? AND s.revision=p.revision AND p.status IN ('sent','accepted') AND (? IS NULL OR s.slot_id=?)`)
  .bind(row.id, signer, signer).first<{ token: string; slot_id: string | null; recipient: string }>()
 need(share, 'Send the proposal first. The buyer has no page to answer on yet.', 409)
 need(!await db.prepare(optedOut).bind(row.id, row.revision, share.recipient).first(), 'The buyer stopped email reminders for this proposal', 409)
 const stop = await stopped(db, share.recipient)
 need(!stop, saidStop(stop) + ' Nothing was sent. The owner can lift that on Clients.', 409)
 return { owed, share }
}

/** One reminder a day, whichever kind. A draft can wait for tomorrow. */
export async function remindedToday(db: D1Database, row: Row, recipient: string, at: number, zone: string) {
 const today = localDate(at, zone)
 const reminders = (await db.prepare("SELECT queued_at FROM p_reminder_runs WHERE proposal_id=? AND recipient=? AND kind='manual' AND queued_at>?")
  .bind(row.id, recipient, at - 2 * 86400000).all<{ queued_at: number }>()).results
 return Boolean(await db.prepare(sentToday).bind(row.id, today).first()) || reminders.some(run => localDate(run.queued_at, zone) === today)
}

/** Saves wording only. A person reads it and decides whether it goes out. One that nobody could send is refused here. */
export async function draftInputNotice(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await inputProposal(db, actor, input.id), message = plain(input.message, 'the message', 1000)
 const { owed } = await reminderStanding(db, row), at = await currentTime(db), by = actorRow(actor), noticeId = crypto.randomUUID()
 await commit(db, actor, [
  db.prepare("UPDATE p_input_notices SET status='discarded',resolved_by=?,resolved_at=? WHERE proposal_id=? AND status='draft'").bind(by.id, at, row.id),
  db.prepare("INSERT INTO p_input_notices(id,proposal_id,message,status,actor_id,actor_role,created_at) VALUES(?,?,?,'draft',?,?,?)")
   .bind(noticeId, row.id, message, by.id, by.role, at),
  auditInput(db, by, 'input.draft-notice', row.id, at),
 ])
 return { id: row.id, noticeId, status: 'draft', sent: false, about: owed.map(item => item.name),
  next: 'A person with sending rights reviews this on the proposal page. Nothing goes to the buyer until they send it.' }
}

const draftSql = "EXISTS(SELECT 1 FROM p_input_notices WHERE id=? AND proposal_id=? AND status='draft')"

export async function discardInputNotice(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await inputProposal(db, actor, input.id), at = await currentTime(db), by = actorRow(actor)
 await commit(db, actor, [
  db.prepare("UPDATE p_input_notices SET status='discarded',resolved_by=?,resolved_at=? WHERE id=?").bind(by.id, at, input.noticeId),
  auditInput(db, by, 'input.discard-notice', row.id, at),
 ], false, { sql: draftSql, values: [input.noticeId, row.id] })
 return { id: row.id }
}

/** A person's send. Follows the same opt-out, daily limit, sender and outbox rules as manual reminders. */
export async function sendInputNotice(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 const db = env.DB, row = await inputProposal(db, actor, input.id)
 need(senders.includes(actor.role), 'A person with sending rights sends this', 403)
 const message = plain(input.message, 'the message', 1000), { owed, share } = await reminderStanding(db, row), recipient = [row.id, row.revision, share.recipient]
 const at = await currentTime(db), zone = await installationZone(db), today = localDate(at, zone)
 need(!await remindedToday(db, row, share.recipient, at, zone), 'One reminder per calendar day is allowed', 429)
 const locale = await recipientMailLocale(db, row.id, share.slot_id, share.recipient), mailId = crypto.randomUUID(), by = actorRow(actor)
 const body = [message, clientText('Still needed from you:', locale) + '\n' + owed.map(item => `- ${item.name} (${item.dueOn})`).join('\n'),
  clientText('Send these on your proposal page:', locale) + '\n' + env.AUTH_ORIGIN + '/p/' + share.token,
  clientText('To stop reminders, verify your mailbox on the proposal and opt out.', locale)].join('\n\n')
 const noticeId = input.noticeId ?? crypto.randomUUID()
 await commit(db, actor, [
  input.noticeId
   ? db.prepare("UPDATE p_input_notices SET message=?,status='sent',resolved_by=?,resolved_at=?,recipient=?,mail_id=?,sent_on=? WHERE id=?")
    .bind(message, by.id, at, share.recipient, mailId, today, noticeId)
   : db.prepare(`INSERT INTO p_input_notices(id,proposal_id,message,status,actor_id,actor_role,created_at,resolved_by,resolved_at,recipient,mail_id,sent_on)
    VALUES(?,?,?,'sent',?,?,?,?,?,?,?,?)`).bind(noticeId, row.id, message, by.id, by.role, at, by.id, at, share.recipient, mailId, today),
  queueMail(env, row.id, share.recipient, clientText('Still needed: ', locale) + row.title, body, actor.id, null, mailId),
  auditInput(db, by, 'input.send-notice', row.id, at),
 ], false, {
  sql: `EXISTS(SELECT 1 FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id WHERE s.token=? AND p.id=? AND p.revision=? AND s.revision=p.revision AND p.status IN ('sent','accepted'))
   AND NOT EXISTS(${optedOut}) AND NOT EXISTS(${sentToday})${input.noticeId ? ' AND ' + draftSql : ''}`,
  values: [share.token, row.id, row.revision, ...recipient, row.id, today, ...(input.noticeId ? [input.noticeId, row.id] : [])],
 })
 await dispatchMail(env, row.id, mailId)
 const held = await db.prepare('SELECT held_reason FROM p_mail WHERE id=?').bind(mailId).first<string>('held_reason')
 if (!isRefused(held)) return { id: row.id, noticeId, message: 'Reminder queued.' }
 // Nothing left the building, and it can go once the owner turns on mail to customers. Keep the wording ready.
 if (heldAsDraft(held)) await db.prepare(`UPDATE p_input_notices SET status='draft',resolved_by=NULL,resolved_at=NULL,sent_on=NULL
  WHERE id=? AND status='sent' AND mail_id=? AND NOT EXISTS(SELECT 1 FROM p_input_notices d WHERE d.proposal_id=? AND d.status='draft')`).bind(noticeId, mailId, row.id).run()
 return { id: row.id, noticeId, message: ['Reminder not sent.', refusalReason(held), refusalNext(held)].filter(Boolean).join(' ') }
}

/** Shows what the outbox did with it, so a held message is not mistaken for a sent one. */
export async function inputNotices(db: D1Database, proposalIds: string[]) {
 return (await db.prepare(`SELECT n.id,n.proposal_id,n.message,n.status,n.actor_role,n.created_at,n.resolved_at,${mailStatusSql()} AS mail_status,m.held_reason
  FROM p_input_notices n LEFT JOIN p_mail m ON m.id=n.mail_id WHERE n.status<>'discarded' AND n.proposal_id IN (SELECT value FROM json_each(?))
  ORDER BY n.created_at,n.rowid`).bind(JSON.stringify(proposalIds)).all<any>()).results
}
