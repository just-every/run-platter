import type { Bindings } from '../auth.server'
import { actorById } from './credentials'
import { deliveryChange } from './delivery-settings'
import { currentTime, localDate } from './expiry-time'
import { expiryFor } from './expiry'
import { recipientMailLocale } from './locales'
import { commit, need, needKnown, proposal, text, type Actor } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { mailLeaves } from './no-mail'
import { permitted, scope } from './permissions'
import { recipientPlan } from './recipients'
import { reminderCopy } from './reminder-messages'
import { reminderOutlook, reminderScope } from './reminder-outlook'
import { reminderSlots } from './reminder-schedule'
import { reminderBase, reminderBody, reminderDays, reminderPolicy } from './reminders'
import { validZone } from './reports/zone'
import { stopped } from './stops'

export type ReminderRequest = { timeZone: string; afterDays?: number[]; beforeDays?: number[]; clientFirstName?: string }

const dayList = { type: 'array', maxItems: 20, items: { type: 'integer', minimum: 1, maximum: 365 } }
export const reminderFields = {
 timeZone: { type: 'string', minLength: 1, maxLength: 100, description: 'The client’s IANA time zone, such as America/Chicago, from the client, the firm or a known place of business. Never guess it from your own.' },
 afterDays: { ...dayList, description: 'Days after sending. Without afterDays and beforeDays the offer’s own default days and limit apply.' },
 beforeDays: { ...dayList, description: 'Days before the offer closes.' },
 clientFirstName: { type: 'string', minLength: 1, maxLength: 100, description: 'Only when the firm’s reminder message uses a first name.' },
}
export const remindersField = { type: 'object', properties: reminderFields, required: ['timeZone'], additionalProperties: false,
 description: `Reminder emails to go later while this offer is unsigned, in the firm’s own wording. Needs the ${reminderScope} permission. The yes to this send covers exactly these. Leave out to send none.` }

/** One spelling of a request, so a repeat can be told from a different one. */
export const askedReminders = ({ timeZone, afterDays, beforeDays, clientFirstName }: ReminderRequest) => ({ timeZone, afterDays, beforeDays, clientFirstName })

/** The exact days, limit and zone a request asks for. The offer’s limit on reminders holds for agents too. */
export async function requestedSchedule(db: D1Database, id: string, input: unknown) {
 need(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => Object.hasOwn(reminderFields, key)), 'reminders takes timeZone, afterDays, beforeDays and clientFirstName')
 const asked = input as ReminderRequest, zone = text(asked.timeZone, 'the client’s IANA time zone', 100)
 need(validZone(zone), 'Use the client’s IANA time zone, such as America/Chicago')
 need(asked.clientFirstName === undefined || typeof asked.clientFirstName === 'string', 'clientFirstName must be text')
 need([asked.afterDays, asked.beforeDays].every(list => list === undefined || Array.isArray(list)), 'Give reminder days as lists of whole numbers')
 const base = await reminderBase(db, id), own = asked.afterDays !== undefined || asked.beforeDays !== undefined
 const afterDays = reminderDays(own ? asked.afterDays ?? [] : base.reminderDays, []), beforeDays = reminderDays(own ? asked.beforeDays ?? [] : base.beforeExpiryDays, [])
 const count = afterDays.length + beforeDays.length, limit = Number(base.reminderCap)
 need(limit > 0, 'The firm allows no scheduled reminders on this offer. A person can change that on the proposal, under Email reminders.', 409)
 need(count, 'Name at least one reminder day')
 need(!own || count <= limit, `The firm allows at most ${limit} scheduled reminder${limit === 1 ? '' : 's'} on this offer. Name fewer days, or ask a person to raise it on the proposal.`, 409)
 return { zone, afterDays, beforeDays, count, limit }
}
type Schedule = Awaited<ReturnType<typeof requestedSchedule>>

/** What a person approving it reads. */
export function scheduleWords({ zone, afterDays, beforeDays, count, limit }: Schedule) {
 const list = (days: number[]) => (days.length > 1 ? days.slice(0, -1).join(', ') + ' and ' : '') + days.at(-1) + (days.length === 1 && days[0] === 1 ? ' day' : ' days')
 return `Reminder emails to the client: ${[afterDays.length ? list(afterDays) + ' after sending' : '', beforeDays.length ? list(beforeDays) + ' before it closes' : ''].filter(Boolean).join(', and ')}. At most ${Math.min(count, limit)}, outside quiet hours in ${zone}`
}

