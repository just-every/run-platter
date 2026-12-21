import type { Bindings } from '../../auth.server'
import { prepareAttachment } from '../attachments'
import { currentTime, localDate } from '../expiry-time'
import { clientLocale, clientText } from '../locales'
import { need, text } from '../model'
import { installationZone } from '../reports/report-state'
import { auditInput, isOpen, latest, proposalInputs, type InputAnswer, type InputItem } from './model'
import type { ReceivedFile } from './upload'

type Buyer = {
 verified: boolean; hosted?: unknown; progress: { recipient: { id: string }; clientSlot?: string } | null
 row: { id: string; revision: number; client_id: string; clientEmail: string; status: string }
 share: { session_hash: string | null }
}
type BuyerCommit = (writes: D1PreparedStatement[], guard: string, values: unknown[]) => Promise<void>
const dailyAnswers = 50, day = 86400000, storedBytes = 100 * 1024 * 1024
export const rightsStatement = 'I have the right to share this, and the firm may use it for this work.'
export const permissionStatement = 'I give this permission for this work.'

/** The client's own signer answers. Approvers, copies and countersigners do not. */
const answersFor = (c: Buyer) => !c.hosted && (!c.progress || c.progress.recipient.id === c.progress.clientSlot)

/** What this buyer sees. An unverified visitor learns only that something is needed. */
export async function clientInputs(db: D1Database, c: Buyer) {
 if (!answersFor(c)) return undefined
 const items = await proposalInputs(db, c.row.id)
 if (!items.length) return undefined
 if (!c.verified) return items.some(isOpen) ? { asked: true, items: [], stopped: false } : undefined
 const mine = (email: string) => email.toLowerCase() === c.row.clientEmail.toLowerCase()
 return { asked: true,
  // A replaced contact's words and files are not the next contact's to read.
  items: items.filter(item => isOpen(item) || item.answers.some(answer => mine(answer.email)))
   .map(item => ({ ...item, answers: item.answers.filter(answer => mine(answer.email)), answeredByAnother: Boolean(latest(item) && !mine(latest(item)!.email)) })),
  stopped: Boolean(await db.prepare('SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=? AND recipient=?')
   .bind(c.row.id, c.row.revision, c.row.clientEmail).first()) }
}

/** The page's own session, invitation and revision, checked again inside the write. */
function session(c: Buyer, at: number) {
 return { sql: `p.id=? AND p.revision=? AND s.session_hash=?
  AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))
  AND lower(COALESCE(s.recipient,(SELECT email FROM p_clients WHERE id=p.client_id)))=lower(?)`,
 values: [c.row.id, c.row.revision, c.share.session_hash, at, c.row.clientEmail] as unknown[] }
}
/** One answer follows exactly the answer this page showed. */
const nextSql = '(SELECT COUNT(*) FROM p_input_answers WHERE item_id=?)=?'

