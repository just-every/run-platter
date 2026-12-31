import { clientLocales, clientText, recipientMailLocale, type ClientLocale } from './locales'
import { electronicOpenSql } from './electronic-records'
import { deliveryChange } from './delivery-settings'
import { actorById } from './credentials'
import { permitted, senders } from './permissions'
import type { Bindings } from '../auth.server'
import { commit, exact, fail, need, proposal, type Actor } from './model'
import { dispatchMail, queueMail } from './mail'
import { bouncedSql } from './mail-outcome'
import { installationZone } from './reports/report-state'
import { stoppedSql } from './stops'
import { addDays, calendarDate, currentTime, expiryDeadline, localDate, startOfDate } from './expiry-time'
import { afterQuietHours, reminderQuiet } from './reminder-schedule'
import { reminderPolicy } from './reminders'
import { scheduleAccess } from './reminder-outlook'
import { localHour } from './reports/zone'
export { currentTime } from './expiry-time'

type Quiet = { quiet_start: number; quiet_end: number }
/** The one expiry warning is due from the end of quiet hours, that many days before the closing date where the buyer is,
 * as the reminders before expiry are. */
export function warningFrom(deadlineAt: number, days: number, zone: string, policy: Quiet) {
 const [y, m, d] = addDays(localDate(deadlineAt, zone), -days).split('-').map(Number)
 return localHour(y, m, d, policy.quiet_end, zone)
}
/** When it goes if nothing changes. Null when no allowed hour is left before the offer closes. */
export function warningTime(deadlineAt: number, days: number, zone: string, policy: Quiet, now: number) {
 const at = afterQuietHours(Math.max(warningFrom(deadlineAt, days, zone, policy), now), zone, policy)
 return at < deadlineAt ? at : null
}
export function warningDay(deadlineAt: number, days: number, zone: string, policy: Quiet, now: number) {
 const at = warningTime(deadlineAt, days, zone, policy, now)
 return at === null ? null : localDate(at, zone)
}
/** As for its reminders: a warning on an offer an agent sent waits while that agent has no access or its lasting yes is taken back. */
const warningAccess = (db: D1Database, row: { owner_id: string; warning_agent?: string | null }) => scheduleAccess(db, row.owner_id, JSON.parse(row.warning_agent ?? '{}'))
const warningMail = (title: string, expiresOn: string, zone: string, link: string, locale: ClientLocale): [string, string] => [clientText('Expiry warning: ', locale) + title,
 clientText('This proposal expires at the start of ', locale) + expiresOn + ' (' + zone + clientText('). Verify your email to review and accept before that date.', locale) + '\n' + link + '\n\n' + clientText('This is a fixed automatic expiry warning.', locale)]

/** What the person who says yes reads about this offer's expiry warning, or null when none goes. `open` asks about the
 * offer the client has now; otherwise about one about to be sent. Nothing here changes with the day it is read. */
export async function warningAsked(db: D1Database, id: string, ask: { open: boolean; buyerZone?: string; title: string; link: string; locale: ClientLocale }) {
 const row = await db.prepare(`SELECT e.*,(SELECT time_zone FROM p_reminder_settings WHERE proposal_id=e.proposal_id) AS reminder_zone
  FROM p_expiry e WHERE e.proposal_id=?`).bind(id).first<any>()
 if (!row || row.mode === 'never' || row.warning_days === null) return null
 if (ask.open && (row.deadline_at === null || row.warning_sent_at !== null || row.warning_hold || row.deadline_at <= await currentTime(db) || !await warningAccess(db, row))) return null
 const zone = ask.buyerZone ?? row.reminder_zone ?? row.time_zone ?? await installationZone(db), policy = await reminderPolicy(db)
 const closing = ask.open ? row.deadline_at : row.mode === 'date' ? startOfDate(row.expires_on, row.time_zone ?? await installationZone(db)) : null
 const days = `${row.warning_days} day${row.warning_days === 1 ? '' : 's'} before the offer closes`
 const when = closing === null ? `${days}, which is ${row.period_days} day${row.period_days === 1 ? '' : 's'} after the day it is sent`
  : `on ${localDate(warningFrom(closing, row.warning_days, zone, policy), zone)} (${zone}), ${days}${ask.open ? '' : ', or right after the send if that day has passed'}`
 return { when: `${when}, outside quiet hours`, mail: warningMail(ask.title, closing === null ? '[the expiry date]' : row.expires_on, row.time_zone ?? zone, ask.link, ask.locale) }
}

