import type { Bindings } from '../auth.server'
import { approvalPlan } from './approvals'
import { unfilledVariables } from './api/variables'
import { bindDocument, documentOf, fieldSlot } from './documents/blocks'
import { discountDeadline } from './discounts'
import { currentTime, calendarDate, expiryDeadline, startOfDate } from './expiry-time'
import { invitationMail } from './invitation-mail'
import { dispatchMail } from './mail'
import { commit, email, exact, need, proposal, secret, snapshot, text, type Actor } from './model'
import { recipientInvitations, recipientPlan, requiredRecipient } from './recipients'
import { installationZone } from './reports/report-state'
import { companyTax, hasTaxable, optionTax } from './taxes'
import { ownTemplate, templateDraft } from './templates'
import { resolveTemplateDelivery } from './workspace'

interface Publication {
 template_id: string
 token: string
 template_version: number
 review_id: string
 review_version: number
 policy_version: number
 owner_id: string
 owner_email: string
 signer_slot: string | null
 submission_cap: number
 submissions: number
 expires_at: number
 disabled_at: number | null
}

const policyVersion = 'COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)'
const clock = "MAX(CAST(strftime('%s','now') AS INTEGER)*1000,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0))"
const currentPublication = `
 l.disabled_at IS NULL AND l.expires_at>${clock} AND l.submissions<l.submission_cap
 AND l.template_version=t.version AND l.policy_version=${policyVersion}
 AND EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=l.owner_id AND o.role='owner' AND o.status='active' AND lower(o.email)=l.owner_email)
 AND EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=l.review_id AND p.version=l.review_version AND p.status IN ('draft','approved'))
`
const unavailable = 'This public signing link is no longer available.'

