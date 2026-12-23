import { currentTotalSql } from './agreement-change-model'
import { answerScopes } from './agent-registry'
import { carriesLink } from './agent-words'
import { currentTime } from './expiry-time'
import { commit, hash, need, text, type Actor } from './model'
import { scope } from './permissions'

// Only a fresh, explicit question on the signed agreement can be answered.
// The creation audit shares its ID with the question. Timestamps alone cannot
// distinguish a pre-sign discussion from a new one in the same millisecond.
export const agreementQuestionEvent = 'question.agreement'
export const agreementQuestionSql = `EXISTS(SELECT 1 FROM p_audit event
 WHERE event.id=p_questions.id AND event.action='${agreementQuestionEvent}')`

// Match read_settlements for the exact signed revision and currency. Credit
// each receipt once, net of fees and confirmed returns. Older stores may
// repeat a provider confirmation. Only its first occurrence counts.
function paymentSql(projection: string) {
 return `(WITH refunds AS (
  SELECT f.payment_id,f.id,f.cents,f.status,f.provider_refund,
   row_number() OVER (PARTITION BY f.status,f.provider_refund ORDER BY r.recorded_at,r.id,f.requested_at,f.id) AS occurrence
  FROM p_payment_records r JOIN p_refunds f ON f.payment_id=r.id
  WHERE r.proposal_id=a.proposal_id AND r.revision=a.revision AND r.currency=a.currency
 ), returns AS (
  SELECT payment_id, SUM(CASE WHEN status='succeeded' AND (NULLIF(provider_refund,'') IS NULL OR occurrence=1)
    THEN cents ELSE 0 END) AS refunded,
   json_group_array(json_array(id,status,cents) ORDER BY id) AS history
  FROM refunds GROUP BY payment_id
 )
 SELECT ${projection} FROM p_payment_records r
 LEFT JOIN returns f ON f.payment_id=r.id
 LEFT JOIN p_collection_intents i
  ON i.id=r.id AND i.proposal_id=r.proposal_id AND i.revision=r.revision AND i.currency=r.currency
 WHERE r.proposal_id=a.proposal_id AND r.revision=a.revision AND r.currency=a.currency)`
}

const outstandingSql = `${currentTotalSql('a')}>COALESCE(SUM(MAX(0,r.cents-COALESCE(i.fee_cents,0)-COALESCE(f.refunded,0))),0)`

// Native allocations advance receipt version without changing cash. Check
// the actual applications too, including corrections to retained history.
// A refund can settle later without another version. Keep the comparison in
// D1, out of buyer and follow-up results. No references or provider IDs.
const receiptBasisSql = `json_group_array(json_array(
 r.id,r.version,r.cents,r.method,r.received_on,i.fee_cents,f.refunded,f.history,
 (SELECT json_group_array(json_array(x.id,x.row_index,x.cents) ORDER BY x.id)
  FROM p_payment_allocations x WHERE x.payment_id=r.id)
 ) ORDER BY r.id)`

export function saveQuestionBasis(db: D1Database, questionId: string, proposalId: string) {
 return db.prepare(`INSERT INTO p_agreement_question_basis(question_id,receipts)
  SELECT ?,${paymentSql(receiptBasisSql)} FROM p_acceptances a WHERE a.proposal_id=?`).bind(questionId, proposalId)
}

// The offer deadline and public form govern new signatures. Neither changes
// the accepted agreement. Only an outstanding signed price permits a new ask.
const signedAgreementSql = `p.status='accepted' AND a.proposal_id=p.id AND a.revision=p.revision
 AND a.currency=p.currency AND a.total_cents>0 AND json_array_length(p.options)>0
 AND json_extract(a.snapshot,'$.id')=p.id AND json_extract(a.snapshot,'$.revision')=p.revision
 AND json_extract(a.snapshot,'$.client_id')=p.client_id
 AND EXISTS(SELECT 1 FROM p_signature_facts f WHERE f.proposal_id=p.id AND f.revision=p.revision
  AND f.method IN ('mailbox code','SMS code','owner code') AND f.verified_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM p_void_signatures v WHERE v.proposal_id=p.id AND v.revision=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision>=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_negotiations n WHERE n.proposal_id=p.id)`

