import type { Bindings } from '../auth.server'
import { mailOff } from '../mail.server.mjs'
import { actorById } from './credentials'
import { warningDay } from './expiry'
import { currentTime, expiryDeadline, localDate } from './expiry-time'
import { bouncedSql, mailStatusSql } from './mail-outcome'
import { agentAuthority, type Actor } from './model'
import { heldSql } from './open-offer'
import { scope, senders } from './permissions'
import { upcomingReminders } from './reminder-schedule'
import { reminderPolicy } from './reminders'
import { installationZone } from './reports/report-state'
import { stoppedSql } from './stops'

/** An agent sets a schedule only with this right. Keys and connections from before it existed never hold it. */
export const reminderScope = 'reminders.schedule'

type Earlier = { on: string; kind: string; mail: string | null }
/** Whether a scheduled reminder email will go for one offer. `mail` is the recorded mail outcome, never proof of reading. */
export type ReminderOutlook = { revision: number; earlier?: Earlier[]; /** The one automatic expiry warning email still to go, whatever the reminders do. */ expiryWarning?: { on: string; timeZone: string; what: string } } & (
 { willSend: true; nextOn: string; dates: string[]; timeZone: string; basis?: string }
 | { willSend: false; missing: string; who: string })

/** Reminders an agent set on the owner's lasting yes stop when it is taken back. Ones a person said yes to by themselves go on. */
const yesStands = async (db: D1Database, settings: { standing?: string }) => !settings.standing
 || Boolean(await db.prepare('SELECT 1 FROM agent_door_standing_approvals WHERE id=? AND revoked_at IS NULL').bind(settings.standing).first())
/** A schedule an agent set runs only while that agent has access. Pause, Stop and revocation hold it. */
export async function scheduleAccess(db: D1Database, senderId: string, settings: { agentKey?: string; standing?: string }) {
 if (!settings.agentKey) return true
 if (!await yesStands(db, settings)) return false
 const live = agentAuthority({ id: senderId, email: '', role: 'agent', keyId: settings.agentKey })
 return Boolean(await db.prepare('SELECT 1 WHERE ' + live.sql).bind(...live.values).first())
}

const onPage = 'on the proposal, under Email reminders'

/**
 * The one answer to “will a reminder go?” for every screen and agent. It reads what the scheduled run reads.
 * `unsent` asks about that revision as if it were sent now, beside whatever the client already has.
 */
