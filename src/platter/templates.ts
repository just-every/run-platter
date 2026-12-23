import { templateNotices, saveTemplateNotices, editTemplateNotices, noticeSnapshots } from './notifications/settings'
import { currencyGuard, workspaceCurrency } from './currency-setting'
import { keepCompanyTax, optionTax, startingOptions, withoutTaxAddresses } from './taxes'
import { resolveVariables, editableVariableFields, unfilledVariableFields } from './variables'
import { proposalFields } from './commands'
import { proposalReferenceWrites } from './customization'
import { packageInputs, pricedOptions } from './pricing'
import { documentMediaIds } from './documents/media'
import { methodsInput, startingCollection } from './collection-policy'
import { documentOf, bindDocument } from './documents/blocks'
import { agentDeliveryDefaults } from './reminder-message-defaults'
import { assertTemplateLocks } from './section-locks'
import { folderGuard, resourceScope, resourceEditors, requireAudienceConsent } from './folders'
import { templateDefaults, resolveTemplateDelivery, dayList, defaultPaymentDays, workspaceDefaults } from './workspace'
import { depositShare } from './payment-terms'
import { saveTemplateCosts, startTemplateCosts } from './internal-pricing'
import type { Bindings } from '../auth.server'
import { starterTemplate } from './starter-templates'
import { copyAttachments, vendorDocuments } from './attachments'
import { currentTime } from './expiry'
import { commit, depositColumns, dollars, exact, need, proposal, snapshot, text, type Actor } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { installationZone } from './reports/report-state'
import { bindRecipientFields, checkRecipientFields, recipientPlan, type Recipient } from './recipients'

const activeOwnerMailbox = "SELECT lower(email) AS email FROM oa_operators WHERE role='owner' AND status='active' AND lower(email)=?"

async function templateCountersigner(db:D1Database,plan:Recipient[]){
 const slot=plan.find(r=>r.role==='countersigner'&&r.email)
 if(slot?.email&&await db.prepare(activeOwnerMailbox).bind(slot.email).first())return slot
 return undefined
}

interface PublicSigningSummary {
 template_id: string
 token: string
 template_version: number
 submission_cap: number
 submissions: number
 expires_at: number
 disabled_at: number | null
}

export async function templateState(db: D1Database, a: Actor) {
 need(['owner','admin','manager','sales','content_editor','agent','viewer','billing'].includes(a.role), 'Personal template access is required', 403)
 if(['viewer','billing'].includes(a.role))return []
 const access=resourceScope(a,'r'),rows=(await db.prepare("SELECT r.*,COALESCE(NULLIF(o.display_name,''),o.email) AS ownerName FROM p_personal_templates r JOIN oa_operators o ON o.id=r.owner_id WHERE (r.owner_id=? OR r.shared=1) AND "+access.sql+' ORDER BY r.updated_at DESC,r.id').bind(a.id,...access.values).all<any>()).results
 const search=(await db.prepare('SELECT file_id,content FROM p_attachment_search').all<any>()).results
 const locks=(await db.prepare('SELECT * FROM p_template_locks UNION ALL SELECT * FROM p_template_block_locks ORDER BY section').all<any>()).results
 const delivery=(await db.prepare('SELECT * FROM p_template_defaults').all<any>()).results
 const messages=(await db.prepare('SELECT * FROM p_template_reminder_messages').all<any>()).results
 const publications=a.role==='owner'?(await db.prepare('SELECT template_id,token,template_version,submission_cap,submissions,expires_at,disabled_at FROM p_public_signing_links').all<PublicSigningSummary>()).results:[]
 const reviews=a.role==='owner'?(await db.prepare(`SELECT s.template_id,s.template_version,p.id,c.name AS client
  FROM p_template_sources s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_clients c ON c.id=p.client_id
  JOIN p_personal_templates t ON t.id=s.template_id AND t.version=s.template_version
  WHERE p.revision=1 AND p.title=json_extract(t.snapshot,'$.title') AND p.status IN ('draft','approved')
  ORDER BY p.created_at DESC,p.id`).all<{template_id:string;template_version:number;id:string;client:string}>()).results:[]
 const notices=new Map(await Promise.all(rows.map(async row=>[row.id,await templateNotices(db,row.id)] as const)))
 return rows.map(row => ({...(a.role==='owner'?{publicSigning:publications.find(link=>link.template_id===row.id),publicationReviews:reviews.filter(review=>review.template_id===row.id)}:{}),noticeDefaults:notices.get(row.id),reminderTemplateId:messages.some(m=>m.template_id===row.id)?messages.find(m=>m.template_id===row.id).message_id:JSON.parse(delivery.find(d=>d.template_id===row.id)?.settings??'{}').reminderTemplateId??null,deliverySources:JSON.parse(row.delivery_sources),deliveryDefaults:a.role==='agent'?agentDeliveryDefaults(JSON.parse(delivery.find(d=>d.template_id===row.id)?.settings??'{}')):JSON.parse(delivery.find(d=>d.template_id===row.id)?.settings??'{}'),lockedSections:locks.filter(l=>l.template_id===row.id).map(l=>l.section), ...row, attachmentText:(JSON.parse(row.snapshot).attachments??[]).map((f:any)=>search.find(s=>s.file_id===f.id)?.content??'').join('\n'),snapshot:JSON.parse(row.snapshot), expiry: JSON.parse(row.expiry), suggestion_sections: JSON.parse(row.suggestion_sections) }))
}

