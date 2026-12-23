import { addDays, currentTime, localDate } from '../expiry-time'
import { commit, need, type Actor } from '../model'
import { permitted } from '../permissions'
import { installationZone } from '../reports/report-state'
import { actorRow, auditInput, inputSummary, isOpen, latest, plain, proposalInputs, type InputItem, type InputKind } from './model'

export const inputsScope = 'inputs.manage'
const kinds: InputKind[] = ['file', 'fact', 'permission']
const askLimit = 20, openLimit = 40

/** An agent needs its own grant. A person needs the right to send this proposal. */
export async function inputProposal(db: D1Database, actor: Actor, id: unknown, right: 'view' | 'send' = 'send') {
 if (actor.role !== 'agent') return permitted(db, actor, id, right)
 need(actor.scopes?.includes(inputsScope), 'No grant for this action', 403)
 return permitted(db, actor, id)
}

const liveSql = `EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=? AND p.status IN ('draft','approved','sent','accepted')
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision))`
function live(row: { status: string }) {
 need(['draft', 'approved', 'sent', 'accepted'].includes(row.status), 'This proposal is withdrawn. Nothing more can be asked for on it.', 409)
}

// How to pay is part of what the buyer signs, so it never arrives as a request for something the job needs.
const iban = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/gi, number = /\d(?:[ -]?\d){5,}/
const bank = /\b(?:iban|bic|swift|sort code|routing number|bsb|kontonummer|bankleitzahl|bank account)\b/i
export const namesAccount = (given: string) => bank.test(given) && number.test(given) || (given.match(iban) ?? []).some(found => found.replace(/\D/g, '').length >= 10)
function withoutAccount(...parts: string[]) {
 need(!namesAccount(parts.join('\n')),
  'Take the account details out of this request. How the client pays goes in the offer’s terms, before it goes out. If it is already signed, draft them in a reminder, which a person reviews and sends.')
}

function itemInput(value: unknown) {
 need(value && typeof value === 'object' && !Array.isArray(value), 'Describe each item with a name, kind and required')
 const input = value as Record<string, unknown>
 need(Object.keys(input).every(key => ['name', 'detail', 'kind', 'required'].includes(key)), 'Items accept only name, detail, kind and required')
 const name = plain(input.name, 'an item name', 120)
 need(!name.includes('\n'), 'Write each item name on one line')
 need(kinds.includes(input.kind as InputKind), 'Choose file, fact or permission for ' + name)
 need(typeof input.required === 'boolean', 'Say whether ' + name + ' is required')
 const detail = plain(input.detail, 'the item detail', 1000, true)
 withoutAccount(name, detail)
 return { name, detail, kind: input.kind as InputKind, required: input.required }
}
function noteInput(value: unknown) {
 const note = plain(value, 'the note', 1000, true)
 withoutAccount(note)
 return note
}

async function dueDate(db: D1Database, value: unknown, at: number) {
 const due = String(value ?? ''), today = localDate(at, await installationZone(db)), parsed = new Date(due + 'T00:00:00Z')
 need(/^\d{4}-\d{2}-\d{2}$/.test(due) && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === due, 'Enter the due date as YYYY-MM-DD')
 need(due >= today && due <= addDays(today, 365), 'Choose a due date from today to one year ahead')
 return due
}

/** The buyer answers on the page of the current sent revision, so an ask on a draft waits for it. */
export async function buyerPage(db: D1Database, id: string) {
 const open = await db.prepare(`SELECT 1 FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id
  WHERE p.id=? AND s.revision=p.revision AND p.status IN ('sent','accepted') LIMIT 1`).bind(id).first()
 return open ? { open: true, note: 'The buyer sees this on the proposal page after verifying. No message was sent.' }
  : { open: false, note: 'The buyer cannot see this until the proposal is sent. No message was sent.' }
}

async function result(db: D1Database, id: string, itemIds: string[]) {
 const items = await proposalInputs(db, id)
 return { id, items: items.filter(item => itemIds.includes(item.id)).map(item => ({ itemId: item.id, name: item.name, dueOn: item.dueOn, status: item.status })),
  buyerPage: await buyerPage(db, id), inputs: inputSummary(items) }
}

type NewItem = ReturnType<typeof itemInput> & { id: string; replaces?: string }
function askWrites(db: D1Database, actor: Actor, row: { id: string; revision: number }, items: NewItem[], dueOn: string, note: string, at: number) {
 const requestId = crypto.randomUUID(), by = actorRow(actor)
 return [
  db.prepare('INSERT INTO p_input_requests(id,proposal_id,revision,note,due_on,actor_id,actor_role,created_at) VALUES(?,?,?,?,?,?,?,?)')
   .bind(requestId, row.id, row.revision, note, dueOn, by.id, by.role, at),
  ...items.map((item, position) => db.prepare('INSERT INTO p_input_items(id,request_id,proposal_id,position,name,detail,kind,required,replaces) VALUES(?,?,?,?,?,?,?,?,?)')
   .bind(item.id, requestId, row.id, position, item.name, item.detail, item.kind, item.required ? 1 : 0, item.replaces ?? null)),
 ]
}
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Whether anything can be asked on this proposal now, and how much more. */
export async function askStanding(db: D1Database, row: { id: string; status: string }) {
 live(row)
 const open = (await proposalInputs(db, row.id)).filter(isOpen)
 need(open.length < openLimit, `Keep at most ${openLimit} items open on one proposal`, 409)
 return open
}