export async function publicSigningCommand(env: Bindings, actor: Actor, action: string, input: Record<string, unknown>) {
 need(actor.role==='owner','Only the owner manages public signing links',403)
 const db=env.DB,at=await currentTime(db),templateId=text(input.id,'a template')
 if(action==='template.public.disable'){
  const token=text(input.token,'the public link',64)
  await commit(db,actor,[db.prepare('UPDATE p_public_signing_links SET disabled_at=COALESCE(disabled_at,?) WHERE template_id=? AND token=?').bind(at,templateId,token)],true,{
   sql:'EXISTS(SELECT 1 FROM p_public_signing_links WHERE template_id=? AND token=?)',values:[templateId,token],
  })
  return {id:templateId}
 }
 need(action==='template.public.publish','Unknown public signing action',404)
 const template=await ownTemplate(db,actor,templateId,true)
 exact(template,input)
 need(input.consent===true||input.consent==='yes','Confirm the reviewed template can be shared publicly')
 const cap=Number(input.cap)
 need(/^\d+$/.test(String(input.cap))&&Number.isSafeInteger(cap)&&cap>=1&&cap<=10000,'Choose a submission cap from 1 to 10,000')
 const expiry=startOfDate(calendarDate(input.expiresOn),await installationZone(db))
 need(expiry>at,'Choose a future link expiry date')

 const content=JSON.parse(template.snapshot),document=documentOf(content),plan=recipientPlan(content)
 need(content.currency==='USD'&&content.options?.length&&!content.importedContent&&!document.merge&&!unfilledVariables(content).length,
  'Save a priced USD template with all offer text and prices filled before publishing',409)
 need(!optionTax(content.options)&&!(await companyTax(db,at)).current,'Public signing does not calculate VAT or GST. Send this offer to a named client instead.',409)
 need(!hasTaxable(content.options),'Public signing currently requires pricing without address-based sales tax',409)
 need((await resolveTemplateDelivery(db,template)).expiry.mode!=='date',
  'Set a template expiry period or choose no proposal expiry before publishing',409)
 need(discountDeadline(content.options)>=expiry,'Set the link to expire before the offered discount ends',409)
 const signer=plan.length?plan.find(r=>r.id===input.signerSlot&&r.role==='signer'):undefined
 need(!plan.length||signer,'Choose the public signer role')
 const fixed=plan.filter(r=>r!==signer)
 need(fixed.every(r=>r.email&&(r.role!=='countersigner'||r.email===actor.email.toLowerCase())),
  'Keep a fixed mailbox for each other role and use the current owner for countersigning')
 need(!signer||fixed.every(r=>!requiredRecipient(r)||r.group>signer.group),'Place the public signer before the other required recipients')
 for(const block of document.blocks.filter(b=>b.type==='field'||b.type==='signature')){
  const slot=fieldSlot(block,signer?.id)
  need(block.recipientRole==='slot'?plan.some(r=>r.id===slot&&requiredRecipient(r)):Boolean(signer)||!plan.length,
   'Assign '+block.title+' to a signing or approval role')
 }

 const review=await proposal(db,input.reviewId)
 const reviewSource=await db.prepare('SELECT 1 FROM p_template_sources WHERE proposal_id=? AND template_id=? AND template_version=?')
  .bind(review.id,template.id,template.version).first()
 const reviewed={...review,client_locale:undefined}
 const expected={...content,id:review.id,revision:1,client_id:review.client_id,document:bindDocument(content.document,review.client_id)}
 need(reviewSource&&review.revision===1&&JSON.stringify(snapshot(reviewed))===JSON.stringify(snapshot(expected))&&['draft','approved'].includes(review.status),
  'Choose an unchanged review draft started from this template version',409)
 const approval=await approvalPlan(db,review,actor)
 need(approval.complete,'Approve the template review under the current proposal approval policy before publishing',409)

 const token=secret()
 await commit(db,actor,[db.prepare(`
  INSERT INTO p_public_signing_links(template_id,token,template_version,review_id,review_version,policy_version,owner_id,owner_email,signer_slot,submission_cap,expires_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(template_id) DO UPDATE SET token=CASE WHEN disabled_at IS NULL THEN p_public_signing_links.token ELSE excluded.token END,
   template_version=excluded.template_version,review_id=excluded.review_id,review_version=excluded.review_version,policy_version=excluded.policy_version,
   owner_id=excluded.owner_id,owner_email=excluded.owner_email,signer_slot=excluded.signer_slot,
   submissions=CASE WHEN disabled_at IS NULL THEN submissions ELSE 0 END,
   submission_cap=excluded.submission_cap,expires_at=excluded.expires_at,disabled_at=NULL
 `).bind(template.id,token,template.version,review.id,review.version,approval.policyVersion,actor.id,actor.email.toLowerCase(),signer?.id??null,cap,expiry)],true,{
  sql:`EXISTS(SELECT 1 FROM p_personal_templates WHERE id=? AND version=?) AND EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=?)
   AND ${policyVersion}=? AND ?>${clock}`,
  values:[template.id,template.version,review.id,review.version,approval.policyVersion,expiry],
 })
 const published=await db.prepare('SELECT token FROM p_public_signing_links WHERE template_id=?').bind(template.id).first<{token:string}>()
 return {id:template.id,path:'/forms/'+published!.token}
}

export async function openSigningForm(db: D1Database, token: string) {
 const link=await db.prepare(`SELECT l.*,t.snapshot FROM p_public_signing_links l
  JOIN p_personal_templates t ON t.id=l.template_id WHERE l.token=? AND ${currentPublication}`)
  .bind(token).first<Publication & {snapshot:string}>()
 need(link,unavailable,410)
 return link
}

