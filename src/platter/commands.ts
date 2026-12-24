import { correctClient } from './client-address'
import { heldCallErasure } from '../modules/agent-door/index.ts'
import { signedNext } from './agreement-change-model'
import { publicSigningCommand } from './public-signing'
import { salesConnectionCommand } from './sales-connection'
import { providerSyncCommand } from './crm/provider-sync'
import { proposalReferenceWrites } from './customization'
import { failureNoticeCommand } from './payment-failure-notices'
import { sendDepositRecovery } from './deposit-recovery'
import { xeroCommand } from './accounting/xero-jobs'
import { configureHubspotCard } from './crm/hubspot-card'
import { hubspotSyncCommand } from './crm/hubspot-sync'
import { zohoDraftCommand } from './crm/zoho-draft'
import { pipedriveDraftCommand } from './crm/pipedrive-draft'
import { hubspotDraftCommand } from './crm/hubspot-draft'
import { archiveCommand } from './archiving/jobs'
import { clientLocale, saveClientLocale } from './locales'
import { taxRequest, optionTax, packageTotal, requestedTreatments, resolveCompanyTax, resolveTax, saveCompanyTax, saveTaxRate, validateTaxOptions, type TaxSnapshot } from './taxes'
import { isCompanyTax, treatedOptions, untreatedOptions } from './company-tax'
import { resolveVariables, editableVariableFields, clientVariableFields } from './variables'
import { recipientCommand, recipientInput } from './recipients'
import { namedSigners } from './named-signers'
import { stakeholderRecipient } from './tracking/index'
import { trackingCommand } from './tracking'
import { collaborationCommand } from './collaboration'
import { replaceSigner } from './signer-replacement'
import { signerMethodCommand } from './signer-methods'
import { ownerCodeCommand } from './owner-code'
import { smsCommand } from './sms'
import { surchargeCommand } from './collection-fees'
import { collectionPolicyCommand } from './collection-policy'
import { depositShare, scheduleInput, schedulers, editableTerms, paymentDays, paymentTerms } from './payment-terms'
import { saveOutcomeSettings, configureCrmOutcome, synchronizeOutcome } from './outcomes'
import { detachChangedLibraryCopies } from './library-links'
import { notificationCommand } from './notifications/commands'
import { validateDocumentMedia } from './documents/media'
import { proposalDocument, documentOf } from './documents/blocks'
import { saveReminderTemplate } from './reminder-messages'
import { reminderCommand } from './reminders'
import { disputeCommand } from './disputes'
import { catalogInsertion, saveCatalog } from './catalog'
import { changeOrderDraft, isChangeOrder } from './change-orders'
import { discoveryOperation, preparationOperation, unmatchedRequests } from './discovery-operations'
import { discoveryDraft } from './discovery'
import { assertSectionLocks, sectionLockCommand } from './section-locks'
import { folderCommand, fileProposal } from './folders'
import { paymentCommand } from './payments'
import { connectionCommand } from './connections'
import { defaultPaymentDays, defaultStatements, workspaceCommand } from './workspace'
import { applyDeliverySuggestion, recordDeliveryEvidence, saveCost, copyCosts, patchCosts, type CostPatch } from './internal-pricing'
import { libraryCommand } from './library'
import { approvalCommand } from './approvals'
import { authorizeCommand, teamCommand } from './permissions'
import { sendTestMail } from './test-mail'
import { pricedOptions, pricingInput, tableInputs, packageInputs, editablePackages } from './pricing'
import { templateCommand } from './templates'
import { sectionConditions } from './conditional'
import { followupCommand } from './followup/commands'
import { duplicateProposal } from './duplicate'
import { withdraw } from './withdrawal'
import { questionCommand } from './questions'
import { priceSuggestion, suggestionDecision } from './offer-suggestions'
import { floorCommand } from './offer-limits'
import { inputCommand } from './inputs'
import { expiryCommand, currentTime } from './expiry'
import { pdfCommand } from './documents/client-pdf'
import { businessCommand } from './business-records'
import { deliveryCommand } from './delivery'
import { reportCommand } from './reports/schedules'
import { vendorDocuments } from './attachments'
import { refreshVendorDocuments } from './attachment-commands'
// Revision approval and immutable snapshots adapted from Glove's quote commands.
import type { Bindings } from '../auth.server'
import { createPortability } from '@runeditrun/rer/modules/portability'
import archivePolicy from './archive-policy.mjs'
import { need,needKnown,fail,text,email,dollars,exact,commit,depositColumns,proposal,snapshot,isUnpriced,type Actor } from './model'
import { sendProposal } from './proposal-send'
import { exportInvoice } from './invoices'
import { suggestionCommand } from './suggestions'
import { restoreFields } from './history'
import { negotiationCommand, pendingNegotiation, negotiatedView, questionRevisionInput } from './negotiation'
import { firstRelease } from './currency'
import { stopHere, toldBeforeErasure } from './stop-round'
import { sendMessage } from './client-message'
import { eraseStop } from './stops'
import { holdOffer } from './open-offer'
import { currencyGuard, saveWorkspaceCurrency, withCurrency, workspaceCurrency } from './currency-setting'

