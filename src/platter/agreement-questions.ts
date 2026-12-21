import { answerScopes } from './agent-registry'
import { currentTime } from './expiry-time'
import { commit, hash, need, text, type Actor } from './model'
import { scope } from './permissions'

// Only a fresh, explicit question on the signed agreement can be answered.
// The creation audit shares its ID with the question. Timestamps alone cannot
// distinguish a pre-sign discussion from a new one in the same millisecond.
export const agreementQuestionEvent = 'question.agreement'
export const agreementQuestionSql = `EXISTS(SELECT 1 FROM p_audit event
 WHERE event.id=p_questions.id AND event.action='${agreementQuestionEvent}')`

// The offer deadline and public form govern new signatures. Neither changes
// the accepted agreement. Unpaid here means no recorded receipt at all.
export const unpaidAgreementSql = `p.status='accepted' AND a.proposal_id=p.id AND a.revision=p.revision
 AND a.currency=p.currency AND a.total_cents>0 AND json_array_length(p.options)>0
 AND json_extract(a.snapshot,'$.id')=p.id AND json_extract(a.snapshot,'$.revision')=p.revision
 AND json_extract(a.snapshot,'$.client_id')=p.client_id
 AND EXISTS(SELECT 1 FROM p_signature_facts f WHERE f.proposal_id=p.id AND f.revision=p.revision
  AND f.method IN ('mailbox code','SMS code') AND f.verified_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM p_void_signatures v WHERE v.proposal_id=p.id AND v.revision=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision>=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_negotiations n WHERE n.proposal_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM p_payment_records r WHERE r.proposal_id=p.id)`

export const agreementThreadSql = `p.status='accepted' AND q.proposal_id=p.id AND q.revision=p.revision
 AND q.client_id=p.client_id AND q.section='pricing'
 AND EXISTS(SELECT 1 FROM p_audit event WHERE event.id=q.id AND event.action='${agreementQuestionEvent}'
  AND event.actor_role='client' AND event.actor_id=q.client_id AND event.subject=q.id)
 AND EXISTS(SELECT 1 FROM p_acceptances a JOIN p_shares s ON s.proposal_id=a.proposal_id AND s.revision=a.revision
  JOIN p_clients c ON c.id=p.client_id WHERE ${unpaidAgreementSql}
  AND q.created_at>=a.accepted_at AND lower(q.client_email)=lower(a.email)
  AND lower(COALESCE(s.recipient,c.email))=lower(a.email))`

export type AgreementReply = {
 id: string; revision: number; version: number; acceptedAt: number
 questionId: string; followupStamp: string; text: string
}

// Called after the same key's stamped read. Serialize against every thread
// or saved-action edit, even when proposal version and clock did not change.
export async function saveAgreementAnswer(db: D1Database, actor: Actor, input: AgreementReply, marker: string) {
 need(actor.role === 'agent' && actor.keyId && answerScopes.every(s => actor.scopes?.includes(s)), 'No grant for this action', 403)
 const { id, revision, version, acceptedAt, questionId } = input
 const body = text(input.text, 'your answer', 10000)
 need(!/(?::\/\/|www\.|mailto:|\/p\/[a-f0-9]{64})/i.test(body), 'Answer without links')
 const visible = scope(actor, 'view'), answerId = crypto.randomUUID(), at = await currentTime(db)
 const guard = {
  sql: `EXISTS(SELECT 1 FROM p_proposals p JOIN p_questions q ON q.proposal_id=p.id
    JOIN p_followup_changes ch ON ch.proposal_id=p.id JOIN p_acceptances a ON a.proposal_id=p.id
    JOIN p_rest_keys k ON k.key_id=?
   WHERE p.id=? AND p.revision=? AND p.version=? AND a.accepted_at=? AND p.sales_owner_id=?
    AND q.id=? AND ch.marker=? AND (${visible.sql}) AND ${agreementThreadSql}
    AND NOT EXISTS(SELECT 1 FROM p_question_answers r WHERE r.question_id=q.id)
    AND ${answerScopes.map(() => 'EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value=?)').join(' AND ')})`,
  values: [actor.keyId, id, revision, version, acceptedAt, actor.id, questionId, marker, ...visible.values,
   ...answerScopes.map(s => 'agent:' + s)],
 }
 await commit(db, actor, [
  db.prepare(`INSERT INTO p_question_answers(id,question_id,text,owner_id,owner_email,source,source_key,created_at)
   VALUES(?,?,?,?,?,'app',?,?)`).bind(answerId, questionId, body, actor.id, actor.email, await hash('agreement-answer\n' + questionId), at),
  db.prepare(`INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at)
   VALUES(?,?,'agent','question.answer',?,?)`).bind(answerId, 'agent:' + actor.keyId, questionId, at),
 ], false, guard)
 return { id, revision, version, acceptedAt, questionId, answerId }
}
