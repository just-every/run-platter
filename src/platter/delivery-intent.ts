import type { Bindings } from '../auth.server'
import { approvalPlan } from './approvals'
import { deliveryScopes, revisionScopes } from './agent-registry'
import { actorById, grantDetails } from './credentials'
import { discountDeadline } from './discounts'
import { currentTime, startOfDate } from './expiry-time'
import { clientLocale } from './locales'
import { proposalMail } from './mail'
import { agentAuthority, email, hash, isUnpriced, need, needKnown, snapshot, type Actor } from './model'
import { collectionPolicy, type CollectionPolicy } from './collection-policy'
import { openElsewhere } from './movein/elsewhere'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { fromPublicForm, noMailNext,noMailReason, withoutMail } from './no-mail'
import { permitted, scope } from './permissions'
import { reminderOutlook } from './reminder-outlook'
import { stopped } from './stops'
import { hasTaxable, optionTax } from './taxes'

// Keep the issuer's sender permission AND the key's narrower folder visibility.
// Reuse the same query in the send transaction. Filing, audience, recipient,
// suppression and review decisions can change without a proposal version bump.
function factsQuery(actor: Actor, owner: Actor, row: any, policyVersion:number, revised:boolean) {
 const grant = agentAuthority(actor), visible = scope(actor,'view'), sender = scope(owner,'send')
 const waiting = revised && Boolean(row.negotiating)
 // Until it is sent, a revised offer sits beside the revision the buyer holds.
 const negotiation = waiting ? `EXISTS(SELECT 1 FROM p_negotiations WHERE proposal_id=p.id AND revision=? AND approved_by=? AND approved_at=?)`
  : 'NOT EXISTS(SELECT 1 FROM p_negotiations WHERE proposal_id=p.id)'
 // Review requests name first offers only. A revised one always has a person's approval.
 return {
  sql: `SELECT json_object(
   'ownerId',p.sales_owner_id,'clientId',p.client_id,'recipient',c.email,'clientVersion',c.version,
   'folderId',f.id,'folderVersion',f.version,'filingVersion',pf.version,
   'mailbox',mb.id,'mailboxVersion',mb.version,'fromAddress',mb.mailbox_email,'broken',mb.broken_at,
   'policy',EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value='review:policy'),
   'mode',COALESCE(e.mode,'never'),'date',CASE WHEN e.mode='date' THEN e.expires_on END,
   'days',e.period_days,'zone',COALESCE((SELECT time_zone FROM p_installation_settings WHERE singleton=1),'UTC'),
   'dismissed',${revised?'0':"EXISTS(SELECT 1 FROM p_send_requests r WHERE r.proposal_id=p.id AND r.revision=p.revision AND r.status='dismissed')"},
   'suppressed',EXISTS(SELECT 1 FROM p_delivery_events d WHERE d.recipient=c.email AND d.status IN ('bounced','complained','rejected'))
     OR EXISTS(SELECT 1 FROM p_reminder_optouts r WHERE r.proposal_id=p.id${revised?'':' AND r.revision=p.revision'} AND r.recipient=c.email)
  ) AS facts FROM p_proposals p JOIN p_clients c ON c.id=p.client_id
   JOIN p_rest_keys k ON k.key_id=?
   LEFT JOIN p_proposal_filing pf ON pf.proposal_id=p.id LEFT JOIN p_proposal_folders f ON f.id=pf.folder_id
   LEFT JOIN p_expiry e ON e.proposal_id=p.id
   LEFT JOIN p_connections mb ON mb.id=(SELECT id FROM p_connections WHERE operator_id=p.sales_owner_id
     AND provider IN ('gmail','microsoft') AND status='connected' ORDER BY connected_at DESC,id LIMIT 1)
  WHERE p.id=? AND p.version=? AND p.revision=? AND p.sales_owner_id=? AND (f.owner_id IS NULL OR f.owner_id=p.sales_owner_id)
   AND p.status=? AND COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)=?
   AND (${grant.sql}) AND (${visible.sql}) AND (${sender.sql})
   AND EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value='agent:proposals.deliver')
   AND EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value='agent:proposals.read')
   ${revised?"AND EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value='agent:revisions.deliver')":''}
   AND NOT EXISTS(SELECT 1 FROM p_change_orders WHERE proposal_id=p.id)
   AND ${negotiation}
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=p.id AND revision=p.revision)`,
  values: [actor.keyId!,row.id,row.version,waiting?row.sentRevision:row.revision,actor.id,waiting?'sent':row.status,policyVersion,...grant.values,...visible.values,...sender.values,
   ...(waiting?[row.revision,row.approved_by,row.approved_at]:[])],
 }
}