export function proposalFields(p:Record<string,unknown>,tax?:TaxSnapshot|null){
 need(p.documentType===undefined||p.documentType==='proposal'||p.documentType==='unpriced','Choose a document type')
 if(p.documentType==='unpriced'){
  const options:any[]=[]
  need(!tax&&!tableInputs(p.pricingTables).length&&!scheduleInput(p)&&
   (p.packages===undefined||Array.isArray(p.packages)&&!p.packages.length)&&
   !p.priceOne&&!p.priceTwo&&!p.depositPercent,'Signing documents cannot include pricing or payment terms')
  const unpricedText=(value:unknown,label:string)=>value===undefined||value===''?'':text(value,label,10000)
  const client_id=text(p.clientId,'a client')
  return {client_id,title:text(p.title,'a title'),scope:unpricedText(p.scope,'document text'),terms:unpricedText(p.terms,'the terms'),
   section_conditions:sectionConditions(p.sectionConditions,options),document:proposalDocument(p.document,options,client_id),
   payment_terms:null,payment_days:null,deposit_bps:1,options}
 }
 const tables=tableInputs(p.pricingTables)
 const price=(id:string,value:unknown)=>tables.some(t=>t&&t.optionId===id)?1:dollars(value,'package:'+id)
 const schedule=scheduleInput(p),deposit=depositShare(schedule?.depositFixedCents!=null&&(p.depositPercent===undefined||p.depositPercent==='')?100:p.depositPercent)
 const terms=p.terms??'';need(typeof terms==='string'&&terms.length<=10000,'Terms must be text up to 10000 characters')
 const options=p.packages===undefined?null:packageInputs(p.packages,tables)
 const conditions=sectionConditions(p.sectionConditions??Object.fromEntries(['scope','terms'].filter(k=>p[k+'Option']).map(k=>[k,p[k+'Option']==='variable'?'variable:'+String(p[k+'Variable']??'')+'='+String(p[k+'VariableValue']??''):p[k+'Option']])),options??[{id:'one'},{id:'two'}])
 const rawPriced=pricedOptions(options??[{id:'one',label:text(p.optionOne,'the first option',200),cents:price('one',p.priceOne)},{id:'two',label:text(p.optionTwo,'the second option',200),cents:price('two',p.priceTwo)}],tables)
 const priced:any[]=isCompanyTax(tax)?treatedOptions(rawPriced,tax):tax===null?untreatedOptions(rawPriced):rawPriced.map(o=>tax?{...o,tax}:o);validateTaxOptions(priced,schedule)
 return{payment_days:paymentDays(p.paymentDays),payment_terms:schedule,document:proposalDocument(p.document,priced,String(p.clientId??'')),section_conditions:conditions,terms,client_id:text(p.clientId,'a client'),title:text(p.title,'a title'),scope:text(p.scope,'the scope',10000),deposit_bps:deposit,options:priced}
}
export async function command(env:Bindings,a:Actor,name:string,p:Record<string,unknown>,restoredAttachments?:unknown,internalCosts?:CostPatch[],costSourceRevision?:number,restoredTax?:TaxSnapshot|null,revisionGuard?:{sql:string;values:any[]}):Promise<any>{const db=env.DB,at=await currentTime(env.DB)
 // A suggestion checks its own grant and stays an unapproved revision beside the sent offer.
 const suggestion=name==='offer.suggest'?await priceSuggestion(db,a,p):undefined
 const questionRevision=name==='question.negotiate'?await questionRevisionInput(db,a,p):suggestion
 if(questionRevision){name='proposal.negotiate';p=questionRevision.fields}
 if(!suggestion)await authorizeCommand(db,a,name,p)
 if(name==='proposal.duplicate'||name==='template.save')need(!await isChangeOrder(db,text(p.id,'proposal')),'A linked change order cannot be reused as another proposal or template',409)
 const operation=name==='proposal.prepare-discovery'?await discoveryOperation(db,a,p):name==='proposal.prepare'&&p.operationKey!==undefined?await preparationOperation(db,a,p):undefined
 const receipt=await operation?.recover()
 if(receipt)return receipt
 const discovery=name==='proposal.prepare-discovery'?await discoveryDraft(db,p.discoveryNotes):undefined
 const preparing=name==='proposal.prepare'||Boolean(discovery)
 if(discovery)p={clientId:p.discoveryClientId,title:p.discoveryTitle,depositPercent:p.discoveryDeposit,...discovery.fields}
 // Names and addresses of people. They hold no template variables, so they stay out of the offer's own fields.
 const signers=a.role==='agent'?p.signers:undefined
 if(signers!==undefined){const {signers:_named,...fields}=p;p=fields}
 if(name.startsWith('xero.'))return xeroCommand(env,a,name,p)
 if(name==='crm.card.configure')return configureHubspotCard(env,a,p)
 if(name.startsWith('crm.pipedrive.sync.'))return providerSyncCommand(env,a,name,p,'pipedrive')
 if(name.startsWith('crm.zoho.sync.'))return providerSyncCommand(env,a,name,p,'zoho')
 if(name.startsWith('crm.sync.'))return hubspotSyncCommand(env,a,name,p)
 if(name.startsWith('crm.zoho.'))return zohoDraftCommand(env,a,name,p)
 if(name.startsWith('crm.pipedrive.'))return pipedriveDraftCommand(env,a,name,p)
 if(name.startsWith('crm.deal.'))return hubspotDraftCommand(env,a,name,p)
 if(name==='proposal.locale')return saveClientLocale(db,a,p)
 if(name==='tax.rate')return saveTaxRate(db,a,p)
 if(name==='tax.company')return saveCompanyTax(db,a,p)
 if(name==='workspace.currency')return saveWorkspaceCurrency(db,a,p)
 let tax:TaxSnapshot|null|undefined
 const workspace=(preparing||name==='proposal.revise'||name==='proposal.negotiate'||name==='proposal.change-order')?await workspaceCurrency(db):'USD'
 if(preparing||name==='proposal.revise'||name==='proposal.negotiate'){
  const current=preparing?null:negotiatedView(await proposal(db,p.id),await pendingNegotiation(db,String(p.id)))
  const existing=current?optionTax(snapshot(current).options):undefined
  if(current){
   exact(await proposal(db,p.id),p)
   const documentType=isUnpriced(current)?'unpriced':'proposal'
   need(p.documentType===undefined||p.documentType===documentType,'The document type is fixed after preparation',409)
   p={...p,documentType}
  }
  const request=taxRequest(p),wanted=typeof request==='string'?request:JSON.stringify(request??null),treatment=requestedTreatments(p),kept=restoredTax!==undefined?restoredTax:existing
  // The company's own VAT or GST goes on every new priced offer. An older draft without it keeps its price until someone asks for it.
  const own=request!==undefined?!wanted.includes('"method"'):kept?isCompanyTax(kept):restoredTax===undefined&&(preparing||treatment.named)
  if(own&&p.documentType!=='unpriced'){
   tax=await resolveCompanyTax(db,a,request??(treatment.named?{}:undefined),isCompanyTax(kept)?kept:undefined,at)
   need(!isCompanyTax(tax)||tax.charge==='lines'||!current||p.clientId===undefined||p.clientId===current.client_id||request!==undefined,'This offer charges no tax for a reason that belongs to its client. Say again what the new client is charged.',409)
   need(!tax||!treatment.untaxed,`Say why "${String(treatment.untaxed?.name??treatment.untaxed?.label??'this line').slice(0,100)}" has no tax: tax "zero" or tax "exempt", instead of taxable false.`)
  }else{
   if(restoredTax!==undefined)need(a.role==='owner'||JSON.stringify(restoredTax??undefined)===JSON.stringify(existing),'Only the owner restores changed tax settings',403)
   tax=restoredTax!==undefined?restoredTax??undefined:request!==undefined?await resolveTax(db,a,request,at):existing
   // A national rate follows the firm's own country, so only sales tax depends on addresses and USD.
   need(!tax||tax.country||(current?.currency??workspace)==='USD','Owner sales tax rates apply to USD proposals only',409)
   need(!tax||tax.country||!current||p.clientId===undefined||p.clientId===current.client_id||request!==undefined,'Supply explicit tax addresses for the new client',409)
  }
  need(!tax||!current||!firstRelease(current.currency,workspace),'Historical AUD proposals keep their original GST-free form',409)
 }
 if(name==='proposal.change-order')tax=await resolveCompanyTax(db,a,undefined,undefined,at)
 if(name.startsWith('recipient.'))return recipientCommand(env,a,name,p)
 if(name==='tracking.recipient')return stakeholderRecipient(env,a,p)
 if(name.startsWith('tracking.'))return trackingCommand(env,a,name,p)
 if(name.startsWith('collaboration.'))return collaborationCommand(env,a,name,p)
 if(name==='signer.replace')return replaceSigner(env,a,p)
 if(name==='signer.method')return signerMethodCommand(env,a,p)
 if(name==='signer.owner-code')return ownerCodeCommand(env,a,p)
 if(name.startsWith('sms.'))return smsCommand(env,a,name,p)
 if(name.startsWith('notification.'))return notificationCommand(env,a,name,p)
 if(name.startsWith('team.')||name.startsWith('member.')||name==='proposal.share')return teamCommand(db,a,name,p)
 if(name.startsWith('approval.')||name==='proposal.approve'||name==='proposal.reject')return approvalCommand(env,a,name,p)
 if(name==='reminder-template.save')return saveReminderTemplate(db,a,p)
 if(name.startsWith('reminder.'))return reminderCommand(env,a,name,p)
 if(name.startsWith('dispute.'))return disputeCommand(env,a,name,p)
 if(name==='proposal.autosave'){
  need(a.role!=='agent','A person autosaves the proposal editor',403)
  const result=await command(env,a,'proposal.revise',p),current=negotiatedView(await proposal(db,result.id),await pendingNegotiation(db,result.id))
  return {...result,title:current.title,options:snapshot(current).options}
 }
 if(name==='proposal.quantity'){
  need(a.role!=='agent','A person edits pricing quantities',403)
  const original=await proposal(db,p.id);exact(original,p);const current=negotiatedView(original,await pendingNegotiation(db,original.id)),content=snapshot(current),tables=pricingInput(content.options),offered=tables.filter(t=>t.optionId===p.optionId),ti=Number(p.tableIndex),li=Number(p.lineIndex)
  need(Number.isInteger(ti)&&ti>=0&&Number.isInteger(li)&&li>=0&&offered[ti]?.lines[li],'Choose a current pricing line')
  offered[ti].lines[li].quantity=String(p.quantity)
  const result=await command(env,a,'proposal.revise',{id:original.id,version:original.version,clientId:current.client_id,title:current.title,scope:current.scope,terms:current.terms??'',sectionConditions:content.section_conditions??{},depositPercent:current.deposit_bps/100,packages:editablePackages(content.options),pricingTables:tables})
  const updated=negotiatedView(await proposal(db,original.id),await pendingNegotiation(db,original.id)),option=snapshot(updated).options.find((o:any)=>o.id===p.optionId)
  return {...result,option:{id:option.id,label:option.label,cents:option.cents,priceCents:option.discount?.grossCents??option.cents},quantity:offered[ti].lines[li].quantity}
 }
 if(name==='proposal.document'){
  need(a.role!=='agent','A person edits document blocks',403)
  const original=await proposal(db,p.id);exact(original,p)
  const current=negotiatedView(original,await pendingNegotiation(db,original.id))
  return command(env,a,'proposal.revise',{...editableVariableFields(current),id:original.id,version:original.version,document:p.document})
 }
 if(name==='proposal.variables'){
  const current=await proposal(db,p.id);exact(current,p);const displayed=negotiatedView(current,await pendingNegotiation(db,current.id));
  return command(env,a,'proposal.revise',{...editableVariableFields(displayed),id:current.id,version:current.version,...(p.fields as any??{}),variableValues:p.values??Object.fromEntries([...Object.entries(p).filter(([key,value])=>key.startsWith('variable:')&&value!=='').map(([key,value])=>[key.slice(9),value]),...Object.entries(p).filter(([key,value])=>key.startsWith('clear:')&&value==='yes').map(([key])=>[key.slice(6),''])]),...(p.deal!==undefined?{variableDeal:p.deal}:p.dealId?{variableDeal:{provider:p.dealProvider??'hubspot',id:p.dealId}}:{})})
 }
 if(name==='catalog.save')return saveCatalog(db,a,p)
 if(name==='catalog.insert'){const addition=await catalogInsertion(db,a,p);return command(env,a,'proposal.revise',addition.fields,undefined,addition.costs)}
 if(name==='proposal.unlock'||name==='template.locks')return sectionLockCommand(db,a,name,p)
 if(name==='proposal.folder')return fileProposal(db,a,p)
 if(name==='folder.save')return folderCommand(db,a,p)
 if(name==='payment.surcharge')return surchargeCommand(db,a,p)
 if(name==='payment.failure-notices')return failureNoticeCommand(env,a,p)
 if(name==='payment.collection')return collectionPolicyCommand(env,a,name,p)
 if(name==='payment.recovery-send')return sendDepositRecovery(env,a,p)
 if(name.startsWith('payment.'))return paymentCommand(env,a,name,p)
 if(name.startsWith('archive.'))return archiveCommand(env,a,name,p)
 if(name.startsWith('provider.'))return connectionCommand(env,a,name,p)
 if(name==='workspace.defaults')return workspaceCommand(db,a,p)
 if(name==='pricing.cost')return saveCost(env,a,p,(fields,patch)=>command(env,a,'proposal.revise',fields,undefined,patch))
 if(['pricing.delivery.floor','pricing.delivery.job','pricing.delivery.capacity'].includes(name))return recordDeliveryEvidence(db,a,name,p,at)
 if(name==='pricing.delivery.apply')return applyDeliverySuggestion(db,a,p,(fields,patch,guard)=>
  command(env,a,'proposal.revise',fields,undefined,patch,undefined,undefined,guard))
 if(name.startsWith('library.'))return libraryCommand(db,a,name,p)
 if(name==='proposal.test-mail')return sendTestMail(env,a,p)
 if(name.startsWith('template.public.'))return publicSigningCommand(env,a,name,p)
 if(name.startsWith('template.'))return templateCommand(env,a,name,p)
 if(name==='proposal.prepare'&&p.templateId!==undefined)return templateCommand(env,a,'template.start',{id:p.templateId,version:p.templateVersion,clientId:p.clientId,proposalReference:p.proposalReference,...(p.title?{title:p.title}:{}),...Object.fromEntries(['depositPercent','scope','price','tax'].filter(key=>p[key]!==undefined).map(key=>[key,p[key]]))})
 if(name.startsWith('followup.'))return followupCommand(env,a,name,p)
 if(name==='proposal.duplicate')return duplicateProposal(env,a,p)
 if(name==='outcome.settings')return saveOutcomeSettings(db,a,p)
 if(name==='outcome.crm')return configureCrmOutcome(env,a,p)
 if(name==='outcome.crm.sync'){need(['owner','admin'].includes(a.role),'Only owner and admins synchronize CRM outcomes',403);await synchronizeOutcome(env,text(p.id,'a proposal'));return {saved:true}}
 if(name==='proposal.hold')return holdOffer(env,a,p)
 if(name==='proposal.withdraw'||name==='proposal.lose'||name==='proposal.win')return withdraw(env,a,p,name==='proposal.lose',name==='proposal.win')
 if(name.startsWith('question.'))return questionCommand(env,a,name,p)
 if(name.startsWith('offer-suggestion.'))return suggestionDecision(env,a,name,p)
 if(name==='offer.floor')return floorCommand(env,a,p)
 if(name.startsWith('input.'))return inputCommand(env,a,name,p)
 if(name.startsWith('expiry.'))return expiryCommand(env,a,name,p)
 if(name==='pdf.downloads')return pdfCommand(env,a,p)
 if(name.startsWith('business-import.'))return businessCommand(env,a,name,p)
 if(name.startsWith('delivery.'))return deliveryCommand(env,a,name,p)
 if(name.startsWith('report.'))return reportCommand(env,a,name,p)
 if(name==='attachments.refresh')return refreshVendorDocuments(db,a,p)
 if(name==='suggestions.allow'||name==='suggestion.resolve')return suggestionCommand(env,a,name,p)
 if(name==='proposal.restore'){const fields=await restoreFields(db,a,p);return command(env,a,'proposal.revise',fields,fields.restoredAttachments,undefined,Number(p.revision),fields.restoredTax)}
 if(name==='client.save'){
  const id=crypto.randomUUID(),address=email(p.email),known=await db.prepare('SELECT id FROM p_clients WHERE email=?').bind(address).first<{id:string}>()
  // Only a key that can already look clients up learns which one it is.
  need(!known,a.role==='agent'&&!a.scopes?.includes('proposals.read')?'A client with this email already exists. Ask the owner for its id. Nothing was created.':a.role==='agent'?'This email already belongs to client '+known?.id+'. Use that id. Nothing was created.':'A client with this email already exists. Nothing was created.',409)
  await commit(db,a,[db.prepare('INSERT INTO p_clients(id,name,email,variable_fields) VALUES(?,?,?,?)').bind(id,text(p.name,'a client name'),address,JSON.stringify(clientVariableFields(p.variableFields??Object.fromEntries(['contactName','firstName','lastName','title','address'].filter(key=>p[key]!==undefined).map(key=>[key,p[key]])))))]);return{id}
 }
 if(name==='client.correct')return correctClient(db,a,p)
 if(name==='client.stop'||name==='client.unstop')return stopHere(env,a,name,p)
 if(name==='client.message')return sendMessage(env,a,p,p.requestId)
 if(name.startsWith('sales.'))return salesConnectionCommand(env,a,name,p)
 if(name==='client.erase'){
  need(a.role==='owner','Only the owner erases clients',403);const id=text(p.id,'a client'),c=await db.prepare('SELECT * FROM p_clients WHERE id=?').bind(id).first<any>();need(c,'Client not found',404);need(p.confirmName===c.name,'Type the exact client name to confirm erasure');
  const unused=`NOT EXISTS(SELECT 1 FROM p_proposals WHERE client_id=?) AND NOT EXISTS(SELECT 1 FROM p_import_client_revisions WHERE client_id=?)`
  const check=await db.prepare(`SELECT (${unused}) AS ok`).bind(id,id).first<any>();need(check?.ok,'Clients with proposal or import history must be retained. Undo an unused import first.',409)
  await toldBeforeErasure(env,c.email)
  const portability=await createPortability({db,policy:archivePolicy});await commit(db,a,[...await portability.erasureStatements('p_clients',{id}),...await eraseStop(db,c.email,id=>portability.erasureStatements('p_contacts',{id})),...await portability.invalidateTransfersStatements(),...heldCallErasure(db,[id,c.email]),db.prepare("DELETE FROM p_crm_draft_reviews WHERE json_extract(source_json,'$.contact.email')=? OR json_extract(client_json,'$.id')=?").bind(c.email,id),db.prepare('DELETE FROM p_clients WHERE id=?').bind(id)],true,{sql:unused,values:[id,id]});return{erased:true}
 }
 if(name==='proposal.negotiate'||name==='proposal.revise'){
  const current=await proposal(db,p.id),historical=firstRelease(current.currency,workspace)
  if(a.role==='agent'&&!suggestion&&!['draft','approved'].includes(current.status))needKnown(false,current.status==='accepted'?signedNext:current.status!=='sent'?'This offer is closed and stays as it is. Ask the owner about a new offer or a change order.':
   'The buyer has this offer, so it is frozen as sent. '+(a.scopes?.includes('offers.suggest')?'Save a new title, scope or price, or a reply, with platter.offers.suggest. The buyer sees nothing until a person approves it.'
    :'Give the owner the change to prepare as a revised offer on the proposal, or ask for a key with offers.suggest to save it there yourself.'),{code:'record_changed',next:'Do not call this again for the same offer. Reading it again does not make it a draft.'})
  if(a.role==='agent')need(p.clientId===current.client_id,'An agent revision must retain the client',403)
  if(!isUnpriced(current)&&p.pricingTables!==undefined&&tableInputs(p.pricingTables).length)need(!historical,'Historical AUD proposals keep their original pricing form',409)
  if(!isUnpriced(current)&&p.packages!==undefined&&historical){const requested=packageInputs(p.packages,[]);need(requested.length===2&&requested.every((o:any,i:number)=>o.id===['one','two'][i]&&!o.optionalItems?.length&&!o.discountBps&&!o.discountFixedCents&&!o.concealDiscount&&!o.discountExpiresOn),'Historical AUD proposals keep their original pricing form',409)}
  if(!isUnpriced(current)&&p.packages===undefined){const pending=await pendingNegotiation(db,current.id);const content=pending?JSON.parse(pending.snapshot):current;const options=typeof content.options==='string'?JSON.parse(content.options):content.options;if(options.length!==2||options.some((o:any,i:number)=>o.taxable||o.taxCode||o.id!==['one','two'][i]||o.optionalItems?.length||o.discount||o.concealDiscount||o.discountExpiresOn))p={...p,packages:editablePackages(options).map(o=>{const suffix=o.id==='one'?'One':o.id==='two'?'Two':null;return suffix?{...o,...(p['option'+suffix]!==undefined?{label:p['option'+suffix]}:{}),...(p['price'+suffix]!==undefined?{price:p['price'+suffix]}:{})}:o})}}
  if(p.pricingTables===undefined){const pending=await pendingNegotiation(db,current.id);const content=pending?JSON.parse(pending.snapshot):current;p={...p,pricingTables:pricingInput(typeof content.options==='string'?JSON.parse(content.options):content.options)}}
  if(p.sectionConditions===undefined&&p.scopeOption===undefined&&p.termsOption===undefined){const pending=await pendingNegotiation(db,current.id);p={...p,sectionConditions:pending?JSON.parse(pending.snapshot).section_conditions??{}:current.section_conditions}}
  if(p.terms===undefined){const pending=await pendingNegotiation(db,current.id);p={...p,terms:pending?JSON.parse(pending.snapshot).terms??'':current.terms}}
  if(p.paymentTerms===undefined&&p.scheduleEnabled===undefined)p={...p,paymentTerms:editableTerms(negotiatedView(current,await pendingNegotiation(db,current.id)))}
  if(p.paymentDays===undefined)p={...p,paymentDays:negotiatedView(current,await pendingNegotiation(db,current.id)).payment_days??null}
  if(p.document===undefined)p={...p,document:documentOf(negotiatedView(current,await pendingNegotiation(db,current.id)))}
  p=(await resolveVariables(env,a,p)).fields
  const nextFields=proposalFields(p,tax),oldContent=negotiatedView(current,await pendingNegotiation(db,current.id)),oldOptions=snapshot(oldContent).options
  if(JSON.stringify(paymentTerms(oldContent))!==JSON.stringify(nextFields.payment_terms)||Boolean(paymentTerms(oldContent))&&oldContent.deposit_bps!==nextFields.deposit_bps)need(schedulers.includes(a.role),'Only owner, admins and scoped managers edit payment schedules',403)
  const external=(document:any)=>document.blocks.filter((b:any)=>b.type==='embed').sort((a:any,b:any)=>a.id.localeCompare(b.id))
  if(JSON.stringify(external(nextFields.document))!==JSON.stringify(external(documentOf(oldContent))))need(['owner','admin'].includes(a.role),'Only owner and admins change external content',403)
  for(const block of documentOf(oldContent).blocks.filter(b=>b.type==='pricing')){const retained=nextFields.document.blocks.find(b=>b.id===block.id&&b.type==='pricing'&&b.optionId===block.optionId&&b.tableIndex===block.tableIndex);if(retained)need((oldOptions.find((o:any)=>o.id===block.optionId)?.tables?.length??0)===(nextFields.options.find((o:any)=>o.id===block.optionId)?.tables?.length??0),'Remove or reassign placed document pricing blocks before changing the number of tables')}
  await validateDocumentMedia(db,nextFields.document,current.id)
  await assertSectionLocks(db,oldContent,nextFields)
  if(name==='proposal.negotiate'||await pendingNegotiation(db,current.id))return negotiationCommand(env,a,name,p,current,{...nextFields,...(restoredAttachments!==undefined?{attachments:restoredAttachments}:{}),internalCosts,costSourceRevision},revisionGuard,questionRevision?.questionId,undefined,suggestion?.note)
 }
 if(preparing||name==='proposal.revise'||name==='proposal.change-order'){
  const changeOrder=name==='proposal.change-order'?await changeOrderDraft(db,a,p):undefined
  p=(await resolveVariables(env,a,changeOrder?.fields??p)).fields
  const f=proposalFields(p,tax);if(f.payment_days===undefined)f.payment_days=await defaultPaymentDays(db);need(!f.payment_terms?.retainer||!f.options.some((o:any)=>o.tables?.some((t:any)=>t.lines.some((l:any)=>l.recurrence))||o.optionalItems?.some((i:any)=>i.recurrence)),'Use recurring pricing lines instead of an additional schedule retainer');if(name==='proposal.prepare'&&f.payment_terms)need(schedulers.includes(a.role),'Only owner, admins and scoped managers set payment schedules',403);if(f.payment_terms?.depositFixedCents!=null)need(f.options.every((o:any)=>packageTotal(o)>=f.payment_terms.depositFixedCents),'Fixed deposit must fit every package');need(await db.prepare('SELECT id FROM p_clients WHERE id=?').bind(f.client_id).first(),'Client not found',404)
  const old=name==='proposal.revise'?await proposal(db,p.id):null;await validateDocumentMedia(db,f.document,old?.id);if(old){
   exact(old,p);need(['draft','approved'].includes(old.status),'Sent and accepted proposals are frozen',409)
   if(f.client_id!==old.client_id)need(!await isChangeOrder(db,old.id),'A change order stays with the signed agreement’s client',409)
  }
  if(p.recipientPlan!==undefined&&JSON.stringify(p.recipientPlan)!==JSON.stringify(JSON.parse(old?.recipient_plan??'[]')))need(a.role==='owner','Only the current owner changes recipient role slots',403)
  const id=old?.id??crypto.randomUUID(),revision=(old?.revision??0)+1,currency=old?.currency??workspace,attachments=old?restoredAttachments??JSON.parse(old.attachments):await vendorDocuments(db),row={id,...f,recipient_plan:signers!==undefined?JSON.stringify(await namedSigners(db,a,f.client_id,signers,old)):p.recipientPlan===undefined?old?.recipient_plan??'[]':JSON.stringify(Array.isArray(p.recipientPlan)&&!p.recipientPlan.length?[]:recipientInput(p.recipientPlan,a)),revision,currency,attachments};const writes:D1PreparedStatement[]=[]
  const [depositStored,noDeposit]=depositColumns(f.deposit_bps)
  if(old){writes.push(db.prepare("UPDATE p_proposals SET client_id=?,title=?,scope=?,terms=?,attachments=?,version=version+1,revision=?,status='draft',deposit_bps=?,options=?,prepared_by=?,approved_by=NULL,approved_at=NULL WHERE id=?").bind(f.client_id,f.title,f.scope,f.terms,JSON.stringify(attachments),revision,depositStored,JSON.stringify(f.options),a.role==='agent'?`agent:${a.keyId}`:a.email,id),db.prepare('DELETE FROM p_shares WHERE proposal_id=?').bind(id))}
  else writes.push(db.prepare("INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,sales_owner_id,sales_owner_name,terms,attachments) VALUES(?,?,?,?,1,?,'draft',?,?,?,?,?,?,?,?,?)").bind(id,f.client_id,f.title,f.scope,revision,depositStored,JSON.stringify(f.options),a.role==='agent'?`agent:${a.keyId}`:a.email,at,currency,a.id,a.email,f.terms,JSON.stringify(attachments)))
  writes.push(db.prepare('UPDATE p_proposals SET recipient_plan=? WHERE id=?').bind(row.recipient_plan,id))
  writes.push(...proposalReferenceWrites(db,id,p.proposalReference))
  writes.push(db.prepare('UPDATE p_proposals SET section_conditions=?,document=?,payment_terms=?,payment_days=?,no_deposit=? WHERE id=?').bind(JSON.stringify(f.section_conditions),JSON.stringify(f.document),f.payment_terms?JSON.stringify(f.payment_terms):null,f.payment_days,noDeposit,id))
  writes.push(db.prepare('INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency,discovery_notes) VALUES(?,?,?,?,?,?,?)').bind(id,revision,JSON.stringify(snapshot(row)),a.role==='agent'?`agent:${a.keyId}`:a.email,at,currency,discovery?JSON.stringify(discovery.sources):null))
  if(!old)writes.push(...await defaultStatements(db,row,Boolean(changeOrder)))
  if(changeOrder)writes.push(db.prepare('INSERT INTO p_change_orders(proposal_id,agreement_id) VALUES(?,?)').bind(id,changeOrder.agreementId),...patchCosts(db,id,revision,changeOrder.costs))
  if(old)writes.push(copyCosts(db,id,costSourceRevision??old.revision,id,revision),...await detachChangedLibraryCopies(db,id,f.document,f.options))
  if(internalCosts)writes.push(...patchCosts(db,id,revision,internalCosts))
  if(discovery)writes.push(...patchCosts(db,id,revision,discovery.costs))
  if(!old)need(p.currency===undefined||p.currency===currency,'The workspace currency changed to '+currency+'. Reload before saving.',409)
  const baseGuard=old?{sql:"EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status IN ('draft','approved'))",values:[id,old.version]}:changeOrder?.guard??discovery?.catalogGuard
  const guard=old?baseGuard:baseGuard?withCurrency(baseGuard,currency):currencyGuard(currency)
  if(guard&&revisionGuard){guard.sql+=' AND ('+revisionGuard.sql+')';guard.values.push(...revisionGuard.values)}
  const version=(old?.version??0)+1
  if(operation)writes.push(operation.insert(id,revision,version))
  try{await commit(db,a,writes,false,guard)}
  catch(error){
   // A concurrent winner commits its receipt and draft together. Our whole batch rolled back.
   if(operation && (error as {status?:number}).status===409){
    const winner=await operation.recover()
    if(winner)return winner
   }
   throw error
  }
  return{id,revision,version,...(discovery?{unmatchedRequests:a.role==='agent'?unmatchedRequests(discovery.sources):discovery.sources.filter(note=>note.unmatched)}:{})}
 }
 if(name==='invoice.export')return exportInvoice(db,a,p)
 if(name==='proposal.send')return sendProposal(env,a,p,at)
 fail('Unknown command',404)
}
