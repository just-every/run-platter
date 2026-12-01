import { clientLocale, clientLocales, clientText, retireInvitations } from './locales'
import { recipientPlan } from './recipients'
import type { Bindings } from '../auth.server'
import { commit, email, exact, need, secret, text, type Actor } from './model'
import { permitted, scope, senders } from './permissions'
import { currentTime } from './expiry-time'
import { invitationMail } from './invitation-mail'
import { dispatchMail, proposalMail, queueMail } from './mail'
import { signerMethod } from './signer-methods'
import { expiryOpenSql } from './expiry'
import { actorById } from './credentials'
import type { clientContext } from './signing'
import { phoneNumber, smsCodeContext, smsGuard } from './sms'

type Handoff = {kind:'replacement'|'delegation'|'delegation_undo'; id:string; email:string; role:string; name?:string; undoId?:string; phone?:string; previousPhone?:string; identityGuard?:{sql:string;values:any[]}}

export async function setSignerDelegation(env:Bindings,a:Actor,input:Record<string,unknown>){
 const db=env.DB,row=await permitted(db,a,input.id,'send')
 exact(row,input)
 need(!recipientPlan(row).length||a.role==='owner','Only the current owner manages configured recipients',403)
 need(['draft','approved','sent'].includes(row.status),'Only open proposals can allow delegation',409)
 need([true,false,'yes','no'].includes(input.enabled as any),'Choose whether to allow signer delegation')
 const enabled=input.enabled===true||input.enabled==='yes'
 await commit(db,a,[db.prepare('UPDATE p_proposals SET signer_delegation=?,version=version+1 WHERE id=?').bind(Number(enabled),row.id)],false,{
  sql:"EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=? AND p.version=? AND p.status IN ('draft','approved','sent') AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision))",
  values:[row.id,row.version],
 })
 return {id:row.id,enabled}
}

export async function canDelegateSigner(db:D1Database,c:Awaited<ReturnType<typeof clientContext>>){
 return Boolean(c.verified&&c.row.signer_delegation&&c.row.status==='sent'&&!c.expiry.expired&&
  (!c.progress||c.progress.recipient.role==='signer'&&!c.progress.signed)&&
  !await db.prepare('SELECT 1 FROM p_negotiations WHERE proposal_id=?').bind(c.row.id).first())
}

export async function delegateSigner(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>,input:Record<string,unknown>){
 const {row,share,progress}=c,db=env.DB
 need(c.verified,'Verify your email before delegating',401)
 need(!progress||progress.recipient.role==='signer','Only a client signer can delegate',403)
 need(row.status==='sent'&&!progress?.signed,'A signed recipient cannot delegate',409)
 need(row.signer_delegation,'Signer delegation is turned off',409)
 need(!c.expiry.expired,'This proposal has expired',409)
 const name=text(input.name,'the delegate’s full name')
 const recipient=email(input.recipient)
 const sms=share.session_method==='SMS code'?await smsCodeContext(env,row.id,false):null
 const phone=sms?phoneNumber(input.phone):undefined
 if(sms){
  need(sms.share.token===share.token,'The signing invitation changed',409)
  need(phone!==sms.c.phone,'Enter a different mobile number for the new signer')
  need(!await db.prepare('SELECT 1 FROM p_sms_optouts WHERE phone=?').bind(phone).first(),'This mobile number is unavailable for verification',409)
 }
 const original=(await db.prepare('SELECT actor_id FROM p_invitation_messages WHERE proposal_id=? AND revision=? AND recipient=? ORDER BY queued_at DESC,rowid DESC LIMIT 1').bind(row.id,row.revision,row.clientEmail).first<{actor_id:string}>())?.actor_id
 let sender=original?await actorById(db,original):undefined
 if(sender){
  const access=scope(sender,'send')
  if(!await db.prepare('SELECT 1 FROM p_proposals p WHERE p.id=? AND ('+access.sql+')').bind(row.id,...access.values).first())sender=undefined
 }
 if(!sender)sender=(await db.prepare("SELECT id,email,role FROM oa_operators WHERE role='owner' AND status='active' ORDER BY id LIMIT 1").first<Actor>())??undefined
 need(sender,'Contact the firm to change the signer',409)
 const saved=await permitted(db,sender,row.id,'send')
 const notice=queueMail(env,row.id,sender.email,'Proposal signature delegated',
  row.clientEmail+' delegated their signing position to '+name+' ('+recipient+'). '+(phone?'Record fresh SMS assent from this signer at '+phone+' before they can verify. ':'')+'To review or undo the handoff, open '+env.AUTH_ORIGIN+'/app/proposal?id='+encodeURIComponent(row.id)+'.',sender.id)
 await rotateSigner(env,sender,{...row,client_locale:saved.client_locale},{...share,email:row.clientEmail},recipient,'Requested by the verified signer',{},
  {kind:'delegation',id:row.client_id,email:row.clientEmail,role:'client',name,phone,previousPhone:sms?.c.phone,identityGuard:sms?smsGuard(sms):undefined},[notice])
 return {delegated:true}
}