/** Bind one logical currentTime after this fragment. The clock is re-read inside the commit. */
export function expiryOpenSql(alias = 'p') {
 return `NOT EXISTS(SELECT 1 FROM p_expiry ex WHERE ex.proposal_id=${alias}.id AND ex.deadline_at IS NOT NULL AND ex.deadline_at<=MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)))`
}
export async function expiryFor(db: D1Database, row: any, at?: number) {
 const now = at ?? await currentTime(db)
 const saved = await db.prepare('SELECT * FROM p_expiry WHERE proposal_id=?').bind(row.id).first<any>()
 const requests = (await db.prepare('SELECT id,revision,deadline_at,requested_at,resolved_at,resolution FROM p_reopen_requests WHERE proposal_id=? ORDER BY requested_at,id').bind(row.id).all<any>()).results
 const view = expiryView(row, now, saved, requests, saved?.time_zone ?? await installationZone(db))
 return saved && !await warningAccess(db, saved) ? { ...view, warningHeld: true } : view
}

// Keep expiry and reopen history in the same order for a pipeline page as
// for an individual proposal, without querying each proposal separately.
export async function proposalExpiries(db: D1Database, ids: string[], now: number, defaultZone: string) {
 const visible = JSON.stringify(ids)
 const [settings, requests] = await db.batch<any>([
  db.prepare('SELECT * FROM p_expiry WHERE proposal_id IN (SELECT value FROM json_each(?))').bind(visible),
  db.prepare(`SELECT proposal_id,id,revision,deadline_at,requested_at,resolved_at,resolution
   FROM p_reopen_requests WHERE proposal_id IN (SELECT value FROM json_each(?)) ORDER BY requested_at,id`).bind(visible),
 ])
 const byId = new Map(settings.results.map(row => [row.proposal_id, row]))
 return (row: {id: string; status: string}) => expiryView(row, now, byId.get(row.id),
  requests.results.filter(r => r.proposal_id === row.id), defaultZone)
}

function expiryView(row: {status: string}, now: number, saved: any, requests: any[], defaultZone: string) {
 return {
  mode: saved?.mode ?? 'never', days: saved?.period_days ?? null, date: saved?.expires_on ?? null,
  timeZone: saved?.time_zone ?? defaultZone, sentAt: saved?.sent_at ?? null,
  deadlineAt: saved?.deadline_at ?? null, warningDays: saved?.warning_days ?? null, warningSentAt: saved?.warning_sent_at ?? null,
  ...(saved?.warning_hold ? { warningHeld: true } : {}),
  expired: row.status === 'sent' && saved?.deadline_at != null && saved.deadline_at <= now,
  reopenRequests: requests.map(r => ({ id: r.id, revision: r.revision, deadlineAt: r.deadline_at, requestedAt: r.requested_at, resolvedAt: r.resolved_at, resolution: r.resolution })),
 }
}

/** Include in the owner's send transaction. Fresh invitations preserve the first send date;
 * a newly negotiated revision starts its period again and resolves retained requests. */
