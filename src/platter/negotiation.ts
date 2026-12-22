import { recipientInvitations, recipientPlan, voidSignatureStatement } from './recipients'
import { agentSchedule } from './agent-reminders'
import { mayEmail } from './stops'
import { assertDiscountDates, discountDeadline } from './discounts'
import { detachChangedLibraryCopies } from './library-links'
import { documentOf } from './documents/blocks'
import { copyCosts, patchCosts } from './internal-pricing'
import { approvalPlan } from './approvals'
import { deliveryIntent, matchInspection } from './delivery-intent'
import type { Delivery } from './delivery-receipt'
import { fulfilRequests } from './send-requests'
import { invitationMail, linkNotMailed, smsOnlyDelivery } from './invitation-mail'
import { expirySendStatements, currentTime } from './expiry'
import type { Bindings } from '../auth.server'
import { commit, depositColumns, dollars, exact, hash, need, secret, snapshot, text, type Actor } from './model'
import { dispatchMail } from './mail'
import { permitted, senders } from './permissions'
import { editableVariableFields } from './variables'
import { flatQuestionPackages, questionTextTarget, type DraftQuestion } from './question-drafts'
import { clientLocale, clientText, retireInvitations } from './locales'
import { changeOrderRecipient } from './change-orders'

export async function pendingNegotiation(db: D1Database, id: string) {
 return db.prepare('SELECT * FROM p_negotiations WHERE proposal_id=?').bind(id).first<any>()
}
export function negotiatedView(offer: any, pending: any) {
 return pending ? { ...offer,payment_terms:null,payment_days:null,attachments:[], ...JSON.parse(pending.snapshot), recipient_plan:offer.recipient_plan, status: pending.approved_by ? 'approved' : 'draft', prepared_by: pending.prepared_by, approved_by: pending.approved_by, approved_at: pending.approved_at, negotiating: true, sentRevision: offer.revision, questionId:pending.question_id } : offer
}

export async function questionRevisionInput(db:D1Database,actor:Actor,input:Record<string,unknown>){
 const agent=actor.role==='agent'
 need(agent||senders.includes(actor.role),'A proposal sender prepares revisions for client questions',403)
 // An agent may suggest a price the buyer asked for elsewhere. A person's draft here always answers a question.
 const offer=await permitted(db,actor,input.id,agent?'edit':'send'),questionId=agent&&input.questionId===undefined?undefined:text(input.questionId,'a question')
 exact(offer,input)
 need(offer.status==='sent','Only an open proposal can be revised',409)
 const question=questionId?await db.prepare('SELECT section,block_id FROM p_questions WHERE id=? AND proposal_id=? AND revision=?').bind(questionId,offer.id,offer.revision).first<Pick<DraftQuestion,'section'|'block_id'>>():null
 need(!questionId||question,'Question not found on the current sent revision',404)
 const current=snapshot(offer),fields=editableVariableFields(current)
 // An agent proposes the offer's own title and scope, with or without a price. They wait for a person like the price does.
 const words=agent?(['title','scope'] as const).filter(field=>input[field]!==undefined):[]
 for(const field of words){
  const revised=text(input[field],field==='title'?'a title':'the scope',field==='title'?undefined:10000)
  need(revised!==current[field],`Enter a change to the ${field}`)
  fields[field]=revised
 }
 if(!agent&&input.scope!==undefined){
  const target=question&&questionTextTarget(question,current)
  need(target,'This question has no editable text section')
  const revised=text(input.scope,'the revised section text',10000)
  need(revised!==target.text,'Enter a change to the section text')
  if(target.section)fields[target.section]=revised
  else{
   const document=documentOf(current)
   fields.document={...document,blocks:document.blocks.map(block=>block.id===target.blockId?{...block,text:revised}:block)}
  }
 }else if(!words.length||input.price!==undefined){
  const option=flatQuestionPackages(current).find(item=>item.id===input.optionId)
  need(option,agent?'Choose the id of a package with one flat price. A person changes line items, options, discounts and tax on the proposal.':'Choose a flat-price package for this revision')
  const cents=dollars(input.price)
  need(cents!==option.cents,'Enter a change to the package price')
  fields.packages=fields.packages.map(item=>item.id===option.id?{...item,price:(cents/100).toFixed(2)}:item)
 }
 return {questionId,fields:{...fields,id:offer.id,version:offer.version}}
}

type Suggestion=(revision:number)=>{suggestionId:string;writes:D1PreparedStatement[]}