/** Subject and words of each of those emails, with `link` where the client's own link goes. An offer that closes some days
 * after sending has no closing date before it goes out, and its words must not change while a person decides. */
export async function reminderMail(db: D1Database, row: any, asked: { clientFirstName?: unknown }, link: string, sending: boolean): Promise<[string, string]> {
 const [owner, old, expiry] = await Promise.all([actorById(db, row.sales_owner_id), db.prepare('SELECT * FROM p_reminder_settings WHERE proposal_id=?').bind(row.id).first<any>(), expiryFor(db, row)])
 need(owner, 'The issuing owner may no longer send this offer', 403)
 const copy = await reminderCopy(db, owner, row, asked.clientFirstName === undefined ? {} : { clientFirstName: asked.clientFirstName }, old, sending && expiry.mode === 'days' ? `[closing date, ${expiry.days} days after sending]` : undefined)
 return [copy.subject, reminderBody(copy.message, link, await recipientMailLocale(db, row.id, 'client'))]
}

/**
 * Checks everything a schedule needs before anyone is asked for a yes, and returns the writes that belong to it.
 * `row` is the offer as the client has it, or as this send makes it. `sentAt` is null for a send happening now.
 */
export async function agentSchedule(env: Bindings, actor: Actor, row: any, input: unknown, sentAt: number | null, at?: number) {
 const db = env.DB, now = at ?? await currentTime(db)
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes(reminderScope), `Scheduling reminder emails needs the ${reminderScope} permission, which only the owner gives. Nothing was sent or scheduled. Without it, leave reminders out and ask a person to authorize them on the proposal.`, 403)
 need(row.sales_owner_id === actor.id, 'Ask the sales owner to schedule reminders for this offer', 403)
 const owner = await actorById(db, actor.id), sending = owner && scope(owner, 'send')
 need(owner && sending && sending.sql !== '0' && await db.prepare(`SELECT 1 FROM p_proposals p WHERE id=? AND (${sending.sql})`).bind(row.id, ...sending.values).first(), 'The issuing owner may no longer send this offer', 403)
 need(!recipientPlan(row).length, 'Offers with several recipients get no reminder emails', 409)
 const old = await db.prepare('SELECT * FROM p_reminder_settings WHERE proposal_id=?').bind(row.id).first<any>(), saved = old ? JSON.parse(old.settings) : null
 // A person’s choice for this revision stands, also when it is to send none.
 need(!old || old.revision !== row.revision || saved.agentKey, 'A person already set the reminders for this offer. Read them on the offer and leave them as they are, or ask a person to change them.', 409)
 const schedule = await requestedSchedule(db, row.id, input), { zone, limit } = schedule, asked = askedReminders(input as ReminderRequest)
 const expiry = await expiryFor(db, row), share = await db.prepare("SELECT recipient FROM p_shares WHERE proposal_id=? AND slot_id='client'").bind(row.id).first<{ recipient: string | null }>()
 const recipient = share?.recipient ?? (await db.prepare('SELECT email FROM p_clients WHERE id=?').bind(row.client_id).first<{ email: string }>())!.email
 let { afterDays, beforeDays } = schedule, sent = 0
 if (sentAt !== null) {
  // A day that passed before this yes is not made up for afterwards.
  const ahead = new Set(reminderSlots(schedule, sentAt, zone, { date: expiry.date, deadlineAt: expiry.deadlineAt }, await reminderPolicy(db)).filter(slot => slot.at > now && (expiry.deadlineAt === null || slot.at < expiry.deadlineAt)).map(slot => slot.id))
  afterDays = afterDays.filter(day => ahead.has('after:' + day)); beforeDays = beforeDays.filter(day => ahead.has(`before:${expiry.date}:${day}`))
  need(ahead.size, `None of these days is still ahead. The offer went out on ${localDate(sentAt, zone)}. Name later days.`, 409)
  sent = (await db.prepare("SELECT COUNT(*) AS count FROM p_reminder_runs WHERE proposal_id=? AND revision=? AND recipient=? AND kind='scheduled'").bind(row.id, row.revision, recipient).first<number>('count'))!
  need(sent < limit, `The client already had the ${limit} scheduled reminder${limit === 1 ? '' : 's'} the firm allows on this offer.`, 409)
 }
 const cap = Math.min(limit, sent + afterDays.length + beforeDays.length)
 const copy = await reminderCopy(db, owner!, row, asked.clientFirstName === undefined ? {} : { clientFirstName: asked.clientFirstName }, old)
 const settings = { afterDays, beforeDays, cap, ...(copy.messageTemplate ? { messageTemplate: copy.messageTemplate } : {}), agentKey: actor.keyId, ...(actor.standing ? { standing: actor.standing } : {}) }
 const version = old?.version ?? 0
 const same = Boolean(old && old.revision === row.revision && old.enabled && old.time_zone === zone && old.recipient === recipient && old.settings === JSON.stringify(settings))
 const writes = [
  db.prepare(`INSERT INTO p_reminder_settings(proposal_id,revision,sender_id,recipient,time_zone,enabled,settings,subject,message) VALUES(?,?,?,?,?,1,?,?,?)
   ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,sender_id=excluded.sender_id,recipient=excluded.recipient,time_zone=excluded.time_zone,enabled=1,
    settings=excluded.settings,subject=excluded.subject,message=excluded.message,version=p_reminder_settings.version+1`)
   .bind(row.id, row.revision, actor.id, recipient, zone, JSON.stringify(settings), copy.subject, copy.message),
  deliveryChange(db, owner!, row, 'reminder.configure', { enabled: true, timeZone: zone, ...settings, ...copy, consent: true, asked }, now),
  db.prepare('DELETE FROM p_reminder_authority WHERE proposal_id=?').bind(row.id),
  db.prepare('INSERT INTO p_reminder_authority(proposal_id,revision,settings_version) VALUES(?,?,?)').bind(row.id, row.revision, version + 1),
 ]
 return { writes, same, planned: cap - sent, guard: { sql: 'COALESCE((SELECT version FROM p_reminder_settings WHERE proposal_id=?),0)=?', values: [row.id, version] as any[] } }
}