type Plan = Awaited<ReturnType<typeof approvalPlan>>

export async function deliveryIntent(env: Bindings, actor: Actor, row: any, plan: Plan, queued = false) {
 const db = env.DB
 // Only sending a revised offer records the revision it replaced.
 const revised = queued ? row.previous_sent_revision!=null : Boolean(row.negotiating)
 need(actor.role==='agent' && actor.keyId && deliveryScopes.every(s=>actor.scopes?.includes(s)), 'Require proposal read and delivery grants',403)
 need(!revised || revisionScopes.every(s=>actor.scopes?.includes(s)),
  `Revision ${row.revision} replaces an offer the buyer already has, and this key sends first invitations only. Ask a person to send it, or the owner for a key with revisions.deliver.`,403)
 need(row.sales_owner_id===actor.id, 'Ask the sales owner to send this offer',403)
 const ways = withoutMail(env,row,await fromPublicForm(db,row.id))
 const again = revised ? 'A person prepares the next revision on the proposal page.' : 'Prepare it with revise_proposal, then use request_send and inspect again.'
 needKnown(queued ? row.status==='sent' : ['draft','approved'].includes(row.status), 'Only a first invitation is delegated. Check the original receipt or ask staff.',
  {code:'not_waiting_to_send',next:'Read platter.buyers.options with this id for what can still go to this buyer, and who does it.'})
 need(!isUnpriced(row) && !JSON.parse(row.recipient_plan).length, 'Ask the owner to send signing documents or configured recipient invitations',403)
 needKnown(!plan.rejected, 'This revision was rejected. Have staff revise and review the replacement.',{code:'revision_rejected',next:'Ask the approver what to change. '+again})
 const approvalNext = (revised ? 'A person approves this price in Platter.' : 'If nobody has been asked, use request_send. A person approves it in Platter.')
  + (ways ? ' Email is off for this company, so after that a person sends it, not an agent: platter.buyers.options says how this client can accept.' : ' After that, read the proposal again for its new version and inspect it.')
 needKnown(plan.complete, 'Wait for all current approval steps, then read the new version and inspect delivery again.',{code:'approval_needed',next:approvalNext})
 needKnown(!ways, noMailReason,{code:'mail_off',next:ways?noMailNext(ways):''})
 needKnown(env.RER_DEMO!=='1','This is a demo. It sends no mail.',{code:'demo_sends_nothing',next:'Stop here. Say that nothing was sent.'})

 const owner = await actorById(db, actor.id)
 need(owner?.role==='owner','The issuing owner is no longer active',403)
 const saved = await db.prepare('SELECT snapshot FROM p_revisions WHERE proposal_id=? AND revision=?')
  .bind(row.id,row.revision).first<string>('snapshot')
 // The native locale setting is versioned separately from revision content.
 const terms = (value:any) => JSON.stringify(snapshot({...value,client_locale:null}))
 needKnown(saved && terms(JSON.parse(saved))===terms(row),'Offer differs from its saved revision. Ask the owner to review it.',{code:'saved_revision_differs',next:'Do not call again unchanged. Saving the offer once more as a new revision settles it. '+again})
 const query = factsQuery(actor,owner,row,plan.policyVersion,revised)
 const raw = await db.prepare(query.sql).bind(...query.values).first<string>('facts')
 need(raw,'Check the current grant, owner and folder. Change orders and withdrawn offers require staff.',403)
 const facts = JSON.parse(raw)
 needKnown(facts.broken===null,'Ask the owner to repair the sending mailbox before delivery.',{code:'mailbox_broken',next:'Do not call again before the owner has reconnected their mailbox under Settings. The offer itself needs no change.'})
 needKnown(!facts.dismissed,'The owner dismissed review of this revision. Ask staff to resolve it.',{code:'review_dismissed',next:'Ask the owner what to change. '+again})
 needKnown(!await stopped(db,facts.recipient),'This person asked not to be emailed. Do not send by another route. The owner can lift it on Clients if the person asked for email again.',{code:'client_stopped_email',next:'Stop here and tell the person you work for.'})
 needKnown(!facts.suppressed,'Invitation suppressed: earlier mail to this person bounced, or they stopped reminders on this offer. Ask the owner to review delivery history and recipient consent.',{code:'recipient_suppressed',next:'Do not call again before a person has reviewed the address and the delivery history on the proposal.'})
 needKnown(email(facts.recipient)===facts.recipient && !/[,;<>\r\n]/.test(facts.recipient),'Ask staff to correct the client mailbox.',{code:'client_email_invalid',next:'A person corrects the address on Clients. Then inspect again.'})
 // The buyer already holds an offer. Only a person's approval replaces it, whatever the workspace policy.
 needKnown(plan.required || revised ? row.approved_by && row.approved_at!=null && (queued || row.status==='approved') : facts.policy,
  'This grant requires a current human approval. Ask the owner to review the offer and workspace rules.',{code:'approval_needed',next:approvalNext})
 const expiry = facts.date ? startOfDate(facts.date,facts.zone) : Number.MAX_SAFE_INTEGER
 const at = await currentTime(db)
 needKnown(at<expiry && at<=discountDeadline(snapshot(row).options),'The offer or discount expired. Ask staff to revise it.',{code:'offer_expired',next:'Ask the person you work for which new date holds. '+again})
 const [subject,body] = proposalMail(row.title,'',clientLocale(row))
 needKnown(!/[\r\n]/.test(subject),'Have staff correct the invitation title.',{code:'title_not_one_line',next:'The title must be one line. '+again})
 const preview = {
  id:row.id, revision:row.revision, version:row.version-(queued?1:0),
  sender:facts.fromAddress??env.MAIL_FROM, ownerId:facts.ownerId, folderId:facts.folderId, clientId:facts.clientId, recipient:facts.recipient,
  ...(revised?{replacesRevision:queued?row.previous_sent_revision:row.sentRevision}:{}),
  approval:plan.required||revised?'approved':'no_step_required', policyVersion:plan.policyVersion,
  expiry:{mode:facts.mode,date:facts.date,days:facts.days,timeZone:facts.zone},
  subject, message:body.trimEnd(), recipientCount:1,
 }
 // The policy version is in the preview. A revised offer's approval step is not derivable after it is sent.
 const digest = await hash(JSON.stringify([env.AUTH_ORIGIN,actor.keyId,raw,preview,snapshot(row),revised?null:plan.plan,row.approved_by,row.approved_at]))
 return { preview:{...preview,digest}, guard:{
  sql:`(${query.sql}) IS ? AND ${revised?`(SELECT COUNT(*)=1 AND SUM(s.slot_id='client' AND s.revision=p.revision AND COALESCE(s.recipient,c.email)=c.email)=1
     FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_clients c ON c.id=p.client_id WHERE p.id=?)`:'NOT EXISTS(SELECT 1 FROM p_shares WHERE proposal_id=?)'}
    AND ?>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))`,
  values:[...query.values,raw,row.id,expiry,at],
 }}
}