/** A reviewed fixed-page move-in saves independent content, never approval or sending authority. */
export async function independentFixedTemplate(db:D1Database,a:Actor,row:any,name:string,at:number) {
 const {id:_id,client_id:_client,revision:_revision,...content}=snapshot(row)
 content.document=bindDocument(content.document)
 content.options=withoutTaxAddresses(content.options)
 const id=crypto.randomUUID(),serialized=JSON.stringify(content),mediaIds=documentMediaIds(documentOf(content))
 const savedExpiry=await db.prepare('SELECT mode,period_days,expires_on,time_zone,warning_days FROM p_expiry WHERE proposal_id=?').bind(row.id).first<any>()
 const expiry=savedExpiry??{mode:'never',period_days:null,expires_on:null,time_zone:await installationZone(db),warning_days:null}
 const writes=[db.prepare('INSERT INTO p_personal_templates(id,owner_id,name,version,snapshot,pdf_enabled,expiry,suggestion_sections,created_at,updated_at) VALUES(?,?,?,1,?,1,?,?,?,?)').bind(id,a.id,name,serialized,JSON.stringify(expiry),'[]',at,at),
  ...templateDefaults(db,row.id,id),...saveTemplateCosts(db,row.id,row.revision-1,id),
  db.prepare('INSERT INTO p_template_document_media(template_id,file_id) SELECT ?,file_id FROM p_document_media WHERE proposal_id=? AND file_id IN ('+mediaIds.map(()=>'?').join(',')+')').bind(id,row.id,...mediaIds)]
 return {id,snapshot:serialized,writes}
}

export async function ownTemplate(db: D1Database, a: Actor, id: unknown, editing=false) {
 need(!String(id).startsWith('starter:'), 'Start a draft to customize a built-in starter; save your changes as a personal template', 403)
 const row = await db.prepare('SELECT * FROM p_personal_templates WHERE id=?').bind(text(id, 'a template')).first<any>()
 need(row, 'Template not found', 404)
 need(row.shared===1?(!editing||resourceEditors.includes(a.role)):row.owner_id===a.id,'This template is unavailable for this action',403)
 await folderGuard(db,a,row.folder_id,'template')
 return row
}