/** Refuses before a yes what a send with these reminders would refuse. Returns how many emails they can cause. */
export async function checkSendReminders(env: Bindings, actor: Actor, id: string, input: unknown) {
 const offer = await proposal(env.DB, id)
 return (await agentSchedule(env, actor, negotiatedView(offer, await pendingNegotiation(env.DB, offer.id)), input, null)).planned
}

async function sentOffer(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 const db = env.DB, row = await permitted(db, actor, input.id), expiry = await expiryFor(db, row)
 const withdrawn = await db.prepare('SELECT 1 FROM p_withdrawals WHERE proposal_id=? AND revision=?').bind(row.id, row.revision).first()
 need(row.status === 'sent' && !withdrawn, 'This works on an offer the client has and has not signed. For one that has not gone out yet, pass reminders with the send.', 409)
 need(!expiry.expired, 'The offer expired. A person extends it or sends a revision first.', 409)
 need(row.revision === input.revision, `The client has revision ${row.revision}. Read the offer again.`, 409)
 need(expiry.sentAt !== null, 'This offer has no recorded send date to count from. Ask a person to remind the client.', 409)
 const recipient = await db.prepare("SELECT COALESCE(s.recipient,c.email) AS email FROM p_clients c LEFT JOIN p_shares s ON s.proposal_id=? AND s.slot_id='client' WHERE c.id=?").bind(row.id, row.client_id).first<string>('email')
 need(!await stopped(db, recipient!), 'This person asked not to be emailed. Do not remind them another way.', 409)
 need(!await db.prepare('SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=? AND recipient=?').bind(row.id, row.revision, recipient).first(), 'The client stopped reminders for this offer. Do not remind them another way.', 409)
 // Saved now, they would start by themselves on the day email is turned on, and nobody would have said yes to them.
 needKnown(await mailLeaves(env, actor.id), 'Email is off for this company, so no reminder email can go. Nothing was scheduled.', { code: 'mail_off', next: 'Do not call again while email is off: a person writes to the client. Once the owner has turned email on, schedule the reminders then.' })
 const { id: _id, revision: _revision, ...asked } = input
 return { row, ...await agentSchedule(env, actor, row, asked, expiry.sentAt) }
}
/** Refuses here what the call would refuse, so nobody is asked to approve it. Returns how many emails it can cause. */
export const checkReminders = async (env: Bindings, actor: Actor, input: Record<string, unknown>) => (await sentOffer(env, actor, input)).planned

/** The same yes for an offer that already went out. Sends nothing itself. */
export async function scheduleReminders(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 const { row, writes, same, guard } = await sentOffer(env, actor, input)
 if (!same) await commit(env.DB, actor, writes, false, { sql: `EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND revision=? AND status='sent') AND ${guard.sql}`,
  values: [row.id, row.version, row.revision, ...guard.values] })
 return { id: row.id, revision: row.revision, reminders: await reminderOutlook(env, row.id, actor) }
}