export function matchInspection(intent: Awaited<ReturnType<typeof deliveryIntent>>, delivery: {digest:string}) {
 need(intent.preview.digest===delivery.digest,'Delivery details changed. Inspect this offer and check the exact recipient, folder and approval again.',409)
}

/** Whether the client can pay the deposit where they sign. Off is easy to miss until a signed client asks how to pay. */
export const depositWords = (policy: CollectionPolicy) => policy.enabled ? `The client can pay the deposit on the page by ${policy.methods.join(', ')}. ${policy.completion === 'required' ? 'Acceptance completes when it is paid.' : 'They can sign first and pay after.'}`
 : 'The client cannot pay the deposit on the page. A person turns it on for this offer under Deposit collection before it is sent, or for every new offer under Settings, Workspace defaults.'

export async function inspectDelivery(env: Bindings, actor: Actor, input: Record<string,unknown>) {
 const offer = await permitted(env.DB,actor,input.id)
 const row = negotiatedView(offer,await pendingNegotiation(env.DB,offer.id))
 need(row.id===input.id && row.revision===input.revision && row.version===input.version,'Read the exact current revision and version first.',409)
 const {preview} = await deliveryIntent(env,actor,row,await approvalPlan(env.DB,row,actor))
 const {options} = snapshot(row)
 need(!hasTaxable(options) || optionTax(options) || row.currency==='USD','Lines are marked taxable but this offer carries no VAT or GST, so it cannot be sent. The owner sets it under Settings, VAT or GST, or saves a national rate for another country. Then revise the draft with the tax.',409)
 const client = await env.DB.prepare('SELECT name,email,variable_fields FROM p_clients WHERE id=?').bind(row.client_id).first<{name:string;email:string;variable_fields:string|null}>()
 // An offer the last product still has open with this buyer is a fact for whoever decides, not a refusal: it can be about other work.
 const elsewhere = await openElsewhere(env.DB,client!)
 // Beside the digest, never in it: whether later reminders go is not part of the offer.
 const reminders = await reminderOutlook(env,row.id,actor,row.revision)
 const paying = snapshot(row).deposit_bps>0 ? {depositOnThePage:depositWords(await collectionPolicy(env.DB,row.id))} : {}
 return elsewhere.length ? {...preview,...paying,reminders,openElsewhere:elsewhere,openElsewhereNote:'This buyer already has these offers from the product you moved from. If this one is for the same work, do not send it: finish the old one there, or have it voided there first.'} : {...preview,...paying,reminders}
}