type NewAnswer = { kind: 'sent' | 'unavailable'; text: string; fileId: string | null; rights: boolean | null; statement: string; proceedWithout: boolean }
async function save(env: Bindings, c: Buyer, item: InputItem, next: NewAnswer, writes: D1PreparedStatement[], guard: { sql: string; values: unknown[] }, action: string, at: number, atomic: BuyerCommit) {
 const db = env.DB, sequence = item.answers.length, today = localDate(at, await installationZone(db)), buyer = session(c, at)
 await atomic([
  // Kept apart from the session check, which is already near D1's expression depth limit.
  db.prepare(`INSERT INTO p_guard(ok) VALUES(${nextSql} AND ${guard.sql})`).bind(item.id, sequence, ...guard.values),
  ...writes,
  db.prepare(`INSERT INTO p_input_answers(id,item_id,sequence,kind,text,file_id,rights,statement,proceed_without,late,email,created_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), item.id, sequence + 1, next.kind, next.text, next.fileId,
   next.rights === null ? null : next.rights ? 1 : 0, next.statement, next.proceedWithout ? 1 : 0, today > item.dueOn ? 1 : 0, c.row.clientEmail, at),
  auditInput(db, { id: c.row.client_id, role: 'client' }, action, c.row.id, at),
 ], buyer.sql, buyer.values)
}

function yesNo(value: unknown, message: string) {
 need(value === 'yes' || value === 'no', message)
 return value === 'yes'
}

function answerInput(c: Buyer, item: InputItem, p: Record<string, unknown>, file?: ReceivedFile): NewAnswer {
 const body = typeof p.text === 'string' && p.text.trim() ? text(p.text, 'your answer', 10000) : ''
 const none = { fileId: null, rights: null, statement: '', proceedWithout: false }
 if (p.reply === 'unavailable') {
  need(item.kind !== 'permission', 'Choose yes or no')
  need(!file, 'Choose either a file or "I do not have this"')
  return { ...none, kind: 'unavailable', text: body, proceedWithout: p.proceed === 'yes' }
 }
 need(p.reply === 'send', 'Choose how to answer this item')
 const locale = clientLocale(c.row)
 if (item.kind === 'permission') {
  need(!file, 'Answer this item with yes or no')
  return { ...none, kind: 'sent', text: body, rights: yesNo(p.rights, 'Choose yes or no'), statement: clientText(permissionStatement, locale) }
 }
 need(body || file && item.kind === 'file', item.kind === 'file' ? 'Choose a file, or describe where it is' : 'Enter your answer')
 need(!file || item.kind === 'file', 'Answer this item in writing')
 if (item.kind === 'fact') return { ...none, kind: 'sent', text: body }
 return { ...none, kind: 'sent', text: body, rights: yesNo(p.rights, 'Say whether the firm may use this'), statement: clientText(rightsStatement, locale) }
}

async function digest(bytes: Uint8Array) {
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), byte => byte.toString(16).padStart(2, '0')).join('')
}

const thanks = { message: 'Saved. The firm will check it.' }
export async function answerInputItem(env: Bindings, c: Buyer, p: Record<string, unknown>, file: ReceivedFile | undefined, atomic: BuyerCommit) {
 const item = await buyerItem(env.DB, c, p.itemId)
 need(isOpen(item), 'The firm no longer needs this item. Reload to see what is asked for.', 409)
 const next = answerInput(c, item, p, file), prior = latest(item)
 // Pressing the button twice, or resending the same file, is one answer.
 if (prior && prior.email.toLowerCase() === c.row.clientEmail.toLowerCase() && prior.kind === next.kind && prior.text === next.text &&
  prior.proceedWithout === next.proceedWithout && (prior.rights?.granted ?? null) === next.rights && prior.check?.fits !== false &&
  prior.file?.filename === file?.filename && prior.file?.sha256 === (file && await digest(file.bytes))) return thanks
 const at = await currentTime(env.DB), prepared = file ? await prepareAttachment(env.DB, file) : undefined
 const limits = { sql: `EXISTS(SELECT 1 FROM p_input_items WHERE id=? AND closed_at IS NULL)
   AND (SELECT COUNT(*) FROM p_input_answers a JOIN p_input_items i ON i.id=a.item_id WHERE i.proposal_id=? AND a.created_at>?)<${dailyAnswers}
   AND (SELECT COALESCE(SUM(size),0) FROM p_attachment_files WHERE id IN (SELECT a.file_id FROM p_input_answers a JOIN p_input_items i ON i.id=a.item_id WHERE i.proposal_id=?))+?<=${storedBytes}`,
 values: [item.id, c.row.id, at - day, c.row.id, file?.bytes.byteLength ?? 0] }
 const all = (await proposalInputs(env.DB, c.row.id)).flatMap(entry => entry.answers)
 need(all.filter(answer => answer.receivedAt > at - day).length < dailyAnswers, 'Too many answers today. Try again tomorrow.', 429)
 const files = new Map(all.flatMap(answer => answer.file ? [[answer.file.id, answer.file.size] as const] : []))
 need([...files.values()].reduce((sum, size) => sum + size, file?.bytes.byteLength ?? 0) <= storedBytes, 'This proposal has no room for more files. Ask the firm how to send it.', 413)
 await save(env, c, item, { ...next, fileId: prepared?.attachment.id ?? null }, prepared?.writes ?? [], limits, 'input.answer', at, atomic)
 return thanks
}

/** The latest yes or no. Saying "I do not have this" afterwards does not replace it. */
export const ownStatement = (answers: InputAnswer[]) => answers.findLast(answer => answer.rights)

/** Taking permission back always works, including for an item the firm has since closed. */
export async function withdrawPermission(env: Bindings, c: Buyer, p: Record<string, unknown>, atomic: BuyerCommit) {
 const item = await buyerItem(env.DB, c, p.itemId), mine = (answer?: InputAnswer) => answer?.email.toLowerCase() === c.row.clientEmail.toLowerCase()
 const last = latest(item), prior = ownStatement(item.answers.filter(mine))
 need(last && mine(last) && prior?.rights, 'There is no permission of yours to take back', 409)
 const done = { message: 'Permission taken back. The firm can no longer use this item.' }
 if (!prior.rights.granted) return done
 await save(env, c, item, { kind: last.kind, text: last.text, fileId: prior.file?.id ?? null, rights: false, statement: prior.rights.statement, proceedWithout: last.proceedWithout },
  [], { sql: '1', values: [] }, 'input.permission', await currentTime(env.DB), atomic)
 return done
}

/** Uses the seed's one opt-out list, so scheduled reminders for this revision stop as well. */
export async function stopInputEmails(env: Bindings, c: Buyer, atomic: BuyerCommit) {
 canAnswer(c)
 const at = await currentTime(env.DB), buyer = session(c, at)
 await atomic([env.DB.prepare('INSERT INTO p_reminder_optouts(proposal_id,revision,recipient,opted_out_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
  .bind(c.row.id, c.row.revision, c.row.clientEmail, at), auditInput(env.DB, { id: c.row.client_id, role: 'client' }, 'input.stop-emails', c.row.id, at)], buyer.sql, buyer.values)
 return { message: 'Email reminders are stopped. The items above are still needed.' }
}

export function canAnswer(c: Buyer) {
 need(c.verified && c.share.session_hash, 'Verify your email before answering', 401)
 need(answersFor(c), 'Only the client signer can answer these items', 403)
}
async function buyerItem(db: D1Database, c: Buyer, itemId: unknown) {
 canAnswer(c)
 const item = (await proposalInputs(db, c.row.id)).find(entry => entry.id === itemId)
 need(item, 'Item not found on this proposal', 404)
 return item
}