export async function expirySendStatements(db: D1Database, id: string, ownerId: string, at: number, revision = false) {
 const saved = await db.prepare('SELECT * FROM p_expiry WHERE proposal_id=?').bind(id).first<any>()
 if (saved?.sent_at != null && !revision) return []
 const current = await proposal(db,id)
 const sentAt = !revision && current.status === 'sent' ? saved?.sent_at ?? null : at
 const zone = await installationZone(db), mode = saved?.mode ?? 'never', days = saved?.period_days ?? null
 const deadline = expiryDeadline(mode, days, saved?.expires_on ?? null, sentAt, zone)
 const expiresOn = deadline.expiresOn, deadlineAt = mode === 'date' && expiresOn ? startOfDate(expiresOn,zone) : deadline.deadlineAt
 const writes = [db.prepare(`INSERT INTO p_expiry(proposal_id,mode,period_days,expires_on,time_zone,sent_at,deadline_at,warning_days,owner_id)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET expires_on=excluded.expires_on,time_zone=excluded.time_zone,sent_at=excluded.sent_at,deadline_at=excluded.deadline_at,owner_id=excluded.owner_id,warning_sent_at=NULL,warning_hold=0,warning_agent=NULL`)
  .bind(id, mode, days, expiresOn, zone, sentAt, deadlineAt, saved?.warning_days ?? null, ownerId)]
 if (revision) writes.push(db.prepare("UPDATE p_reopen_requests SET resolved_at=?,resolution='reissued' WHERE proposal_id=? AND resolved_at IS NULL").bind(at, id))
 return writes
}
function integer(value: unknown, label: string, min: number) {
 const n = Number(value)
 need(value !== '' && value !== null && value !== undefined && Number.isInteger(n) && n >= min && n <= 36500, `Enter ${label} from ${min} to 36500`)
 return n
}
export async function expiryCommand(env: Bindings, a: Actor, name: string, p: Record<string, unknown>) {
 need(senders.includes(a.role), 'Only the owner changes expiry', 403)
 need(name === 'expiry.set' || name === 'expiry.remove', 'Unknown expiry command', 404)
 const db = env.DB, row = await proposal(db, p.id), at = await currentTime(db)
 exact(row, p)
 need(['draft', 'approved', 'sent'].includes(row.status), 'Accepted agreements never expire and cannot be changed', 409)
 const mode = name === 'expiry.remove' ? 'never' : String(p.mode ?? '')
 need(['never', 'days', 'date'].includes(mode), 'Choose days, a date, or no expiry')
 const days = mode === 'days' ? integer(p.days, 'expiry days', 1) : null
 const explicitDate = mode === 'date' ? calendarDate(p.date) : null
 const warningDays = mode === 'never' || p.warningDays === '' || p.warningDays == null ? null : integer(p.warningDays, 'warning lead days', 1)
 const previous = await db.prepare('SELECT * FROM p_expiry WHERE proposal_id=?').bind(row.id).first<any>()
 const sentAt = previous?.sent_at ?? null, zone = await installationZone(db)
 need(mode !== 'days' || row.status !== 'sent' || sentAt !== null,'This legacy offer has no recorded send time. Choose an expiry date or send a negotiated revision.',409)
 const deadline = expiryDeadline(mode, days, explicitDate, sentAt, zone)
 const expiresOn = deadline.expiresOn, deadlineAt = mode === 'date' && row.status === 'sent' ? startOfDate(expiresOn!,zone) : deadline.deadlineAt
 const writes = [db.prepare(`INSERT INTO p_expiry(proposal_id,mode,period_days,expires_on,time_zone,sent_at,deadline_at,warning_days,owner_id)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET mode=excluded.mode,period_days=excluded.period_days,expires_on=excluded.expires_on,time_zone=excluded.time_zone,sent_at=excluded.sent_at,deadline_at=excluded.deadline_at,warning_days=excluded.warning_days,owner_id=excluded.owner_id,warning_hold=0,warning_agent=NULL`)
  .bind(row.id, mode, days, expiresOn, zone, sentAt, deadlineAt, warningDays, a.id),
  db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(row.id),deliveryChange(db,a,row,name,{mode,days,date:expiresOn,timeZone:zone,warningDays},at)]
 if (deadlineAt === null || deadlineAt > at) writes.push(...await openAgainMail(env, a, row, expiresOn, zone), db.prepare('UPDATE p_reopen_requests SET resolved_at=?,resolution=? WHERE proposal_id=? AND resolved_at IS NULL').bind(at, mode === 'never' ? 'removed' : 'extended', row.id))
 await commit(db, a, writes, true, { sql: "EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status IN ('draft','approved','sent'))", values: [row.id, row.version] })
 await dispatchMail(env, row.id)
 return { id: row.id, version: row.version + 1, expiry: await expiryFor(db, row, at) }
}