export async function undoSignerDelegation(env:Bindings,a:Actor,input:Record<string,unknown>){
 const db=env.DB,row=await permitted(db,a,input.id,'send')
 exact(row,input)
 need(row.status==='sent','Only an unsigned sent delegation can be undone',409)
 need(!recipientPlan(row).length||a.role==='owner','Only the current owner manages configured recipients',403)
 const eventId=text(input.delegationId,'a signer delegation')
 const event=await db.prepare("SELECT h.old_recipient,h.new_recipient,s.* FROM p_signer_replacements h JOIN p_shares s ON s.delegation_event_id=h.id AND s.proposal_id=h.proposal_id AND s.revision=h.revision AND s.slot_id=h.slot_id WHERE h.id=? AND h.proposal_id=? AND h.revision=? AND h.kind='delegation'").bind(eventId,row.id,row.revision).first<any>()
 need(event,'This signer delegation is no longer current',409)
 return rotateSigner(env,a,row,{...event,email:event.new_recipient},event.old_recipient,'Undone by the proposal sender',{},
  {kind:'delegation_undo',id:a.id,email:a.email,role:a.role,undoId:eventId,phone:event.delegation_previous_phone??undefined})
}

/** Replace the current unsigned signing position without changing the frozen offer. */
export async function replaceSigner(env:Bindings,a:Actor,input:Record<string,unknown>){
 need(senders.includes(a.role),'Only proposal senders replace a signer',403)
 const db=env.DB,row=await permitted(db,a,input.id,'send');exact(row,input)
 need(row.status==='sent','Only an unsigned sent signer can be replaced',409)
 const plan=recipientPlan(row),slotId=plan.length?text(input.recipientId,'a signer slot'):'client'
 const slot=plan.find(r=>r.id===slotId)
 if(plan.length){need(a.role==='owner','Only the current owner replaces a configured recipient',403);need(slot&&['signer','countersigner'].includes(slot.role),'Choose a signer slot');need(!await db.prepare('SELECT 1 FROM p_recipient_signatures WHERE proposal_id=? AND revision=? AND slot_id=?').bind(row.id,row.revision,slotId).first(),'A signed recipient cannot be replaced',409)}
 const share=await db.prepare('SELECT s.*,COALESCE(s.recipient,c.email) AS email FROM p_shares s JOIN p_clients c ON c.id=? WHERE s.proposal_id=? AND s.revision=? AND s.slot_id=?').bind(row.client_id,row.id,row.revision,slotId).first<any>()
 need(share,'Send a current invitation before replacing a signer',409)
 const recipient=email(input.recipient),reason=text(input.reason,'the replacement reason',1000)
 return rotateSigner(env,a,row,share,recipient,reason,input,{kind:'replacement',id:a.id,email:a.email,role:a.role})
}