export async function submitSigningForm(env: Bindings, token: string, input: Record<string, unknown>) {
 const db=env.DB,link=await openSigningForm(db,token)
 need(Object.keys(input).every(key=>['name','email','company'].includes(key)),'Only name, email and company can be submitted')
 const name=text(input.name,'your full name'),mailbox=email(input.email),company=text(input.company,'your company')
 const actor:Actor={id:link.owner_id,email:link.owner_email,role:'owner'}
 const template=await db.prepare('SELECT * FROM p_personal_templates WHERE id=? AND version=?').bind(link.template_id,link.template_version).first<any>()
 need(template,unavailable,410)
 const review=await proposal(db,link.review_id),content=JSON.parse(link.snapshot),at=await currentTime(db)
 const roles=recipientPlan(content),signer=roles.find(r=>r.id===link.signer_slot)
 const plan=signer?[{...signer,email:mailbox},...roles.filter(r=>r!==signer)]:[]
 need(new Set(plan.map(r=>r.email)).size===plan.length,'Use a mailbox distinct from the other assigned recipients')
 const prior=await db.prepare('SELECT id FROM p_clients WHERE email=?').bind(mailbox).first<{id:string}>()
 const clientId=prior?.id??crypto.randomUUID(),id=crypto.randomUUID()
 // Anyone can type a mailbox here, so one that has not signed gets at most three invitations a day from this form.
 const room={sql:`(SELECT COUNT(*) FROM p_public_signing_submissions s JOIN p_proposals p ON p.id=s.proposal_id
  WHERE s.review_id=? AND p.client_id=? AND p.status='sent' AND p.created_at>?)<3`,values:[link.review_id,clientId,at-86400000]}
 need(await db.prepare('SELECT 1 WHERE '+room.sql).bind(...room.values).first(),'This mailbox already has three invitations from today. Open the newest one, or try again tomorrow.',429)
 const draft=await templateDraft(db,actor,template,signer?{...content,recipient_plan:plan}:content,id,clientId,content.title,at)
 const invitation=await recipientInvitations(env,actor,{},draft.row,at,signer?.id)
 const share=secret(),expiry=draft.expiry,deadline=expiryDeadline(expiry.mode,expiry.period_days,expiry.expires_on,at,expiry.time_zone)
 const writes=[
  db.prepare('UPDATE p_public_signing_links SET submissions=submissions+1 WHERE token=?').bind(token),
  db.prepare('INSERT INTO p_clients(id,name,email) VALUES(?,?,?) ON CONFLICT(email) DO NOTHING').bind(clientId,name,mailbox),
  db.prepare('INSERT INTO p_guard(ok) VALUES(EXISTS(SELECT 1 FROM p_clients WHERE id=? AND email=?))').bind(clientId,mailbox),
  ...draft.writes,
  db.prepare('INSERT INTO p_public_signing_submissions(proposal_id,review_id,name,company) VALUES(?,?,?,?)').bind(id,review.id,name,company),
  db.prepare("UPDATE p_proposals SET status='sent',version=version+1,approved_by=?,approved_at=? WHERE id=?").bind(review.approved_by,review.approved_at,id),
  db.prepare('UPDATE p_expiry SET sent_at=?,expires_on=?,deadline_at=?,owner_id=? WHERE proposal_id=?').bind(at,deadline.expiresOn,deadline.deadlineAt,actor.id,id),
  db.prepare(`INSERT INTO p_approvals(id,proposal_id,revision,actor_id,approved_at)
   SELECT lower(hex(randomblob(16))),?,revision,actor_id,approved_at FROM p_approvals WHERE proposal_id=? AND revision=1`).bind(id,review.id),
  db.prepare(`INSERT INTO p_approval_decisions(id,proposal_id,revision,plan,step,actor_id,approver_index,decision,note,occurred_at)
   SELECT lower(hex(randomblob(16))),?,revision,plan,step,actor_id,approver_index,decision,note,occurred_at
   FROM p_approval_decisions WHERE proposal_id=? AND revision=1`).bind(id,review.id),
  ...(invitation?.writes??[
   db.prepare('INSERT INTO p_shares(proposal_id,revision,token,recipient) VALUES(?,1,?,?)').bind(id,share,mailbox),
   ...await invitationMail(env,actor,{},draft.row,mailbox,env.AUTH_ORIGIN+'/p/'+share,at),
  ]),
  db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,'unidentified','invitation','public-signing.submit',?,?)")
   .bind(crypto.randomUUID(),id,at),
 ]
 try{
  await commit(db,actor,writes,true,{
   sql:`EXISTS(SELECT 1 FROM p_public_signing_links l JOIN p_personal_templates t ON t.id=l.template_id
    WHERE l.token=? AND l.template_version=? AND l.review_id=? AND l.review_version=? AND l.signer_slot IS ? AND ${currentPublication})
    AND ?>=${clock} AND ${room.sql}`,
   values:[token,link.template_version,link.review_id,link.review_version,link.signer_slot,discountDeadline(content.options),...room.values],
  })
 }catch(error){
  if((error as {status?:number}).status===409)await openSigningForm(db,token)
  throw error
 }
 await dispatchMail(env,id)
}