export async function reminderOutlooks(env: Bindings, ids: string[], actor: Actor, unsent?: number) {
 const db = env.DB, visible = JSON.stringify(ids), now = await currentTime(db)
 const [facts, runs] = await db.batch<any>([
  db.prepare(`SELECT p.id,p.status,p.revision,p.recipient_plan,p.sales_owner_id,COALESCE(sh.recipient,c.email) AS recipient,
    e.sent_at,e.deadline_at,e.mode,e.period_days,e.expires_on,e.warning_days,e.warning_sent_at,e.warning_hold,e.warning_agent,e.owner_id AS expiry_owner,e.time_zone AS offer_zone,
    s.revision AS settings_revision,s.sender_id,s.recipient AS saved_recipient,s.time_zone,s.enabled,s.settings,
    EXISTS(SELECT 1 FROM p_reminder_authority a WHERE a.proposal_id=s.proposal_id AND a.revision=s.revision AND a.settings_version=s.version) AS authorized,
    EXISTS(SELECT 1 FROM p_reminder_optouts o WHERE o.proposal_id=p.id AND o.revision=p.revision AND o.recipient=COALESCE(sh.recipient,c.email)) AS opted_out,
    ${stoppedSql('COALESCE(sh.recipient,c.email)')} AS stopped,
    ${bouncedSql('p.id', 'COALESCE(sh.recipient,c.email)')} AS bounced,
    EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision) AS withdrawn,${heldSql()} AS held,
    EXISTS(SELECT 1 FROM p_outcome_records d WHERE d.proposal_id=p.id AND d.revision=p.revision AND d.kind='declined') AS declined
   FROM p_proposals p JOIN p_clients c ON c.id=p.client_id
   LEFT JOIN p_shares sh ON sh.proposal_id=p.id AND sh.slot_id='client'
   LEFT JOIN p_expiry e ON e.proposal_id=p.id LEFT JOIN p_reminder_settings s ON s.proposal_id=p.id
   WHERE p.id IN (SELECT value FROM json_each(?))`).bind(visible),
  db.prepare(`SELECT r.proposal_id,r.revision,r.recipient,r.kind,r.slot,r.local_date,CASE WHEN m.held_reason='sender_not_authorized' THEN 'withheld' ELSE ${mailStatusSql()} END AS mail
   FROM p_reminder_runs r LEFT JOIN p_reminder_transport t ON t.run_id=r.id LEFT JOIN p_mail m ON m.id=t.mail_id
   WHERE r.proposal_id IN (SELECT value FROM json_each(?)) ORDER BY r.queued_at,r.id`).bind(visible),
 ])
 const policy = await reminderPolicy(db), zone = await installationZone(db)
 // Who may still send is asked once per sender, not once per offer.
 const mine = new Map<string, Set<string>>()
 for (const id of new Set<string>(facts.results.filter((row: any) => row.enabled && row.authorized).map((row: any) => row.sender_id))) {
  const sender = await actorById(db, id), right = sender && senders.includes(sender.role) ? scope(sender, 'send') : null
  const found = right && right.sql !== '0' ? (await db.prepare(`SELECT id FROM p_proposals p WHERE p.id IN (SELECT value FROM json_each(?)) AND (${right.sql})`)
   .bind(visible, ...right.values).all<{ id: string }>()).results : []
  mine.set(id, new Set(found.map(row => row.id)))
 }
 const access = new Map<string, boolean>()
 const byId = new Map<string, any>(facts.results.map((row: any) => [row.id, row]))
 /** The warning the scheduled run will send for the offer the client has, or for one about to be sent. */
 const warningDue = async (row: any, open: boolean): Promise<Pick<ReminderOutlook, 'expiryWarning'>> => {
  if (row.warning_days === null || row.mode === 'never' || !open && unsent === undefined || row.stopped || row.bounced || mailOff(env)) return {}
  if (open && (row.opted_out || row.withdrawn || row.held || row.declined || row.warning_sent_at !== null || row.warning_hold
   || !await scheduleAccess(db, row.expiry_owner, JSON.parse(row.warning_agent ?? '{}')))) return {}
  const deadlineAt = open ? row.deadline_at : expiryDeadline(row.mode, row.period_days, row.expires_on, now, zone).deadlineAt
  if (deadlineAt === null || deadlineAt <= now) return {}
  const timeZone = (row.saved_recipient === row.recipient ? row.time_zone : null) ?? row.offer_zone ?? zone
  const on = warningDay(deadlineAt, row.warning_days, timeZone, policy, now)
  // The follow-up list carries this, so its words name no private field of an offer.
  return on ? { expiryWarning: { on, timeZone, what: 'One automatic expiry warning email goes to the buyer on this date, unless they have signed, declined or stopped email by then. The offer is still open that day.'
   + (open ? '' : ' It counts from a send today.' + (actor.role === 'agent' ? ' When an agent sends the offer, it goes only where a yes of the company’s named it: an approval of the send, or the owner’s lasting yes.' : '')) } } : {}
 }

 return async (id: string): Promise<ReminderOutlook | null> => {
  const row = byId.get(id)
  if (!row || row.status === 'accepted') return null
  const revision = unsent ?? row.revision, open = unsent === undefined && row.status === 'sent'
  const own = runs.results.filter((run: any) => run.proposal_id === id && run.revision === revision)
  const earlier = own.length ? { earlier: own.map((run: any) => ({ on: run.local_date, kind: run.kind, mail: run.mail })) } : {}
  const warning = await warningDue(row, open)
  const none = (missing: string, who: string): ReminderOutlook => ({ revision, willSend: false, missing, who, ...earlier, ...warning })
  const can = actor.role === 'agent' && actor.scopes?.includes(reminderScope) && row.sales_owner_id === actor.id
  const authorize = can ? (open ? 'You can, with platter.reminders.schedule' : 'You can, by passing reminders with the send') + `, once you know the buyer’s time zone. Or a person who may send this offer, ${onPage}.`
   : `A person who may send this offer gives both ${onPage}.` + (actor.role === 'agent' ? ` An agent needs the ${reminderScope} permission from the owner.` : '')

  if ((open || unsent === undefined && row.status === 'withdrawn') && (row.withdrawn || row.declined)) return none(row.declined ? 'The buyer declined the offer.' : 'The offer was withdrawn.', 'No one. A new revision needs its own schedule.')
  if (open && row.held) return none('Signing on this revision was stopped, so nothing reminds the buyer of it.', 'No one. The new revision needs its own schedule.')
  if (open && row.deadline_at !== null && row.deadline_at <= now) return none('The offer expired.', 'A person extends it or sends a revision.')
  if (JSON.parse(row.recipient_plan ?? '[]').length) return none('Offers with several people to sign get no reminder emails, only expiry warnings.', 'A person writes to them.')
  if (row.stopped) return none('This person asked not to be emailed.', 'Only the owner can lift that, if the person asked for email again.')
  if (row.opted_out) return none('The buyer stopped reminders for this offer.', 'No one. Do not remind them by another email.')
  if (row.bounced) return none('The mail service returned an email to this address, so reminders are held.', 'The person who sent the offer corrects the address or closes the bounce notice, in Platter.')
  if (mailOff(env)) return none('Email is turned off for this installation.', 'Whoever runs this installation connects email. No page in Platter does it.')
  if (row.settings_revision !== revision) return none('No one authorized reminders for this ' + (row.settings_revision ? 'revision' : 'offer') + '. The buyer’s time zone and a yes are missing.', authorize)
  if (!row.enabled) return none('A person turned reminders off for this offer.', `A person who may send this offer turns them on ${onPage}.`)
  const again = `A person who may send this offer authorizes them again ${onPage}.`
  if (!row.authorized) return none('The saved schedule has no current yes.', again)
  if (row.saved_recipient !== row.recipient) return none('The buyer’s address changed after the schedule was authorized.', again)
  if (!mine.get(row.sender_id)?.has(id)) return none('The person whose yes the schedule runs on may no longer send this offer.', again)
  const settings = JSON.parse(row.settings)
  if (!await yesStands(db, settings)) return none('The owner took back the yes these reminders ran on, so they are held.', authorize)
  if (settings.agentKey) {
   if (!access.has(settings.agentKey)) access.set(settings.agentKey, await scheduleAccess(db, row.sender_id, settings))
   if (!access.get(settings.agentKey)) return none('The agent that scheduled the reminders is paused or no longer has access, so they are held.', 'If it is paused, the owner resumes it. Otherwise ' + again[0]!.toLowerCase() + again.slice(1))
  }
  if (open && row.sent_at === null) return none('The offer has no recorded send date to count from.', 'A person sends a reminder ' + onPage + '.')

  const sentAt = open ? row.sent_at : now
  const expiry = open ? { expiresOn: row.expires_on, deadlineAt: row.deadline_at } : expiryDeadline(row.mode ?? 'never', row.period_days, row.expires_on, sentAt, zone)
  const claimed = own.filter((run: any) => run.kind === 'scheduled' && run.recipient === row.recipient).map((run: any) => run.slot)
  // The buyer gets one letter a day, so a day with the warning or another reminder is taken.
  const taken = [...own.filter((run: any) => run.recipient === row.recipient).map((run: any) => run.local_date), ...(warning.expiryWarning ? [warning.expiryWarning.on] : []),
   ...(open && row.warning_sent_at !== null ? [localDate(row.warning_sent_at, row.time_zone)] : [])]
  const dates = upcomingReminders(settings, sentAt, row.time_zone, expiry, policy, claimed, now, taken).map(slot => slot.date)
  if (!dates.length) return none(claimed.length ? 'No scheduled reminder is left for this offer.' : 'None of the scheduled days falls before the offer closes.', `A person who may send this offer sets more days ${onPage}.`)
  return { revision, willSend: true, nextOn: dates[0], dates, timeZone: row.time_zone, ...(open ? {} : { basis: 'If it is sent today.' }), ...earlier, ...warning }
 }
}
export const reminderOutlook = async (env: Bindings, id: string, actor: Actor, unsent?: number) => (await reminderOutlooks(env, [id], actor, unsent))(id)
