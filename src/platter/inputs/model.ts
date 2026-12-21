import { currentTime, localDate } from '../expiry-time'
import { need, text, type Actor } from '../model'
import { groupRows } from '../proposal-rows'
import { installationZone } from '../reports/report-state'

export type InputKind = 'file' | 'fact' | 'permission'
export type InputStatus = 'owed' | 'expired' | 'received' | 'usable' | 'does_not_fit' | 'unavailable' | 'no_permission' | 'withdrawn' | 'replaced'
type Need = { from: 'buyer' | 'firm'; what: string }
export type InputCheck = { fits: boolean; note: string; by: string; byName: string; role: string; checkedAt: number }
export type InputAnswer = {
 id: string; kind: 'sent' | 'unavailable'; text: string; email: string; receivedAt: number; late: boolean
 file: { id: string; filename: string; mediaType: string; size: number; sha256: string } | null
 rights: { granted: boolean; statement: string } | null
 proceedWithout: boolean; check: InputCheck | null
}
export type InputItem = {
 id: string; name: string; detail: string; kind: InputKind; required: boolean; dueOn: string; note: string
 askedAt: number; askedBy: string; askedRole: string; revision: number; replaces: string | null
 status: InputStatus; stillNeeds: Need[]; closedAt: number | null; answers: InputAnswer[]
}

/** Only these need a decision. A withdrawn or replaced item is history. */
export const isOpen = (item: InputItem) => item.closedAt === null
export const latest = (item: InputItem) => item.answers.at(-1)
/** A refusal covers everything sent up to it. A later answer opens only what comes with it. */
export const refused = (item: InputItem, answer: InputAnswer) =>
 item.answers.slice(item.answers.indexOf(answer)).some(entry => entry.rights?.granted === false)
/** The buyer released the firm from this item. The firm still does not have it. */
const goingWithout = (item: InputItem) => item.status === 'unavailable' && Boolean(latest(item)?.proceedWithout)
const settled = (item: InputItem) => item.status === 'usable' || goingWithout(item)

export const auditInput = (db: D1Database, actor: { id: string; role: string }, action: string, proposalId: string, at: number) =>
 db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)')
  .bind(crypto.randomUUID(), actor.id, actor.role, action, proposalId, at)
/** Business history names the credential that acted, not only its owner. */
export const actorRow = (actor: Actor) => ({ id: actor.keyId ? 'agent:' + actor.keyId : actor.id, role: actor.role as string })

/** Firm wording goes in front of the buyer, so it stays plain: no links and nothing invisible. */
export function plain(value: unknown, label: string, max: number, optional = false) {
 if (optional && (value === undefined || value === null || typeof value === 'string' && !value.trim())) return ''
 const body = text(value, label, max).replace(/\r\n/g, '\n')
 need(!hiddenCharacters.test(body), 'Remove control or direction characters from ' + label)
 need(!/(?::\/\/|www\.|mailto:|\/p\/[a-f0-9]{64})/i.test(body), 'Leave links out of ' + label)
 return body
}
export const hiddenCharacters = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

function standing(row: any, answer: InputAnswer | undefined, today: string): { status: InputStatus; stillNeeds: Need[] } {
 const buyer = (what: string): Need => ({ from: 'buyer', what }), firm = (what: string): Need => ({ from: 'firm', what })
 if (row.closed_reason) return { status: row.closed_reason, stillNeeds: [] }
 if (!answer) return today > row.due_on
  ? { status: 'expired', stillNeeds: [buyer('Send it, late'), firm('Ask again with a new due date, or withdraw it')] }
  : { status: 'owed', stillNeeds: [buyer('Send it, or say it is not available')] }
 if (answer.kind === 'unavailable') return { status: 'unavailable', stillNeeds: answer.proceedWithout ? []
  : [firm('Ask for something else, or withdraw it')] }
 if (answer.rights?.granted === false) return { status: 'no_permission', stillNeeds: [buyer('Give permission to use it'), firm('Ask for something else, or withdraw it')] }
 if (!answer.check) return { status: 'received', stillNeeds: [firm('Confirm it fits the job')] }
 if (!answer.check.fits) return { status: 'does_not_fit', stillNeeds: [buyer('Send one that fits')] }
 return { status: 'usable', stillNeeds: [] }
}

