import { auditStatement, recordAudit } from './audit'
import { agreementPosition } from './agreement-position'
import { clientOfflineInvoices } from './offline-invoice-view'
import { workspaceCurrency } from './currency-setting'
import { electronicDisclosure, electronicConsent, electronicState, electronicOpenSql, signingDecision } from './electronic-records'
import { signingContext } from './signing-context'
import { completionMailStatements } from './completion-mail'
import { completionSmsStatements, queueCompletionSms } from './sms-completion'
import { archiveCompletion } from './archiving/jobs'
import { codeMail, codeSubjects } from './code-mail'
import { companyName, firmName } from './firm-name'
import { clientLocale, clientText, invitationLocale, type ClientLocale } from './locales'
import { deferredPublicInvitations, recipientContent, recipientPlan, recipientProgress, recipientSignatures, requiredRecipient } from './recipients'
import { trackingSettings } from './tracking'
import { ownerCode, signerMethod } from './signer-methods'
import { deliverSmsCode, flushSms, reserveSmsCode, smsCodeContext, smsCodeGuard } from './sms'
import { collectionView, clientCollection } from './collection'
import { collectionPolicy } from './collection-policy'
import { synchronizeOutcome } from './outcomes'
import { assertDiscountDates, discountDeadline } from './discounts'
import { workspaceDefaults } from './workspace'
import { acceptanceFields } from './documents/blocks'
import { adoptSignature } from './documents/signature-marks'
import { withdrawalStatements, outcomeStatement } from './withdrawal'
import { selectedContent, agreementContent } from './conditional'
import { documentSelection, reviewItems, selectionItems } from './selection'
import { acknowledgeQuestion, createQuestion, clientQuestionState } from './questions'
import { answerInputItem, clientInputs, stopInputEmails, withdrawPermission } from './inputs/answer'
import type { ReceivedFile } from './inputs/upload'
import { expiryFor, expiryOpenSql, requestReopen, currentTime } from './expiry'
import { pdfEnabled } from './documents/client-pdf'
import { suggest, suggestionState } from './suggestions'
// Adapted from Inkwell's scoped email-code signer flow: 10 minutes, five
// attempts, a minute between requests, ten generations, single-use verification.
import type { Bindings } from '../auth.server'
import { askedDeposit,need,text,hash,secret,snapshot,fail,commit,authority,isUnpriced } from './model'
import { clearHostedStep, hostedStepGuard, type HostedSigning } from './hosted-session'
import { queueMail,dispatchMail } from './mail'
import { mailOff } from '../mail.server.mjs'
import { isRefused } from './mail-outcome'
import { paperRow,paperView } from './paper-record'
import { installationZone } from './reports/report-state'
const cookieName='platter_client'
export function sixDigitCode(){const limit=4294000000,v=new Uint32Array(1);do crypto.getRandomValues(v);while(v[0]>=limit);return String(v[0]%1000000).padStart(6,'0')}
export async function clientContext(env:Bindings,token:string,request:Request,hosted?:HostedSigning){need(/^[a-f0-9]{64}$/.test(token),'Proposal invitation not found',404);const share=await env.DB.prepare('SELECT * FROM p_shares WHERE token=?').bind(token).first<any>();need(share,'Proposal invitation not found',404);const row=askedDeposit(await env.DB.prepare('SELECT p.*,lang.locale AS client_locale,c.name AS clientName,c.email AS clientEmail,pub.name AS publicSignerName,pub.company AS clientCompany FROM p_proposals p JOIN p_clients c ON c.id=p.client_id LEFT JOIN p_client_locales lang ON lang.proposal_id=p.id LEFT JOIN p_public_signing_submissions pub ON pub.proposal_id=p.id WHERE p.id=?').bind(share.proposal_id).first<any>());need(row&&share.revision===row.revision&&['sent','accepted'].includes(row.status),'This proposal has been replaced',409)
 const customerEmail=row.clientEmail
 if(share.recipient)row.clientEmail=share.recipient
 if(row.publicSignerName)row.clientName=row.publicSignerName
 row.client_locale=await invitationLocale(env.DB,row,share,request)
 const progress=await recipientProgress(env.DB,row,share.slot_id);need(!recipientPlan(row).length||progress,'This recipient invitation is no longer current',410)
 // With several signers the agreement still names the customer's own address, whoever signs first.
 if(progress)row.customerEmail=row.publicSignerName?recipientPlan(row).find(r=>r.id===progress.clientSlot)?.email:customerEmail
 const cookie=request.headers.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1),verified=Boolean(cookie&&share.session_hash&&share.session_expires>await currentTime(env.DB)&&await hash(cookie)===share.session_hash)
 let smsValid=true;if(verified&&share.session_method==='SMS code'){try{await smsCodeContext(env,row.id,false)}catch{smsValid=false}}
 const params=Object.fromEntries(new URL(request.url).searchParams);const embedded=!hosted&&params.embed==='1';need(!embedded||share.embed_origin,'Embedding is not authorized for this invitation',403);const options=JSON.parse(row.options),optionId=progress?.choice?.optionId??params.optionId??options[0]?.id??'',selection=documentSelection(row,optionId,progress?.choice?.items??reviewItems({...params,optionId},options));const hostedProof=hosted?.session
 let hostedVerified=hosted&&(!hosted.method||Boolean(hostedProof?.verified_at&&hostedProof.verification_method===hosted.method))
 if(hostedVerified&&hosted?.method==='SMS code'){
  try{await smsCodeContext(env,row.id,false,hosted)}catch(error){
   if(![400,403,409].includes((error as {status?:number}).status??500))throw error
   hostedVerified=false
  }
 }
 const context=signingContext(request)
 const evidence=hosted?{...context,hostedBy:{id:hosted.host.id,name:hosted.hostName,email:hosted.host.email},verificationMethod:hosted.method}:context
 return{publicSubmission:Boolean(row.publicSignerName),signingContext:evidence,embedded,progress,share,row,verified:hosted?Boolean(hostedVerified):verified&&smsValid,token,optionId,selection,expiry:await expiryFor(env.DB,row),hosted}
}
export async function hostedClientView(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>){
 const content=recipientContent(selectedContent(snapshot(c.row),c.optionId,c.selection?.items??[]),c.progress)
 return {...content,firm:await firmName(env),workspaceCurrency:await workspaceCurrency(env.DB),hosted:{step:c.hosted!.session.step,name:c.progress?.recipient.name??c.hosted!.session.single_signer_name??c.row.clientName},
  clientLocale:clientLocale(c.row),verified:c.verified,verificationRequired:true,verificationMethod:c.hosted!.method,noCode:noCode(env,c,c.hosted!.method),
  electronic:c.verified?await electronicState(env.DB,c.row,c.share):null,recipientProgress:c.progress,
  selection:c.selection,selectedOptionId:c.optionId,status:c.row.status,expiry:c.expiry,timeZone:await installationZone(env.DB)}
}
/** This person still needs an emailed code, and email is off, so none can reach them. */
const noCode=(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>,method:string|null)=>!c.verified&&method==='mailbox code'&&mailOff(env)
/** The proof this signing step asks for. */
const codeMethod=async(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>):Promise<string|null>=>c.hosted?c.hosted.method:c.progress||c.publicSubmission?'mailbox code':signerMethod(env.DB,c.row.id,c.row.revision)
export async function clientView(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>){const method=await codeMethod(env,c);const previous=c.row.previous_sent_revision?await env.DB.prepare('SELECT snapshot FROM p_revisions WHERE proposal_id=? AND revision=?').bind(c.row.id,c.row.previous_sent_revision).first<any>():null;const a=await env.DB.prepare('SELECT a.*,f.method AS verification_method FROM p_acceptances a LEFT JOIN p_signature_facts f ON f.proposal_id=a.proposal_id WHERE a.proposal_id=?').bind(c.row.id).first<any>(),frozen=a?JSON.parse(a.snapshot):undefined,accepted=frozen?.selection,items=a?accepted?.items??[]:c.selection?.items??[];const content=recipientContent({...selectedContent(snapshot(c.row),a?.option_id??c.optionId,items),status:c.row.status},c.progress),changed=a&&c.verified?await agreementPosition(env.DB,c.row.id):undefined;return{firm:await firmName(env),workspaceCurrency:await workspaceCurrency(env.DB),offlineInvoices:c.verified?await clientOfflineInvoices(env,c):[],electronic:c.verified?await electronicState(env.DB,c.row,c.share):null,clientLocale:clientLocale(c.row),publicSignerName:c.verified&&c.publicSubmission&&(!c.progress||c.progress.recipient.id===c.progress.clientSlot)?c.row.publicSignerName:undefined,verificationRequired:Boolean(c.progress)||c.publicSubmission,embedded:c.embedded,embedOrigin:c.embedded?c.share.embed_origin:null,recipientProgress:c.verified?c.progress:c.progress?{...c.progress,signatures:[],ownFields:undefined,ownMark:undefined}:null,tracking:await trackingSettings(env.DB),certificateAvailable:Boolean(a&&await env.DB.prepare('SELECT 1 FROM p_signature_facts WHERE proposal_id=?').bind(c.row.id).first()),verificationMethod:c.verified&&c.share.session_method===ownerCode?ownerCode:method,noCode:noCode(env,c,method),collection:await collectionView(env.DB,c.row.id,a,c.verified),externalContentEnabled:!(await trackingSettings(env.DB)).enabled&&Boolean((await workspaceDefaults(env.DB)).externalContentEnabled),reminderOptedOut:c.verified?Boolean(await env.DB.prepare('SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=? AND recipient=?').bind(c.row.id,c.row.revision,c.row.clientEmail).first()):false,...await clientQuestionState(env.DB,c),inputs:await clientInputs(env.DB,c),...await suggestionState(env.DB,c.row.id,c.row.revision),...content,selection:a?accepted??undefined:c.selection,selectedOptionId:a?.option_id??c.optionId,pdfDownloadsEnabled:await pdfEnabled(env.DB,c.row.id),previous:previous?selectedContent(JSON.parse(previous.snapshot),a?.option_id??c.optionId,items):undefined,expiry:c.expiry,timeZone:await installationZone(env.DB),status:c.expiry.expired?'expired':c.row.status,verified:c.verified,clientEmail:c.verified?c.row.clientEmail:c.row.clientEmail.replace(/^(.).*(@.*)$/, '$1***$2'),...(changed?.changes.length?{agreementChange:changed}:{}),...(a&&c.verified?{signatureMark:frozen.signatureMark,signatures:frozen.signatures,acceptance:{...acceptanceView(a,frozen),...paperView(await paperRow(env.DB,c.row.id),false)}}:{})}}
// The frozen terms a client accepts: the chosen option, its deposit and the approved offer.
export function acceptanceTerms(row:any,optionId:unknown,input:Record<string,any>={},at=Date.now()){
 const selection=documentSelection(row,optionId,selectionItems(input))
 const facts={clientName:row.clientName,clientEmail:row.clientEmail,...(row.clientCompany?{clientCompany:row.clientCompany}:{}),approvedBy:row.approved_by,approvedAt:row.approved_at}
 // Acceptance's original storage columns require a package id and integer cents.
 // The frozen document records the absence of an agreed amount explicitly.
 if(!selection)return {option:undefined,deposit:0,frozen:{...agreementContent(snapshot(row),''),...facts,agreedAmountCents:null},consent:'I agree to this document and sign this exact revision.'}
 const {option,deposit}=selection
 assertDiscountDates([option],at)
 return{option,deposit,frozen:{...agreementContent(snapshot(row),option.id,selection.items),...(selection.paymentSchedule?{paymentSchedule:selection.paymentSchedule}:{}),...(option.optionalItems?.length||selection.discountCents||selection.fees||selection.tax?{selection:{...(selection.tax?{tax:selection.tax}:{}),...(option.concealDiscount?{concealDiscount:true}:{}),...(selection.fees?{fees:selection.fees}:{}),optionId:option.id,items:selection.items,totalCents:option.cents,depositCents:deposit,...(selection.discountCents?{grossCents:selection.grossCents,discountCents:selection.discountCents,discountBps:selection.discountBps}:{})}}:{}),...facts},consent:deposit===0?selection.paymentSchedule?'I accept the selected option, scope and payment schedule.':'I accept the selected option and scope.':deposit===option.cents?'I accept the selected option, scope and full price due on signing.':selection.paymentSchedule?'I accept the selected option, scope, deposit and payment schedule.':'I accept the selected option, scope and deposit.'}
}
/** The signed agreement keeps who made the offer, under the name the client saw. */
async function nameFirm(env:Bindings,frozen:any){const name=await companyName(env);if(name)Object.assign(frozen,{firm:name})}
export function acceptanceView(a:any,frozen=JSON.parse(a.snapshot)){
 const amounts=isUnpriced(frozen)?{documentType:'unpriced',optionId:null,totalCents:null,depositCents:null,agreedAmountCents:null}:{optionId:a.option_id,totalCents:a.total_cents,depositCents:a.deposit_cents}
 return {...amounts,...(frozen.language?{language:frozen.language}:{}),...(a.verification_method?{verificationMethod:a.verification_method}:{}),name:a.name,email:a.email,acceptedAt:a.accepted_at,revision:a.revision,currency:a.currency??'AUD',...(frozen.paymentSchedule?{paymentSchedule:frozen.paymentSchedule}:{}),...(frozen.fieldValues?{fieldValues:frozen.fieldValues}:{}),...(frozen.selection?{selection:frozen.selection}:{})}
}
type ClientContext=Awaited<ReturnType<typeof clientContext>>
function signatureMethod(c:ClientContext){
 return c.hosted?{method:'in person',verifiedAt:c.hosted.session.verified_at}:{method:c.share.session_method,verifiedAt:c.share.session_verified_at??null}
}
function verificationGuard(c:ClientContext,at:number){
 if(!c.hosted)return {sql:'s.session_hash=? AND s.session_expires>?',values:[c.share.session_hash,at]}
 const proof=c.hosted.session
 return {sql:'EXISTS(SELECT 1 FROM p_hosted_signing h WHERE h.device_hash=? AND h.step=? AND h.verification_method IS ? AND h.verified_at IS ?)',
  values:[proof.device_hash,proof.step,proof.verification_method,proof.verified_at]}
}
function signerName(c:ClientContext,input:unknown){
 const name=text(input,'your full name',200)
 if(c.hosted){
  const expected=c.progress?.recipient.name??c.hosted.session.single_signer_name??c.row.clientName
  const normalized=(value:string)=>value.normalize('NFC').replace(/\s+/g,' ').toLowerCase()
  need(normalized(name)===normalized(expected),'Enter the full name shown for this signing step')
 }
 return name
}
function handBack(db:D1Database,c:ClientContext){
 return c.hosted?[db.prepare('UPDATE p_hosted_signing SET '+clearHostedStep+' WHERE device_hash=? AND step=?').bind(c.hosted.session.device_hash,c.hosted.session.step)]:[]
}
async function atomic(env:Bindings,c:ClientContext,writes:D1PreparedStatement[],condition:string,values:any[],completed=false,sms=false){
 const db=env.DB, handoff=c.hosted?hostedStepGuard(c.hosted,c.token):null
 const guard={sql:`EXISTS(SELECT 1 FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id WHERE s.token=? AND s.revision=p.revision AND p.status IN (${completed?"'sent','accepted'":"'sent'"}) AND ${condition})`+(handoff?' AND '+handoff.sql:''),
  values:[c.token,...values,...(handoff?.values??[])]}
 if(sms){
  const ctx=await smsCodeContext(env,c.row.id,false,c.hosted),smsAuthority=smsCodeGuard(ctx)
  need(ctx.share.token===c.token,'SMS invitation changed',409)
  return commit(db,ctx.a,[...(c.hosted?[authority(db,c.hosted.host)]:[]),...writes],false,{sql:smsAuthority.sql+' AND '+guard.sql+" AND EXISTS(SELECT 1 FROM p_sms_code_runs WHERE proposal_id=? AND invitation_hash=? AND generation=? AND assent_id=? AND status='accepted')",values:[...smsAuthority.values,...guard.values,c.row.id,ctx.c.share_hash,c.hosted?.session.code_generation??c.share.code_generation,ctx.c.assent_id]})
 }
 if(c.hosted)return commit(db,c.hosted.host,writes,false,guard)
 try{await db.batch([db.prepare(`INSERT INTO p_guard(ok) VALUES((${guard.sql}))`).bind(...guard.values),...writes,db.prepare('DELETE FROM p_guard')])}
 catch(e){if(String(e).includes('CHECK constraint')||String(e).includes('UNIQUE constraint'))fail('The proposal or verification changed. Reload before continuing.',409);throw e}
}
export async function clientCommand(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>,name:string,p:Record<string,unknown>,file?:ReceivedFile){const{row,share}=c,db=env.DB,at=await currentTime(env.DB)
 if(c.publicSubmission&&['accept','recipient.approve'].includes(name)){
  need(Object.keys(p).every(key=>['name','consent','optionId','items','signatureMethod','signatureImage','signatureAdoption'].includes(key)||/^(field|signature):/.test(key)||Boolean(c.hosted&&key==='step')),
   'Only the offered package, item quantities and signing fields can be submitted')
  const items=selectionItems(p)
  need(Array.isArray(items)&&items.every(item=>item&&typeof item==='object'&&Object.keys(item).every(key=>['id','quantity'].includes(key))),
   'Optional items accept only an offered item ID and quantity')
 }
 if(c.progress&&['accept','decline','payment.refresh'].includes(name))need(['signer','countersigner'].includes(c.progress.recipient.role),'This recipient role cannot sign, decline or pay',403)
 if(name==='recipient.approve'){need(c.progress?.recipient.role==='approver','Only this client approver may approve',403);return multiRecipientAccept(env,c,p,at)}
 if(name==='payment.refresh'){await clientCollection(env,c,p,true);return {message:'Payment status refreshed from Stripe.'}}
 if(name==='records.request'){
  need(c.verified,'Verify your email before accepting',401)
  need(!c.progress||requiredRecipient(c.progress.recipient),'This recipient cannot change electronic signing consent',403)
  need(row.status==='sent'&&!c.progress?.signed,'Electronic records requests are available before your signing step completes',409)
  const kind=String(p.kind);need(['withdraw','paper','resume'].includes(kind),'Choose an electronic records request')
  const counter=c.progress?.recipient.role==='countersigner'
  if(counter)need(await db.prepare("SELECT 1 FROM oa_operators WHERE lower(email)=? AND role='owner' AND status='active'").bind(row.clientEmail.toLowerCase()).first(),'Only the current owner countersigns',403)
  const messages={withdraw:'Electronic consent withdrawn. The firm has your request. Your signing step is paused.',paper:'Paper copy requested. The firm has your request. Your signing step is paused.',resume:'Fresh electronic consent recorded. You may review and sign.'}
  const current=await electronicState(db,row,share)
  if(current.request?.kind===kind)return {message:messages[kind as keyof typeof messages]}
  const verification=verificationGuard(c,at),id=crypto.randomUUID(),language=clientLocale(row),ownerGuard=counter?" AND EXISTS(SELECT 1 FROM oa_operators WHERE lower(email)=? AND role='owner' AND status='active')":''
  await atomic(env,c,[db.prepare('INSERT INTO p_electronic_requests(id,proposal_id,revision,slot_id,recipient,kind,language,disclosure,requested_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(id,row.id,row.revision,share.slot_id??'client',row.clientEmail,kind,language,JSON.stringify(electronicDisclosure(language)),at),db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(row.id),db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(id,row.client_id,'client','records.'+kind,row.id,at)],'p.version=? AND '+verification.sql+ownerGuard,[row.version,...verification.values,...(counter?[row.clientEmail.toLowerCase()]:[])])
  return {message:messages[kind as keyof typeof messages]}
 }
 if(name==='reminder.opt-out'){
  need(c.verified,'Verify your email before opting out of reminders',401)
  need(row.status==='sent','This proposal is no longer open',409)
  await atomic(env,c,[db.prepare('INSERT INTO p_reminder_optouts(proposal_id,revision,recipient,opted_out_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING').bind(row.id,row.revision,row.clientEmail,at)],"s.session_hash=? AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AND p.revision=? AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=p.id AND revision=p.revision)",[share.session_hash,at,row.revision])
  return {message:'Email reminders are stopped for this proposal revision. This does not change the proposal or your decision.'}
 }
 if(name==='decline'){
  need(c.verified,'Verify your email before declining',401)
  need(row.status==='sent','An accepted agreement cannot be declined',409)
  need(Number(p.revision)===row.revision,'This revision changed. Reload before declining.',409)
  const reason=text(p.reason,'a decline reason',1000)
  const owner=await db.prepare("SELECT email FROM oa_operators WHERE role='owner' AND status='active' ORDER BY id LIMIT 1").first<{email:string}>()
  need(owner,'Contact the firm to decline this proposal',409)
  const actor={id:row.client_id,email:row.clientEmail,role:'client'}
  const writes=await withdrawalStatements(env,row,actor,owner.email,reason,false,at,'proposal.decline')
  // Their own link is kept as the one they closed, so that opening it again still says that their no arrived.
  writes.push(db.prepare('INSERT INTO p_replaced_links(token,proposal_id,revision,client_locale) VALUES(?,?,?,?) ON CONFLICT(token) DO NOTHING').bind(share.token,row.id,row.revision,clientLocale(row)))
  writes.push(outcomeStatement(db,row,actor,'declined',reason,at))
  // The firm hears about a no the way it hears about a question.
  writes.push(queueMail(env,row.id,owner.email,'Proposal declined: '+row.title,`${row.clientEmail} declined revision ${row.revision}.\n\nReason:\n${reason}\n\nOpen in Platter:\n${env.AUTH_ORIGIN}/app/proposal?id=${encodeURIComponent(row.id)}`))
  await atomic(env,c,writes,"s.session_hash=? AND s.session_expires>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AND p.revision=? AND NOT EXISTS(SELECT 1 FROM p_withdrawals WHERE proposal_id=p.id AND revision=p.revision)",[share.session_hash,at,row.revision])
  await synchronizeOutcome(env,row.id)
  await dispatchMail(env,row.id)
  return {declined:true,contact:owner.email}
 }
 if(name==='question.create'||name==='question.acknowledge'){
  const action=name==='question.create'?createQuestion:acknowledgeQuestion
  return action(env,c,p,(writes,guard,values)=>atomic(env,c,writes,guard,values,row.status==='accepted',share.session_method==='SMS code'))
 }
 if(name.startsWith('input.')){
  // Items stay answerable after signing and after the offer deadline.
  const save=(writes:D1PreparedStatement[],guard:string,values:any[])=>atomic(env,c,writes,guard,values,true,share.session_method==='SMS code')
  if(name==='input.answer')return answerInputItem(env,c,p,file,save)
  if(name==='input.permission')return withdrawPermission(env,c,p,save)
  if(name==='input.stop-emails')return stopInputEmails(env,c,save)
 }
 if(name==='expiry.reopen')return requestReopen(env,c)
 if(name==='suggestion.create'){need(!c.expiry.expired,'This proposal has expired',409);return suggest(env,c,p)}
 if(name==='code.request'){
  need(!share.code_sent_at||share.code_sent_at<=at-60000,'Wait one minute before requesting another code',429)
  need(share.code_generation<10,'Code request limit reached. Contact the sender.',429)
  const method=await codeMethod(env,c)
  need(method,'This signing step does not use a verification code',409)
  need(!noCode(env,c,method),'The firm’s email is off, so no code was sent. Contact the person who gave you this link.',409)
  const mailId=crypto.randomUUID(),scope=c.hosted?.session.step??null,code=sixDigitCode(),generation=share.code_generation+1
  const codeHash=await hash(`${env.SESSION_SECRET}:${share.token}:${generation}:${code}`)
  if(method==='SMS code'){
   const runId=await reserveSmsCode(env,row.id,c.token,codeHash,generation,c.hosted)
   await deliverSmsCode(env,row.id,c.token,code,runId,clientLocale(row),c.hosted)
  }else{
   await atomic(env,c,[db.prepare('UPDATE p_shares SET code_hash=?,code_expires=?,code_attempts=0,code_generation=?,code_sent_at=?,code_method=?,code_scope=? WHERE token=?').bind(codeHash,at+600000,generation,at,method,scope,c.token),queueMail(env,row.id,row.clientEmail,...codeMail(code,row.title,clientLocale(row)),null,null,mailId)],'s.code_generation=? AND s.code_generation<10 AND (s.code_sent_at IS NULL OR s.code_sent_at<=?)',[share.code_generation,at-60000],!c.hosted)
   await dispatchMail(env,row.id)
   const sent=await db.prepare('SELECT held_reason FROM p_mail WHERE id=?').bind(mailId).first<{held_reason:string|null}>()
   need(!isRefused(sent?.held_reason),'The verification code could not be emailed to you. Contact the sender.',409)
  }
  return{message:method==='SMS code'?'Verification code sent by text.':'Verification code queued for your email.'}
 }
 if(name==='code.verify'){
  const code=text(p.code,'the six-digit code',6),scope=c.hosted?.session.step??null
  need(/^\d{6}$/.test(code),'Enter the six-digit code')
  const byOwner=share.code_method===ownerCode,emailOff=noCode(env,c,await codeMethod(env,c))
  // The owner's code stands in for email only while email is off, and only opens an offer that is still open.
  need(share.code_scope===scope&&(!c.hosted||c.hosted.method===share.code_method)&&(!byOwner||emailOff&&row.status==='sent')&&share.code_hash&&share.code_expires>at&&share.code_attempts<5,
   emailOff?'Code expired, was used, or reached its attempt limit. Ask the person who gave you this link for a new code.':'Code expired, was used, or reached its attempt limit. Request another code.',401)
  const correct=await hash(`${env.SESSION_SECRET}:${share.token}:${share.code_generation}:${code}`)===share.code_hash,session=secret()
  const markVerified=c.hosted?[
    db.prepare('UPDATE p_hosted_signing SET verification_method=?,verified_at=?,code_generation=? WHERE device_hash=? AND step=?').bind(share.code_method,at,share.code_generation,c.hosted.session.device_hash,scope),
    db.prepare('UPDATE p_shares SET code_hash=NULL WHERE token=?').bind(c.token),
   ]:[db.prepare('UPDATE p_shares SET code_hash=NULL,session_hash=?,session_expires=?,session_method=?,session_verified_at=? WHERE token=?').bind(await hash(session),at+86400000,share.code_method,at,c.token)]
  await atomic(env,c,correct?[...markVerified,db.prepare("UPDATE p_mail SET body='Verification code consumed' WHERE proposal_id=? AND recipient=? AND subject IN (SELECT value FROM json_each(?))").bind(row.id,row.clientEmail,JSON.stringify(codeSubjects))]:[db.prepare('UPDATE p_shares SET code_attempts=code_attempts+1 WHERE token=?').bind(c.token)],'s.code_scope IS ? AND s.code_hash=? AND s.code_attempts=? AND s.code_attempts<5 AND s.code_expires>?',[scope,share.code_hash,share.code_attempts,at],!c.hosted,share.code_method==='SMS code')
  need(correct,'Incorrect verification code',401)
  if(c.hosted)return {message:'Code verified. Review and sign the proposal.'}
  return{message:c.progress?'Mailbox verified. Review your recipient role below.':row.status==='accepted'?'Verification complete. Review your signed proposal below.':byOwner?isUnpriced(row)?'Code accepted. Review the document and sign.':'Code accepted. Choose your option and accept.':share.code_method==='SMS code'?'Text code verified. Choose your option and accept.':isUnpriced(row)?'Email verified. Review the document and sign.':'Email verified. Choose your option and accept.',cookie:`${cookieName}=${session}; Path=/p/${c.token}; HttpOnly; SameSite=${c.embedded&&env.AUTH_ORIGIN.startsWith('https:')?'None':'Strict'}; Max-Age=86400${env.AUTH_ORIGIN.startsWith('https:')?'; Secure':''}`}
 }
 if(name==='accept'){
  if(c.progress)return multiRecipientAccept(env,c,p,at)
  need(c.verified,'Verify your email before accepting',401);const a=await db.prepare('SELECT a.*,f.method AS verification_method FROM p_acceptances a LEFT JOIN p_signature_facts f ON f.proposal_id=a.proposal_id WHERE a.proposal_id=?').bind(row.id).first<any>()
  if(a){
   if(!c.hosted)await recordAudit(db,{id:row.client_id,role:'client'},'proposal.accept.replay',row.id)
   return{acceptance:acceptanceView(a)}
  }
  need(!c.expiry.expired,'This proposal has expired. Ask the firm to reopen it.',409)
  need(!(await electronicState(db,row,share)).blocked,'Electronic consent is withdrawn. Request paper or give fresh electronic consent before signing.',409)
  need(p.consent===true||['on','yes'].includes(String(p.consent)),'Confirm that you accept this proposal');const signer=signerName(c,p.name),{option,deposit,frozen}=acceptanceTerms(row,p.optionId,p,at)
  await nameFirm(env,frozen)
  const signatureMark=await adoptSignature(p),fieldValues=acceptanceFields(frozen.document,p,signer,undefined,undefined,Boolean(signatureMark))
  if(signatureMark)Object.assign(frozen,{signatureMark})
  const language=clientLocale(row);Object.assign(frozen,{language,electronicRecords:{disclosure:electronicDisclosure(language)}});const shownConsent=electronicConsent(language)+signingDecision(row);const policy=option?await collectionPolicy(db,row.id):undefined;if(policy?.enabled)Object.assign(frozen,{collectionPolicy:policy});if(fieldValues)Object.assign(frozen,{fieldValues})
  const {method,verifiedAt}=signatureMethod(c),verification=verificationGuard(c,at)
  await atomic(env,c,[...handBack(db,c),
   ...(c.hosted?[]:[auditStatement(db,{id:row.client_id,role:'client'},'proposal.accept',row.id,at)]),
   db.prepare('INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(row.id,row.revision,JSON.stringify(frozen),signer,row.clientEmail,option?.id??'',option?.cents??0,deposit,at,shownConsent,frozen.currency),db.prepare('INSERT INTO p_signature_facts(proposal_id,revision,method,verified_at,language,context) VALUES(?,?,?,?,?,?)').bind(row.id,row.revision,method,verifiedAt,language,JSON.stringify(c.signingContext)),db.prepare("UPDATE p_proposals SET status='accepted',version=version+1 WHERE id=?").bind(row.id),db.prepare('DELETE FROM p_negotiations WHERE proposal_id=?').bind(row.id),...archiveCompletion(db,row.id),...completionMailStatements(env,row.id),...completionSmsStatements(env,row.id)],`${verification.sql} AND ${electronicOpenSql} AND ${expiryOpenSql('p')} AND ?>=MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))`,[...verification.values,at,discountDeadline(option?[option]:[]),at],false,(c.hosted?c.hosted.method:method)==='SMS code');await dispatchMail(env,row.id);await queueCompletionSms(env,row.id);await flushSms(env);return{message:policy?.enabled&&policy.completion==='required'&&deposit>0?'Your signature is retained. Complete the deposit payment below.':option?'Proposal accepted. Your agreed version is frozen.':'Document signed. Your agreed revision is frozen.'}
 }
 fail('Unknown client action',404)
}

/** Each signature serializes on the offer version, so two parallel submissions
 * cannot complete a partial set or accept different package choices. */
async function multiRecipientAccept(env:Bindings,c:Awaited<ReturnType<typeof clientContext>>,p:Record<string,unknown>,at:number){
 const db=env.DB,{row,share}=c,progress=c.progress!
 need(c.verified,'Verify your own mailbox before signing',401)
 const recipient=progress.recipient
 need(requiredRecipient(recipient),'This recipient cannot sign',403)
 need(!c.expiry.expired,'This proposal has expired. Ask the firm to reopen it.',409)
 if(recipient.role==='countersigner')need(await db.prepare("SELECT 1 FROM oa_operators WHERE lower(email)=? AND role='owner' AND status='active'").bind(row.clientEmail.toLowerCase()).first(),'Only the current owner countersigns',403)
 const prior=await recipientSignatures(db,row.id,row.revision)
 need(!prior.some(s=>s.voided_at),'These signatures were voided. Ask for a new revision.',409)
 // A recipient's decision can precede completion by several signing groups.
 const actor={id:row.id+':'+row.revision+':'+recipient.id,role:'recipient'}
 const decision=recipient.role==='approver'?'recipient.approve':'recipient.sign'
 if(prior.some(s=>s.slot_id===recipient.id)){
  if(!c.hosted)await recordAudit(db,actor,row.status==='accepted'?'proposal.accept.replay':decision+'.replay',row.id)
  return {message:'Your decision is already retained.'}
 }
 need(row.status==='sent','This agreement is already complete',409)
 need(progress.ready,'Wait for the preceding signing group to finish',409)
 need(!(await electronicState(db,row,share)).blocked,'Electronic consent is withdrawn. Request paper or give fresh electronic consent before signing.',409)
 need(p.consent===true||['on','yes'].includes(String(p.consent)),'Confirm your decision')
 const signer=signerName(c,p.name),{option,deposit,frozen}=acceptanceTerms(row,p.optionId,p,at)
 await nameFirm(env,frozen)
 if(row.customerEmail)Object.assign(frozen,{clientEmail:row.customerEmail})
 const language=clientLocale(row),consent=electronicConsent(language)+signingDecision(row,recipient.role==='approver')
 const signatureMark=await adoptSignature(p,recipient.role!=='approver')
 const fieldValues=acceptanceFields(frozen.document,p,signer,recipient.id,progress.clientSlot,Boolean(signatureMark))
 if(fieldValues)Object.assign(frozen,{fieldValues})
 const choice=option?{optionId:option.id,totalCents:option.cents,depositCents:deposit,items:frozen.selection?.items??[]}:null
 const previous=prior.length?JSON.parse(prior[0].snapshot):null
 need(!previous||JSON.stringify(previous.choice)===JSON.stringify(choice),'All recipients must sign the same package and quantities',409)
 const content=previous?.content??frozen,plan=recipientPlan(row)
 const complete=plan.filter(requiredRecipient).every(r=>r.id===recipient.id||prior.some(s=>s.slot_id===r.id))
 const invitations=c.publicSubmission&&row.revision===1&&recipient.id===progress.clientSlot
  ? await deferredPublicInvitations(env,row,recipient.id,at)
  : []
 const evidence={context:c.signingContext,language,...(signatureMark?{signatureMark}:{}),disclosure:electronicDisclosure(language),content:{...content,...(fieldValues?{fieldValues}:{fieldValues:{}})},choice}
 const {method,verifiedAt}=signatureMethod(c),verification=verificationGuard(c,at)
 const writes=[
  ...handBack(db,c),
  ...(c.hosted?[]:[auditStatement(db,actor,decision,row.id,at)]),
  db.prepare('INSERT INTO p_recipient_signatures(proposal_id,revision,slot_id,role,name,email,signed_at,method,verified_at,consent,snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(row.id,row.revision,recipient.id,recipient.role,signer,row.clientEmail,at,method,verifiedAt,consent,JSON.stringify(evidence)),
  db.prepare("UPDATE p_proposals SET version=version+1"+(complete?",status='accepted'":"")+" WHERE id=?").bind(row.id),
  ...invitations,
 ]
 if(complete){
  if(!c.hosted)writes.push(auditStatement(db,{id:row.client_id,role:'client'},'proposal.accept',row.id,at))
  const first=prior.find(s=>s.role==='signer')??{name:signer,email:row.clientEmail,method,verified_at:verifiedAt,consent,snapshot:JSON.stringify(evidence)}
  const signatures=prior.map(s=>{
   const saved=JSON.parse(s.snapshot)
   return {...saved.context,...(saved.language?{language:saved.language}:{}),...(saved.disclosure?{disclosure:saved.disclosure}:{}),...(saved.signatureMark?{signatureMark:saved.signatureMark}:{}),name:s.name,email:s.email,role:s.role,slotId:s.slot_id,signedAt:s.signed_at,method:s.method,verifiedAt:s.verified_at,consent:s.consent}
  })
  signatures.push({...c.signingContext,language,disclosure:evidence.disclosure,...(signatureMark?{signatureMark}:{}),name:signer,email:row.clientEmail,role:recipient.role,slotId:recipient.id,signedAt:at,method,verifiedAt,consent})
  const policy=option?await collectionPolicy(db,row.id):undefined
  const combinedFields=Object.assign({},...prior.map(s=>JSON.parse(s.snapshot).content.fieldValues??{}),fieldValues??{})
  const final={...content,recipient_plan:plan,...(Object.keys(combinedFields).length?{fieldValues:combinedFields}:{}),signatures,...(policy?.enabled?{collectionPolicy:policy}:{})}
  writes.push(db.prepare('INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(row.id,row.revision,JSON.stringify(final),first.name,first.email,option?.id??'',option?.cents??0,deposit,at,first.consent,content.currency),
   db.prepare('INSERT INTO p_signature_facts(proposal_id,revision,method,verified_at,language,context) VALUES(?,?,?,?,?,?)').bind(row.id,row.revision,first.method,first.verified_at,signatures.find(s=>s.role==='signer')?.language??null,JSON.stringify(JSON.parse(first.snapshot).context??null)),
   db.prepare('DELETE FROM p_negotiations WHERE proposal_id=?').bind(row.id),...completionMailStatements(env,row.id))
 }
 const ownerGuard=recipient.role==='countersigner'?" AND EXISTS(SELECT 1 FROM oa_operators WHERE lower(email)=? AND role='owner' AND status='active')":''
 await atomic(env,c,writes,'p.version=? AND s.slot_id=? AND '+verification.sql+' AND '+electronicOpenSql+' AND '+expiryOpenSql('p')+' AND ?>=MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))'+ownerGuard,[row.version,recipient.id,...verification.values,at,discountDeadline(option?[option]:[]),at,...(ownerGuard?[row.clientEmail.toLowerCase()]:[])])
 if(complete||invitations.length)await dispatchMail(env,row.id)
 return {message:complete?(option?'Proposal accepted. Every required signature is retained.':'Document signed. Every required signature is retained.'):recipient.role==='approver'?'Your approval is retained. Waiting for the remaining recipients.':'Your signature is retained. Waiting for the remaining recipients.'}
}
