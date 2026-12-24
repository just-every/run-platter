import type { Bindings } from '../auth.server'
import { agentSchedule } from './agent-reminders'
import { approvalPlan } from './approvals'
import { unfilledVariables } from './api/variables'
import { changeOrderRecipient } from './change-orders'
import { deliveryIntent, matchInspection } from './delivery-intent'
import { deliveryOperation, type Delivery } from './delivery-receipt'
import { assertDiscountDates, discountDeadline } from './discounts'
import { documentOf } from './documents/blocks'
import { expirySendStatements } from './expiry'
import { byHandDelivery, invitationMail, linkNotMailed, smsOnlyDelivery } from './invitation-mail'
import { retireInvitations } from './locales'
import { dispatchMail } from './mail'
import { commit, exact, isUnpriced, need, proposal, secret, snapshot, type Actor } from './model'
import { negotiatedView, negotiationCommand, pendingNegotiation } from './negotiation'
import { mailLeaves } from './no-mail'
import { heldRecipients } from './open-offer'
import { recipientInvitations, recipientPlan } from './recipients'
import { fulfilRequests } from './send-requests'
import { mayEmail } from './stops'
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
 const current = negotiatedView(row,pending)
 if (delivery) need(input.id===row.id && delivery.revision===current.revision,
  'Read the current proposal and inspect delivery again.',409)
 if (isUnpriced(current)) {
  const doc = documentOf(current)
  need(current.scope || current.terms || doc.fixedPdf || doc.blocks.some(b=>!['field','signature','page_break'].includes(b.type)),
   'Write the document or upload its PDF before sending',409)
 }
 const offer = snapshot(current)
 need(!hasTaxable(offer.options) || optionTax(offer.options),current.currency==='USD'?'Set explicit owner-configured tax addresses before sending taxable items.':'Lines are marked taxable but this offer carries no VAT or GST. The owner sets it under Settings, VAT or GST. Then revise the draft with a tax treatment for each line.',409)
 const missing = [...new Set([...unfilledVariables(offer),...missingMerge(current)])]
 need(!missing.length,'Fill variables before sending: '+missing.join(', '),409)
 assertDiscountDates(offer.options,at)
 const byHand = byHandDelivery(actor,input,current), unmailed = smsOnlyDelivery(env,input,current) ? 'sms' : byHand && 'by_hand'
 if (pending) return negotiationCommand(env,actor,'proposal.send',input,row,undefined,undefined,undefined,delivery)
 need(['draft','approved','sent'].includes(row.status),'Only an open proposal can be sent',409)
 const approval = await approvalPlan(db,row,actor)
 const intent = delivery ? await deliveryIntent(env,actor,row,approval) : undefined
 if (intent) matchInspection(intent,delivery!)
 need(approval.complete,'Approve this revision before sending',409)
 const token = secret(), shareUrl = env.AUTH_ORIGIN+'/p/'+token
 const invitations = await recipientInvitations(env,actor,input,row,at)
 const writes = [db.prepare("UPDATE p_proposals SET status='sent',version=version+1 WHERE id=?").bind(row.id)]
 if (invitations) {
  for (const person of recipientPlan(row)) if (person.email) await mayEmail(db,person.email)
  writes.push(...invitations.writes)
 }
 else {
  const client = await db.prepare("SELECT c.email,s.recipient FROM p_clients c LEFT JOIN p_shares s ON s.proposal_id=? AND s.slot_id='client' WHERE c.id=?")
   .bind(row.id,row.client_id).first<{email:string;recipient:string|null}>()
  need(client,'Client not found',404)
  const recipient = client.recipient ?? (await heldRecipients(db,row))[0]?.email ?? await changeOrderRecipient(db,row.id)
  // With email off, or by hand, nothing is written to them. The sender passes the link on in person.
  if (!unmailed && await mailLeaves(env,actor.id)) await mayEmail(db,recipient??client.email)
  if (intent) need(!recipient && client.email===intent.preview.recipient,'Invitation changed. Ask the owner to review it.',409)
  writes.push(
   retireInvitations(db,row.id),
   db.prepare("INSERT INTO p_shares(proposal_id,revision,token,recipient) VALUES(?,?,?,?) ON CONFLICT(proposal_id,slot_id) DO UPDATE SET token=excluded.token,revision=excluded.revision,recipient=excluded.recipient,code_hash=NULL,code_expires=NULL,code_attempts=0,code_generation=0,code_sent_at=NULL,session_hash=NULL,session_expires=NULL")
    .bind(row.id,row.revision,token,intent?.preview.recipient??recipient),
   ...await invitationMail(env,actor,input,row,recipient??client.email,shareUrl,at,unmailed,delivery?.mailId),
  )
 }
 writes.push(...await expirySendStatements(db,row.id,actor.id,at),fulfilRequests(db,actor,row.id,row.revision,at))
 const schedule = delivery?.reminders ? await agentSchedule(env,actor,row,delivery.reminders,null,at) : undefined
 if (delivery) writes.push(...delivery.writes(at),...(schedule?.writes??[]))
 await commit(db,actor,writes,true,{
  sql:`EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status IN ('draft','approved','sent'))
   AND COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)=?
   AND ?>=MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))
   ${intent?'AND ('+intent.guard.sql+')':''} ${schedule?'AND '+schedule.guard.sql:''}`,
  values:[row.id,row.version,approval.policyVersion,discountDeadline(offer.options),at,...(intent?.guard.values??[]),...(schedule?.guard.values??[])],
 })
 if (delivery) return
 await dispatchMail(env,row.id)
 const link=invitations?.links[0]?.shareUrl??shareUrl
 return {shareUrl:link,...await linkNotMailed(env,row.id,link,byHand),...(invitations?{recipients:invitations.links}:{})}
}
