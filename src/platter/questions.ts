import { clientLocale, clientText } from './locales'
import { selectedDocument } from './documents/blocks'
import { permitted, scope, senders } from './permissions'
import { currentTime } from './expiry-time'
import { carriesLink } from './agent-words'
import type { Bindings } from '../auth.server'
import { commit, exact, fail, hash, need, text, type Actor } from './model'
import { dispatchMail, queueMail } from './mail'
import { isRefused, mailStatusSql, refusalNext, refusalReason, refusedForGood } from './mail-outcome'
import { offerAnswerScopes } from './agent-registry'
import { limitWrite, statedLimit } from './offer-limits'
import { prepareReplyNotice } from './question-reply-mail'
import { draftQuestion, type QuestionDraft } from './question-drafts'
import { agreementQuestionEvent, agreementThreadSql, saveQuestionBasis, unpaidAgreementSql } from './agreement-questions'

export type QuestionSection = 'scope' | 'pricing' | 'terms'
/** One sent revision accepts this many questions in any rolling day, bounding stored threads and owner notices. */
const QUESTION_LIMIT=20,QUESTION_WINDOW=24*60*60*1000
const limitMessage='This proposal has reached its limit of '+QUESTION_LIMIT+' questions in 24 hours. Try again later.'
const openThreadSql=`p.status='sent' AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision>=q.revision)`
// A queue reader needs only the presence of an open or unacknowledged
// thread. Match questionState's latest answer order, including timestamp ties.
const discussableSql = `((${openThreadSql}) OR (${agreementThreadSql}))`
const unacknowledgedSql = `(SELECT a.acknowledged_at FROM p_question_answers a WHERE a.question_id=q.id
 ORDER BY a.created_at DESC,a.id DESC LIMIT 1) IS NULL`
export const waitingThreadSql = `${discussableSql} AND ${unacknowledgedSql}`
export const waitingQuestionSql = `EXISTS(SELECT 1 FROM p_questions q
 WHERE q.proposal_id=p.id AND ${openThreadSql} AND ${unacknowledgedSql})`
export const agreementWaitingSinceSql = `CASE WHEN p.status='accepted' THEN
 (SELECT MIN(q.created_at) FROM p_questions q WHERE q.proposal_id=p.id AND (${agreementThreadSql}) AND ${unacknowledgedSql}) END`
export interface QuestionAnswer {
 id:string; question_id:string; text:string; owner_id:string; owner_email:string;
 source:'app'|'email'; created_at:number; acknowledged_at:number|null
}
export interface QuestionThread {
 id:string; proposal_id:string; revision:number; client_id:string; client_email:string;
 section:QuestionSection; block_id?:string|null; block_title?:string|null; text:string; created_at:number; title:string; clientName:string;
 answers:QuestionAnswer[]; status:'open'|'answered'|'acknowledged'|'closed'; draft?:QuestionDraft
}
export interface QuestionGuard { sql:string; values:any[] }
type ClientContext = {
 verified:boolean; token:string;
 row:{id:string; revision:number; client_id:string; clientEmail:string; status:string; title:string;document?:unknown};
 share:{session_hash:string|null}
}

/** Internal state reader. HTTP callers must apply their own person/client scope. */
export async function questionState(db:D1Database,id?:string,includeDrafts=false):Promise<{questions:QuestionThread[]}> {
 const filters:string[]=[],values:(string|number)[]=[]
 if(id!==undefined){filters.push('q.proposal_id=?');values.push(id)}
 const where=filters.length?' WHERE '+filters.join(' AND '):''
 const questions=(await db.prepare(`SELECT q.*,p.title,c.name AS clientName,
  NOT ${discussableSql} AS decided
  ${includeDrafts?',r.snapshot AS sentSnapshot':''}
  FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id JOIN p_clients c ON c.id=q.client_id
  ${includeDrafts?"LEFT JOIN p_revisions r ON p.status='sent' AND r.proposal_id=q.proposal_id AND r.revision=q.revision":''}${where}
  ORDER BY q.created_at,q.id`).bind(...values).all<Omit<QuestionThread,'answers'|'status'> & {decided:number;sentSnapshot?:string}>()).results
 const answers=(await db.prepare(`SELECT a.id,a.question_id,a.text,a.owner_id,a.owner_email,a.source,a.created_at,a.acknowledged_at FROM p_question_answers a JOIN p_questions q ON q.id=a.question_id${where} ORDER BY a.created_at,a.id`).bind(...values).all<QuestionAnswer>()).results
 const grouped=new Map<string,QuestionAnswer[]>()
 for(const answer of answers){const rows=grouped.get(answer.question_id)??[];rows.push(answer);grouped.set(answer.question_id,rows)}
 return {questions:questions.map(({decided,sentSnapshot,...question})=>{
  const rows=grouped.get(question.id)??[],latest=rows.at(-1)
  const status=decided?'closed':latest?.acknowledged_at!=null?'acknowledged':latest?'answered':'open'
  const draft=status==='open'&&sentSnapshot?draftQuestion(question,JSON.parse(sentSnapshot)):undefined
  return {...question,answers:rows,status,...(draft?{draft}:{})}
 })}
}

