import type { Bindings } from '../../auth.server'
import { downloadAttachment } from '../attachments'
import { recordAudit } from '../audit'
import { refusalNext, refusalReason } from '../mail-outcome'
import { fail, need, type Actor } from '../model'
import { permitted, scope } from '../permissions'
import { checkInput, inputProposal, replaceInput, requestInputs, withdrawInput } from './ask'
import { inputItems, inputSummary, isOpen, proposalInputs, refused } from './model'
import { discardInputNotice, draftInputNotice, inputNotices, sendInputNotice } from './notices'

/** The proposal page. Forms submit text, so read them into the same input an agent sends. */
export async function inputCommand(env: Bindings, actor: Actor, name: string, p: Record<string, unknown>) {
 const db = env.DB, { id, itemId, dueOn } = p
 if (name === 'input.request') return requestInputs(db, actor, p.items === undefined
  ? { id, dueOn, note: p.note, items: [{ name: p.itemName, detail: p.detail, kind: p.kind, required: p.required === 'yes' }] } : p)
 if (name === 'input.replace') return replaceInput(db, actor, p)
 if (name === 'input.withdraw') return withdrawInput(db, actor, p)
 if (name === 'input.check') return checkInput(db, actor, { id, itemId, answerId: p.answerId, note: p.note,
  fits: p.fits === 'yes' ? true : p.fits === 'no' ? false : p.fits })
 if (name === 'input.draft-notice') return draftInputNotice(db, actor, p)
 if (name === 'input.discard-notice') return discardInputNotice(db, actor, p)
 if (name === 'input.send-notice') return sendInputNotice(env, actor, p)
 return fail('Unknown item action', 404)
}

/** The agent's reader: one proposal in full, or every visible proposal with an open item. */
export async function readInputs(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 const db = env.DB
 if (input.id !== undefined) {
  const row = await inputProposal(db, actor, input.id), items = await proposalInputs(db, row.id)
  const notices = (await inputNotices(db, [row.id])).map(n => ({ noticeId: n.id, message: n.message, status: n.status, mail: n.mail_status ?? null, held: n.held_reason ?? null, reason: refusalReason(n.held_reason), next: refusalNext(n.held_reason) }))
  return { id: row.id, title: row.title, status: row.status, revision: row.revision, inputs: inputSummary(items), notices,
   items: items.map(({ id: itemId, answers, ...item }) => ({ itemId, ...item, answers: answers.map(({ id: answerId, file, ...answer }) => ({ answerId, ...answer,
    file: file && { filename: file.filename, mediaType: file.mediaType, size: file.size, sha256: file.sha256, download: `/api/platter/agent/inputs/${row.id}/${answerId}` } })) })) }
 }
 const visible = scope(actor, 'view')
 const rows = (await db.prepare(`SELECT p.id,p.title,p.status FROM p_proposals p WHERE (${visible.sql})
  AND EXISTS(SELECT 1 FROM p_input_items i WHERE i.proposal_id=p.id AND i.closed_at IS NULL) ORDER BY p.created_at DESC,p.id LIMIT 201`)
  .bind(...visible.values).all<{ id: string; title: string; status: string }>()).results
 const page = rows.slice(0, 200), itemsFor = await inputItems(db, page.map(row => row.id))
 return { more: rows.length > page.length, proposals: page.map(row => ({ ...row, inputs: inputSummary(itemsFor(row.id)) })) }
}

/** What a person sees on the proposal. An agent without the grant learns standing, not contents. */
export async function proposalInputState(db: D1Database, actor: Actor, proposalIds: string[]) {
 const itemsFor = await inputItems(db, proposalIds)
 const notices = actor.role === 'agent' ? [] : await inputNotices(db, proposalIds)
 return (id: string) => {
  const items = itemsFor(id), summary = inputSummary(items)
  return actor.role === 'agent' ? summary : { ...summary, items, notices: notices.filter(notice => notice.proposal_id === id) }
 }
}

export async function downloadInput(db: D1Database, actor: Actor, proposalId: string, answerId: string) {
 const row = actor.role === 'agent' ? await inputProposal(db, actor, proposalId) : await permitted(db, actor, proposalId)
 const item = (await proposalInputs(db, row.id)).find(entry => entry.answers.some(answer => answer.id === answerId))
 const answer = item?.answers.find(entry => entry.id === answerId), file = answer?.file
 need(item && answer && file, 'File not found', 404)
 need(!refused(item, answer), 'The buyer has not given permission to use this file', 403)
 const response = await downloadAttachment(db, file)
 await recordAudit(db, actor, 'input.download', row.id)
 return response
}

export { inputSummary, isOpen, proposalInputs }
