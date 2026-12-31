import { failureDeliveryStatement, holdInterruptedFailureNotices } from './payment-failure-notices'
import { completionAttachments, queueReadyCompletionMail } from './completion-mail'
import { clientText, type ClientLocale } from './locales'
import { prepareClientReply } from './client-mail-replies'
import { cannotCarryFiles, notSupported, refusedForGood, relaySilent, resultReason } from './mail-outcome'
import { askRelay, recordRefusedStop } from './stop-round'
import { mailPurpose } from './mail-purpose'
import { reopeningAuthority } from './expiry'
import { graphFileBytes, signedCopyLinkBody } from './signed-copy'
import { sendingActor, memberMailbox, sendMailbox, recordSender } from './mailboxes'
import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { openReplyAddress, type SealedReplyAddress } from './mail-reply-address'
import { demoEffect } from '../modules/demo/index.mjs'
import branding from '#platter-branding'
// Local development captures mail for the outbox; a demo sends it through the demo guard instead.
export const capturesMail=(env:Bindings)=>env.AUTH_LOCAL==='true'&&env.RER_DEMO!=='1'
/** `firm` is the company's own name. It comes first, unless the application has an opening of its own. */
export const proposalMail=(title:string,shareUrl:string,locale:ClientLocale='en',firm=''):[string,string]=>[clientText('Your proposal: ',locale)+title,(branding.invitationIntro||firm ? (branding.invitationIntro||firm)+'\n\n' : '')+clientText('Review your proposal and verify your email before accepting:',locale)+'\n'+shareUrl]
export function queueMail(env:Bindings,proposalId:string,to:string,subject:string,body:string,senderId:string|null=null,replyTo:SealedReplyAddress|null=null,mailId=crypto.randomUUID(),requiresApproval=false,replyConsent=false){return env.DB.prepare('INSERT INTO p_mail(id,proposal_id,recipient,subject,body,status,created_at,sender_id,provider,reply_to,requires_approval,reply_consent,proposal_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,(SELECT revision FROM p_proposals WHERE id=?))').bind(mailId,proposalId,to,subject,body,capturesMail(env)?'local':'pending',Date.now(),senderId,env.MAIL_PROVIDER??null,replyTo,requiresApproval?1:0,replyConsent?1:0,proposalId)}
/** Mail `m` about a payment that failed or is asked for again. */
const moneySql='(EXISTS(SELECT 1 FROM p_payment_failure_deliveries d WHERE d.mail_id=m.id) OR EXISTS(SELECT 1 FROM p_deposit_recovery r WHERE r.mail_id=m.id))'
/** Queued mail `m` that the schedule sends later by itself: signed copies and the mail above. */
const resumedSql='('+moneySql+' OR EXISTS(SELECT 1 FROM p_completion_mail c JOIN p_completion_authority g ON g.proposal_id=c.proposal_id WHERE c.mail_id=m.id))'
// Claim before contacting the provider; an uncertain attempt is never resent blindly.
export async function dispatchMail(env:Bindings,proposalId:string,mailId?:string){if(capturesMail(env)){
 // Captured messages retain the same artifact references without external provider contact.
 if(env.ASSETS){const rows=(await env.DB.prepare("SELECT m.* FROM p_mail m JOIN p_completion_mail c ON c.mail_id=m.id WHERE m.proposal_id=? AND m.status='local'").bind(proposalId).all<any>()).results;for(const row of rows)await completionAttachments(env,row)}
 return
 }
 const sender=operatorMail(env)
 const rows=(await env.DB.prepare("SELECT m.*,EXISTS(SELECT 1 FROM p_agent_deliveries d WHERE d.mail_id=m.id) AS delegated FROM p_mail m WHERE proposal_id=? AND status='pending' AND (? IS NULL OR id=?) AND COALESCE(retry_at,0)<=?").bind(proposalId,mailId??null,mailId??null,Date.now()).all<any>()).results
 for(const row of rows){
  if(!sender&&(!row.sender_id||!await env.DB.prepare("SELECT id FROM p_connections WHERE operator_id=? AND provider IN ('gmail','microsoft') AND status='connected' AND broken_at IS NULL").bind(row.sender_id).first()))continue
  const [claimed]=await env.DB.batch([
   env.DB.prepare("UPDATE p_mail SET status='sending' WHERE id=? AND status='pending'").bind(row.id),
   failureDeliveryStatement(env,row.id,'sending'),
   env.DB.prepare("UPDATE p_deposit_recovery SET claimed_at=? WHERE mail_id=? AND claimed_at IS NULL AND EXISTS(SELECT 1 FROM p_mail WHERE id=? AND status='sending')").bind(Date.now(),row.id,row.id),
  ]);if(!claimed.meta.changes)continue
  let route='installation',address=env.MAIL_FROM??'',fallback=false
  try{
   await reopeningAuthority(env,row)
   const asked=await askRelay(env,row)
   let actor=await sendingActor(env,row)
   let attachments=await completionAttachments(env,row)
   const useLink=async()=>{row.body=await signedCopyLinkBody(env,row);attachments=undefined}
   let mailbox:Awaited<ReturnType<typeof memberMailbox>>=null
   try{mailbox=actor?await memberMailbox(env,actor):null}
   catch(error){await sendingActor(env,row);throw error}
   actor=await sendingActor(env,row)
   const sealedReply=actor?await prepareClientReply(env,actor,row):row.reply_to
   const replyTo=sealedReply?await openReplyAddress(env,sealedReply):undefined
   let result:{status:string;providerMessageId:string|null;code?:string;retryAfter?:number;refusal?:{code:string;reason:string|null}}|undefined
   if(mailbox&&!mailbox.broken&&actor){
    // The relay refuses a stopped person itself, but this message does not pass it.
    if(!asked)throw Object.assign(new Error('The mail relay gave no answer'),{status:403,held:relaySilent})
    route=mailbox.connection.provider;address=mailbox.connection.mailbox_email
    if(route==='microsoft'&&attachments&&attachments.reduce((n,a)=>n+a.content.length,0)>graphFileBytes)await useLink()
    const outcome=await demoEffect(()=>sendMailbox(env,actor,row,mailbox,replyTo,attachments),()=>({fallback:false as const,status:'accepted' as const,providerMessageId:null}))
    if(!outcome.fallback)result=outcome
    else fallback=true
   }else fallback=Boolean(mailbox)
   if(row.delegated && fallback)throw Object.assign(new Error('Delegated invitation requires the inspected sender'),{status:403})
   if(!result){
    route='installation';address=env.MAIL_FROM??''
    await sendingActor(env,row,true)
    if(!sender){await env.DB.batch([env.DB.prepare("UPDATE p_mail SET status='pending' WHERE id=?").bind(row.id),failureDeliveryStatement(env,row.id,'pending'),env.DB.prepare('UPDATE p_deposit_recovery SET claimed_at=NULL WHERE mail_id=?').bind(row.id)]);continue}
    const purpose=await mailPurpose(env.DB,row)
    await reopeningAuthority(env,row)
    const submit=()=>demoEffect(()=>sender.send({...purpose,from:env.MAIL_FROM!,to:[row.recipient],deliveryId:row.id,subject:row.subject,text:row.body,html:row.body.replace(/[&<>]/g,(c:string)=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!)),headers:{},...(attachments?{attachments}:{}),...(replyTo?{replyTo}:{})}),()=>({provider:'demo',status:'accepted' as const,providerMessageId:null}))
    try{result=await submit()}
    catch(error){
     // The mail module refuses files a service cannot carry before any contact, so this is still the first send.
     if(!attachments||!cannotCarryFiles(error))throw error
     await useLink();await sendingActor(env,row,true)
     result=await submit()
    }
   }
   // At its limit the service took nothing. Mail about money owed stays queued until the time it named.
   if(result?.status==='rate_limited'&&await env.DB.prepare(`SELECT 1 FROM p_mail m WHERE m.id=? AND ${moneySql}`).bind(row.id).first()){
    const wait=Math.min(Math.max(result.retryAfter??3600,60),86400)
    await env.DB.batch([env.DB.prepare("UPDATE p_mail SET status='pending',retry_at=? WHERE id=?").bind(Date.now()+wait*1000,row.id),failureDeliveryStatement(env,row.id,'pending'),env.DB.prepare('UPDATE p_deposit_recovery SET claimed_at=NULL WHERE mail_id=?').bind(row.id)]);continue
   }
   const status=result?.status==='accepted'?'accepted':'uncertain',held=resultReason(result),shown=held?'rejected':status
   await env.DB.batch([env.DB.prepare("UPDATE p_mail SET status=?,provider=?,provider_message_id=?,held_reason=COALESCE(?,held_reason) WHERE id=?").bind(status,route==='installation'?env.MAIL_PROVIDER??null:route,result?.providerMessageId??null,held,row.id),env.DB.prepare("UPDATE p_bounce_notices SET closed_at=? WHERE closed_at IS NULL AND id IN (SELECT notice_id FROM p_bounce_notice_transport WHERE correction_mail_id=?) AND ?='accepted'").bind(Date.now(),row.id,status),failureDeliveryStatement(env,row.id,shown)])
   await recordSender(env,row,route,address,shown,fallback)
   if(refusedForGood(held))await recordRefusedStop(env,row.recipient,held!)
  }catch(error){
   const stop=(error as any)?.held as string|undefined,outcome=stop?'rejected':(error as any)?.status===403?'withheld':notSupported(error)?'rejected':'uncertain'
   await env.DB.batch([env.DB.prepare('UPDATE p_mail SET status=?,provider=?,held_reason=? WHERE id=?').bind('uncertain',route==='installation'?env.MAIL_PROVIDER??null:route,stop??(outcome==='withheld'?'sender_not_authorized':outcome==='rejected'?'mail_not_supported':null),row.id),failureDeliveryStatement(env,row.id,outcome)])
   await recordSender(env,row,route,address,outcome,fallback)
   if(outcome==='withheld'&&!row.delegated&&!await env.DB.prepare('SELECT 1 FROM p_completion_mail WHERE mail_id=? UNION ALL SELECT 1 FROM p_payment_failure_deliveries WHERE mail_id=? UNION ALL SELECT 1 FROM p_deposit_recovery WHERE mail_id=? UNION ALL SELECT 1 FROM p_audit WHERE id=? AND actor_role=\'agent\' AND action IN (\'question.answer\',\'client.message\')').bind(row.id,row.id,row.id,row.id).first())throw error
  }
 }
}

