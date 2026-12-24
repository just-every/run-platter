import { codeText } from './code-mail'
import type { ClientLocale } from './locales'
import { recipientPlan, requiredRecipient } from './recipients'
import { demoEffect } from '../modules/demo/index.mjs'
import type { Bindings } from '../auth.server'
import { actorById } from './credentials'
import { currentTime, localDate } from './expiry-time'
import { expiryFor, expiryOpenSql, openedAgainOn } from './expiry'
import { authority, commit, exact, hash, need, text, type Actor } from './model'
import { hostedStepGuard, type HostedSigning } from './hosted-session'
import { groupRows } from './proposal-rows'
import { permitted, senders } from './permissions'
import { reminderPolicy } from './reminders'
import { afterQuietHours, reminderSlots } from './reminder-schedule'
import { validZone } from './reports/zone'
import { completionSmsReadySql, queueCompletionSms } from './sms-completion'
import { recordProviderOptIn, reenableEligibility, reenableStatements } from './sms-reenable'
import { saysStop } from './stop-words'
import { saidStop, stopped } from './stops'

const audit=(db:D1Database,a:Actor,action:string,id:string,at:number)=>db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),a.id,a.role,action,id,at)

type Purpose = 'invitation'|'reminder'|'identity'|'completion'
const purposes:Purpose[]=['invitation','reminder','identity','completion']
export const smsDisclosure='I agree to receive the selected proposal texts from the named firm at my US mobile number. Message and data rates may apply. Reply STOP to stop all texts or HELP for help. SMS assent does not consent to electronic signatures.'
const purposeFor=(kind:string):Purpose=>kind==='completion'?'completion':kind==='invitation'?'invitation':'reminder'
const isReminder=(kind:string)=>kind==='manual'||kind==='scheduled'
export const smsTransportConfigured=(env:Bindings)=>Boolean((env.SMS_PROVIDER===undefined||env.SMS_PROVIDER==='twilio')&&env.TWILIO_ACCOUNT_SID&&env.TWILIO_AUTH_TOKEN&&env.TWILIO_FROM&&env.AUTH_LOCAL!=='true')
function withoutInvitation(value:string,token:string){need(!value.toLowerCase().includes(token.toLowerCase())&&!/\/p\/[a-f0-9]{64}\b/i.test(value),'Keep invitation credentials out of SMS business history')}
function phoneNumber(value:unknown){
 const input=text(value,'a US mobile number',40)
 need(/^[+\d(). -]+$/.test(input),'Use a US mobile number')
 const digits=input.replace(/\D/g,''),phone='+'+(digits.length===10?'1'+digits:digits)
 need(/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(phone),'Use a US mobile number in international format')
 return phone
}
export async function smsContext(env:Bindings,id:string,purpose:Purpose,completed=false){
 const db=env.DB,c=await db.prepare("SELECT c.*,a.share_hash,a.member_version,a.operator_version,a.assent_id,f.recipient,f.purposes,f.assented_at FROM p_sms_consent c JOIN p_sms_authority a ON a.proposal_id=c.proposal_id AND a.revision=c.revision AND a.consented_at=c.consented_at JOIN p_sms_assents f ON f.id=a.assent_id AND f.proposal_id=c.proposal_id AND f.revision=c.revision AND f.phone=c.phone AND f.invitation_hash=a.share_hash AND f.recorded_by=a.actor_id JOIN oa_operators o ON o.id=a.actor_id AND o.status='active' AND o.version=a.operator_version WHERE c.proposal_id=?").bind(id).first<any>()
 need(c&&validZone(c.time_zone)&&JSON.parse(c.purposes).includes(purpose),'Record fresh SMS assent for this purpose before sending',409)
 const a=await actorById(db,c.actor_id);need(a&&senders.includes(a.role)&&(a.memberVersion??0)===c.member_version,'SMS sender authority changed',409)
 const row=await permitted(db,a,id,'send');need(!recipientPlan(row).length,'Configure mailbox verification for multiple recipients',409)
 const share=await db.prepare('SELECT * FROM p_shares WHERE proposal_id=?').bind(id).first<any>(),at=await currentTime(db)
 const recipient=await db.prepare('SELECT email FROM p_clients WHERE id=?').bind(row.client_id).first<any>()
 need((row.status==='sent'||completed&&row.status==='accepted')&&row.revision===c.revision&&!(await expiryFor(db,row,at)).expired&&share&&share.revision===row.revision&&await hash(share.token)===c.share_hash&&c.recipient===(share.recipient||recipient?.email),'SMS invitation is no longer current',409)
 need(!await db.prepare('SELECT 1 FROM p_sms_optouts WHERE phone=?').bind(c.phone).first(),'This number is suppressed for all SMS',409)
 // Whoever asked the company to stop gets no letter by text either, unless they agreed to texts after that.
 if(purpose==='invitation'||purpose==='reminder'){const stop=await stopped(db,c.recipient);need(!stop||c.assented_at>Date.parse(stop.at),saidStop(stop)+' No text was sent. Record their new assent to texts, or the owner can lift that on Clients.',409)}
 if(purpose==='completion')need(await db.prepare(`SELECT 1 FROM p_proposals p JOIN p_sms_authority a ON a.proposal_id=p.id WHERE p.id=? AND ${completionSmsReadySql()}`).bind(id).first(),'The agreement is not ready for its authorized completion text',409)
 return {a,c,row,share,at,purpose,completed}
}
export function smsGuard(ctx:Awaited<ReturnType<typeof smsContext>>){
 const {c,a,row,share,at,purpose,completed}=ctx
 return {sql:`EXISTS(SELECT 1 FROM p_proposals p
  JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision
  JOIN p_clients client ON client.id=p.client_id
  JOIN p_sms_consent c ON c.proposal_id=p.id AND c.revision=p.revision
  JOIN p_sms_authority a ON a.proposal_id=p.id AND a.revision=p.revision AND a.consented_at=c.consented_at AND a.actor_id=c.actor_id
  JOIN oa_operators o ON o.id=a.actor_id AND o.status='active' AND o.version=a.operator_version
  JOIN p_sms_assents f ON f.id=a.assent_id AND f.proposal_id=p.id AND f.revision=p.revision
   AND f.phone=c.phone AND f.time_zone=c.time_zone AND f.invitation_hash=a.share_hash AND f.recorded_by=a.actor_id
  WHERE p.id=? AND p.revision=? AND p.status ${completed?"IN ('sent','accepted')":"='sent'"}
   AND s.token=? AND c.phone=? AND c.time_zone=? AND c.consented_at=?
   AND a.actor_id=? AND a.share_hash=? AND a.member_version=? AND a.assent_id=? AND a.operator_version=?
   AND f.recipient=COALESCE(s.recipient,client.email) AND EXISTS(SELECT 1 FROM json_each(f.purposes) WHERE value=?)
   AND NOT EXISTS(SELECT 1 FROM p_sms_optouts o WHERE o.phone=c.phone)
   ${completed?'':'AND NOT EXISTS(SELECT 1 FROM p_acceptances x WHERE x.proposal_id=p.id)'}
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)
   ${purpose==='completion'?'AND '+completionSmsReadySql():''}
   AND (${completed?"p.status='accepted' OR ":''}${expiryOpenSql('p')}))`,values:[row.id,row.revision,share.token,c.phone,c.time_zone,c.consented_at,a.id,c.share_hash,c.member_version,c.assent_id,c.operator_version,purpose,at]}
}