// Each write below is planned first. The door runs the plan alone, so a request that would be refused is refused before a person is asked.
async function planRequest(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await inputProposal(db, actor, input.id), open = await askStanding(db, row)
 need(Array.isArray(input.items) && input.items.length > 0 && input.items.length <= askLimit, `Ask for 1 to ${askLimit} items`)
 const at = await currentTime(db), dueOn = await dueDate(db, input.dueOn, at), note = noteInput(input.note)
 const items = input.items.map(item => ({ ...itemInput(item), id: crypto.randomUUID() }))
 need(items.every((item, i) => !items.slice(0, i).some(other => sameName(other.name, item.name))), 'Give each item its own name')
 for (const item of items) need(!open.some(other => sameName(other.name, item.name)), item.name + ' is already asked for. Read the request, or replace that item.', 409)
 need(open.length + items.length <= openLimit, `Keep at most ${openLimit} items open on one proposal`, 409)
 return { row, items, dueOn, note, at }
}
export async function requestInputs(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const { row, items, dueOn, note, at } = await planRequest(db, actor, input)
 await commit(db, actor, [...askWrites(db, actor, row, items, dueOn, note, at), auditInput(db, actorRow(actor), 'input.request', row.id, at)], false,
  { sql: `${liveSql} AND (SELECT COUNT(*) FROM p_input_items WHERE proposal_id=? AND closed_at IS NULL)<=?`, values: [row.id, row.id, openLimit - items.length] })
 return result(db, row.id, items.map(item => item.id))
}

async function openItem(db: D1Database, id: string, itemId: unknown): Promise<InputItem> {
 const item = (await proposalInputs(db, id)).find(entry => entry.id === itemId)
 need(item, 'Item not found on this proposal', 404)
 need(isOpen(item), 'This item was already withdrawn or replaced', 409)
 return item
}
const closeItem = (db: D1Database, actor: Actor, itemId: string, reason: 'withdrawn' | 'replaced', at: number) =>
 db.prepare('UPDATE p_input_items SET closed_at=?,closed_by=?,closed_reason=? WHERE id=?').bind(at, actorRow(actor).id, reason, itemId)
const openSql = 'EXISTS(SELECT 1 FROM p_input_items WHERE id=? AND proposal_id=? AND closed_at IS NULL)'

async function planWithdrawal(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await inputProposal(db, actor, input.id)
 return { row, item: await openItem(db, row.id, input.itemId) }
}
export async function withdrawInput(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const { row, item } = await planWithdrawal(db, actor, input), at = await currentTime(db)
 await commit(db, actor, [closeItem(db, actor, item.id, 'withdrawn', at), auditInput(db, actorRow(actor), 'input.withdraw', row.id, at)],
  false, { sql: openSql, values: [item.id, row.id] })
 return result(db, row.id, [item.id])
}

/** Changes the ask or its due date. Fields left out keep their value. The old item and its answers stay as history. */
export async function replaceInput(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const { row, old, next, dueOn, note, at } = await planReplacement(db, actor, input)
 await commit(db, actor, [closeItem(db, actor, old.id, 'replaced', at), ...askWrites(db, actor, row, [next], dueOn, note, at),
  auditInput(db, actorRow(actor), 'input.replace', row.id, at)], false, { sql: `${liveSql} AND ${openSql}`, values: [row.id, old.id, row.id] })
 return result(db, row.id, [old.id, next.id])
}
async function planReplacement(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await inputProposal(db, actor, input.id)
 live(row)
 const old = await openItem(db, row.id, input.itemId), at = await currentTime(db), dueOn = await dueDate(db, input.dueOn, at)
 const { name, detail, kind, required } = old
 const next = { ...itemInput({ name: input.name ?? name, detail: input.detail ?? detail, kind: input.kind ?? kind, required: input.required ?? required }),
  id: crypto.randomUUID(), replaces: old.id }
 need(!(await proposalInputs(db, row.id)).some(item => isOpen(item) && item.id !== old.id && sameName(item.name, next.name)), next.name + ' is already asked for', 409)
 return { row, old, next, dueOn, note: noteInput(input.note ?? old.note), at }
}

async function planCheck(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const row = await inputProposal(db, actor, input.id), item = await openItem(db, row.id, input.itemId), answer = latest(item)
 need(typeof input.fits === 'boolean', 'Say whether it fits')
 need(answer && answer.kind === 'sent', 'Nothing has arrived for this item', 409)
 need(answer.id === input.answerId, 'A newer answer arrived. Read it before confirming.', 409)
 need(!input.fits || answer.rights?.granted !== false, 'The buyer has not given permission to use this', 409)
 return { row, item, answer, note: plain(input.note, 'the note', 1000, input.fits) }
}
/** Arriving is not fitting. This records who looked at the exact answer and what they decided. */
export async function checkInput(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 const { row, item, answer, note } = await planCheck(db, actor, input), at = await currentTime(db), by = actorRow(actor)
 await commit(db, actor, [
  db.prepare(`INSERT INTO p_input_checks(id,answer_id,sequence,fits,note,actor_id,actor_role,checked_at)
   VALUES(?,?,(SELECT COUNT(*)+1 FROM p_input_checks WHERE answer_id=?),?,?,?,?,?)`)
   .bind(crypto.randomUUID(), answer.id, answer.id, input.fits ? 1 : 0, note, by.id, by.role, at),
  auditInput(db, by, 'input.check', row.id, at),
 ], false, { sql: `${openSql} AND ?=(SELECT id FROM p_input_answers WHERE item_id=? ORDER BY sequence DESC LIMIT 1)`,
  values: [item.id, row.id, answer.id, item.id] })
 return result(db, row.id, [item.id])
}

/** What each request would be refused for now, without saving anything. */
export const inputPlans = { 'platter.inputs.request': planRequest, 'platter.inputs.replace': planReplacement, 'platter.inputs.withdraw': planWithdrawal, 'platter.inputs.check': planCheck }
