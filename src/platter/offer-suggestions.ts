import type { Bindings } from '../auth.server'
import { signedNext } from './agreement-change-model'
import { suggestScopes } from './agent-registry'
import { answerWaits } from './approvals'
import { command } from './commands'
import { currentTime } from './expiry-time'
import { answerOfferQuestion, canReadPrivateFollowups, openOfferQuestion } from './followup/agent'
import { commit, exact, hash, need, snapshot, text, type Actor } from './model'
import { negotiatedView, pendingNegotiation, questionRevisionInput } from './negotiation'
import { limitWrite, offerLimits, statedLimit } from './offer-limits'
import { clientOffer } from './open-offer'
import { permitted } from './permissions'
import { recordAnswer, type OfferReply } from './questions'
import { changeNote, sameSuggestion, suggestedKind } from './suggested-lines'

// A suggestion is an internal note on the proposal, written under the key's owner and
// naming the key. Clients never see it. A suggested price is also a normal unapproved
// revision beside the sent offer, so the existing approval and send rules decide it.
// New words for the title or scope travel the same way, alone or with a price, and share the price's key.
const wordsTitle = 'Suggested wording from an agent'
export const suggestionKey = (block: string) => /^agent:([^:]+):(reply|price):(.+)$/.exec(block)
type Note = { id: string; proposal_id: string; revision: number; block_id: string; block_title: string; text: string; created_at: number; resolved_at: number | null }

const granted = (actor: Actor) => need(actor.role === 'agent' && actor.keyId && suggestScopes.every(s => actor.scopes?.includes(s)), 'No grant for this action', 403)
const openOffer = "EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status='sent') AND NOT EXISTS(SELECT 1 FROM p_withdrawals w JOIN p_proposals p ON p.id=w.proposal_id AND p.revision=w.revision WHERE p.id=?)"
const unanswered = 'NOT EXISTS(SELECT 1 FROM p_question_answers WHERE question_id=?)'

function noteWrites(db: D1Database, actor: Actor, id: string, revision: number, block: string, title: string, body: string, at: number) {
 const suggestionId = crypto.randomUUID(), kind = `agent:${actor.keyId}:${block}`
 return { suggestionId, writes: [
  // One waiting price, and one reply to each question. A newer one from the same key replaces it.
  db.prepare('UPDATE p_internal_threads SET resolved_at=?1,resolved_by=?2,version=version+1 WHERE proposal_id=?3 AND resolved_at IS NULL AND substr(block_id,1,length(?4))=?4')
   .bind(at, actor.id, id, block.startsWith('price:') ? `agent:${actor.keyId}:price:` : kind),
  db.prepare("INSERT INTO p_internal_threads(id,proposal_id,revision,block_id,block_title,kind,text,author_id,created_at) VALUES(?,?,?,?,?,'comment',?,?,?)")
   .bind(suggestionId, id, revision, kind, title, body, actor.id, at),
 ] }
}

/** Save a reply or a revised price for a person to decide. The buyer's offer and thread stay as they are. */
export async function suggestOffer(env: Bindings, actor: Actor, input: Record<string, any>) {
 granted(actor)
 const db = env.DB, offer = await permitted(db, actor, input.id, 'edit'), pending = await pendingNegotiation(db, offer.id)
 need(!['draft', 'approved'].includes(offer.status), 'The buyer does not have this offer yet. Use revise_proposal.', 409)
 need(offer.status !== 'accepted', signedNext, 409)
 need(offer.status === 'sent' && !await db.prepare('SELECT 1 FROM p_withdrawals WHERE proposal_id=? AND revision=?').bind(offer.id, offer.revision).first(),
  'This offer was declined or withdrawn. Ask the owner whether to offer again.', 409)
 const mine = pending?.prepared_by === 'agent:' + actor.keyId, current = negotiatedView(offer, pending)
 const question = input.questionId === undefined ? null
  : await db.prepare(`SELECT id,revision,${unanswered.replace('?', 'q.id')} AS open FROM p_questions q WHERE id=? AND proposal_id=?`).bind(input.questionId, offer.id).first<{ id: string; revision: number; open: number }>()
 if (input.questionId !== undefined) {
  need(canReadPrivateFollowups(actor), 'Suggesting an answer to a question also needs followups.private.read', 403)
  need(question, 'Question not found on this proposal', 404)
  need(question.open, 'This question already has an answer. Read the offer again.', 409)
 }
 const changed = input.reply === undefined, kind = suggestedKind(input)
 // The same submission after a lost response finds the suggestion it already saved. What it left out is as the buyer has it.
 if (changed && mine && offer.version === input.version + 1 && (pending.question_id ?? undefined) === input.questionId && sameSuggestion(snapshot(offer), current, input)) {
  const note = await db.prepare('SELECT id FROM p_internal_threads WHERE proposal_id=? AND block_id=? AND (block_title=?)=?').bind(offer.id, `${pending.prepared_by}:price:${pending.revision}`, wordsTitle, kind === 'words' ? 1 : 0).first<{ id: string }>()
  if (note) return { id: offer.id, suggestionId: note.id, kind, revision: pending.revision, version: offer.version, sentRevision: offer.revision, state: 'waiting', clientHas: await clientOffer(db, offer.id, actor) }
 }
 need(input.revision === current.revision && input.version === offer.version, 'Read the exact current revision and version first.', 409)
 if (changed) {
  need(!pending || mine && !pending.approved_by, `Revision ${pending?.revision} is already ${pending?.approved_by ? 'approved and waiting to be sent' : 'being prepared by someone else'}. Ask the owner to change or dismiss it first.`, 409)
  const { suggestionId, revision, version } = await command(env, actor, 'offer.suggest', input)
  return { id: offer.id, suggestionId, kind, revision, version, sentRevision: offer.revision, state: 'waiting', clientHas: await clientOffer(db, offer.id, actor) }
 }
 return suggestReply(db, actor, offer, current.revision, { ...input, questionId: question!.id, reply: input.reply })
}