/** A replacement offer retains discussion for the same verified recipient. */
export async function clientQuestionState(db:D1Database,c:ClientContext) {
 if(!c.verified)return {questions:[]}
 const state=await questionState(db,c.row.id)
 const canAskAboutPayment=c.row.status==='accepted' && Boolean(await db.prepare(`SELECT 1 FROM p_proposals p
  JOIN p_acceptances a ON a.proposal_id=p.id WHERE p.id=? AND p.revision=? AND lower(a.email)=lower(?)
  AND ${unpaidAgreementSql}`).bind(c.row.id,c.row.revision,c.row.clientEmail).first())
 return {canAskAboutPayment,questions:state.questions.filter(q=>q.revision<=c.row.revision&&q.client_id===c.row.client_id&&q.client_email.toLowerCase()===c.row.clientEmail.toLowerCase())}
}

async function activeOwner(db:D1Database,a:Actor) {
 need(senders.includes(a.role),'Your role cannot manage client questions',403)
 const owner=await db.prepare("SELECT id,email,version FROM oa_operators WHERE id=? AND email=? AND status='active'").bind(a.id,a.email).first<{id:string;email:string;version:number}>()
 need(owner,'An active owner account is required',403)
 return owner
}

/** The temporary owner-only queue; TEAM-001/FOLLOW-002 can inherit this public function. */
export async function openQuestions(db:D1Database,a:Actor) {
 await activeOwner(db,a)
 const visibility=scope(a,'send'),visible=new Set((await db.prepare('SELECT p.id FROM p_proposals p WHERE '+visibility.sql).bind(...visibility.values).all<any>()).results.map(p=>p.id))
 return (await questionState(db)).questions.filter(q=>visible.has(q.proposal_id)&&(q.status==='open'||q.status==='answered'))
}

type ClientCommit = (writes:D1PreparedStatement[],guard:string,values:unknown[])=>Promise<void>
export async function acknowledgeQuestion(env:Bindings,c:ClientContext,input:Record<string,unknown>,atomic:ClientCommit) {
 need(c.verified&&c.share.session_hash,'Verify your email before acknowledging an answer',401)
 const questionId=text(input.questionId,'a question'),answerId=text(input.answerId,'an answer'),db=env.DB,at=await currentTime(db)
 const agreement=c.row.status==='accepted'
 const guard=`p.id=? AND p.revision=? AND s.session_hash=?
  AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))
  AND lower(COALESCE(s.recipient,(SELECT email FROM p_clients WHERE id=p.client_id)))=lower(?)
  AND EXISTS(SELECT 1 FROM p_questions q WHERE q.id=? AND q.proposal_id=p.id AND q.client_id=p.client_id
   AND lower(q.client_email)=lower(?) AND q.revision<=p.revision
   AND ${agreement?"p.status='accepted'":openThreadSql}
   AND ?=(SELECT a.id FROM p_question_answers a WHERE a.question_id=q.id ORDER BY a.created_at DESC,a.id DESC LIMIT 1))`
 await atomic([
  // Keep the agreement check in this transaction but outside the nested
  // verification query, within D1's expression depth limit.
  ...(agreement?[db.prepare(`INSERT INTO p_guard(ok) VALUES(EXISTS(
   SELECT 1 FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id
   WHERE q.id=? AND p.id=? AND (${agreementThreadSql})))`).bind(questionId,c.row.id)]:[]),
  db.prepare('UPDATE p_question_answers SET acknowledged_at=? WHERE id=? AND acknowledged_at IS NULL').bind(at,answerId),
  db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) SELECT ?,?,'client','question.acknowledge',?,? WHERE changes()=1")
   .bind(crypto.randomUUID(),c.row.client_id,questionId,at),
 ],guard,[c.row.id,c.row.revision,c.share.session_hash,at,c.row.clientEmail,questionId,c.row.clientEmail,answerId])
 return {message:'Answer acknowledged.'}
}