// The request names no signer. Check each invitation both when granting more time and when the mail leaves.
const reopeningSigners = () => `FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_clients c ON c.id=p.client_id
  JOIN p_expiry e ON e.proposal_id=p.id
  WHERE p.id=? AND p.status='sent' AND s.revision=p.revision AND ${electronicOpenSql}
  AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)
  AND NOT EXISTS(SELECT 1 FROM p_acceptances a WHERE a.proposal_id=p.id)
  AND NOT ${bouncedSql('p.id', 'COALESCE(s.recipient,c.email)')}
  AND (NOT EXISTS(SELECT 1 FROM p_public_signing_submissions pub WHERE pub.proposal_id=p.id)
   OR EXISTS(SELECT 1 FROM p_invitation_messages m WHERE m.proposal_id=p.id AND m.revision=p.revision AND m.recipient=COALESCE(s.recipient,c.email)))
  AND (p.recipient_plan='[]' OR EXISTS(SELECT 1 FROM json_each(p.recipient_plan) r WHERE json_extract(r.value,'$.id')=s.slot_id AND json_extract(r.value,'$.role')='signer'))
  AND NOT EXISTS(SELECT 1 FROM p_recipient_signatures sig WHERE sig.proposal_id=p.id AND sig.revision=p.revision AND sig.slot_id=s.slot_id)
  AND NOT EXISTS(SELECT 1 FROM p_reminder_optouts x WHERE x.proposal_id=p.id AND x.revision=p.revision AND x.recipient=COALESCE(s.recipient,c.email))`

const reopeningSubject = (locale: ClientLocale) => clientText('Your proposal is open again: ', locale)
const reopeningIntro = (locale: ClientLocale) => clientText('You asked for more time, and this proposal can be accepted again.', locale)
const reopeningBody = (locale: ClientLocale, expiresOn: string | null, zone: string, link: string) => reopeningIntro(locale)
 + (expiresOn ? '\n' + clientText('This proposal expires at the start of ', locale) + expiresOn + ' (' + zone + clientText('). Verify your email to review and accept before that date.', locale) : '')
 + '\n' + link

async function openAgainMail(env: Bindings, a: Actor, row: any, expiresOn: string | null, zone: string) {
 const db = env.DB
 if (row.status !== 'sent' || !await db.prepare('SELECT 1 FROM p_reopen_requests WHERE proposal_id=? AND revision=? AND resolved_at IS NULL').bind(row.id, row.revision).first()) return []
 const waiting = (await db.prepare(`SELECT s.slot_id,s.token,COALESCE(s.recipient,c.email) AS recipient ${reopeningSigners()}
  AND NOT ${stoppedSql('COALESCE(s.recipient,c.email)')}`).bind(row.id).all<any>()).results
 return Promise.all(waiting.map(async share => {
  const locale = await recipientMailLocale(db, row.id, share.slot_id, share.recipient)
  return queueMail(env, row.id, share.recipient, reopeningSubject(locale) + row.title,
   reopeningBody(locale, expiresOn, zone, env.AUTH_ORIGIN + '/p/' + share.token), a.id, null, `reopen-${crypto.randomUUID()}`)
 }))
}

/** An old pending row has no kind. Match the fixed localized letter and its final link, excluding editable invitations
 * and plain messages. A fresh invitation, even on the same revision to the same person, cannot authorize the old link. */
export async function reopeningAuthority(env: Bindings, mail: {
 id: string; proposal_id: string; proposal_revision: number; recipient: string; subject: string; body: string; requires_approval: number
}) {
 const marked = mail.id.startsWith('reopen-')
 if (!marked && (mail.requires_approval || !/\/p\/[a-f0-9]{64}$/.test(mail.body))) return
 const locale = clientLocales.find(l => mail.subject.startsWith(reopeningSubject(l)) && mail.body.startsWith(reopeningIntro(l) + '\n'))
 if (!marked && (!locale || await env.DB.prepare("SELECT 1 FROM p_audit WHERE id=? AND action='client.message'").bind(mail.id).first())) return
 const { results } = await env.DB.prepare(`SELECT s.token,e.expires_on,e.time_zone ${reopeningSigners()}
  AND p.revision=? AND COALESCE(s.recipient,c.email)=? AND ${expiryOpenSql()}`)
  .bind(mail.proposal_id, mail.proposal_revision, mail.recipient, Date.now()).all<{ token: string; expires_on: string | null; time_zone: string }>()
 if (!locale || !results.some(s => mail.body === reopeningBody(locale, s.expires_on, s.time_zone, env.AUTH_ORIGIN + '/p/' + s.token)))
  throw Object.assign(new Error('The reopening invitation changed'), { held: 'reopening_changed' })
}