/** Keep a reply under the buyer's question until a person sends it, changes it or dismisses it. Nothing goes to the buyer. */
async function suggestReply(db: D1Database, actor: Actor, offer: any, revision: number, input: { questionId: string; reply: string } & Pick<OfferReply, 'limitPrice' | 'limitOptionId'>) {
 const { questionId } = input, body = text(input.reply, 'a suggested reply', 10000), block = 'reply:' + questionId
 // The price a reply calls lowest waits with it, and counts as told only once a person sends that reply.
 const limit = statedLimit(offer, input), stated = limit ? `limit:suggested:${limit.cents}:${limit.currency}:` : ''
 const same = await db.prepare(`SELECT t.id FROM p_internal_threads t WHERE t.proposal_id=? AND t.block_id=? AND t.text=? AND t.resolved_at IS NULL
   AND ${limit ? 'EXISTS' : 'NOT EXISTS'}(SELECT 1 FROM p_internal_threads l WHERE l.proposal_id=t.proposal_id AND ${limit ? 'l.block_id=?||t.id||?' : "substr(l.block_id,1,16)='limit:suggested:' AND instr(l.block_id,':'||t.id||':')"})`)
  .bind(offer.id, `agent:${actor.keyId}:${block}`, body, ...(limit ? [stated, ':' + limit.option.id] : [])).first<{ id: string }>()
 const result = { id: offer.id, kind: 'reply', questionId, revision, version: offer.version, sentRevision: offer.revision, state: 'waiting' }
 if (same) return { ...result, suggestionId: same.id }
 const at = await currentTime(db), { suggestionId, writes } = noteWrites(db, actor, offer.id, offer.revision, block, 'Suggested reply from an agent', body, at)
 if (limit) writes.push(limitWrite(db, actor, 'suggested', offer, limit, suggestionId, at))
 await commit(db, actor, writes, false, { sql: `${openOffer} AND ${unanswered}`, values: [offer.id, offer.version, offer.id, questionId] })
 return { ...result, suggestionId }
}

/** Answer a buyer's question, or hold the answer for a person. A held one passes every check a sent one does. */
export async function answerOffer(env: Bindings, actor: Actor, input: OfferReply) {
 if (!await answerWaits(env.DB, actor)) return answerOfferQuestion(env, actor, input)
 await openOfferQuestion(env, actor, input)
 const offer = await permitted(env.DB, actor, input.id)
 return { ...await suggestReply(env.DB, actor, offer, input.revision, { ...input, reply: input.text }),
  next: 'Not sent. The buyer sees nothing until a person sends this reply under the question on the proposal page. Tell the person you work for that it waits there. Do not say it was answered.' }
}

/** Fields and the note for a suggested price or wording. command() then runs them through the ordinary revision checks. */
export async function priceSuggestion(db: D1Database, actor: Actor, input: Record<string, any>) {
 granted(actor)
 const prepared = await questionRevisionInput(db, actor, input)
 const offer = await permitted(db, actor, input.id, 'edit'), at = await currentTime(db)
 // The person deciding reads every change here, beside what the buyer has now.
 const body = changeNote(offer, prepared.fields, input) + (input.note === undefined ? '' : '\n' + text(input.note, 'a note for the owner', 1000))
 return { ...prepared, note: (revision: number) => noteWrites(db, actor, offer.id, revision, 'price:' + revision, suggestedKind(input) === 'price' ? 'Suggested price from an agent' : wordsTitle, body, at) }
}

