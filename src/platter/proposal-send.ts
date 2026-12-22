import type { Bindings } from '../auth.server'
import { approvalPlan } from './approvals'
import { unfilledVariables } from './api/variables'
import { changeOrderRecipient } from './change-orders'
import { deliveryIntent } from './delivery-intent'
import { deliveryOperation, type Delivery } from './delivery-receipt'
import { assertDiscountDates, discountDeadline } from './discounts'
import { documentOf } from './documents/blocks'
import { expirySendStatements } from './expiry'
import { invitationMail, smsOnlyDelivery } from './invitation-mail'
import { dispatchMail } from './mail'
import { commit, exact, isUnpriced, need, proposal, secret, snapshot, type Actor } from './model'
import { negotiatedView, negotiationCommand, pendingNegotiation } from './negotiation'
import { recipientInvitations, recipientPlan } from './recipients'
import { stopped } from './stops'
import { hasTaxable, optionTax } from './taxes'
import { missingMerge } from './variables'

export async function sendProposal(env: Bindings, actor: Actor, input: Record<string,unknown>, at:number) {
 if (actor.role!=='agent') return send(env,actor,input,at)
 return deliveryOperation(env,actor,input,async delivery=>{
  // No agent-authored envelope, delivery channel, reply consent or message.
  await send(env,actor,{id:input.id,version:input.version},at,delivery)
 })
}

async function send(env:Bindings, actor:Actor, input:Record<string,unknown>, at:number, delivery?:Delivery) {
 const db = env.DB, row = await proposal(db,input.id)
 exact(row,input)
 const pending = await pendingNegotiation(db,row.id)
 if (delivery) need(!pending && input.id===row.id && delivery.revision===row.revision,
  'Read the current proposal and inspect delivery again. Staff handle negotiations.',409)
 const current = negotiatedView(row,pending)
 if (isUnpriced(current)) {
  const doc = documentOf(current)
  need(current.scope || current.terms || doc.fixedPdf || doc.blocks.some(b=>!['field','signature','page_break'].includes(b.type)),
   'Write the document or upload its PDF before sending',409)
 }
 const offer = snapshot(current)
 need(!hasTaxable(offer.options) || optionTax(offer.options),'Set explicit owner-configured tax addresses before sending taxable items.',409)
 const missing = [...new Set([...unfilledVariables(offer),...missingMerge(current)])]
 need(!missing.length,'Fill variables before sending: '+missing.join(', '),409)
 assertDiscountDates(offer.options,at)
 const smsOnly = smsOnlyDelivery(env,input,current)
 if (pending) return negotiationCommand(env,actor,'proposal.send',input,row)
 need(['draft','approved','sent'].includes(row.status),'Only an open proposal can be sent',409)
 const approval = await approvalPlan(db,row,actor)
 const intent = delivery ? await deliveryIntent(env,actor,row,approval) : undefined
 if (intent) need(intent.preview.digest===delivery!.digest,'Delivery details changed. Inspect this offer and check the exact recipient, folder and approval again.',409)
 need(approval.complete,'Approve this revision before sending',409)
 const token = secret(), shareUrl = env.AUTH_ORIGIN+'/p/'+token
 const invitations = await recipientInvitations(env,actor,input,row,at)
 const writes = [db.prepare("UPDATE p_proposals SET status='sent',version=version+1 WHERE id=?").bind(row.id)]
 if (invitations) {
  for (const person of recipientPlan(row)) need(!person.email || !await stopped(db,person.email),person.email+' asked not to be emailed. Lift that on Clients only if they asked for email again.',409)
  writes.push(...invitations.writes)
 }
 else {
  const client = await db.prepare("SELECT c.email,s.recipient FROM p_clients c LEFT JOIN p_shares s ON s.proposal_id=? AND s.slot_id='client' WHERE c.id=?")
   .bind(row.id,row.client_id).first<{email:string;recipient:string|null}>()
  need(client,'Client not found',404)
  const recipient = client.recipient ?? await changeOrderRecipient(db,row.id)
  need(smsOnly || !await stopped(db,recipient??client.email),'This person asked not to be emailed. Lift that on Clients only if they asked for email again.',409)
  if (intent) need(!recipient && client.email===intent.preview.recipient,'Invitation changed. Ask the owner to review it.',409)
  writes.push(
   db.prepare("INSERT INTO p_shares(proposal_id,revision,token,recipient) VALUES(?,?,?,?) ON CONFLICT(proposal_id,slot_id) DO UPDATE SET token=excluded.token,revision=excluded.revision,recipient=excluded.recipient,code_hash=NULL,code_expires=NULL,code_attempts=0,code_generation=0,code_sent_at=NULL,session_hash=NULL,session_expires=NULL")
    .bind(row.id,row.revision,token,intent?.preview.recipient??recipient),
   ...invitationMail(env,actor,input,row,recipient??client.email,shareUrl,at,smsOnly,delivery?.mailId),
  )
 }
 writes.push(...await expirySendStatements(db,row.id,actor.id,at))
 if (delivery) writes.push(...delivery.writes(at))
 await commit(db,actor,writes,true,{
  sql:`EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status IN ('draft','approved','sent'))
   AND COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)=?
   AND ?>=MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))
   ${intent?'AND ('+intent.guard.sql+')':''}`,
  values:[row.id,row.version,approval.policyVersion,discountDeadline(offer.options),at,...(intent?.guard.values??[])],
 })
 if (delivery) return
 await dispatchMail(env,row.id)
 return {shareUrl:invitations?.links[0]?.shareUrl??shareUrl,...(invitations?{recipients:invitations.links}:{})}
}