/** A current sent revision remains discussable while its acceptance is expired. */
export async function createQuestion(env:Bindings,c:ClientContext,input:Record<string,unknown>,atomic:ClientCommit) {
 need(c.verified&&c.share.session_hash,'Verify your email before asking a question',401)
 need(Number(input.revision)===c.row.revision,'This offer changed. Reload before asking.',409)
 const agreement=c.row.status==='accepted'
 if(agreement){
  need(input.section==='pricing' && (typeof input.acceptedAt==='number'||typeof input.acceptedAt==='string') &&
   Number.isSafeInteger(Number(input.acceptedAt)),'Reload the current agreement before asking.',409)
  need(Object.keys(input).every(k=>['revision','acceptedAt','section','text','items'].includes(k)),
   'Only the payment question can be submitted')
 }else need(c.row.status==='sent' && input.acceptedAt===undefined,'Reload the current proposal before asking.',409)
 const requested=String(input.section),block=requested.startsWith('block:')?selectedDocument(c.row.document,(c as any).optionId,(c as any).selection?.items??[]).blocks.find(b=>b.id===requested.slice(6)&&b.type!=='page_break'):undefined
 need(['scope','pricing','terms'].includes(requested)||block,'Choose a current visible proposal section')
 const section=block?'scope':requested
 const body=text(input.text,'your question',10000),id=crypto.randomUUID(),db=env.DB,at=await currentTime(db)
 const budget={sql:`(SELECT COUNT(*) FROM p_questions WHERE proposal_id=? AND revision=? AND created_at>?)<${QUESTION_LIMIT}`,values:[c.row.id,c.row.revision,at-QUESTION_WINDOW]}
 const withinBudget=async()=>Boolean((await db.prepare(`SELECT ${budget.sql} AS ok`).bind(...budget.values).first<{ok:number}>())?.ok)
 need(await withinBudget(),limitMessage,429)
 const insert=db.prepare('INSERT INTO p_questions(id,proposal_id,revision,client_id,client_email,section,text,created_at,block_id,block_title,language) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  .bind(id,c.row.id,c.row.revision,c.row.client_id,c.row.clientEmail,section,body,at,block?.id??null,block?.title||block?.type||null,clientLocale(c.row))
 if(agreement){
  // Recheck the native buyer session and signed recipient in the same batch.
  // No reply capability, mail or notification is created for this thread.
  const guard=`p.id=? AND p.revision=? AND p.client_id=? AND p.status='accepted' AND s.session_hash=?
   AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))
   AND lower(COALESCE(s.recipient,(SELECT email FROM p_clients WHERE id=p.client_id)))=lower(?)
   AND ${budget.sql}`
  const signed=db.prepare(`INSERT INTO p_guard(ok) VALUES(EXISTS(
   SELECT 1 FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id
   WHERE p.id=? AND lower(a.email)=lower(?) AND a.accepted_at=? AND ${unpaidAgreementSql}))`)
   .bind(c.row.id,c.row.clientEmail,Number(input.acceptedAt))
  await atomic([signed,insert,saveQuestionBasis(db,id,c.row.id),audit(db,c.row.client_id,'client',agreementQuestionEvent,id,at,id)],guard,
   [c.row.id,c.row.revision,c.row.client_id,c.share.session_hash,at,c.row.clientEmail,...budget.values])
  return {id:c.row.id,questionId:id,message:'Question saved. Check this agreement for the answer.'}
 }
 const owners=(await db.prepare("SELECT id,email,version FROM oa_operators WHERE role='owner' AND status='active' ORDER BY id").all<{id:string;email:string;version:number}>()).results
 need(owners.length,'An active owner is required to receive questions',409)
 // Commit binds the exact invitation, verified session, client, sent revision, and notified owner mailboxes.
 const guard=`EXISTS(SELECT 1 FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_clients c ON c.id=p.client_id WHERE s.token=? AND s.proposal_id=? AND s.revision=p.revision AND p.revision=? AND p.client_id=? AND lower(COALESCE(s.recipient,c.email))=lower(?) AND s.session_hash=? AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AND p.status='sent')`
 const ownerChecks=owners.map(()=>"EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND version=? AND role='owner' AND status='active')").join(' AND ')
 try { await db.batch([
  db.prepare(`INSERT INTO p_guard(ok) VALUES((${guard}) AND (${ownerChecks}) AND ${budget.sql})`).bind(c.token,c.row.id,c.row.revision,c.row.client_id,c.row.clientEmail,c.share.session_hash,at,...owners.flatMap(o=>[o.id,o.email,o.version]),...budget.values),
  insert,
  ...(await Promise.all(owners.map(owner=>prepareReplyNotice(env,owner,{id,proposal_id:c.row.id,revision:c.row.revision,section:block?.title||block?.type||section,text:body,title:c.row.title})))).flat(),
  audit(db,c.row.client_id,'client','question.create',id,at),
  db.prepare('DELETE FROM p_guard')
 ]) }catch(error){if(String(error).includes('CHECK constraint')){need(await withinBudget(),limitMessage,429);fail('The invitation, owner, or proposal changed. Reload before asking.',409)}throw error}
 await dispatchMail(env,c.row.id)
 return {id:c.row.id,questionId:id,message:'Question sent to the owner.'}
}

export interface AnswerInput {
 id:unknown; questionId:unknown; text:unknown; source?:'app'|'email'; sourceId?:unknown
 /** The lowest price this answer names, as the person states it. */
 limitPrice?:unknown; limitOptionId?:unknown
}

/** The buyer's notice of an answer. Staff and delegated answers send the same mail, under the answer's own id. */
function answerNotice(env:Bindings,question:any,body:string,senderId:string,mailId:ReturnType<typeof crypto.randomUUID>) {
 return queueMail(env,question.proposal_id,question.client_email,...answerMail(question,body),senderId,null,mailId)
}
/** Its subject and words. A person who approves an agent's answer reads exactly these. */
export function answerMail(question:any,body:string):[string,string] {
 const language=clientLocale({client_locale:question.language})
 return [clientText('Answer to your question: ',language)+question.title,clientText('The firm answered your ',language)+(language==='en'?question.section:clientText(({scope:'Scope',pricing:'Pricing',terms:'Terms'} as Record<string,string>)[question.section]??question.section,language))+clientText(' question on revision ',language)+question.revision+clientText('.\n\nYour question:\n',language)+question.text+clientText('\n\nAnswer:\n',language)+body]
}

export type OfferReply = { id: string; revision: number; version: number; questionId: string; followupStamp: string; text: string; limitPrice?: string | number; limitOptionId?: string }

/** Every refusal of a delegated answer that does not depend on the moment it is saved. */
export async function checkOfferAnswer(env: Bindings, actor: Actor, input: OfferReply) {
 need(actor.role === 'agent' && actor.keyId && offerAnswerScopes.every(s => actor.scopes?.includes(s)), 'No grant for this action', 403)
 const body = text(input.text, 'your answer', 10000)
 const question = await env.DB.prepare('SELECT q.*,p.title,p.options,p.currency,p.revision AS sent FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id WHERE q.id=? AND q.proposal_id=?')
  .bind(input.questionId, input.id).first<any>()
 need(question, 'Question not found on this proposal', 404)
 need(!carriesLink(body, question.text), 'Answer without links or website addresses, except a site the client named in the question')
 return { body, question, limit: statedLimit(question, input) }
}

/** A delegated answer on a sent, unsigned offer. The caller has matched the same key's stamped read.
 * The answer, its audit entry and its notice share one id, so the transport can recheck the key. */
export async function saveOfferAnswer(env: Bindings, actor: Actor, input: OfferReply, marker: string) {
 const { id, revision, version, questionId } = input, db = env.DB, { body, question, limit } = await checkOfferAnswer(env, actor, input)
 const visible = scope(actor, 'view'), answerId = crypto.randomUUID(), at = await currentTime(db)
 await commit(db, actor, [
  // The owner's private email reply address answers once. This answer spends it.
  db.prepare('UPDATE p_question_reply_keys SET used_at=? WHERE question_id=? AND used_at IS NULL').bind(at, questionId),
  db.prepare(`INSERT INTO p_question_answers(id,question_id,text,owner_id,owner_email,source,source_key,created_at)
   VALUES(?,?,?,?,?,'app',?,?)`).bind(answerId, questionId, body, actor.id, actor.email, await hash('offer-answer\n' + questionId), at),
  answerNotice(env, question, body, actor.id, answerId),
  ...(limit ? [limitWrite(db, actor, 'told-by-agent', { id, revision: question.sent }, limit, answerId, at)] : []),
  audit(db, 'agent:' + actor.keyId, 'agent', 'question.answer', questionId, at, answerId),
 ], false, {
  sql: `EXISTS(SELECT 1 FROM p_proposals p JOIN p_questions q ON q.proposal_id=p.id
    JOIN p_followup_changes ch ON ch.proposal_id=p.id JOIN p_rest_keys k ON k.key_id=?
   WHERE p.id=? AND p.version=? AND p.sales_owner_id=? AND q.id=? AND ch.marker=? AND (${visible.sql}) AND ${openThreadSql}
    AND NOT EXISTS(SELECT 1 FROM p_question_answers r WHERE r.question_id=q.id)
    AND ${offerAnswerScopes.map(() => 'EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value=?)').join(' AND ')})`,
  values: [actor.keyId, id, version, actor.id, questionId, marker, ...visible.values, ...offerAnswerScopes.map(s => 'agent:' + s)],
 })
 // The answer is saved. A mail problem is reported as its recorded status, not as a failed answer.
 try { await dispatchMail(env, id, answerId) } catch { /* The row below holds the outcome. */ }
 const notice = await db.prepare(`SELECT ${mailStatusSql()} AS status,held_reason AS heldReason FROM p_mail m WHERE id=?`).bind(answerId).first<{status:string;heldReason:string|null}>()
 const unclear = notice && !notice.heldReason && ['sending', 'uncertain'].includes(notice.status)
 return { id, revision, version, questionId, answerId, limitRecorded: limit ? { optionId: limit.option.id, currency: limit.currency, cents: limit.cents } : null, notice:unclear
  ? { ...notice, next: 'The answer is on the proposal page, and the email about it may have been sent. Do not answer again. Tell the owner, who can look at the mail service’s own log.' } : notice && isRefused(notice.heldReason) ? { ...notice, reason: refusalReason(notice.heldReason), next: 'The answer is on the proposal page, so do not answer again.' + (refusedForGood(notice.heldReason) ? ' ' + refusalNext(notice.heldReason) : '') + ' A person tells the buyer another way.' } : notice }
}

/** Called only after a real native session or authenticated inbound-mail edge resolves the owner.
 * Inbound sourceId must be the authenticated provider/message identity, never a token or credential.
 * One identity can record one answer; a replay cannot send a second notification.
 */
export async function recordAnswer(env:Bindings,a:Actor,input:AnswerInput,hook?:{guard:QuestionGuard;writes:D1PreparedStatement[]}) {
 const db=env.DB,owner=await activeOwner(db,a),id=text(input.id,'a proposal'),questionId=text(input.questionId,'a question'),normalizedBody=text(input.text,'your answer',10000)
 await permitted(db,a,id,'send')
 const source=input.source??'app';need(source==='app'||source==='email','Unknown answer source')
 const body=source==='email'?input.text as string:normalizedBody
 need(source!=='email'||input.sourceId!==undefined,'Authenticated inbound message identity is required')
 need(source!=='email'||hook,'Authenticated inbound authorization is required',403)
 const sourceId=input.sourceId===undefined?await hash(`${a.id}\n${id}\n${questionId}\n${body}`):text(input.sourceId,'a message identity',500)
 const sourceKey=await hash(`${source}\n${sourceId}`),answerId=crypto.randomUUID(),at=await currentTime(db)
 const question=await db.prepare('SELECT q.*,p.title,p.options,p.currency,p.revision AS sent FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id WHERE q.id=? AND q.proposal_id=?').bind(questionId,id).first<any>()
 need(question,'Question not found on this proposal',404)
 const limit=statedLimit(question,input)
 const guard={sql:`EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND version=? AND status='active')
  AND EXISTS(SELECT 1 FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id
   WHERE q.id=? AND q.proposal_id=? AND q.revision=? AND q.client_id=? AND q.client_email=? AND ${openThreadSql})`,values:[owner.id,owner.email,owner.version,questionId,id,question.revision,question.client_id,question.client_email]}
 if(hook){guard.sql+=' AND ('+hook.guard.sql+')';guard.values.push(...hook.guard.values)}
 const prior=await db.prepare('SELECT id,question_id,text,owner_id FROM p_question_answers WHERE source_key=?').bind(sourceKey).first<any>()
 if(prior){need(source!=='email','This reply has already been recorded',409);need(prior.question_id===questionId&&prior.owner_id===a.id&&prior.text===body,'This message identity has already been used',409);await commit(db,a,[],true,guard);return {id,questionId,answerId:prior.id,replayed:true}}
 try { await commit(db,a,[
  ...(hook?.writes??[]),
  db.prepare('UPDATE p_question_reply_keys SET used_at=? WHERE question_id=? AND used_at IS NULL').bind(at,questionId),
  db.prepare(`INSERT INTO p_question_answers(id,question_id,text,owner_id,owner_email,source,source_key,created_at)
   VALUES(?,?,?,?,?,?,?,MAX(?,COALESCE((SELECT MAX(created_at)+1 FROM p_question_answers WHERE question_id=?),0)))`)
   .bind(answerId,questionId,body,a.id,a.email,source,sourceKey,at,questionId),
  answerNotice(env,question,body,a.id,answerId),
  ...(limit?[limitWrite(db,a,'told-by-staff',{id,revision:question.sent},limit,answerId,at)]:[]),
  audit(db,a.id,a.role,'question.answer',questionId,at)
 ],true,guard) }catch(error){
  // A concurrent delivery may have committed the same authenticated message first.
  if(source==='app'&&(error as any)?.status===409){const duplicate=await db.prepare('SELECT id,question_id,text,owner_id FROM p_question_answers WHERE source_key=?').bind(sourceKey).first<any>();if(duplicate&&duplicate.question_id===questionId&&duplicate.owner_id===a.id&&duplicate.text===body){await commit(db,a,[],true,guard);return {id,questionId,answerId:duplicate.id,replayed:true}}}
  throw error
 }
 await dispatchMail(env,id)
 return {id,questionId,answerId,message:'Answer saved and client notification queued.'}
}

export async function questionCommand(env:Bindings,a:Actor,name:string,input:Record<string,unknown>) {
 if(name==='question.approve-answer'){
  const db=env.DB,offer=await permitted(db,a,input.id,'send'),questionId=text(input.questionId,'a question')
  await activeOwner(db,a)
  need(offer.sales_owner_id===a.id||(!offer.sales_owner_id&&a.role==='owner'),'Only the sales owner can approve a drafted answer',403)
  exact(offer,input)
  need(offer.status==='sent','This proposal has been decided',409)
  const question=(await questionState(db,offer.id,true)).questions.find(q=>q.id===questionId)
  need(question?.draft?.kind==='reply','This question no longer has a draft reply',409)
  const body=question.draft.text
  need(typeof input.text==='string'&&input.text.replace(/\r\n/g,'\n')===body,'The draft changed. Review it before sending.',409)
  const result=await recordAnswer(env,a,{id:offer.id,questionId,text:body},{
   guard:{
    sql:`EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status='sent'
      AND COALESCE(sales_owner_id,?)=?)
     AND NOT EXISTS(SELECT 1 FROM p_question_answers WHERE question_id=?)`,
    values:[offer.id,offer.version,a.role==='owner'?a.id:null,a.id,questionId],
   },
   writes:[audit(db,a.id,a.role,'question.approve-answer',questionId,await currentTime(db))],
  })
  return {...result,classification:{classes:['external']}}
 }
 need(name==='question.answer'||name==='question.email','Unknown question action',404)
 if(name==='question.email'){
  need(a.role==='owner','Only the owner uses inbound reply capabilities',403)
  const db=env.DB,owner=await activeOwner(db,a),id=text(input.id,'a proposal'),questionId=text(input.questionId,'a question')
  const question=await db.prepare('SELECT q.*,p.title FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id WHERE q.id=? AND q.proposal_id=?').bind(questionId,id).first<any>()
  need(question,'Question not found on this proposal',404)
  const guard={sql:`EXISTS(SELECT 1 FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id
   WHERE q.id=? AND q.proposal_id=? AND ${openThreadSql})`,values:[questionId,id]}
  await commit(db,a,[...await prepareReplyNotice(env,owner,question),audit(db,a.id,'owner','question.email',questionId,Date.now())],true,guard)
  await dispatchMail(env,id)
  return {id,questionId,message:'Question notice queued for your owner mailbox.'}
 }
 // Source and message identity are chosen by the server; app clients cannot impersonate inbound mail.
 return recordAnswer(env,a,{id:input.id,questionId:input.questionId,text:input.text,sourceId:input.requestId,limitPrice:input.limitPrice,limitOptionId:input.limitOptionId})
}
function audit(db:D1Database,actorId:string,role:string,action:string,subject:string,at:number,id=crypto.randomUUID()) {
 return db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(id,actorId,role,action,subject,at)
}
