import { operatorAuth, type Bindings } from '../auth.server'
import { actorById, principal } from './credentials'
import { downloadAttachment, copyAttachments } from './attachments'
import { selectedContent } from './conditional'
import { fixedPagePreview } from './documents/import-export'
import { documentMedia } from './documents/media'
import { currentTime, expiryFor, expiryOpenSql } from './expiry'
import { clearHostedStep, deviceHandoff, handoffRedirect, hostedCookie, hostedLifetime, hostedPath, type HostedSession } from './hosted-session'
import { commit, exact, hash, need, secret, snapshot, text, type Actor } from './model'
import { isHeld } from './open-offer'
import { permitted, senders } from './permissions'
import { nextHostedRecipient, recipientContent, recipientPlan } from './recipients'
import { signerMethod } from './signer-methods'
import { acceptanceView, clientCommand, clientContext, hostedClientView } from './signing'
import { mailOff } from '../mail.server.mjs'
import { collectionView } from './collection'
import { agreementArtifact } from './documents/agreement'
import { clientLocale } from './locales'
import { refusedSql } from './mail-outcome'
import { installationZone } from './reports/report-state'
import { renderClient } from './ui/client'
import { document } from './ui/shell'
import { signedHere } from './ui/signed-here'
import { escape, panel, type Feedback } from './ui/shared'

const audit=(db:D1Database,actor:Actor,action:string,id:string,at:number)=>db.prepare(
 'INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)'
).bind(crypto.randomUUID(),actor.id,actor.role,action,id,at)

const signIn='/signin?returnTo='+encodeURIComponent(hostedPath)
const handoffForm=(action:string,label:string)=>`<form method="post" action="${hostedPath}/${action}"><button>${escape(label)}</button></form>`

function handBackPage(contents:string,feedback?:Feedback,signed=''){
 return document('Hand the device back',signed+panel('Workspace locked',contents),{client:true,handoff:true,feedback,status:feedback?.status})
}
const signInLink= '<p><a class="button-link secondary" href="'+signIn+'">Sign in to return to the workspace</a></p>'

/** What was just accepted, for the person still holding the device. */
async function signedOffer(env:Bindings,row:any){
 const db=env.DB
 const a=await db.prepare('SELECT a.*,f.method AS verification_method FROM p_acceptances a LEFT JOIN p_signature_facts f ON f.proposal_id=a.proposal_id AND f.revision=a.revision WHERE a.proposal_id=?').bind(row.id).first<any>()
 need(a,'This proposal has no recorded acceptance',409)
 const frozen=JSON.parse(a.snapshot),accepted=acceptanceView(a,frozen)
 const refused=await db.prepare(`SELECT 1 FROM p_completion_mail c JOIN p_mail m ON m.id=c.mail_id WHERE c.proposal_id=? AND c.party<>'firm' AND ${refusedSql()} LIMIT 1`).bind(row.id).first()
 return signedHere({locale:clientLocale(row),currency:accepted.currency,timeZone:await installationZone(db),accepted,
  optionLabel:frozen.options?.find((option:any)=>option.id===a.option_id)?.label,
  waitingForPayment:!(await collectionView(db,row.id,a)).complete,files:Boolean(a.verification_method),copyNotSent:Boolean(refused)})
}

async function start(env:Bindings,request:Request,input:Record<string,unknown>){
 const db=env.DB,host=await principal(request,env)
 need(senders.includes(host.role),'Only a proposal sender can host signing',403)
 const row=await permitted(db,host,input.id,'send'),native=await operatorAuth(env).getSession(request)
 exact(row,input)
 need(native&&native.operator.id===host.id,'Sign in to host signing',401)
 need(row.status==='sent'&&!(await expiryFor(db,row)).expired,'Send the current proposal before hosting signing',409)
 need(!await isHeld(db,row.id),'Signing on this revision was stopped. Send the new revision, or a fresh client link if none is waiting, before hosting signing.',409)
 const publicName=await db.prepare('SELECT name FROM p_public_signing_submissions WHERE proposal_id=?').bind(row.id).first<string>('name')
 const singleSignerName=recipientPlan(row).length?null:publicName??(input.signerName
  ?text(input.signerName,'the name of the person signing',200)
  :await db.prepare('SELECT name FROM p_clients WHERE id=?').bind(row.client_id).first<string>('name'))
 const requireMailbox=Boolean(publicName)||input.requireMailbox==='yes'||input.requireMailbox===true
 // Refuse before the workspace locks: a code that cannot be sent would strand the signer on this device.
 need(!mailOff(env)||!requireMailbox||!publicName&&!recipientPlan(row).length&&await signerMethod(db,row.id,row.revision)==='SMS code',
  publicName?'This client came from a public form, so they need an emailed code to sign here, and email is off. Record a signed copy, or turn on email.'
   :'Email is off, so signers cannot get an emailed code. Start in-person signing without requiring one, or turn on email.',409)
 const device=secret(),at=Date.now(),logical=await currentTime(db)
 await commit(db,host,[
  db.prepare('DELETE FROM p_hosted_signing WHERE started_at<=?').bind(at-86400000),
  db.prepare('INSERT INTO p_hosted_signing(device_hash,proposal_id,revision,host_id,started_at,require_mailbox,single_signer_name) VALUES(?,?,?,?,?,?,?)')
   .bind(await hash(device),row.id,row.revision,host.id,at,Number(requireMailbox),singleSignerName),
  db.prepare('UPDATE oa_sessions SET revoked_at=? WHERE id=?').bind(at,native.id),
  audit(db,host,'hosted-signing.start',row.id,at),
 ],false,{sql:`EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=? AND p.version=? AND p.status='sent' AND ${expiryOpenSql('p')})
  AND EXISTS(SELECT 1 FROM oa_sessions WHERE id=? AND operator_id=? AND revoked_at IS NULL AND expires_at>?)`,
  values:[row.id,row.version,logical,native.id,host.id,at]})
 return handoffRedirect(hostedPath,hostedCookie(env,device))
}