export async function negotiationCommand(env: Bindings, actor: Actor, name: string, input: Record<string, unknown>, offer: any, fields?: any, revisionGuard?: {sql:string;values:any[]}, questionId?:string, delivery?:Delivery, suggestion?:Suggestion) {
 const db = env.DB, at = await currentTime(env.DB), pending = await pendingNegotiation(db, offer.id)
 exact(offer, input)
 need(['sent','withdrawn'].includes(offer.status), 'Only an unsigned sent offer can be negotiated', 409)
 const guard = { sql: "EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status='sent')", values: [offer.id, offer.version] }
 if (name === 'proposal.negotiate' || name === 'proposal.revise') {
  need(input.proposalReference === undefined, 'The internal proposal reference is fixed after the first send', 409)
  need(actor.role !== 'agent' || suggestion, 'A person starts or edits a negotiated revision', 403)
  // An agent may replace only its own suggestion, and only before a person approves it.
  const replaced = suggestion && pending?.prepared_by === 'agent:'+actor.keyId && !pending.approved_by, preparer = actor.keyId ? 'agent:'+actor.keyId : actor.email
  need(name === 'proposal.negotiate' ? !pending || replaced : pending, 'Reload the negotiated revision before editing', 409)
  need(fields.client_id === offer.client_id, 'A negotiated revision keeps the same client')
  if(revisionGuard){guard.sql+=' AND ('+revisionGuard.sql+')';guard.values.push(...revisionGuard.values)}
  const latest = await db.prepare('SELECT MAX(revision) AS revision FROM p_revisions WHERE proposal_id=?').bind(offer.id).first<any>()
  const revision = latest.revision + 1, saved = JSON.stringify(snapshot({ ...offer, attachments:negotiatedView(offer,replaced?null:pending).attachments, ...fields, revision }))
  if(questionId){
   guard.sql+=` AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=? AND revision=?)
    AND NOT EXISTS(SELECT 1 FROM p_question_answers WHERE question_id=?)`
   guard.values.push(offer.id,offer.revision,questionId)
  }
  const note = suggestion?.(revision)
  await commit(db, actor, [
   db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(offer.id),
   ...(replaced?[db.prepare('DELETE FROM p_negotiations WHERE proposal_id=?').bind(offer.id)]:[]),
   db.prepare('INSERT INTO p_negotiations(proposal_id,revision,snapshot,prepared_by,prepared_at,question_id) VALUES(?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,snapshot=excluded.snapshot,prepared_by=excluded.prepared_by,prepared_at=excluded.prepared_at,approved_by=NULL,approved_at=NULL').bind(offer.id, revision, saved, preparer, at, questionId??null),
   db.prepare('INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,?,?,?,?,?)').bind(offer.id, revision, saved, preparer, at, offer.currency),
   ...(note?.writes??[]),
   ...(questionId?[db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,'question.negotiate',?,?)").bind(crypto.randomUUID(),actor.id,actor.role,questionId,at)]:[]),
   ...await detachChangedLibraryCopies(db,offer.id,documentOf(fields),fields.options),
   copyCosts(db,offer.id,fields.costSourceRevision??(replaced?undefined:pending?.revision)??offer.revision,offer.id,revision),...patchCosts(db,offer.id,revision,fields.internalCosts??[]),
  ], false, guard)
  return { id: offer.id, revision, version: offer.version + 1,...(questionId?{questionId,classification:{classes:['external','commitment']}}:{}),...(note?{suggestionId:note.suggestionId}:{}) }
 }
 need(pending, 'No negotiated revision is waiting', 409)
 if (name === 'proposal.approve') {
  need(!pending.approved_by && pending.revision === Number(input.revision), 'Approve the current draft revision', 409)
  await commit(db, actor, [
   db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(offer.id),
   db.prepare('UPDATE p_negotiations SET approved_by=?,approved_at=? WHERE proposal_id=?').bind(actor.email, at, offer.id),
   db.prepare('INSERT INTO p_approvals(id,proposal_id,revision,actor_id,approved_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), offer.id, pending.revision, actor.id, at),
  ], true, guard)
  return { approved: true }
 }
 const approval=await approvalPlan(db,negotiatedView(offer,pending),actor);need(approval.complete, 'Approve this revision before sending', 409)
 guard.sql+=' AND COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)=?';guard.values.push(approval.policyVersion)
 const intent=delivery?await deliveryIntent(env,actor,negotiatedView(offer,pending),approval):undefined
 if(intent){matchInspection(intent,delivery!);guard.sql+=' AND ('+intent.guard.sql+')';guard.values.push(...intent.guard.values)}
 const next = JSON.parse(pending.snapshot);assertDiscountDates(next.options,at)
 guard.sql+=' AND ?>=MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))';guard.values.push(discountDeadline(next.options),at)
 const invitations=await recipientInvitations(env,actor,input,{...offer,...next,recipient_plan:offer.recipient_plan},at)
 const token = secret(), shareUrl = env.AUTH_ORIGIN + '/p/' + token
 const client = await db.prepare('SELECT COALESCE(s.recipient,c.email) AS email FROM p_clients c LEFT JOIN p_shares s ON s.proposal_id=? WHERE c.id=?').bind(offer.id,offer.client_id).first<any>()
 const questionAnswer:D1PreparedStatement[]=[]
 if(pending.question_id){
  const question=await db.prepare('SELECT language FROM p_questions WHERE id=? AND proposal_id=?').bind(pending.question_id,offer.id).first<{language:string|null}>()
  need(question,'The question associated with this revision is missing',409)
  const language=clientLocale({client_locale:question.language})
  const answer=clientText('The firm sent a revised offer in response to your question. Review revision ',language)+next.revision+'.'
  questionAnswer.push(
   db.prepare(`INSERT INTO p_question_answers(id,question_id,text,owner_id,owner_email,source,source_key,created_at)
    VALUES(?,?,?,?,?,'app',?,MAX(?,COALESCE((SELECT MAX(created_at)+1 FROM p_question_answers WHERE question_id=?),0)))`)
    .bind(crypto.randomUUID(),pending.question_id,answer,actor.id,actor.email,await hash(`offer\n${offer.id}\n${next.revision}`),at,pending.question_id),
   db.prepare('UPDATE p_question_reply_keys SET used_at=? WHERE question_id=? AND used_at IS NULL').bind(at,pending.question_id),
  )
 }
 const recipient = invitations ? client.email : await changeOrderRecipient(db,offer.id) ?? client.email
 if(intent)need(recipient===intent.preview.recipient,'Invitation changed. Ask the owner to review it.',409)
 const smsOnly=smsOnlyDelivery(env,input,next)
 if(!smsOnly)for(const address of invitations?recipientPlan(offer).map(person=>person.email):[recipient])if(address)await mayEmail(db,address)
 const schedule=delivery?.reminders?await agentSchedule(env,actor,{...offer,...next},delivery.reminders,null,at):undefined
 if(schedule){guard.sql+=' AND '+schedule.guard.sql;guard.values.push(...schedule.guard.values)}
 await commit(db, actor, [
  db.prepare("UPDATE p_proposals SET title=?,scope=?,terms=?,attachments=?,options=?,deposit_bps=?,revision=?,previous_sent_revision=?,prepared_by=?,approved_by=?,approved_at=?,version=version+1 WHERE id=?").bind(next.title, next.scope, next.terms??'', JSON.stringify(next.attachments??[]), JSON.stringify(next.options), depositColumns(next.deposit_bps)[0], next.revision, offer.revision, pending.prepared_by, pending.approved_by, pending.approved_at, offer.id),
  db.prepare('UPDATE p_proposals SET section_conditions=?,document=?,payment_terms=?,payment_days=?,no_deposit=? WHERE id=?').bind(JSON.stringify(next.section_conditions??{}),JSON.stringify(documentOf(next)),next.payment_terms?JSON.stringify(next.payment_terms):null,next.payment_days??null,depositColumns(next.deposit_bps)[1],offer.id),
  voidSignatureStatement(db,offer.id,offer.revision,at,'Revision replaced'),
  ...(invitations?invitations.writes:[retireInvitations(db,offer.id),db.prepare('DELETE FROM p_shares WHERE proposal_id=?').bind(offer.id),
  db.prepare('INSERT INTO p_shares(proposal_id,revision,token,recipient) VALUES(?,?,?,?)').bind(offer.id, next.revision, token,recipient),...invitationMail(env,actor,input,{...next,id:offer.id},recipient,shareUrl,at,smsOnly,delivery?.mailId)]),
  db.prepare('DELETE FROM p_negotiations WHERE proposal_id=?').bind(offer.id),
  ...questionAnswer,
  ...await expirySendStatements(db,offer.id,actor.id,at,true),
  fulfilRequests(db,actor,offer.id,next.revision,at),
  ...(delivery?.writes(at)??[]),...(schedule?.writes??[]),
 ], true, guard)
 if(delivery)return
 await dispatchMail(env, offer.id)
 const link=invitations?.links[0]?.shareUrl??shareUrl
 return { shareUrl:link,...await linkNotMailed(env,offer.id,link),...(invitations?{recipients:invitations.links}:{}) }
}