// A pending native invitation can be picked up later by another native action.
// Its original authority must survive every check up to the transport boundary.
export async function verifyDelivery(env: Bindings, mail:any, row:any, plan:Plan) {
 const db = env.DB
 const saved = await db.prepare(`SELECT d.*,s.token,e.deadline_at,k.scopes,o.email
  FROM p_agent_deliveries d JOIN p_shares s ON s.proposal_id=d.proposal_id AND s.slot_id='client'
   AND s.revision=d.revision AND s.recipient=?
  JOIN p_expiry e ON e.proposal_id=d.proposal_id
  JOIN p_rest_keys k ON k.key_id=d.key_id JOIN oa_operators o ON o.id=d.owner_id
  WHERE d.mail_id=? AND d.proposal_id=? AND d.revision=? AND d.owner_id=? AND d.version+1=?`)
  .bind(mail.recipient,mail.id,row.id,row.revision,mail.sender_id,row.version).first<any>()
 need(saved && row.status==='sent' && (saved.deadline_at===null || saved.deadline_at>await currentTime(db)),
  'This delegated invitation is no longer current',403)
 const grant = grantDetails(saved.scopes)
 need(grant.agent,'Delivery requires an agent credential',403)
 const actor:Actor = {role:'agent',id:saved.owner_id,email:saved.email,keyId:saved.key_id,scopes:grant.scopes}
 const {preview} = await deliveryIntent(env,actor,row,plan,true)
 const [subject,body] = proposalMail(row.title,env.AUTH_ORIGIN+'/p/'+saved.token,clientLocale(row))
 need(preview.digest===saved.digest && mail.recipient===preview.recipient && mail.subject===subject &&
  mail.body===body && !mail.reply_consent && !mail.reply_to,'The delegated offer, recipient or invitation changed',403)
}