async function openHostedOffer(env:Bindings,session:HostedSession){
 const host=await actorById(env.DB,session.host_id)
 need(host&&senders.includes(host.role),'This signing session is no longer available',409)
 const row=await permitted(env.DB,host,session.proposal_id,'send')
 need(session.started_at>Date.now()-hostedLifetime,'This signing session expired',409)
 need(row.revision===session.revision&&['sent','accepted'].includes(row.status)&&!(await expiryFor(env.DB,row)).expired,
  'This proposal revision is no longer open for signing',409)
 return {host,row}
}

async function advance(env:Bindings,session:HostedSession,host:Actor,row:any,slotId:string){
 const db=env.DB,at=await currentTime(db)
 const invitation=await db.prepare('SELECT token FROM p_shares WHERE proposal_id=? AND revision=? AND slot_id=?')
  .bind(row.id,row.revision,slotId).first<{token:string}>()
 need(invitation,'This invitation is no longer available',409)
 await commit(db,host,[
  db.prepare('UPDATE p_hosted_signing SET step=?,slot_id=?,invitation_hash=? WHERE device_hash=?')
   .bind(crypto.randomUUID(),slotId,await hash(invitation.token),session.device_hash),
 ],false,{sql:`EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=? AND p.version=? AND p.status='sent' AND ${expiryOpenSql('p')})
  AND EXISTS(SELECT 1 FROM p_shares WHERE token=?) AND EXISTS(SELECT 1 FROM p_hosted_signing WHERE device_hash=? AND step IS NULL AND started_at>?)`,
  values:[row.id,row.version,at,invitation.token,session.device_hash,Date.now()-hostedLifetime]})
 return handoffRedirect()
}

async function returnToWorkspace(env:Bindings,session:HostedSession,request:Request){
 const native=await operatorAuth(env).getSession(request)
 if(!native||native.operator.id!==session.host_id||native.createdAt<session.started_at||native.kind==='review')return null
 if(new URL(request.url).pathname!==hostedPath+'/finish')
  return handBackPage('<p>You’re signed in again. Return to the proposal to end this handoff.</p>'+handoffForm('finish','Return to proposal'))
 const db=env.DB
 const result=await db.prepare(`DELETE FROM p_hosted_signing WHERE device_hash=?
  AND EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id AND o.version=s.operator_version
   WHERE s.id=? AND s.operator_id=p_hosted_signing.host_id AND s.revoked_at IS NULL AND s.expires_at>? AND o.status='active')`)
  .bind(session.device_hash,native.id,Date.now()).run()
 need(result.meta.changes===1,'Sign in again to unlock the workspace',409)
 return handoffRedirect('/app/proposal?id='+encodeURIComponent(session.proposal_id),hostedCookie(env,''))
}