/** Internal reader. Callers have already limited the ids to what their actor or buyer may see. */
export async function inputItems(db: D1Database, proposalIds: string[]) {
 const ids = JSON.stringify(proposalIds), visible = 'i.proposal_id IN (SELECT value FROM json_each(?))'
 const today = localDate(await currentTime(db), await installationZone(db))
 const [items, answers, checks] = await db.batch<any>([
  db.prepare(`SELECT i.*,r.note,r.due_on,r.revision,r.actor_id,r.actor_role,r.created_at
   FROM p_input_items i JOIN p_input_requests r ON r.id=i.request_id WHERE ${visible}
   ORDER BY r.created_at,r.rowid,i.position`).bind(ids),
  db.prepare(`SELECT a.*,f.filename,f.media_type,f.size,f.sha256 FROM p_input_answers a JOIN p_input_items i ON i.id=a.item_id
   LEFT JOIN p_attachment_files f ON f.id=a.file_id WHERE ${visible} ORDER BY a.sequence`).bind(ids),
  db.prepare(`SELECT c.*,COALESCE(k.label,NULLIF(o.display_name,''),o.email,'a former teammate') AS by_name FROM p_input_checks c
   LEFT JOIN p_agent_keys k ON 'agent:'||k.id=c.actor_id LEFT JOIN oa_operators o ON o.id=c.actor_id JOIN p_input_answers a ON a.id=c.answer_id JOIN p_input_items i ON i.id=a.item_id
   WHERE ${visible} ORDER BY c.sequence`).bind(ids),
 ])
 const checksFor = groupRows(checks.results, 'answer_id'), answersFor = groupRows(answers.results, 'item_id')
 const rows = items.results.map((row: any): InputItem & { proposalId: string } => {
  const history = answersFor(row.id).map((a: any): InputAnswer => {
   const check: any = checksFor(a.id).at(-1)
   return { id: a.id, kind: a.kind, text: a.text, email: a.email, receivedAt: a.created_at, late: Boolean(a.late),
    file: a.file_id ? { id: a.file_id, filename: a.filename, mediaType: a.media_type, size: a.size, sha256: a.sha256 } : null,
    rights: a.rights === null ? null : { granted: Boolean(a.rights), statement: a.statement },
    proceedWithout: Boolean(a.proceed_without),
    check: check ? { fits: Boolean(check.fits), note: check.note, by: check.actor_id, byName: check.by_name, role: check.actor_role, checkedAt: check.checked_at } : null }
  })
  return { proposalId: row.proposal_id, id: row.id, name: row.name, detail: row.detail, kind: row.kind, required: Boolean(row.required),
   dueOn: row.due_on, note: row.note, askedAt: row.created_at, askedBy: row.actor_id, askedRole: row.actor_role, revision: row.revision,
   replaces: row.replaces, closedAt: row.closed_at, answers: history, ...standing(row, history.at(-1), today) }
 })
 return groupRows(rows, 'proposalId') as (id: string) => InputItem[]
}

const meanings = {
 nothing_asked: 'Nothing has been asked for. This does not show that the job has what it needs.',
 nothing_required: 'No required item is open. This does not show that the job has what it needs.',
 waiting: 'Required items are outstanding. Do not price or start the work that depends on them as if they had arrived.',
 ready: 'Every required item is confirmed usable, except those in goingWithout, which the firm does not have.',
}
/** Names and standing only. Never includes what the buyer wrote or sent. */
export function inputSummary(items: InputItem[]) {
 const open = items.filter(isOpen), required = open.filter(item => item.required)
 const state = !items.length ? 'nothing_asked' : !required.length ? 'nothing_required' : required.every(settled) ? 'ready' : 'waiting'
 const brief = (item: InputItem) => ({ itemId: item.id, name: item.name, required: item.required, status: item.status, dueOn: item.dueOn })
 const owing = (from: Need['from']) => open.filter(item => item.stillNeeds[0]?.from === from).map(brief)
 return {
  state: state as keyof typeof meanings, meaning: meanings[state], required: { asked: required.length, settled: required.filter(settled).length },
  owedByBuyer: owing('buyer'), owedByFirm: owing('firm'),
  usable: open.filter(item => item.status === 'usable').map(brief), goingWithout: open.filter(goingWithout).map(brief),
 }
}
export type InputSummary = ReturnType<typeof inputSummary>

export async function proposalInputs(db: D1Database, proposalId: string) {
 return (await inputItems(db, [proposalId]))(proposalId)
}