const live=(env:Bindings,id:string,kind='invitation')=>smsContext(env,id,purposeFor(kind),kind==='completion')
function clearVerification(db:D1Database,id:string){return db.prepare("UPDATE p_shares SET code_hash=NULL,session_hash=NULL,session_expires=NULL WHERE proposal_id=? AND (code_method='SMS code' OR session_method='SMS code')").bind(id)}
function clearHostedSmsProof(db:D1Database,id:string,slotId:string){
 return [
  db.prepare("UPDATE p_shares SET code_hash=NULL WHERE proposal_id=? AND slot_id=? AND code_method='SMS code' AND code_scope IS NOT NULL").bind(id,slotId),
  db.prepare("UPDATE p_hosted_signing SET verification_method=NULL,verified_at=NULL,code_generation=NULL WHERE proposal_id=? AND slot_id=? AND verification_method='SMS code'").bind(id,slotId),
  db.prepare(`UPDATE p_sms_code_runs SET status='cancelled' WHERE status='queued' AND assent_id=(
   SELECT assent_id FROM p_hosted_sms_authority WHERE proposal_id=? AND slot_id=?)`).bind(id,slotId),
 ]
}
async function suppress(env:Bindings,phone:string,source:string){
 const db=env.DB,at=await currentTime(db)
 await db.batch([
  db.prepare('DELETE FROM p_sms_reenable_eligibility WHERE phone=?').bind(phone),
  db.prepare('INSERT INTO p_sms_optouts(phone,stopped_at,source) VALUES(?,?,?) ON CONFLICT DO NOTHING').bind(phone,at,source),
  db.prepare("UPDATE p_sms_runs SET status='cancelled' WHERE phone=? AND status='queued'").bind(phone),
  db.prepare("UPDATE p_sms_code_runs SET status='cancelled' WHERE assent_id IN (SELECT id FROM p_sms_assents WHERE phone=?) AND status='queued'").bind(phone),
  db.prepare("UPDATE p_shares SET code_hash=NULL,session_hash=NULL,session_expires=NULL WHERE proposal_id IN (SELECT proposal_id FROM p_sms_consent WHERE phone=?) AND (code_method='SMS code' OR session_method='SMS code')").bind(phone),
  db.prepare('DELETE FROM p_sms_authority WHERE proposal_id IN (SELECT proposal_id FROM p_sms_consent WHERE phone=?)').bind(phone),
  db.prepare(`UPDATE p_shares AS s SET code_hash=NULL WHERE s.code_method='SMS code' AND s.code_scope IS NOT NULL
   AND EXISTS(SELECT 1 FROM p_hosted_sms_authority a JOIN p_sms_assents f ON f.id=a.assent_id WHERE a.proposal_id=s.proposal_id AND a.slot_id=s.slot_id AND f.phone=?)`).bind(phone),
  db.prepare(`UPDATE p_hosted_signing AS h SET verification_method=NULL,verified_at=NULL,code_generation=NULL
   WHERE h.verification_method='SMS code' AND EXISTS(SELECT 1 FROM p_hosted_sms_authority a JOIN p_sms_assents f ON f.id=a.assent_id
   WHERE a.proposal_id=h.proposal_id AND a.slot_id=h.slot_id AND f.phone=?)`).bind(phone),
  db.prepare('UPDATE p_hosted_sms_authority SET revoked_at=? WHERE revoked_at IS NULL AND assent_id IN (SELECT id FROM p_sms_assents WHERE phone=?)').bind(at,phone),
 ])
}
export async function smsCommand(env:Bindings,a:Actor,name:string,p:Record<string,unknown>){
 need(senders.includes(a.role),'Your role cannot send SMS',403)
 const db=env.DB,row=await permitted(db,a,p.id,'send'),at=await currentTime(db)
 const plan=recipientPlan(row),slot=p.slotId===undefined?null:plan.find(r=>r.id===p.slotId&&requiredRecipient(r))
 if(p.slotId!==undefined)need(slot,'Choose a required recipient for in-person text verification',409)
 if(name==='sms.revoke'){
  need(!plan.length||slot,'Choose a required recipient for in-person text verification',409)
  exact(row,p)
  if(slot){
   const active=await db.prepare('SELECT assent_id FROM p_hosted_sms_authority WHERE proposal_id=? AND slot_id=? AND revoked_at IS NULL').bind(row.id,slot.id).first<{assent_id:string|null}>()
   need(active?.assent_id,'This signer has no active text authorization',409)
   await commit(db,a,[
    db.prepare('INSERT INTO p_sms_revocations VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),row.id,active.assent_id,a.id,at),
    ...clearHostedSmsProof(db,row.id,slot.id),
    db.prepare('UPDATE p_hosted_sms_authority SET revoked_at=? WHERE proposal_id=? AND slot_id=?').bind(at,row.id,slot.id),
    audit(db,a,'sms.revoke',row.id,at),
   ],false,{sql:`EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=?)
    AND EXISTS(SELECT 1 FROM p_hosted_sms_authority WHERE proposal_id=? AND slot_id=? AND assent_id=? AND revoked_at IS NULL)`,values:[row.id,row.version,row.id,slot.id,active.assent_id]})
   return {id:row.id}
  }
  const active=await db.prepare('SELECT assent_id FROM p_sms_authority WHERE proposal_id=?').bind(row.id).first<any>()
  await commit(db,a,[db.prepare('INSERT INTO p_sms_revocations VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),row.id,active?.assent_id??null,a.id,at),db.prepare('DELETE FROM p_sms_authority WHERE proposal_id=?').bind(row.id),db.prepare("UPDATE p_sms_runs SET status='cancelled' WHERE proposal_id=? AND status='queued'").bind(row.id),db.prepare("UPDATE p_sms_code_runs SET status='cancelled' WHERE proposal_id=? AND status='queued'").bind(row.id),clearVerification(db,row.id),audit(db,a,'sms.revoke',row.id,at)],false,{sql:'EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=?)',values:[row.id,row.version]})
  return {id:row.id}
 }
 if(name==='sms.configure'||name==='sms.reenable'){
  const reenabling=name==='sms.reenable'
  if(reenabling)need(a.role==='owner'&&(p.reenableConsent===true||p.reenableConsent==='yes'),'Only the owner explicitly re-enables a number with new recipient assent',403)
  exact(row,p);need(row.status==='sent'&&!(await expiryFor(db,row,at)).expired,'Send an approved invitation before configuring SMS',409)
  need(!plan.length||slot,'Choose a required recipient for in-person text verification',409)
  need(p.consent===true||p.consent==='yes','Record explicit recipient SMS assent')
  const phone=phoneNumber(p.phone),zone=text(p.timeZone,'the recipient IANA time zone',100),evidence=text(p.evidence,'the recipient evidence supporting this assent',1000)
  need(validZone(zone),'Supply the recipient IANA time zone')
  const firm=text(p.firm,'the sending firm',200),method=text(p.method,'the assent collection method',200)
  text(p.disclosure,'the exact disclosure shown to the recipient',4000);const disclosure=p.disclosure as string
  need(typeof p.assentedAt==='number'||typeof p.assentedAt==='string'&&/(Z|[+-]\d{2}:\d{2})$/.test(p.assentedAt),'Supply the actual assent time with its UTC offset')
  const assentedAt=typeof p.assentedAt==='number'?p.assentedAt:Date.parse(String(p.assentedAt??''))
  need(Number.isSafeInteger(assentedAt)&&assentedAt>0&&assentedAt<=at,'Supply the actual assent time with its UTC offset')
  const selected=Array.isArray(p.purposes)?p.purposes:purposes.filter(purpose=>p['purpose:'+purpose]==='yes')
  need(selected.length>0&&selected.length<=purposes.length&&new Set(selected).size===selected.length&&selected.every(purpose=>purposes.includes(purpose as Purpose)),'Choose the SMS purposes the recipient permitted')
  if(slot)need(selected.length===1&&selected[0]==='identity','A hosted signer can authorize identity codes only')
  const eligibility=reenabling?await reenableEligibility(env,phone):null
  if(reenabling)need(eligibility&&assentedAt>eligibility.stopped_at,'A new recipient assent and a current authenticated provider opt-in are required',409)
  else need(!await db.prepare('SELECT 1 FROM p_sms_optouts WHERE phone=?').bind(phone).first(),'STOP remains in force; sending cannot be reactivated here',409)
  const share=await db.prepare('SELECT * FROM p_shares WHERE proposal_id=? AND revision=? AND slot_id=?').bind(row.id,row.revision,slot?.id??'client').first<any>();need(share,'Send a current invitation first',409)
  for(const value of [firm,disclosure,method,evidence])withoutInvitation(value,share.token)
  const client=await db.prepare('SELECT email FROM p_clients WHERE id=?').bind(row.client_id).first<any>(),recipient=text(p.recipient,'the assenting recipient',254)
  need(recipient===(share.recipient||client?.email),'Record assent from this invitation recipient')
  const assentId=crypto.randomUUID(),invitationHash=await hash(share.token),operator=await db.prepare('SELECT version FROM oa_operators WHERE id=?').bind(a.id).first<any>()
  const assent=db.prepare('INSERT INTO p_sms_assents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(assentId,row.id,row.revision,invitationHash,recipient,phone,firm,JSON.stringify(selected),disclosure,assentedAt,method,evidence,zone,a.id,at)
  const settings=slot?[
   db.prepare('INSERT INTO p_hosted_sms_choices VALUES(?,?) ON CONFLICT DO NOTHING').bind(row.id,slot.id),
   ...clearHostedSmsProof(db,row.id,slot.id),
   db.prepare(`INSERT INTO p_hosted_sms_authority(proposal_id,slot_id,assent_id,member_version,operator_version) VALUES(?,?,?,?,?)
    ON CONFLICT(proposal_id,slot_id) DO UPDATE SET assent_id=excluded.assent_id,revoked_at=NULL,member_version=excluded.member_version,operator_version=excluded.operator_version`)
    .bind(row.id,slot.id,assentId,a.memberVersion??0,operator.version),
  ]:[db.prepare('INSERT INTO p_sms_consent VALUES(?,?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,phone=excluded.phone,time_zone=excluded.time_zone,evidence=excluded.evidence,actor_id=excluded.actor_id,consented_at=excluded.consented_at').bind(row.id,row.revision,phone,zone,evidence,a.id,at),db.prepare('INSERT INTO p_sms_authority(proposal_id,revision,share_hash,actor_id,member_version,consented_at,assent_id,operator_version) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,share_hash=excluded.share_hash,actor_id=excluded.actor_id,member_version=excluded.member_version,consented_at=excluded.consented_at,assent_id=excluded.assent_id,operator_version=excluded.operator_version').bind(row.id,row.revision,invitationHash,a.id,a.memberVersion??0,at,assentId,operator.version),db.prepare("UPDATE p_sms_runs SET status='cancelled' WHERE proposal_id=? AND status='queued'").bind(row.id),clearVerification(db,row.id)]
  await commit(db,a,[assent,...settings,...(reenabling?reenableStatements(db,phone,row.id,assentId,a.id,at,eligibility):[]),audit(db,a,reenabling?'sms.reenable':'sms.consent',row.id,at)],reenabling,{sql:`EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND revision=? AND status='sent') AND EXISTS(SELECT 1 FROM p_shares WHERE proposal_id=? AND token=?) AND ${reenabling?'EXISTS(SELECT 1 FROM p_sms_optouts o JOIN p_sms_reenable_eligibility e ON e.phone=o.phone AND e.stopped_at=o.stopped_at WHERE o.phone=? AND e.event_id=?)':'NOT EXISTS(SELECT 1 FROM p_sms_optouts WHERE phone=?)'} AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=? AND revision=?) AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND version=?)`,values:[row.id,row.version,row.revision,row.id,share.token,phone,...(reenabling?[eligibility.event_id]:[]),row.id,row.revision,a.id,operator.version]})
  return {id:row.id,assentId}
 }
 need(name==='sms.send','Unknown SMS command',404)
 const kind=p.kind===undefined?'invitation':String(p.kind);need(['invitation','manual'].includes(kind),'Choose invitation or manual reminder')
 const context=await live(env,row.id,kind);need(context.a.id===a.id,'Only the consenting sender can send this SMS',403)
 const message=text(p.message,'the SMS message',1000);need(!/https?:|\{[^}]+\}/i.test(message),'SMS links are added by Platter; fill all variables first')
 withoutInvitation(message,context.share.token)
 const requestId=text(p.requestId,'an SMS request id',100),prior=await db.prepare('SELECT * FROM p_sms_runs WHERE request_id=?').bind(requestId).first<any>()
 if(prior){need(prior.proposal_id===row.id&&prior.revision===row.revision&&prior.actor_id===a.id&&prior.kind===kind&&prior.message===message,'SMS request id was already used',409);return {id:row.id,smsId:prior.id,replayed:true}}
 const deliverySlot=kind==='manual'?localDate(at,context.c.time_zone):crypto.randomUUID()
 if(kind==='manual')need(!await db.prepare("SELECT 1 FROM p_sms_runs WHERE proposal_id=? AND phone=? AND kind='manual' AND slot=?").bind(row.id,context.c.phone,deliverySlot).first(),'One manual SMS reminder per recipient calendar day is allowed',429)
 const id=await enqueueSms(env,context,kind,deliverySlot,message,requestId)
 await flushSms(env)
 return {id:row.id,smsId:id}
}
export async function enqueueSms(env:Bindings,ctx:Awaited<ReturnType<typeof live>>,kind:string,slot:string,message:string,requestId:string,extra?:{sql:string;values:any[];settingsVersion?:number}){
 const {a,c,row,at}=ctx,db=env.DB,id=crypto.randomUUID(),due=afterQuietHours(at,c.time_zone,await reminderPolicy(db))
 const guard=smsGuard(ctx)
 await commit(db,a,[db.prepare('INSERT INTO p_sms_runs(id,proposal_id,revision,phone,time_zone,actor_id,kind,slot,settings_version,message,queued_at,due_at,status,request_id,assent_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,\'queued\',?,?)').bind(id,row.id,row.revision,c.phone,c.time_zone,a.id,kind,slot,extra?.settingsVersion??null,message,at,due,requestId,c.assent_id),audit(db,a,'sms.'+kind,row.id,at)],false,{sql:guard.sql+(extra?' AND '+extra.sql:''),values:[...guard.values,...(extra?.values??[])]})
 return id
}
// Only load history for proposals the current sender can access. An assent
// still has to pass the live authority checks before it can be shown as active.
export async function smsStates(env: Bindings, a: Actor, ids: string[]) {
 const db = env.DB, visible = JSON.stringify(ids)
 const filter = 'proposal_id IN (SELECT value FROM json_each(?))'
 const [consentFor,assentsFor,revocationsFor,authorityFor,reenablesFor,choicesFor,messagesFor,codesFor,methodsFor] = (await db.batch<any>([
  db.prepare(`SELECT * FROM p_sms_consent WHERE ${filter}`).bind(visible),
  db.prepare(`SELECT * FROM p_sms_assents WHERE ${filter} ORDER BY recorded_at,id`).bind(visible),
  db.prepare(`SELECT * FROM p_sms_revocations WHERE ${filter} ORDER BY revoked_at,id`).bind(visible),
  db.prepare(`SELECT proposal_id,assent_id FROM p_sms_authority WHERE ${filter}`).bind(visible),
  db.prepare(`SELECT * FROM p_sms_reenable_history WHERE ${filter} ORDER BY reenabled_at,id`).bind(visible),
  db.prepare(`SELECT c.proposal_id,c.slot_id,a.assent_id,a.revoked_at,f.phone,f.revision,o.stopped_at
   FROM p_hosted_sms_choices c LEFT JOIN p_hosted_sms_authority a ON a.proposal_id=c.proposal_id AND a.slot_id=c.slot_id
   LEFT JOIN p_sms_assents f ON f.id=a.assent_id LEFT JOIN p_sms_optouts o ON o.phone=f.phone
   WHERE c.${filter}`).bind(visible),
  db.prepare(`SELECT proposal_id,id,revision,phone,kind,message,queued_at,due_at,status,assent_id
   FROM p_sms_runs WHERE ${filter} ORDER BY queued_at,id`).bind(visible),
  db.prepare(`SELECT proposal_id,id,revision,generation,queued_at,status,assent_id
   FROM p_sms_code_runs WHERE ${filter} ORDER BY queued_at,id`).bind(visible),
  db.prepare(`SELECT proposal_id FROM p_signer_methods WHERE method='SMS code' AND ${filter}`).bind(visible),
 ])).map(({results}) => groupRows(results,'proposal_id'))
 return async (id: string) => {
  const consent = consentFor(id)[0] ?? null, authorization = authorityFor(id)[0]
  const suppression = consent ? await db.prepare('SELECT * FROM p_sms_optouts WHERE phone=?').bind(consent.phone).first() : null
  let authorized=false
  if(authorization?.assent_id)for(const purpose of purposes){try{const ctx=await smsContext(env,id,purpose,purpose==='completion');authorized=ctx.a.id===a.id;if(authorized)break}catch(error){if(![400,403,409].includes((error as any).status))throw error}}
  const hosted = await Promise.all(choicesFor(id).map(async ({proposal_id,...setting}) => {
   let current=false
   if(setting.assent_id&&setting.revoked_at===null){
    try{await hostedSmsContext(env,id,setting.slot_id);current=true}catch(error){
     if(![400,403,409].includes((error as {status?:number}).status??500))throw error
    }
   }
   return {...setting,current,canReenable:a.role==='owner'&&setting.stopped_at!==null&&Boolean(await reenableEligibility(env,setting.phone))}
  }))
  return {hosted,consent,assents:assentsFor(id),revocations:revocationsFor(id),reenables:reenablesFor(id),
   suppression,canReenable:a.role==='owner',reenablement:consent&&suppression?Boolean(await reenableEligibility(env,consent.phone)):false,
   authorized,activeAssentId:authorized?authorization.assent_id:null,textCode:methodsFor(id).length>0,disclosure:smsDisclosure,
   messages:messagesFor(id).map(({proposal_id,...message}) => message),
   codes:codesFor(id).map(({proposal_id,...code}) => code)}
 }
}
export async function smsHistory(env:Bindings,a:Actor,id:unknown){
 const row=await permitted(env.DB,a,id,'send');need(senders.includes(a.role),'Only proposal senders read SMS history',403)
 const smsFor = await smsStates(env,a,[row.id])
 return smsFor(row.id)
}
/** Claim before transport; ambiguous results are held and never automatically retried. */
export async function flushSms(env:Bindings){
 const db=env.DB,at=await currentTime(db),rows=(await db.prepare("SELECT * FROM p_sms_runs WHERE status='queued' AND due_at<=? ORDER BY queued_at,id LIMIT 100").bind(at).all<any>()).results
 for(const r of rows){
  let ctx:Awaited<ReturnType<typeof live>>
  try{ctx=await live(env,r.proposal_id,r.kind);need(ctx.row.revision===r.revision&&ctx.c.phone===r.phone&&ctx.a.id===r.actor_id&&ctx.c.assent_id===r.assent_id,'SMS consent changed',409);if(r.kind==='scheduled')need(await db.prepare('SELECT 1 FROM p_reminder_settings s JOIN p_reminder_authority a ON a.proposal_id=s.proposal_id AND a.revision=s.revision AND a.settings_version=s.version WHERE s.proposal_id=? AND s.revision=? AND s.version=? AND s.enabled=1').bind(r.proposal_id,r.revision,r.settings_version).first(),'SMS reminder schedule changed',409);if(isReminder(r.kind))need(!await db.prepare('SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=?').bind(r.proposal_id,r.revision).first(),'The recipient opted out of reminders',409)}catch(error){if(![400,403,409].includes((error as any).status))throw error;await db.prepare("UPDATE p_sms_runs SET status='cancelled' WHERE id=? AND status='queued'").bind(r.id).run();continue}
  const due=afterQuietHours(at,r.time_zone,await reminderPolicy(db));if(due>at){await db.prepare("UPDATE p_sms_runs SET due_at=? WHERE id=? AND status='queued'").bind(due,r.id).run();continue}
  if(!smsTransportConfigured(env))continue
  const reminderGuard=!isReminder(r.kind)?{sql:'',values:[] as any[]}:{sql:' AND NOT EXISTS(SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=?)'+(r.kind==='scheduled'?' AND EXISTS(SELECT 1 FROM p_reminder_settings s JOIN p_reminder_authority a ON a.proposal_id=s.proposal_id AND a.revision=s.revision AND a.settings_version=s.version WHERE s.proposal_id=? AND s.revision=? AND s.version=? AND s.enabled=1)':''),values:[r.proposal_id,r.revision,...(r.kind==='scheduled'?[r.proposal_id,r.revision,r.settings_version]:[])]}
  try{await commit(db,ctx.a,[db.prepare("UPDATE p_sms_runs SET status='sending' WHERE id=? AND status='queued'").bind(r.id)],false,{sql:smsGuard(ctx).sql+" AND EXISTS(SELECT 1 FROM p_sms_runs WHERE id=? AND status='queued')"+reminderGuard.sql,values:[...smsGuard(ctx).values,r.id,...reminderGuard.values]})}catch(error){if((error as any).status===409)continue;throw error}
  try{
   const ready=await live(env,r.proposal_id,r.kind)
   need(ready.c.assent_id===r.assent_id&&ready.c.phone===r.phone&&ready.a.id===r.actor_id&&ready.share.token===ctx.share.token,'SMS authorization changed before transport',409)
   const payload=new URLSearchParams({To:r.phone,From:env.TWILIO_FROM!,Body:r.message+'\n'+env.AUTH_ORIGIN+'/p/'+ctx.share.token+'\nReply STOP to stop. HELP for help.',StatusCallback:env.AUTH_ORIGIN+'/api/platter/sms/status'})
   const response=await demoEffect(()=>fetch('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(env.TWILIO_ACCOUNT_SID!)+'/Messages.json',{method:'POST',headers:{authorization:'Basic '+btoa(env.TWILIO_ACCOUNT_SID+':'+env.TWILIO_AUTH_TOKEN),'content-type':'application/x-www-form-urlencoded'},body:payload,redirect:'manual',signal:AbortSignal.timeout(15000)}),()=>Response.json({sid:'synthetic-platter-'+r.id}))
   const receipt=await response.json() as any
   if(Number(receipt.code)===21610){await suppress(env,r.phone,'provider');await db.prepare("UPDATE p_sms_runs SET status='failed' WHERE id=? AND status='sending'").bind(r.id).run();continue}
   need(response.ok&&typeof receipt.sid==='string'&&receipt.sid.length<=100,'SMS transport outcome uncertain',502)
   await db.prepare("UPDATE p_sms_runs SET provider_id=?,status='accepted' WHERE id=? AND status='sending'").bind(receipt.sid,r.id).run()
  }catch{await db.prepare("UPDATE p_sms_runs SET status='held' WHERE id=? AND status='sending'").bind(r.id).run()}
 }
}
export async function runSms(env:Bindings){
 await queueCompletionSms(env)
 const db=env.DB,now=await currentTime(db),settings=(await db.prepare("SELECT s.*,e.sent_at,e.expires_on,e.deadline_at FROM p_reminder_settings s JOIN p_reminder_authority a ON a.proposal_id=s.proposal_id AND a.revision=s.revision AND a.settings_version=s.version JOIN p_expiry e ON e.proposal_id=s.proposal_id WHERE s.enabled=1 AND e.sent_at IS NOT NULL").all<any>()).results
 for(const s of settings){
  try{
   const ctx=await live(env,s.proposal_id,'scheduled'),config=JSON.parse(s.settings);need(ctx.c.time_zone===s.time_zone&&ctx.row.revision===s.revision,'SMS and email recipient settings differ',409)
   // The client was written to today that the offer is open again.
   if(await openedAgainOn(db,s.proposal_id,s.time_zone)===localDate(now,s.time_zone))continue
   const slots=reminderSlots(config,s.sent_at,s.time_zone,{date:s.expires_on,deadlineAt:s.deadline_at},await reminderPolicy(db))
   for(const slot of slots.filter(slot=>slot.at<=now)){
    if(await db.prepare("SELECT 1 FROM p_sms_runs WHERE proposal_id=? AND revision=? AND kind='scheduled' AND slot=?").bind(s.proposal_id,s.revision,slot.id).first())continue
    await enqueueSms(env,ctx,'scheduled',slot.id,'Reminder: '+ctx.row.title,crypto.randomUUID(),{settingsVersion:s.version,sql:"EXISTS(SELECT 1 FROM p_reminder_settings s JOIN p_reminder_authority a ON a.proposal_id=s.proposal_id AND a.revision=s.revision AND a.settings_version=s.version WHERE s.proposal_id=? AND s.revision=? AND s.version=? AND s.enabled=1) AND (SELECT count(*) FROM p_sms_runs WHERE proposal_id=? AND revision=? AND kind='scheduled')<?",values:[s.proposal_id,s.revision,s.version,s.proposal_id,s.revision,config.cap]})
    break
   }
  }catch(error){if(![400,403,409].includes((error as any).status))throw error}
 }
 await flushSms(env)
}
async function twilioForm(request:Request,env:Bindings){
 need(request.method==='POST','Use a Twilio callback',405);need(env.TWILIO_AUTH_TOKEN&&env.TWILIO_ACCOUNT_SID&&env.TWILIO_FROM,'SMS callbacks are not configured',503)
 need(request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'),'Use a Twilio form',415)
 const body=await request.text();need(body.length<=16384,'Callback too large',413)
 const form=new URLSearchParams(body),keys=[...new Set(form.keys())].sort();need(keys.every(k=>form.getAll(k).length===1),'Duplicate callback fields')
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.TWILIO_AUTH_TOKEN),{name:'HMAC',hash:'SHA-1'},false,['verify'])
 let signature:Uint8Array;try{signature=Uint8Array.from(atob(request.headers.get('x-twilio-signature')??''),c=>c.charCodeAt(0))}catch{need(false,'Invalid SMS callback signature',401)}
 need(await crypto.subtle.verify('HMAC',key,signature!.buffer as ArrayBuffer,new TextEncoder().encode(request.url+keys.map(k=>k+form.get(k)).join(''))),'Invalid SMS callback signature',401)
 need(form.get('AccountSid')===env.TWILIO_ACCOUNT_SID,'Wrong SMS account',403)
 return form
}
export async function smsWebhook(request:Request,env:Bindings,status:boolean){
 const form=await twilioForm(request,env),db=env.DB,at=await currentTime(db)
 if(status){
  const state=form.get('MessageStatus'),sid=form.get('MessageSid');need(sid&&['queued','sending','sent','delivered','undelivered','failed'].includes(state??''),'Invalid delivery callback')
  const result=state==='delivered'?'delivered':['undelivered','failed'].includes(state!)?'failed':'accepted'
  const run=await db.prepare('SELECT phone FROM p_sms_runs WHERE provider_id=? AND phone=? UNION ALL SELECT f.phone FROM p_sms_code_runs r JOIN p_sms_assents f ON f.id=r.assent_id WHERE r.provider_id=? AND f.phone=?').bind(sid,form.get('To'),sid,form.get('To')).first<any>()
  if(run&&form.get('ErrorCode')==='21610')await suppress(env,run.phone,'provider')
  await db.prepare("UPDATE p_sms_runs SET status=? WHERE provider_id=? AND phone=? AND status IN ('sending','accepted','held')").bind(result,sid,form.get('To')).run()
  return new Response(null,{status:204})
 }
 need(form.get('To')===env.TWILIO_FROM,'Wrong inbound SMS destination',403)
 const phone=form.get('From')??'',word=(form.get('Body')??'').trim().toUpperCase();need(/^\+1\d{10}$/.test(phone),'Invalid inbound number')
 if(['CANCEL','END','QUIT','REVOKE'].includes(word)||saysStop(word)||form.get('OptOutType')==='STOP')await suppress(env,phone,'recipient')
 else await recordProviderOptIn(env,form,phone)
 // START does not restore consent. Twilio handles mandatory carrier STOP responses.
 return new Response(word==='HELP'?'<?xml version="1.0"?><Response><Message>Platter proposal messages. Contact the sender for help. Reply STOP to stop. Message and data rates may apply.</Message></Response>':'<?xml version="1.0"?><Response/>',{headers:{'content-type':'text/xml; charset=utf-8'}})
}

async function hostedSmsContext(env:Bindings,id:string,slotId:string){
 const db=env.DB
 const c=await db.prepare(`SELECT f.*,f.id AS assent_id,f.invitation_hash AS share_hash,f.recorded_by AS actor_id,
   a.member_version,a.operator_version FROM p_hosted_sms_authority a JOIN p_sms_assents f ON f.id=a.assent_id
   JOIN oa_operators o ON o.id=f.recorded_by AND o.status='active' AND o.version=a.operator_version
   WHERE a.proposal_id=? AND a.slot_id=? AND a.revoked_at IS NULL AND f.proposal_id=a.proposal_id`).bind(id,slotId).first<any>()
 need(c&&validZone(c.time_zone)&&JSON.parse(c.purposes).includes('identity'),'Record fresh SMS assent for this signer',409)
 const a=await actorById(db,c.actor_id)
 need(a&&senders.includes(a.role)&&(a.memberVersion??0)===c.member_version,'SMS sender authority changed',409)
 const row=await permitted(db,a,id,'send'),at=await currentTime(db)
 const share=await db.prepare('SELECT * FROM p_shares WHERE proposal_id=? AND slot_id=? AND revision=?').bind(id,slotId,row.revision).first<any>()
 need(row.status==='sent'&&row.revision===c.revision&&!(await expiryFor(db,row,at)).expired
  &&recipientPlan(row).some(r=>r.id===slotId&&requiredRecipient(r)&&r.email===c.recipient)
  &&share?.recipient===c.recipient&&await hash(share.token)===c.share_hash,'SMS invitation is no longer current',409)
 need(!await db.prepare('SELECT 1 FROM p_sms_optouts WHERE phone=?').bind(c.phone).first(),'This number is suppressed for all SMS',409)
 return {a,c,row,share,at,slotId}
}

/** User-requested verification codes use the same explicit consent and quiet hours. */
export async function smsCodeContext(env:Bindings,id:string,quiet=true,hosted?:HostedSigning){
 const ctx=hosted?.recipientSlot?await hostedSmsContext(env,id,hosted.recipientSlot):await smsContext(env,id,'identity',true)
 need(smsTransportConfigured(env),'Configure SMS transport before requesting a text code',409)
 if(quiet)need(afterQuietHours(ctx.at,ctx.c.time_zone,await reminderPolicy(env.DB))===ctx.at,'Text verification waits until recipient quiet hours end',429)
 return ctx
}

export function smsCodeGuard(ctx:Awaited<ReturnType<typeof smsCodeContext>>){
 if(!('slotId' in ctx))return smsGuard(ctx)
 const {a,c,row,share,at,slotId}=ctx
 return {sql:`EXISTS(SELECT 1 FROM p_hosted_sms_authority a JOIN p_sms_assents f ON f.id=a.assent_id
  JOIN oa_operators o ON o.id=f.recorded_by AND o.version=a.operator_version AND o.status='active'
  JOIN p_proposals p ON p.id=a.proposal_id AND p.id=f.proposal_id AND p.revision=f.revision
  JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision AND s.slot_id=a.slot_id AND s.recipient=f.recipient
  WHERE a.proposal_id=? AND a.slot_id=? AND a.assent_id=? AND a.revoked_at IS NULL AND a.member_version=? AND a.operator_version=?
   AND f.recorded_by=? AND f.invitation_hash=? AND s.token=? AND p.status='sent'
   AND NOT EXISTS(SELECT 1 FROM p_sms_optouts x WHERE x.phone=f.phone)
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)
   AND ${expiryOpenSql('p')})`,values:[row.id,slotId,c.assent_id,c.member_version,c.operator_version,a.id,c.share_hash,share.token,at]}
}
export async function reserveSmsCode(env:Bindings,id:string,token:string,codeHash:string,generation:number,hosted?:HostedSigning){
 const ctx=await smsCodeContext(env,id,true,hosted),db=env.DB,guard=smsCodeGuard(ctx),at=ctx.at
 need(ctx.share.token===token,'SMS invitation changed',409)
 const runId=crypto.randomUUID(),handoff=hosted?hostedStepGuard(hosted,token):null
 await commit(db,ctx.a,[...(hosted?[authority(db,hosted.host)]:[]),db.prepare('UPDATE p_shares SET code_hash=?,code_expires=?,code_attempts=0,code_generation=?,code_sent_at=?,code_method=?,code_scope=? WHERE token=?').bind(codeHash,at+600000,generation,at,'SMS code',hosted?.session.step??null,token),db.prepare("INSERT INTO p_sms_code_runs(id,proposal_id,revision,invitation_hash,assent_id,generation,queued_at,status) VALUES(?,?,?,?,?,?,?,'queued')").bind(runId,id,ctx.row.revision,ctx.c.share_hash,ctx.c.assent_id,generation,at)],false,{sql:guard.sql+" AND EXISTS(SELECT 1 FROM p_shares WHERE token=? AND code_generation=? AND code_generation<10 AND (code_sent_at IS NULL OR code_sent_at<=?)) AND NOT EXISTS(SELECT 1 FROM p_sms_code_runs WHERE proposal_id=? AND invitation_hash=? AND status IN ('queued','sending','held'))"+(handoff?' AND '+handoff.sql:''),values:[...guard.values,token,generation-1,at-60000,id,ctx.c.share_hash,...(handoff?.values??[])]})
 return runId
}
export async function deliverSmsCode(env:Bindings,id:string,token:string,code:string,runId:string,locale:ClientLocale='en',hosted?:HostedSigning){
 const db=env.DB
 try{
  const ctx=await smsCodeContext(env,id,true,hosted),guard=smsCodeGuard(ctx),handoff=hosted?hostedStepGuard(hosted,token):null
  need(ctx.share.token===token,'SMS invitation changed',409)
  await commit(db,ctx.a,[...(hosted?[authority(db,hosted.host)]:[]),db.prepare("UPDATE p_sms_code_runs SET status='sending' WHERE id=? AND status='queued'").bind(runId)],false,{
   sql:guard.sql+` AND EXISTS(SELECT 1 FROM p_sms_code_runs r JOIN p_shares s ON s.proposal_id=r.proposal_id AND s.revision=r.revision
    WHERE r.id=? AND r.status='queued' AND r.assent_id=? AND r.generation=s.code_generation
    AND s.token=? AND s.code_scope IS ? AND s.code_method='SMS code' AND s.code_hash IS NOT NULL)`+(handoff?' AND '+handoff.sql:''),
   values:[...guard.values,runId,ctx.c.assent_id,token,hosted?.session.step??null,...(handoff?.values??[])],
  })
  const ready=await smsCodeContext(env,id,true,hosted)
  need(ready.c.assent_id===ctx.c.assent_id&&ready.c.phone===ctx.c.phone&&ready.share.token===token,'SMS authorization changed before transport',409)
  if(handoff)need(await db.prepare('SELECT 1 WHERE '+handoff.sql).bind(...handoff.values).first(),'Signing step changed before transport',409)
  const body=new URLSearchParams({To:ctx.c.phone,From:env.TWILIO_FROM!,Body:codeText(code,locale),StatusCallback:env.AUTH_ORIGIN+'/api/platter/sms/status'})
  const response=await demoEffect(()=>fetch('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(env.TWILIO_ACCOUNT_SID!)+'/Messages.json',{method:'POST',headers:{authorization:'Basic '+btoa(env.TWILIO_ACCOUNT_SID+':'+env.TWILIO_AUTH_TOKEN),'content-type':'application/x-www-form-urlencoded'},body,redirect:'manual',signal:AbortSignal.timeout(15000)}),()=>Response.json({sid:'synthetic-platter-demo'}))
  const receipt=await response.json() as any
  if(Number(receipt.code)===21610){await suppress(env,ctx.c.phone,'provider');await db.prepare("UPDATE p_sms_code_runs SET status='failed' WHERE id=?").bind(runId).run()}
  need(response.ok&&typeof receipt.sid==='string'&&receipt.sid.length<=100,'The text code outcome is uncertain',409)
  await db.prepare("UPDATE p_sms_code_runs SET status='accepted',provider_id=? WHERE id=? AND status='sending'").bind(receipt.sid,runId).run()
 }catch(error){
  await db.batch([db.prepare("UPDATE p_shares SET code_hash=NULL WHERE token=? AND code_generation=(SELECT generation FROM p_sms_code_runs WHERE id=?) AND code_method='SMS code'").bind(token,runId),db.prepare("UPDATE p_sms_code_runs SET status='held' WHERE id=? AND status IN ('queued','sending')").bind(runId)])
  throw Object.assign(new Error('The text code was not confirmed. Reissue the invitation and record fresh assent before trying again.'),{status:409})
 }
}