export async function hostedSigningResponse(env:Bindings,request:Request,readBody:()=>Promise<Record<string,unknown>>){
 const url=new URL(request.url),path=url.pathname,post=request.method==='POST'
 const session=await deviceHandoff(env,request)
 if(!session){
  if(path===hostedPath+'/start'&&post){
   try{return await start(env,request,await readBody())}
   catch(error){const feedback=hostedFeedback(error);return document('Could not start in-person signing','<p><a href="/app">Return to proposals</a></p>',{feedback,status:feedback.status})}
  }
  return handoffRedirect('/signin?returnTo=%2Fapp')
 }
 const signedFile=path===hostedPath+'/agreement.pdf'||path===hostedPath+'/certificate.pdf'
 if(!signedFile&&![hostedPath,hostedPath+'/start',hostedPath+'/next',hostedPath+'/action',hostedPath+'/finish'].includes(path)&&!/^\/hosted-signing\/(media|attachments)\/[\w-]+$/.test(path))
  return handBackPage(signInLink,{error:'Signing page not found',status:404})
 let context:Awaited<ReturnType<typeof clientContext>>|undefined
 try{
  if(path===hostedPath+'/finish')need(post,'Use the return-to-proposal form',405)
  const returned=await returnToWorkspace(env,session,request)
  if(returned)return returned
  need(path!==hostedPath+'/finish','The host must sign in again to unlock the workspace',403)
  const {host,row}=await openHostedOffer(env,session)
  if(row.status==='accepted'){
   need(!post,'The agreement is already signed',409)
   if(signedFile)return await agreementArtifact(env,row.id,path.split('/').at(-1)!,{actor:host})
   return handBackPage('<p>All required signatures are retained.</p>'+signInLink,undefined,await signedOffer(env,row))
  }
  need(!signedFile,'The signed agreement is ready once every required signature is retained',409)
  if(!session.step){
   const next=await nextHostedRecipient(env.DB,row,host)
   if(post){
    need(path===hostedPath+'/next'&&next,'No signer is ready for handoff',409)
    return await advance(env,session,host,row,next.id)
   }
   return handBackPage((next?'<p>When '+escape(next.name??session.single_signer_name??'the next signer')+' has the device, open their signing step.</p>'
    +handoffForm('next','Continue to signer'):'<p>The remaining recipients can sign from their invitations.</p>')+signInLink)
  }
  const share=await env.DB.prepare('SELECT token FROM p_shares WHERE proposal_id=? AND revision=? AND slot_id=?')
   .bind(row.id,row.revision,session.slot_id).first<{token:string}>()
  need(share&&await hash(share.token)===session.invitation_hash,'This invitation changed. Sign in again to restart the handoff.',409)
  const hostName=await env.DB.prepare('SELECT display_name FROM oa_operators WHERE id=?').bind(host.id).first<string>('display_name')
  const plan=recipientPlan(row),recipientSlot=plan.length?session.slot_id:null
  const sms=recipientSlot
   ? await env.DB.prepare('SELECT 1 FROM p_hosted_sms_choices WHERE proposal_id=? AND slot_id=?').bind(row.id,recipientSlot).first()
   : await signerMethod(env.DB,row.id,row.revision)==='SMS code'
  const publicSubmission=await env.DB.prepare('SELECT 1 FROM p_public_signing_submissions WHERE proposal_id=?').bind(row.id).first()
  const method=publicSubmission?'mailbox code':sms?'SMS code':session.require_mailbox||plan.some(r=>r.id===session.slot_id&&r.role==='countersigner')?'mailbox code':null
  const hosted={session,host,hostName:hostName??host.email,method,recipientSlot}
  const current=await clientContext(env,share.token,request,hosted)
  need(!current.progress||current.progress.ready&&!current.progress.signed,'This signing step changed. Sign in again to restart the handoff.',409)
  context=current
  if(post){
   const command=url.searchParams.get('name')??''
   need(path===hostedPath+'/action'&&['accept','recipient.approve','code.request','code.verify','records.request'].includes(command),'Signing action not found',404)
   const input=await readBody()
   need(input.step===session.step,'This signing step changed. Use the current handoff screen.',409)
   const result=await clientCommand(env,context,command,input)
   if(command==='accept'||command==='recipient.approve')return handoffRedirect()
   // Re-read proof after code verification and consent state after records requests.
   const updated=await deviceHandoff(env,request)
   need(updated?.step===session.step,'This signing step changed',409)
   const fresh=await clientContext(env,share.token,request,{...hosted,session:updated})
   return renderClient(await hostedClientView(env,fresh),'',{message:result?.message})
  }
  const file=path.match(/^\/hosted-signing\/(media|attachments)\/([\w-]+)$/)
  if(file){
   need(context.verified,'Verify the signing step before opening attachments or media',401)
   const selected=selectedContent(snapshot(row),context.optionId,context.selection?.items??[])
   if(file[1]==='media'){
    if(selected.document?.fixedPdf?.fileId===file[2])return await fixedPagePreview(env,recipientContent({...row,...selected},context.progress),true)
    return await documentMedia(env.DB,selected,file[2])
   }
   const attachment=copyAttachments(selected.attachments).find(f=>f.id===file[2])
   need(attachment,'Attachment not found',404)
   return await downloadAttachment(env.DB,attachment)
  }
  need(path===hostedPath,'Signing page not found',404)
  return renderClient(await hostedClientView(env,context),'')
 }catch(error){
  const feedback=hostedFeedback(error)
  if(context&&post)return renderClient(await hostedClientView(env,context),'',feedback)
  return handBackPage(signInLink,feedback)
 }
}

function hostedFeedback(error:unknown):Feedback{
 const status=(error as {status?:number})?.status??500
 if(status>=500)throw error
 return {error:(error as Error).message,status}
}