/** The day such a mail went to the client, so that no reminder or warning follows on the same one. */
export const openedAgainOn = async (db: D1Database, id: string, zone: string) => {
 const at = await db.prepare("SELECT MAX(resolved_at) AS at FROM p_reopen_requests WHERE proposal_id=? AND resolution IN ('extended','removed')").bind(id).first<number | null>('at')
 return at == null ? null : localDate(at, zone)
}

/** Client context must come from clientContext; the session and expiration are rechecked atomically. */
export async function requestReopen(env: Bindings, c: any) {
 need(c.verified, 'Verify your email before requesting reopening', 401)
 const db = env.DB, at = await currentTime(db), id = crypto.randomUUID()
 const saved = await db.prepare('SELECT deadline_at FROM p_expiry WHERE proposal_id=?').bind(c.row.id).first<any>()
 need(c.row.status === 'sent' && saved?.deadline_at != null && saved.deadline_at <= at, 'Only an expired unsigned offer can be reopened', 409)
 const message = 'Your request to reopen this proposal has been saved for the firm.'
 if (await db.prepare('SELECT 1 FROM p_reopen_requests WHERE proposal_id=? AND revision=? AND deadline_at=?').bind(c.row.id, c.row.revision, saved.deadline_at).first()) return { message }
 // The firm hears about it the way it hears about a no.
 const owner = await db.prepare("SELECT email FROM oa_operators WHERE role='owner' AND status='active' ORDER BY id LIMIT 1").first<{ email: string }>()
 try {
  await db.batch([
   db.prepare(`INSERT INTO p_guard(ok) VALUES((EXISTS(SELECT 1 FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_expiry e ON e.proposal_id=p.id
    WHERE s.token=? AND p.id=? AND s.revision=p.revision AND p.revision=? AND p.status='sent'
    AND s.session_hash=? AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))
    AND e.deadline_at=? AND NOT (${expiryOpenSql('p')}))))`)
    .bind(c.token, c.row.id, c.row.revision, c.share.session_hash, at, saved.deadline_at, at),
   db.prepare('INSERT INTO p_reopen_requests(id,proposal_id,revision,deadline_at,requested_at) VALUES(?,?,?,?,?)').bind(id, c.row.id, c.row.revision, saved.deadline_at, at),
   ...(owner ? [queueMail(env, c.row.id, owner.email, 'Client asks for more time: ' + c.row.title, `${c.row.clientEmail} asks to reopen revision ${c.row.revision}, which has expired.\n\nExtend or remove the expiry to open it again, or send a revised offer:\n${env.AUTH_ORIGIN}/app/proposal?id=${encodeURIComponent(c.row.id)}`)] : []),
   db.prepare('DELETE FROM p_guard'),
  ])
 } catch (e) { if (/CHECK constraint|UNIQUE constraint/.test(String(e))) fail('The proposal or verification changed. Reload before continuing.', 409); throw e }
 await dispatchMail(env, c.row.id)
 return { message }
}