export const unpaidAgreementSql = `${signedAgreementSql} AND ${paymentSql(outstandingSql)}`

// Pre-upgrade agreement questions were possible only before any receipt.
// Once money changes, even a new stamp cannot answer the historical thread.
const currentBasisSql = paymentSql(`${outstandingSql} AND ${receiptBasisSql}=
 COALESCE((SELECT receipts FROM p_agreement_question_basis WHERE question_id=q.id),'[]')`)

const signedQuestionSql = `p.status='accepted' AND q.proposal_id=p.id AND q.revision=p.revision
 AND q.client_id=p.client_id AND q.section='pricing'
 AND EXISTS(SELECT 1 FROM p_audit event WHERE event.id=q.id AND event.action='${agreementQuestionEvent}'
  AND event.actor_role='client' AND event.actor_id=q.client_id AND event.subject=q.id)`

const signedRecipientSql = `JOIN p_shares s ON s.proposal_id=a.proposal_id AND s.revision=a.revision
 JOIN p_clients c ON c.id=p.client_id WHERE ${signedAgreementSql}
 AND lower(COALESCE(s.recipient,c.email))=lower(a.email)`
const signerQuestionSql = `q.created_at>=a.accepted_at AND lower(q.client_email)=lower(a.email)`

export const agreementThreadSql = `${signedQuestionSql}
 AND EXISTS(SELECT 1 FROM p_acceptances a ${signedRecipientSql} AND ${signerQuestionSql} AND ${currentBasisSql})`

// History requires positive evidence of a signed ask and a changed basis.
// Never apply the legacy empty-basis assumption or invert the waiting filter.
// 0129 writes compact JSON with the nine fields in receiptBasisSql per receipt.
// Compute current evidence once. Only the requested page needs private text.
export function closedQuestionStatement(db: D1Database, visible: { sql: string; values: unknown[] }, start: number, limit: number) {
 return db.prepare(`WITH agreement AS MATERIALIZED (
   SELECT a.proposal_id,a.email,a.accepted_at,${paymentSql(receiptBasisSql)} AS receipts
   FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id
   ${signedRecipientSql} AND ${visible.sql}
  )
  SELECT q.id,q.created_at,b.receipts,
   CASE WHEN row_number() OVER ordered=1 THEN a.receipts END AS currentReceipts,
   CASE WHEN row_number() OVER ordered BETWEEN ? AND ? THEN q.text END AS text
  FROM agreement a JOIN p_proposals p ON p.id=a.proposal_id JOIN p_questions q ON q.proposal_id=p.id
  JOIN p_agreement_question_basis b ON b.question_id=q.id
  WHERE ${signedQuestionSql} AND ${signerQuestionSql}
   AND NOT EXISTS(SELECT 1 FROM p_question_answers r WHERE r.question_id=q.id)
   AND b.receipts<>a.receipts
   AND CASE WHEN json_valid(b.receipts) THEN json_type(b.receipts)='array' AND json(b.receipts)=b.receipts
    AND NOT EXISTS(SELECT 1 FROM json_each(b.receipts) item
     WHERE CASE WHEN item.type='array' THEN json_array_length(item.value)<>9 ELSE 1 END) END
  WINDOW ordered AS (ORDER BY q.created_at,q.id) ORDER BY q.created_at,q.id`)
  .bind(...visible.values, start + 1, start + limit)
}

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
 const asked = await db.prepare('SELECT text FROM p_questions WHERE id=? AND proposal_id=?').bind(questionId, id).first<string>('text')
 need(!carriesLink(body, asked ?? ''), 'Answer without links or website addresses, except a site the client named in the question')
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