/** A person sends a suggested reply, as it is or changed, or dismisses a suggestion. Approving a price is the ordinary approval. */
export async function suggestionDecision(env: Bindings, a: Actor, name: string, input: Record<string, unknown>) {
 need(a.role !== 'agent', 'A person decides on suggestions', 403)
 const db = env.DB, offer = await permitted(db, a, input.id, 'send'), at = await currentTime(db)
 const note = await db.prepare('SELECT * FROM p_internal_threads WHERE id=? AND proposal_id=?').bind(text(input.suggestionId, 'a suggestion'), offer.id).first<Note>()
 const [, , kind, subject] = note && suggestionKey(note.block_id) || []
 need(note && kind, 'Suggestion not found on this proposal', 404)
 need(note.resolved_at === null, 'This suggestion was already decided or replaced', 409)
 const waiting = { sql: 'EXISTS(SELECT 1 FROM p_internal_threads WHERE id=? AND resolved_at IS NULL)', values: [note.id] as any[] }
 const decide = (action: string) => [
  db.prepare('UPDATE p_internal_threads SET resolved_at=?,resolved_by=?,version=version+1 WHERE id=?').bind(at, a.id, note.id),
  // One id for the suggestion and its decision keeps each suggestion decided once.
  db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(note.id, a.id, a.role, action, offer.id, at),
 ]
 if (name === 'offer-suggestion.reply') {
  need(kind === 'reply', 'Approve a suggested change as a revised offer', 409)
  const { answerId } = await recordAnswer(env, a, { id: offer.id, questionId: subject, text: input.text, sourceId: 'suggestion:' + note.id, limitPrice: input.limitPrice, limitOptionId: input.limitOptionId }, {
   guard: { sql: `${waiting.sql} AND ${unanswered}`, values: [...waiting.values, subject] }, writes: decide(name) })
  return { id: offer.id, suggestionId: note.id, answerId }
 }
 need(name === 'offer-suggestion.dismiss', 'Unknown suggestion command', 404)
 const writes = decide(name)
 if (kind === 'price') {
  exact(offer, input)
  waiting.sql += " AND EXISTS(SELECT 1 FROM p_proposals p JOIN p_negotiations n ON n.proposal_id=p.id WHERE p.id=? AND p.version=? AND p.status='sent' AND n.revision=? AND n.prepared_by GLOB 'agent:*')"
  waiting.values.push(offer.id, offer.version, Number(subject))
  writes.push(db.prepare('DELETE FROM p_negotiations WHERE proposal_id=?').bind(offer.id), db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(offer.id))
 }
 await commit(db, a, writes, false, waiting)
 return { id: offer.id, suggestionId: note.id, dismissed: true }
}

/** What people decided about this owner's agents' suggestions on one offer. */
export async function readSuggestions(db: D1Database, actor: Actor, input: Record<string, any>) {
 granted(actor)
 const offer = await permitted(db, actor, input.id), pending = await pendingNegotiation(db, offer.id)
 const notes = (await db.prepare(`SELECT t.*,(SELECT action FROM p_audit WHERE id=t.id) AS decision,
   EXISTS(SELECT 1 FROM p_approval_decisions d WHERE d.proposal_id=t.proposal_id AND d.revision=t.revision AND d.decision='rejected') AS rejected
  FROM p_internal_threads t WHERE t.proposal_id=? AND t.author_id=? AND t.block_id GLOB 'agent:*' ORDER BY t.created_at DESC,t.rowid DESC LIMIT 100`)
  .bind(offer.id, actor.id).all<Note & { decision: string | null; rejected: number }>()).results
 const suggestions = []
 for (const note of notes) {
  const [, , kind, subject] = suggestionKey(note.block_id) ?? []
  // Replies quote private questions. They need the same right as reading those.
  if (!kind || kind === 'reply' && !canReadPrivateFollowups(actor)) continue
  const about = { suggestionId: note.id, kind: note.block_title === wordsTitle ? 'words' : kind, text: note.text, suggestedAt: note.created_at }
  if (kind === 'reply') {
   const answers = (await db.prepare('SELECT text,source_key FROM p_question_answers WHERE question_id=? ORDER BY created_at,id').bind(subject).all<{ text: string; source_key: string }>()).results
   const key = await hash('app\nsuggestion:' + note.id), sent = answers.find(row => row.source_key === key)
   // A browser posts a text box with other line endings. That is no change of the words.
   const asWritten = sent?.text.replace(/\r\n/g, '\n') === note.text.replace(/\r\n/g, '\n')
   suggestions.push({ ...about, questionId: subject, ...(sent && !asWritten ? { sentText: sent.text } : {}),
    state: sent ? asWritten ? 'sent' : 'sent_changed' : note.decision ? 'dismissed' : note.resolved_at ? 'replaced'
     : answers.length ? 'answered_otherwise' : offer.status === 'sent' ? 'waiting' : 'offer_closed' })
   continue
  }
  const revision = Number(subject), later = pending?.revision > revision ? pending.revision : offer.revision > revision ? offer.revision : null
  suggestions.push({ ...about, revision, ...(later && !note.decision && !note.resolved_at ? { laterRevision: later } : {}),
   state: note.decision ? 'dismissed' : note.resolved_at ? 'replaced' : offer.revision === revision ? 'sent'
    : pending?.revision === revision ? note.rejected ? 'rejected' : pending.approved_by ? 'approved' : 'waiting' : later ? 'changed' : 'offer_closed' })
 }
 const limits = (await offerLimits(db, actor, [offer.id])).get(offer.id), clientHas = await clientOffer(db, offer.id, actor)
 return { id: offer.id, revision: negotiatedView(offer, pending).revision, version: offer.version, status: offer.status, suggestions, ...(clientHas ? { clientHas } : {}), ...(limits ? { limits } : {}) }
}