export async function templateCommand(env: Bindings, a: Actor, name: string, input: Record<string, unknown>) {
 need(name === 'template.save' || name === 'template.start' || name === 'template.delivery', 'Unknown template command', 404)
 need(['owner','admin','manager','sales','content_editor'].includes(a.role) || (a.role === 'agent' && name === 'template.start'), 'A person saves personal templates', 403)
 const db = env.DB, at = await currentTime(db)
 if(name==='template.delivery')return templateDeliveryCommand(db,a,input,at)
 if (name === 'template.save') {
  const source = await proposal(db, input.id)
  exact(source, input)
  const displayed = negotiatedView(source, await pendingNegotiation(db, source.id))
  need(displayed.currency === await workspaceCurrency(db), 'Personal templates require a proposal in the workspace currency; historical AUD agreements stay unchanged', 409)
  const existing = input.templateId === undefined ? null : await ownTemplate(db, a, input.templateId,true)
  if (existing) exact(existing, { version: input.templateVersion })
  const shared=existing?.shared===1||input.shared===true||input.shared==='yes'
  if(shared)need(resourceEditors.includes(a.role),'Your role cannot edit shared templates',403)
  if(shared&&existing?.shared!==1)need(input.shareConsent===true||input.shareConsent==='yes','Confirm that this content may be shared')
  checkRecipientFields(displayed,400)
  const folderId=shared?(input.folderId===undefined?existing?.folder_id??null:input.folderId||null):null,folder=await folderGuard(db,a,folderId,'template'),previous=existing?await folderGuard(db,a,existing.folder_id,'template'):{sql:'1',values:[]}
  if(existing?.shared===1)await requireAudienceConsent(db,existing.folder_id,folderId,input.shareConsent)
  const templateName = text(input.name, 'a template name')
  const { id: _id, client_id: _client, revision: _revision, ...savedContent } = snapshot(displayed)
  const savedPlan=recipientPlan(savedContent)
  const countersigner=await templateCountersigner(db,savedPlan)
  const content:typeof savedContent&{template_input?:Omit<ReturnType<typeof unfilledVariableFields>,'clientId'>}=savedContent
  if(content.document?.merge){
   // Refill text and contact variables without changing the saved signing structure.
   const fixedPaths=/^\/(?:recipientPlan\/\d+\/(?:id|role|group)|document\/blocks\/\d+\/(?:id|type|recipientRole|recipientId))$/
   const pinnedEmail=countersigner?'/recipientPlan/'+savedPlan.indexOf(countersigner)+'/email':null
   content.document.merge.patterns=Object.fromEntries(Object.entries(content.document.merge.patterns)
    .filter(([path])=>path!==pinnedEmail&&!fixedPaths.test(path)))
   const fields=unfilledVariableFields({...content,client_id:source.client_id})
   const {clientId:_sourceClient,...templateInput}=fields
   const variablePrices=Object.keys(fields.document.merge.patterns).some(path=>/^\/(?:priceOne|priceTwo)$/.test(path)||/^\/(?:packages|pricingTables)\//.test(path)&&! /\/(?:label|name|description|unit|incomeAccount|taxCode)$/.test(path))
   const options=variablePrices?fields.packages.map((p:any)=>({...p,cents:0,tables:fields.pricingTables.filter((t:any)=>t.optionId===p.id)}))
    :pricedOptions(packageInputs(fields.packages,fields.pricingTables),fields.pricingTables).map((p:any,i:number)=>({...p,...(content.options[i].tax?{tax:content.options[i].tax}:{})}))
   // Retain editable pricing patterns, never a calculation using source values.
   Object.assign(content,{template_input:templateInput,title:fields.title,scope:fields.scope,terms:fields.terms,document:fields.document,
    options})
   if(content.recipient_plan)content.recipient_plan=fields.recipientPlan
  }
  if(content.document)content.document=bindRecipientFields(bindDocument(content.document),savedPlan)
  const retainRecipients=input.retainRecipients===true||input.retainRecipients==='yes'
  if(retainRecipients)need(a.role==='owner','Only the owner keeps fixed recipient assignments on templates',403)
  if(content.recipient_plan&&!retainRecipients)content.recipient_plan=recipientPlan(content).map(r=>({...r,email:r.id===countersigner?.id&&r.role==='countersigner'?countersigner.email:null}))
  if(content.template_input){content.template_input.recipientPlan=content.recipient_plan??[];content.template_input.document=content.document}
  if(existing)await assertTemplateLocks(db,existing,content)
  const [pdf, savedExpiry, sections] = await Promise.all([
   db.prepare('SELECT enabled FROM p_pdf_settings WHERE proposal_id=?').bind(source.id).first<any>(),
   db.prepare('SELECT mode,period_days,expires_on,time_zone,warning_days FROM p_expiry WHERE proposal_id=?').bind(source.id).first<any>(),
   db.prepare('SELECT section FROM p_suggestion_sections WHERE proposal_id=? AND revision=? UNION ALL SELECT section FROM p_block_suggestion_sections WHERE proposal_id=? AND revision=? ORDER BY section').bind(source.id, displayed.revision,source.id,displayed.revision).all<{ section: string }>(),
  ])
  const expiry = savedExpiry ? { ...savedExpiry, expires_on: savedExpiry.mode === 'date' ? savedExpiry.expires_on : null }
   : { mode: 'never', period_days: null, expires_on: null, time_zone: await installationZone(db), warning_days: null }
  const id = existing?.id ?? crypto.randomUUID(), version = (existing?.version ?? 0) + 1
  content.options=withoutTaxAddresses(content.options)
  const values = [templateName, JSON.stringify(content), pdf?.enabled === 0 ? 0 : 1, JSON.stringify(expiry), JSON.stringify(sections.results.map(s => s.section))]
  const writes = existing
   ? [db.prepare('UPDATE p_personal_templates SET name=?,snapshot=?,pdf_enabled=?,expiry=?,suggestion_sections=?,version=version+1,updated_at=? WHERE id=? AND version=?').bind(...values, at, id, existing.version)]
   : [db.prepare('INSERT INTO p_personal_templates(name,snapshot,pdf_enabled,expiry,suggestion_sections,id,owner_id,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?)').bind(...values, id, a.id, at, at)]
  writes.push(db.prepare('UPDATE p_personal_templates SET shared=?,folder_id=? WHERE id=?').bind(shared?1:0,folderId,id))
  writes.push(db.prepare('INSERT OR IGNORE INTO p_template_locks(template_id,section) SELECT ?,section FROM p_proposal_locks WHERE proposal_id=?').bind(id,source.id))
  writes.push(db.prepare('INSERT OR IGNORE INTO p_template_block_locks(template_id,section) SELECT ?,section FROM p_proposal_block_locks WHERE proposal_id=?').bind(id,source.id))
  const mediaIds=documentMediaIds(documentOf(displayed))
  writes.push(db.prepare('DELETE FROM p_template_document_media WHERE template_id=?').bind(id),db.prepare('INSERT INTO p_template_document_media(template_id,file_id) SELECT ?,file_id FROM p_document_media WHERE proposal_id=? AND file_id IN ('+(mediaIds.map(()=>'?').join(',')||'NULL')+')').bind(id,source.id,...mediaIds))
  writes.push(...saveTemplateCosts(db,source.id,displayed.revision,id),...templateDefaults(db,source.id,id),await saveTemplateNotices(db,source.id,id))
  await commit(db, a, writes, false, {
   sql: 'EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=?) AND '+folder.sql+' AND '+previous.sql+(existing?' AND EXISTS(SELECT 1 FROM p_personal_templates WHERE id=? AND version=?)':'')+(countersigner?' AND EXISTS('+activeOwnerMailbox+')':''),
   values:[source.id,source.version,...folder.values,...previous.values,...(existing?[id,existing.version]:[]),...(countersigner?[countersigner.email]:[])],
  })
  return { id, version }
 }

 const clientId = text(input.clientId ?? input.starterClientId, 'a client')
 const client = await db.prepare('SELECT id,name,email FROM p_clients WHERE id=?').bind(clientId).first<{ id: string; name: string; email: string }>()
 need(client, 'Client not found', 404)
 const starter = starterTemplate(input.id, client, a)
 const template = starter ? { id: starter.id, version: starter.version, pdf_enabled: 1 } : await ownTemplate(db, a, input.id)
 exact(template, input)
 const personal = starter ? null : template as any
 const access=starter?{sql:'1',values:[]}:await folderGuard(db,a,personal.folder_id,'template')
 const workspace = await workspaceCurrency(db)
 let content = starter ? { ...starter.content, currency: workspace, attachments: await vendorDocuments(db) } : JSON.parse(personal.snapshot)
 const countersigner=await templateCountersigner(db,recipientPlan(content))
 if(content.importedContent){need(input.depositPercent!==undefined&&input.depositPercent!=='','Choose a new deposit percentage for this draft, or 0 for none; the source contains no deposit instructions',409);content={...content,scope:text(input.scope,'the new proposal scope',10000),deposit_bps:depositShare(input.depositPercent)}}
 if(!content.options?.length&&content.documentType!=='unpriced'){need(input.price!==undefined&&input.price!=='','This content has no source price. Enter a new proposal price before starting a draft',409);content={...content,options:[{id:'imported',label:'Reviewed content',cents:dollars(input.price)}]}}
 if(documentOf(content).merge){const fill=await resolveVariables(env,a,{...(content.template_input??editableVariableFields(content)),clientId,...(input.deal?{variableDeal:input.deal}:{})},true),fields=proposalFields(fill.fields);content={...content,...fields,options:keepCompanyTax(fields.options,optionTax(content.options??[])),recipient_plan:fill.fields.recipientPlan};delete content.template_input}
 if(content.recipient_plan)content.recipient_plan=recipientPlan(content).map(r=>r.role==='countersigner'?{...r,email:r.id===countersigner?.id?countersigner.email:null}:r)
 const id = crypto.randomUUID(), title = input.title === undefined || input.title === '' ? content.title : text(input.title, 'a title')
 const templateLocks=starter?[]:(await db.prepare('SELECT section FROM p_template_locks WHERE template_id=? UNION ALL SELECT section FROM p_template_block_locks WHERE template_id=?').bind(template.id,template.id).all<any>()).results.map(l=>l.section)
 need(!templateLocks.includes('title')||title===content.title,'The template title is locked',403)
 const options=content.options?.length?await startingOptions(db,a,content.options,at,false,input.tax):undefined
 const draft=await templateDraft(db,a,template,content,id,clientId,title,at,Boolean(starter),workspace,options)
 await commit(db, a, [...draft.writes,...startingCollection(db,id,(await workspaceDefaults(db)).depositCollection),...proposalReferenceWrites(db,id,input.proposalReference)], false, {
  sql: (starter ? '' : 'EXISTS(SELECT 1 FROM p_personal_templates WHERE id=? AND (owner_id=? OR shared=1) AND version=?) AND ') + 'EXISTS(SELECT 1 FROM p_clients WHERE id=?) AND '+access.sql+(countersigner?' AND EXISTS('+activeOwnerMailbox+')':'')+' AND '+currencyGuard(workspace).sql,
  values: [...(starter ? [] : [template.id, a.id, template.version]), clientId,...access.values,...(countersigner?[countersigner.email]:[]),workspace],
 })
 return { id, revision: 1, version: 1 }
}

/** Build the same initial offer for a template draft and a public submission. */
export async function templateDraft(db:D1Database,a:Actor,template:any,content:any,id:string,clientId:string,title:string,at:number,starter=false,workspace?:string,options=withoutTaxAddresses(content.options)) {
 const currency=workspace??await workspaceCurrency(db)
 const personal=starter?null:template
 const resolved=await resolveTemplateDelivery(db,personal),expiry=resolved.expiry,notices=await templateNotices(db,personal?.id)
 const sections: string[] = starter ? [] : JSON.parse(personal.suggestion_sections)
 need(content.currency === currency, 'Templates start drafts only in the workspace currency ('+currency+')', 409)
 const attachments=copyAttachments(content.attachments ?? [])
 const row={...content,options,document:bindRecipientFields(bindDocument(content.document,clientId),recipientPlan(content)),id,client_id:clientId,title,revision:1,attachments,payment_days:content.payment_days??await defaultPaymentDays(db)}
 const preparer=a.role==='agent'?`agent:${a.keyId}`:a.email
 const writes=[
  db.prepare(`INSERT INTO p_proposals(id,client_id,title,scope,terms,version,revision,status,deposit_bps,options,
   prepared_by,created_at,currency,sales_owner_id,sales_owner_name,attachments,recipient_plan,section_conditions,document,payment_terms,payment_days,no_deposit)
   VALUES(?,?,?,?,?,1,1,'draft',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
   .bind(id,clientId,title,row.scope,row.terms??'',depositColumns(row.deposit_bps)[0],JSON.stringify(row.options),preparer,at,currency,a.id,a.email,JSON.stringify(attachments),
    JSON.stringify(row.recipient_plan??[]),JSON.stringify(row.section_conditions??{}),JSON.stringify(documentOf(row)),row.payment_terms?JSON.stringify(row.payment_terms):null,row.payment_days,depositColumns(row.deposit_bps)[1]),
  db.prepare('INSERT INTO p_template_sources(proposal_id,template_id,template_version) VALUES(?,?,?)').bind(id,template.id,template.version),
  ...noticeSnapshots(db,id,notices.settings),
  ...(!starter?[
   db.prepare('INSERT INTO p_proposal_locks(proposal_id,section) SELECT ?,section FROM p_template_locks WHERE template_id=?').bind(id,template.id),
   db.prepare('INSERT INTO p_proposal_block_locks(proposal_id,section) SELECT ?,section FROM p_template_block_locks WHERE template_id=?').bind(id,template.id),
   db.prepare('INSERT INTO p_document_media(proposal_id,file_id) SELECT ?,file_id FROM p_template_document_media WHERE template_id=?').bind(id,template.id),
   startTemplateCosts(db,template.id,id),
  ]:[]),
  db.prepare('INSERT INTO p_proposal_defaults(proposal_id,settings) VALUES(?,?)').bind(id,JSON.stringify(resolved.settings)),
  db.prepare('INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,1,?,?,?,?)').bind(id,JSON.stringify(snapshot(row)),preparer,at,currency),
  db.prepare('INSERT INTO p_pdf_settings(proposal_id,enabled) VALUES(?,?)').bind(id,template.pdf_enabled),
  db.prepare('INSERT INTO p_expiry(proposal_id,mode,period_days,expires_on,time_zone,warning_days) VALUES(?,?,?,?,?,?)').bind(id,expiry.mode,expiry.period_days,expiry.expires_on,expiry.time_zone,expiry.warning_days),
  ...sections.map(section=>db.prepare(`INSERT INTO ${section.startsWith('block:')?'p_block_suggestion_sections':'p_suggestion_sections'}(proposal_id,revision,section) VALUES(?,1,?)`).bind(id,section)),
 ]
 return {row,writes,expiry}
}

async function templateDeliveryCommand(db:D1Database,a:Actor,p:Record<string,unknown>,at:number){
 const row=await ownTemplate(db,a,p.id,true);exact(row,p)
 const access=await folderGuard(db,a,row.folder_id,'template'),oldSources=JSON.parse(row.delivery_sources),sources:any={}
 for(const key of ['reminders','expiry','warning']){const value=p[key+'Source']??oldSources[key];need(['inherit','override'].includes(String(value)),'Choose workspace inheritance or a template override');sources[key]=value}
 const saved=await db.prepare('SELECT settings FROM p_template_defaults WHERE template_id=?').bind(row.id).first<any>(),old=saved?JSON.parse(saved.settings):(await resolveTemplateDelivery(db)).settings,expiry=JSON.parse(row.expiry)
 need(p.remindersEnabled===undefined||[true,false,'yes','no'].includes(p.remindersEnabled as any),'Choose whether reminders are on')
 const cap=p.reminderCap===undefined?old.reminderCap:Number(p.reminderCap);need(Number.isInteger(cap)&&cap>=0&&cap<=365,'Choose a reminder cap from 0 to 365')
 const nullableDays=(value:unknown,fallback:number|null)=>value===undefined?fallback:value===''||value===null?null:Number(value)
 const expiryDays=nullableDays(p.expiryDays,expiry.period_days),warningDays=nullableDays(p.warningDays,expiry.warning_days)
 for(const [label,value] of [['Expiry',expiryDays],['Warning',warningDays]] as const)need(value===null||Number.isInteger(value)&&value>=1&&value<=36500,label+' days must be from 1 to 36500, or empty')
 const methodFields=Object.keys(p).filter(k=>k.startsWith('method:'))
 const paymentMethods=methodsInput(p.paymentMethods===undefined?(p.methodsProvided==='yes'||methodFields.length?methodFields.filter(k=>p[k]==='yes').map(k=>k.slice(7)):old.paymentMethods??[]):p.paymentMethods)
 const settings={...old,paymentMethods,remindersEnabled:p.remindersEnabled===undefined?old.remindersEnabled:p.remindersEnabled===true||p.remindersEnabled==='yes',reminderDays:dayList(p.reminderDays,old.reminderDays),beforeExpiryDays:dayList(p.beforeExpiryDays,old.beforeExpiryDays),reminderCap:cap}
 const messageId=p.reminderTemplateId===undefined?undefined:String(p.reminderTemplateId)||null
 if(messageId)need(await db.prepare('SELECT 1 FROM p_reminder_templates WHERE id=?').bind(messageId).first(),'Reminder template not found',404)
 const nextExpiry={...expiry,...(p.expiryDays!==undefined?{mode:expiryDays===null?'never':'days',period_days:expiryDays,expires_on:null}:{}),warning_days:warningDays}
 const noticeSettings=await editTemplateNotices(db,row.id,p)
 await commit(db,a,[noticeSettings,...(messageId===undefined?[]:[db.prepare('INSERT INTO p_template_reminder_messages(template_id,message_id) VALUES(?,?) ON CONFLICT(template_id) DO UPDATE SET message_id=excluded.message_id').bind(row.id,messageId)]),db.prepare('UPDATE p_personal_templates SET delivery_sources=?,expiry=?,version=version+1,updated_at=? WHERE id=?').bind(JSON.stringify(sources),JSON.stringify(nextExpiry),at,row.id),db.prepare('INSERT INTO p_template_defaults(template_id,settings) VALUES(?,?) ON CONFLICT(template_id) DO UPDATE SET settings=excluded.settings').bind(row.id,JSON.stringify(settings))],false,{sql:'EXISTS(SELECT 1 FROM p_personal_templates WHERE id=? AND version=?) AND '+access.sql,values:[row.id,row.version,...access.values]})
 return {id:row.id,version:row.version+1}
}