/** Only server.ts supplies this argument from CronController.scheduledTime. */
export async function runExpiry(env: Bindings, at: number) {
 need(Number.isSafeInteger(at) && at >= 0, 'Invalid cron trigger time')
 const db = env.DB
 await db.prepare('INSERT INTO p_expiry_clock(singleton,observed_at) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET observed_at=MAX(observed_at,excluded.observed_at)').bind(at).run()
 const now = await currentTime(db), policy = await reminderPolicy(db)
 const due = (await db.prepare(`SELECT e.*,p.title,p.revision,p.version,s.slot_id,s.token,COALESCE(s.recipient,c.email) AS recipient,
  (SELECT z.time_zone FROM p_reminder_settings z WHERE z.proposal_id=p.id AND z.recipient=COALESCE(s.recipient,c.email)) AS buyer_zone
 FROM p_expiry e JOIN p_proposals p ON p.id=e.proposal_id JOIN p_clients c ON c.id=p.client_id
 JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision
 WHERE p.status='sent' AND e.warning_days IS NOT NULL AND e.warning_sent_at IS NULL AND e.deadline_at>?
 AND NOT ${stoppedSql('COALESCE(s.recipient,c.email)')}
 AND NOT ${bouncedSql('p.id', 'COALESCE(s.recipient,c.email)')}
 AND NOT EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=p.id)
 AND (p.recipient_plan='[]' OR EXISTS(SELECT 1 FROM json_each(p.recipient_plan) r WHERE json_extract(r.value,'$.id')=s.slot_id AND json_extract(r.value,'$.role') IN ('signer','countersigner')))
 AND (NOT EXISTS(SELECT 1 FROM p_public_signing_submissions pub WHERE pub.proposal_id=p.id)
      OR EXISTS(SELECT 1 FROM p_invitation_messages m WHERE m.proposal_id=p.id AND m.revision=p.revision AND m.recipient=COALESCE(s.recipient,c.email)))
 AND NOT EXISTS(SELECT 1 FROM p_recipient_signatures sig WHERE sig.proposal_id=p.id AND sig.revision=p.revision AND sig.slot_id=s.slot_id)
 AND e.warning_hold=0
 AND NOT EXISTS(SELECT 1 FROM p_outcome_records o WHERE o.proposal_id=p.id AND o.revision=p.revision AND o.kind='declined')
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_reminder_optouts x WHERE x.proposal_id=p.id AND x.revision=p.revision AND x.recipient=COALESCE(s.recipient,c.email))`).bind(now).all<any>()).results
 const handled=new Set<string>()
 for (const e of due) {
  if(handled.has(e.proposal_id))continue
  // The client's allowed hours, where their time zone is known, and the offer's own zone otherwise.
  const zone = e.buyer_zone ?? e.time_zone
  if (warningFrom(e.deadline_at, e.warning_days, zone, policy) > now || reminderQuiet(now, zone, policy) || !await warningAccess(db, e) || await openedAgainOn(db, e.proposal_id, zone) === localDate(now, zone)) continue
  handled.add(e.proposal_id)
  const owner = await actorById(db,e.owner_id)
  if(owner){try{await permitted(db,owner,e.proposal_id,'send')}catch{continue}}
  if (!owner || !senders.includes(owner.role)) continue
  try {
   await commit(db, owner, [
    db.prepare('UPDATE p_expiry SET warning_sent_at=? WHERE proposal_id=?').bind(now, e.proposal_id),
    ...await Promise.all(due.filter(r=>r.proposal_id===e.proposal_id).map(async r=>{const locale=await recipientMailLocale(db,r.proposal_id,r.slot_id,r.recipient);return queueMail(env,r.proposal_id,r.recipient,...warningMail(e.title,e.expires_on,e.time_zone,env.AUTH_ORIGIN+'/p/'+r.token,locale))})),
    db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(), 'scheduler', 'owner', 'expiry.warning', e.proposal_id, now),
   ], true, { sql: `EXISTS(SELECT 1 FROM p_expiry e JOIN p_proposals p ON p.id=e.proposal_id JOIN p_shares s ON s.proposal_id=p.id
    WHERE p.id=? AND p.version=? AND p.status='sent' AND p.revision=? AND s.revision=p.revision AND s.token=?
    AND e.owner_id=? AND e.deadline_at=? AND e.warning_days=? AND e.warning_sent_at IS NULL AND ${expiryOpenSql('p')}
    AND NOT EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=p.id))`, values: [e.proposal_id, e.version, e.revision, e.token, owner.id, e.deadline_at, e.warning_days, now] })
  } catch (error) { if ((error as any).status === 409) continue; throw error }
  await dispatchMail(env, e.proposal_id)
 }
}