/** Resume only untouched local outbox work; restored history has no outbox or grant. */
export async function runCompletionMail(env:Bindings){
 await holdInterruptedFailureNotices(env)
 // A worker may have stopped after contacting the provider. Leave the receipt held.
 await env.DB.prepare(`UPDATE p_mail SET status='uncertain',held_reason='delivery_interrupted'
  WHERE status='sending' AND id IN (SELECT mail_id FROM p_deposit_recovery WHERE claimed_at<?)`).bind(Date.now()-20*60*1000).run()
 const waiting=(await env.DB.prepare('SELECT g.proposal_id FROM p_completion_authority g WHERE NOT EXISTS(SELECT 1 FROM p_completion_mail m WHERE m.proposal_id=g.proposal_id) LIMIT 10').all<{proposal_id:string}>()).results
 for(const row of waiting)await queueReadyCompletionMail(env,row.proposal_id)
 const rows=(await env.DB.prepare("SELECT DISTINCT m.proposal_id FROM p_mail m WHERE m.status='pending' AND COALESCE(m.retry_at,0)<=? AND "+resumedSql+' LIMIT 10').bind(Date.now()).all<{proposal_id:string}>()).results
 for(const row of rows)try{await dispatchMail(env,row.proposal_id)}catch{ /* Revoked authority remains held, without provider contact. */ }
}