async function rotateSigner(env:Bindings,sender:Actor,row:any,share:any,recipient:string,reason:string,input:Record<string,unknown>,event:Handoff,extra:D1PreparedStatement[]=[]){
 const db=env.DB,plan=recipientPlan(row),slotId=share.slot_id,slot=plan.find(r=>r.id===slotId)
 const method=plan.length?'mailbox code':await signerMethod(db,row.id,row.revision)
 if(event.kind==='delegation')need(method===share.session_method,'Verify again using the required signing method',409)
 need(recipient!==share.email.toLowerCase(),'Choose a different signer')
 need(!plan.some(r=>r.id!==slotId&&r.email===recipient),'Each recipient needs their own mailbox')
 if(slot?.role==='countersigner')need(recipient===sender.email.toLowerCase()&&sender.role==='owner','Only the owner countersigns',403)
 const override=plan.length?await db.prepare('SELECT locale FROM p_recipient_locales WHERE proposal_id=? AND slot_id=?').bind(row.id,slotId).first<{locale:string}>():null
 const chosen=input.locale===undefined||input.locale==='inherit'?override?.locale??row.client_locale??'en':String(input.locale)
 if(input.locale!==undefined&&input.locale!=='inherit'){need(sender.role==='owner','Only the owner chooses the client language',403);need(clientLocales.includes(chosen as any)||chosen==='auto','Choose a supported client language')}
 const localeWrite=plan.length?db.prepare('INSERT INTO p_recipient_locales(proposal_id,slot_id,locale) VALUES(?,?,?) ON CONFLICT(proposal_id,slot_id) DO UPDATE SET locale=excluded.locale').bind(row.id,slotId,chosen):db.prepare('INSERT INTO p_client_locales(proposal_id,locale) VALUES(?,?) ON CONFLICT(proposal_id) DO UPDATE SET locale=excluded.locale').bind(row.id,chosen)
 const at=await currentTime(db),token=secret(),shareUrl=env.AUTH_ORIGIN+'/p/'+token,id=crypto.randomUUID()
 const delegationId=event.kind!=='replacement'||share.delegation_event_id?id:null
 const action=event.kind==='delegation'?'signer.delegate':event.kind==='delegation_undo'?'signer.delegation.undo':'signer.replace'
 const offer={...row,client_locale:chosen}
 const invitation=event.kind!=='replacement'&&method==='SMS code'
  ?{mailSubject:proposalMail(row.title,'',clientLocale(offer))[0].slice(0,200),mailMessage:clientText('Verify by text to open the proposal. The firm must record your consent before you can request an identity code.',clientLocale(offer))}
  :input
 const writes=[
  db.prepare('INSERT INTO p_signer_replacements(id,proposal_id,revision,old_recipient,new_recipient,actor_id,actor_email,replaced_at,reason,signing_position,required_method,kind,slot_id,delegate_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,row.id,row.revision,share.email,recipient,event.id,event.email,at,reason,share.signing_position,method,event.kind,slotId,event.name??null),
  retireInvitations(db,row.id,slotId),localeWrite,
  db.prepare('DELETE FROM p_invitation_languages WHERE token=?').bind(share.token),
  db.prepare("UPDATE p_shares SET token=?,recipient=?,delegation_event_id=?,delegation_phone=?,delegation_previous_phone=?,code_hash=NULL,code_expires=NULL,code_attempts=0,code_generation=0,code_sent_at=NULL,session_hash=NULL,session_expires=NULL,code_method=?,session_method=?,session_verified_at=NULL WHERE token=?").bind(token,recipient,delegationId,event.phone??null,event.previousPhone??null,method,method,share.token),
  db.prepare('UPDATE p_proposals SET version=version+1,recipient_plan=? WHERE id=?').bind(JSON.stringify(plan.map(r=>r.id===slotId?{...r,email:recipient}:r)),row.id),
  db.prepare('DELETE FROM p_sms_authority WHERE proposal_id=?').bind(row.id),
  db.prepare("UPDATE p_sms_runs SET status='cancelled' WHERE proposal_id=? AND status='queued'").bind(row.id),
  db.prepare("UPDATE p_sms_code_runs SET status='cancelled' WHERE proposal_id=? AND status='queued'").bind(row.id),
  db.prepare('DELETE FROM p_reminder_authority WHERE proposal_id=?').bind(row.id),
  db.prepare("UPDATE p_mail SET status='uncertain',held_reason='recipient_replaced' WHERE proposal_id=? AND recipient=? AND status='pending'").bind(row.id,share.email),
  db.prepare('DELETE FROM p_mail_reply_keys WHERE mail_id IN (SELECT id FROM p_mail WHERE proposal_id=?)').bind(row.id),
  db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(id,event.id,event.role,action,row.id,at),
  ...invitationMail(env,sender,invitation,offer,recipient,shareUrl,at),...extra,
 ]
 const session=event.kind==='delegation'
  ?{sql:" AND p.signer_delegation=1 AND s.session_hash=? AND s.session_method=? AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))",values:[share.session_hash,method,at]}
  :event.kind==='delegation_undo'?{sql:' AND s.delegation_event_id=?',values:[event.undoId]}:{sql:'',values:[]}
 const identity=event.identityGuard
 const optedOut=event.kind==='delegation'&&event.phone
  ?{sql:' AND NOT EXISTS(SELECT 1 FROM p_sms_optouts WHERE phone=?)',values:[event.phone]}:{sql:'',values:[]}
 const expiryGuard=event.kind==='delegation'?{sql:' AND '+expiryOpenSql('p'),values:[at]}:{sql:'',values:[]}
 await commit(db,sender,writes,false,{
  sql:`EXISTS(SELECT 1 FROM p_proposals p JOIN p_shares s ON s.proposal_id=p.id WHERE p.id=? AND p.version=? AND p.revision=? AND p.status='sent' AND s.token=? AND s.revision=p.revision AND s.slot_id=? AND s.signing_position=?${session.sql}${expiryGuard.sql}
   AND NOT EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=p.id)
   AND NOT EXISTS(SELECT 1 FROM p_recipient_signatures WHERE proposal_id=p.id AND revision=p.revision AND slot_id=s.slot_id)
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=p.id AND revision=p.revision)
   AND NOT EXISTS(SELECT 1 FROM p_negotiations WHERE proposal_id=p.id))
   AND (?=1 OR COALESCE((SELECT method FROM p_signer_methods WHERE proposal_id=? AND (revision=? OR method='SMS code')),'mailbox code')=?)${identity?' AND '+identity.sql:''}${optedOut.sql}`,
  values:[row.id,row.version,row.revision,share.token,slotId,share.signing_position,...session.values,...expiryGuard.values,plan.length?1:0,row.id,row.revision,method,...(identity?.values??[]),...optedOut.values],
 })
 await dispatchMail(env,row.id)
 return {id:row.id,shareUrl}
}
