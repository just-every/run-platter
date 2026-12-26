import { proposalOrigin, saveOrigin } from './proposal-origin'
import { openSigningForm, submitSigningForm } from './public-signing'
import { publicSigningPage, publicSigningSubmitted } from './ui/public-signing'
import { clientOfflineInvoices } from './offline-invoice-view'
import { offlineAccountingState } from './offline-accounting'
import { financeRoles } from './payment-allocations'
import { agreedMoney } from './billing/read'
import { captureLearning, learningVersions, readLearning, learningSource } from './reports/template-learning'
import { templateLearningPage } from './ui/template-learning'
import { switchPreview } from './movein/switch-preview'
import { switchPreviewPage } from './ui/switch-preview'
import { hubspotCardData, hubspotCardResponse } from './crm/hubspot-card'
import { crmDraftSources } from './crm/hubspot-draft'
import { driveAuthorize, driveCallback } from './drive-oauth'
import { archiveState } from './archiving/jobs'
import { clientLocale, clientText } from './locales'
import { fixedPagePreview, importDocument, exportDocument } from './documents/import-export'
import { publicApi } from './api'
import { stakeholderResponse } from './tracking/stakeholders'
import { readingEvent, engagement, attachmentOpen } from './tracking/index'
import { recordView, senderAlerts } from './tracking'
import { buyingStep, recordRefusal } from './tracking/refusals'
import { agreementArtifact } from './documents/agreement'
import { watcherState } from './notifications/watchers'
import { smsHistory, smsWebhook } from './sms'
import { clientCollection, authorizeCollection } from './collection'
import { ensurePdfSearch } from './documents/pdf-search'
import { searchCandidates } from './search'
import { templateState } from './templates'
import { searchTemplates } from './pipeline'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { uploadDocumentMedia, documentMedia } from './documents/media'
import { selectedContent } from './conditional'
import { recipientContent } from './recipients'
import { clientMailReplyResponse } from './client-mail-replies'
import { mailboxAuthorize, mailboxCallback } from './mailboxes'
import { revenueReaders } from './reports/recorded-revenue'
import { clientData } from './client-data'
import { disputePdf } from './disputes'
import { catalogReaders } from './catalog'
import { inviteMember } from './member-invitations'
import { deliveryReviewContext, internalPricingPdf, reviewDelivery } from './internal-pricing'
import { libraryReaders } from './library'
import { permitted, administrators, reporters, senders } from './permissions'
import { currentTime } from './expiry-time'
import { previewResponse } from './preview'
import { firmName } from './firm-name'
import { ownNoSql } from './withdrawal'
import { declinedPage, newVersionPage, withdrawnPage, replacedInvitationPage } from './ui/withdrawal'
import { comingVersion } from './open-offer'
import { openQuestions } from './questions'
import { downloadInput } from './inputs'
import { canAnswer } from './inputs/answer'
import { readInputForm } from './inputs/upload'
import { questionReplyResponse } from './question-replies'
import { clientPdf } from './documents/client-pdf'
import { businessOriginal, clientOriginal, businessRecords } from './business-records'
import { businessFiles } from './takeaway'
import { deliveryWebhook } from './delivery'
import { stripeNotice } from './collection-watch'
import { attachmentUpload } from './attachment-commands'
import { paperAcceptance } from './paper-acceptance'
import { paperFile,paperRow } from './paper-record'
import { copyAttachments, downloadAttachment, vendorDocuments } from './attachments'
import { proposal, snapshot } from './model'
import { handleMcp } from './mcp'
import { sendRequests, resolveSendRequest } from './send-requests'
import { auditNames, auditRows, auditCsv, recordAudit } from './audit'
import { auditPage } from './ui/audit'
import { document } from './ui/shell'
import { inZone, escape } from './ui/shared'
import { installationZone } from './reports/report-state'
import { runtimeBindings,type Bindings } from '../auth.server'
import { principal,credentialCommand } from './credentials'
import { command } from './commands'
import { importCommand, documentImportCommand, importedOriginal } from './movein'
import { salesReport, state } from './state'
import { pipeline } from './pipeline'
import { peopleCsv } from './people-csv'
import { pipelineCsv } from './reports/pipeline-csv'
import { clientContext,clientView,clientCommand } from './signing'
import { signedCopyResponse } from './signed-copy'
import { hostedSigningResponse } from './hosted-signing'
import { deviceHandoff, hostedPath, lockedWorkspace } from './hosted-session'
import { renderApp,renderClient,renderMissing,renderProposalUnavailable } from './ui'
import type { Feedback } from './ui/shared'
import { need,fail,type Actor } from './model'
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}
const json=(v:unknown,status=200)=>Response.json(v,{status,headers})
const commandPaths=['/app/action','/api/platter/command','/api/platter/agent/command']
const pages=new Set(['/app/template-learning','/app/switch-preview','/app/crm-card','/app','/app/proposal','/app/clients','/app/import','/app/access','/app/audit','/app/settings','/app/team','/app/approvals','/app/library','/app/catalog'])
async function renderPrivateApp(env:Bindings,actor:Actor,path:string,feedback?:Feedback){
 const current=await state(env,actor),url=new URL(path,env.AUTH_ORIGIN)
 if(url.pathname!=='/app/proposal')return renderApp(current,path,feedback)
 const draft=current.proposals.find(p=>p.id===url.searchParams.get('id'))
 if(draft?.canEdit)Object.assign(current,{bookingOrigin:await proposalOrigin(env.DB,actor,draft.id,draft.revision)})
 if(draft?.status==='accepted'&&draft.acceptance&&draft.options.length&&financeRoles.includes(actor.role))Object.assign(current,{agreedMoney:await agreedMoney(env.DB,actor,draft.id)})
 if(actor.role!=='owner'||!draft?.canEdit||!['draft','approved'].includes(draft.status))return renderApp(current,path,feedback)
 const context=await deliveryReviewContext(env.DB,draft.currency,draft.options,draft.document)
 if(!feedback&&url.searchParams.has('reviewDelivery')){
  try{
   const result=await reviewDelivery(env.DB,actor,Object.fromEntries(url.searchParams))
   return renderApp({...current,deliveryReview:{...context,result}},path)
  }catch(error){
   const status=(error as {status?:number}).status
   if(status!==400&&status!==409)throw error
   return renderApp({...current,deliveryReview:{...context,error:(error as Error).message}},path,{status})
  }
 }
 return renderApp({...current,deliveryReview:context},path,feedback)
}
async function body(request:Request,maxBytes=150000){const raw=await request.text();need(new TextEncoder().encode(raw).length<=maxBytes,'Request too large',413);if(request.headers.get('content-type')?.includes('application/json')){let v;try{v=JSON.parse(raw)}catch{fail('Invalid JSON')}need(v&&typeof v==='object'&&!Array.isArray(v),'Expected an object');return v as Record<string,unknown>}need(request.headers.get('content-type')?.includes('application/x-www-form-urlencoded'),'Use JSON or a form',415);return Object.fromEntries(new URLSearchParams(raw))}
export async function platterResponse(request:Request,original:Bindings):Promise<Response|null>{const env=runtimeBindings(original),url=new URL(request.url),path=url.pathname,isClient=path.startsWith('/p/'),isSigningForm=path.startsWith('/forms/'),isHosted=path===hostedPath||path.startsWith(hostedPath+'/'),isAgent=path.startsWith('/api/platter/agent/');if(!isClient&&!isHosted&&!isSigningForm&&!path.startsWith('/api/platter/')&&path!=='/app'&&!path.startsWith('/app/'))return null
 let actor:Actor|undefined;const requestedBack=new URL(url.searchParams.get('returnTo')||'/app',env.AUTH_ORIGIN);const back=requestedBack.origin===env.AUTH_ORIGIN&&pages.has(requestedBack.pathname)?requestedBack.pathname+requestedBack.search:'/app';let context:any,submitted:Record<string,unknown>|undefined
 try{
  if(!isClient&&!isHosted&&await deviceHandoff(env,request))return lockedWorkspace(request)
  const api=await publicApi(request,env);if(api)return api
  need(url.origin===env.AUTH_ORIGIN&&(!request.headers.has('host')||request.headers.get('host')===url.host),'Wrong application origin',403);need(['GET','POST'].includes(request.method),'Method not allowed',405)
  if(path==='/api/platter/sms/status'||path==='/api/platter/sms/inbound')return await smsWebhook(request,env,path.endsWith('/status'))
  if(path==='/api/platter/client-mail-replies')return await clientMailReplyResponse(request,env)
  if(path==='/api/platter/question-replies')return await questionReplyResponse(request,env)
  if(path==='/api/platter/mail/events')return await deliveryWebhook(request,env)
  if(path==='/api/platter/stripe/events')return await stripeNotice(request,env)
  if(request.method==='POST'&&!isAgent)need(request.headers.get('origin')===env.AUTH_ORIGIN&&request.headers.get('sec-fetch-site')!=='cross-site','Cross-site request refused',403)
  if(isHosted)return await hostedSigningResponse(env,request,()=>body(request))
  if(isSigningForm){
   if(request.method==='GET'&&/^\/forms\/[a-f0-9]{64}\/submitted$/.test(path))return publicSigningSubmitted(await firmName(env))
   const match=path.match(/^\/forms\/([a-f0-9]{64})$/)
   need(match,'Signing form not found',404)
   if(request.method==='POST'){
    await submitSigningForm(env,match[1],await body(request,8192))
    return new Response(null,{status:303,headers:{...headers,location:path+'/submitted'}})
   }
   const link=await openSigningForm(env.DB,match[1])
   return publicSigningPage(path,JSON.parse(link.snapshot).title,200,undefined,await firmName(env))
  }
  if(path.startsWith('/p/copy/'))return await signedCopyResponse(env,request,url,()=>body(request))
  if(isClient){const match=path.match(/^\/p\/([a-f0-9]{64})(\/stakeholder|\/engagement|\/action|\/agreement\.pdf|\/certificate\.json|\/certificate\.pdf|\/payment\.json|\/payment-consent\.json|\/payment-status\.json|\/download\.pdf|\/data\.json|\/invoices\.json|\/attachments\/([\w-]+)|\/media\/([\w-]+))?$/);need(match,'Invitation not found',404);const withdrawn=await env.DB.prepare(`SELECT w.contact_email,w.client_locale,${ownNoSql('w.token')} AS declined FROM p_withdrawn_links w WHERE w.token=?`).bind(match[1]).first<{contact_email:string;client_locale:string;declined:number}>();if(withdrawn)return path.endsWith('.json')?json({error:withdrawn.declined?'You declined this proposal':'Proposal withdrawn',contact:withdrawn.contact_email},410):(withdrawn.declined?declinedPage:withdrawnPage)(withdrawn.contact_email,clientLocale(withdrawn),await firmName(env));const replaced=await env.DB.prepare(`SELECT l.proposal_id AS id,l.revision,COALESCE(l.client_locale,lang.locale) AS client_locale,
    CASE WHEN p.recipient_plan='[]' AND NOT EXISTS(SELECT 1 FROM p_signer_replacements s WHERE s.proposal_id=l.proposal_id AND s.revision=l.revision) THEN 404 ELSE 410 END AS status
    FROM p_replaced_links l JOIN p_proposals p ON p.id=l.proposal_id LEFT JOIN p_client_locales lang ON lang.proposal_id=p.id WHERE l.token=?`).bind(match[1]).first<{id:string;revision:number;client_locale:string;status:number}>()
   if(replaced){
    const coming=await comingVersion(env.DB,replaced.id)
    if(coming){
     const told='A new version of this offer is coming'
     await recordRefusal(env,replaced,'open',false,410,told).catch(problem=>console.error(problem))
     return path.endsWith('.json')?json({error:told,...(coming.contact?{contact:coming.contact}:{})},410):newVersionPage(coming.contact,clientLocale(replaced),await firmName(env))
    }
    const told='This signer invitation was replaced'
    await recordRefusal(env,replaced,'open',false,replaced.status,told).catch(problem=>console.error(problem))
    return path.endsWith('.json')?json({error:told},replaced.status):replacedInvitationPage(clientLocale(replaced),replaced.status,await firmName(env))
   }
   context=await clientContext(env,match[1],request)
   if(context.publicSubmission&&!context.verified)need((request.method==='GET'&&!match[2])||
    (request.method==='POST'&&match[2]==='/action'&&['code.request','code.verify'].includes(url.searchParams.get('name')??'')),
    'Verify your mailbox before accessing this proposal',401)
   if(match[2]==='/stakeholder'){need(request.method==='POST','Use stakeholder identification',405);return await stakeholderResponse(env,context,await body(request))}
   if(match[2]==='/engagement'){need(request.method==='POST','Use a tracking event',405);return json(await readingEvent(env,context,await body(request)))}
   if(['/agreement.pdf','/certificate.json','/certificate.pdf'].includes(match[2])){need(request.method==='GET','Use an agreement download',405);return await agreementArtifact(env,context.row.id,match[2].slice(1),{client:context})}
   if(match[2]==='/payment.json'||match[2]==='/payment-status.json'||match[2]==='/payment-consent.json'){need(request.method==='POST','Use a payment submission',405);if(context.progress)need(['signer','countersigner'].includes(context.progress.recipient.role),'This recipient cannot pay',403);const result=match[2]==='/payment-consent.json'?await authorizeCollection(env,context,await body(request)):await clientCollection(env,context,await body(request),match[2]==='/payment-status.json');await recordAudit(env.DB,{id:context.row.client_id,role:'client'},match[2]==='/payment-consent.json'?'payment.authorize':match[2]==='/payment.json'?'payment.prepare':'payment.refresh',context.row.id);return json(result)}
   if(request.method==='GET'&&match[4]){
    if(context.progress)need(context.verified,'Verify your mailbox before viewing media',401)
    const selected={...context.row,...selectedContent(snapshot(context.row),context.optionId,context.selection?.items??[])}
    if(selected.document?.fixedPdf?.fileId===match[4])return await fixedPagePreview(env,recipientContent(selected,context.progress),context.verified)
    return await documentMedia(env.DB,selected,match[4])
   }
   if(match[2]==='/invoices.json'){need(request.method==='GET','Read invoices with GET',405);return json({invoices:await clientOfflineInvoices(env,context)})}
   if(match[2]==='/data.json'){need(request.method==='GET','Method not allowed',405);const data=await clientData(env,context);await recordAudit(env.DB,{id:context.row.client_id,role:'client'},'proposal.data',context.row.id);return json(data)}
   if(match[2]==='/download.pdf'){const input=request.method==='POST'?await body(request):Object.fromEntries(url.searchParams);return await clientPdf(env,context,String(input.optionId??''),input)}
   if(request.method==='GET'&&match[3]){if(context.progress)need(context.verified,'Verify your mailbox before downloading attachments',401);const file=copyAttachments(snapshot(context.row).attachments).find(f=>f.id===match[3]);need(file,'Attachment not found',404);const response=await downloadAttachment(env.DB,file);const viewId=url.searchParams.get('viewId');if(viewId)await attachmentOpen(env,context,viewId,file);await recordAudit(env.DB,{id:context.verified?context.row.client_id:'unidentified',role:context.verified?'client':'invitation'},'attachment.download',context.row.id);return response}
   if(request.method==='GET'&&!match[2]){const measured=await recordView(env,context,request);await recordAudit(env.DB,{id:context.verified?context.row.client_id:'unidentified',role:context.verified?'client':'invitation'},'proposal.view',context.row.id);return renderClient({...await clientView(env,context),measured},match[1])}
   if(request.method==='POST'&&match[2]==='/action'){
    const name=url.searchParams.get('name')??''
    const upload=name==='input.answer'&&request.headers.get('content-type')?.includes('multipart/form-data')
    if(upload)canAnswer(context)
    const sent=upload?await readInputForm(request):{fields:await body(request),file:undefined}
    const result=await clientCommand(env,context,name,sent.fields,sent.file)
    if((result as any).declined)return declinedPage((result as any).contact,clientLocale(context.row),await firmName(env))
    // Single-signer acceptance records the original decision in its own transaction.
    const auditedByCommand=/^(question|input)\./.test(name)||(name==='accept'&&!context.progress)
    if(!auditedByCommand)await recordAudit(env.DB,{id:context.verified?context.row.client_id:'unidentified',role:context.verified?'client':'invitation'},name==='accept'?'proposal.accept':name,context.row.id)
    const cookie=(result as any).cookie
    const response=renderClient(await clientView(env,await clientContext(env,match[1],cookie?new Request(request.url,{headers:{cookie:cookie.split(';')[0]}}):request)),match[1],{message:(result as any).message??'Saved.'})
    if(cookie)response.headers.set('set-cookie',cookie)
    return response
   }
   fail('Not found',404)
  }
  if(path==='/api/platter/crm/card')return await hubspotCardResponse(env,request)
  actor=await principal(request,env,isAgent)
  if(path==='/api/platter/drive/authorize'){
   need(request.method==='POST'&&request.headers.get('origin')===env.AUTH_ORIGIN,'Authorize from this installation',403)
   const result=await driveAuthorize(env,actor,await body(request))
   if(request.headers.get('content-type')?.includes('application/x-www-form-urlencoded'))return document('Connect Google Drive','<section><p>Authorize app-selected Drive files and folders. Existing archive work stays held; fresh authorization applies to future completions.</p><a href="'+escape(result.url)+'" rel="noreferrer">Continue to Google</a></section>',{actor,path:'/app/settings'})
   return new Response(null,{status:303,headers:{...headers,location:result.url}})
  }
  if(path==='/api/platter/drive/callback'){
   need(request.method==='GET','Use the provider callback',405)
   const id=await driveCallback(env,actor,url);await recordAudit(env.DB,actor,'drive.connected',id)
   return new Response(null,{status:303,headers:{...headers,location:'/app/settings'}})
  }
  if(path==='/app/switch-preview'){
   need(actor.role==='owner','Only the owner reads imported history',403);need(request.method==='GET','Read this page with GET',405)
   const shown=await switchPreview(env,actor,Object.fromEntries(url.searchParams))
   return document('If you had already switched',switchPreviewPage(shown),{actor,path,zone:shown.zone})
  }
  if(path==='/app/template-learning'||path==='/api/platter/template-learning'||path==='/api/platter/template-learning/source'){
   need(actor.role==='owner','Only the owner reads template learning',403)
   if(request.method==='POST'){
    need(path!=='/api/platter/template-learning/source','Source inspection is read-only',405)
    const input=await body(request)
    if(path==='/app/template-learning')for(const key of ['baseline','comparison']){let selected;try{selected=JSON.parse(String(input[key]))}catch{fail('Choose a template version')};input[key]={...selected,packageCount:input[key+'Count']}}
    const result=await captureLearning(env.DB,actor,input)
    return path.startsWith('/api/')?json(result):new Response(null,{status:303,headers:{...headers,location:'/app/template-learning?id='+encodeURIComponent(result.id)}})
   }
   const id=url.searchParams.get('id'),sourceId=url.searchParams.get('source')
   if(path.endsWith('/source'))return json(await learningSource(env.DB,actor,id,sourceId))
   const report=id?await readLearning(env.DB,actor,id):undefined
   if(path.startsWith('/api/'))return json(report??{versions:await learningVersions(env.DB,actor)})
   const source=sourceId?await learningSource(env.DB,actor,id,sourceId):undefined
   return document('Template learning',templateLearningPage(await learningVersions(env.DB,actor),report,source),{actor,path,zone:await installationZone(env.DB)})
  }
  if(path==='/api/platter/mailbox/authorize'){
   need(request.method==='POST'&&request.headers.get('origin')===env.AUTH_ORIGIN,'Authorize from this installation',403)
   const result=await mailboxAuthorize(env,actor,await body(request))
   if(request.headers.get('content-type')?.includes('application/x-www-form-urlencoded'))return document('Connect your mailbox','<section><p>Continue to your provider to authorize this mailbox. You will return to Platter when authorization finishes.</p><a href="'+escape(result.url)+'" rel="noreferrer">Continue to provider</a></section>',{actor,path:'/app/team'})
   return new Response(null,{status:303,headers:{...headers,location:result.url}})
  }
  if(path==='/api/platter/mailbox/callback'){
   need(request.method==='GET','Use the provider callback',405)
   const id=await mailboxCallback(env,actor,url);await recordAudit(env.DB,actor,'mailbox.connected',id)
   return new Response(null,{status:303,headers:{...headers,location:'/app/team'}})
  }
  if(path==='/app/preview'||path.startsWith('/app/preview/')){need(request.method==='GET','Preview actions cannot be submitted',403);await permitted(env.DB,actor,url.searchParams.get('id'));const response=await previewResponse(request,env);await recordAudit(env.DB,actor,path.startsWith('/app/preview/client/attachments/')?'attachment.download':'proposal.preview',path.startsWith('/app/preview/client/attachments/')?path.split('/').at(-1)!:String(url.searchParams.get('id')));return response}
  if(path==='/api/platter/agent/mcp')return handleMcp(request,env,actor)
  const received=path.match(/^\/api\/platter\/(agent\/)?inputs\/([\w-]+)\/([\w-]+)$/);if(received){need(request.method==='GET','Download with GET',405);return await downloadInput(env.DB,actor,received[2],received[3])}
  if(path==='/app/document-import'){need(request.method==='POST','Use a document upload',405);const result=await importDocument(env,actor,await request.formData());await recordAudit(env.DB,actor,'document.import',result.id);return request.headers.get('accept')==='application/json'?json(result):new Response(null,{status:303,headers:{...headers,location:'/app/proposal?id='+encodeURIComponent(result.id)}})}
  if(path==='/api/platter/document-export'){need(['GET','POST'].includes(request.method),'Use a document download',405);const id=String(url.searchParams.get('id'));const result=await exportDocument(env,actor,id,String(url.searchParams.get('format')),url.searchParams.get('optionId')??undefined,url.searchParams.get('size')??'letter',request.method==='POST'?await body(request,30*1024*1024):undefined);await recordAudit(env.DB,actor,'document.export',id);return result}
  if(request.method==='POST'&&path==='/app/document-media'){need(request.headers.get('content-type')?.includes('multipart/form-data'),'Use a media upload form',415);const result=await uploadDocumentMedia(env.DB,actor,await request.formData());await recordAudit(env.DB,actor,'document.media.upload',result.id);return request.headers.get('accept')==='application/json'?json(result):new Response(null,{status:303,headers:{...headers,location:'/app/proposal?id='+encodeURIComponent(result.id)+'&mediaUploaded=1'}})}
  if(request.method==='POST'&&path==='/app/attachment'){need(request.headers.get('content-type')?.includes('multipart/form-data'),'Use a file upload form',415);const data=await request.formData();if(!data.get('kind'))await permitted(env.DB,actor,data.get('id'),'edit');const result=await attachmentUpload(env.DB,actor,data);await recordAudit(env.DB,actor,data.get('kind')?'vendor-document.save':'attachment.upload',String(result.id??data.get('kind')));return await renderPrivateApp(env,actor,result.id?'/app/proposal?id='+encodeURIComponent(result.id):'/app/settings',{message:result.id?'Document saved. Review the revision before approving.':'Document saved. Existing revisions retain their files.'})}
  if(request.method==='POST'&&path==='/app/paper-acceptance'){need(request.headers.get('content-type')?.includes('multipart/form-data'),'Use a file upload form',415);const result=await paperAcceptance(env.DB,actor,await request.formData());await recordAudit(env.DB,actor,'acceptance.upload',result.id);return await renderPrivateApp(env,actor,'/app/proposal?id='+encodeURIComponent(result.id),{message:result.unpriced?'Accepted by upload. The signed copy is retained.':'Accepted by upload. The deposit invoice is ready to export.'})}
  if(request.method==='GET'){
   const media=path.match(/^\/api\/platter\/document-media\/([\w-]+)\/([\w-]+)$/);if(media){const row=await permitted(env.DB,actor,media[1]);return await documentMedia(env.DB,negotiatedView(row,await pendingNegotiation(env.DB,row.id)),media[2])}
   const dispute=path.match(/^\/api\/platter\/disputes\/([^/]+)\/evidence\.pdf$/);if(dispute){const response=await disputePdf(env,actor,decodeURIComponent(dispute[1]),url.searchParams.get('submission'),url.searchParams.get('packet'));await recordAudit(env.DB,actor,'dispute.evidence',decodeURIComponent(dispute[1]));return response}
   if(path==='/api/platter/agreement.pdf'||path==='/api/platter/certificate.pdf'||path==='/api/platter/certificate.json')return await agreementArtifact(env,String(url.searchParams.get('id')),path.split('/').at(-1)!,{actor})
   if(path==='/api/platter/archives'){need(administrators.includes(actor.role),'Only owner and admins read archive history',403);return json(await archiveState(env,actor))}
   if(path==='/api/platter/engagement')return json(await engagement(env,actor,String(url.searchParams.get('id')??'')))
   if(path==='/api/platter/tracking-alerts'){need(senders.includes(actor.role),'Only current proposal senders read open notices',403);return json({alerts:await senderAlerts(env.DB,actor)})}
   if(path==='/api/platter/crm/card-preview')return json(await hubspotCardData(env,actor,url.searchParams.get('dealId'),url.searchParams.get('accountId')))
   if(path==='/api/platter/crm/source')return json(await crmDraftSources(env,actor,url.searchParams.get('id')))
   if(path==='/api/platter/watch')return json({watcher:await watcherState(env,actor,url.searchParams.get('id'))})
   if(path==='/api/platter/sms')return json(await smsHistory(env,actor,url.searchParams.get('id')))
   if(path==='/api/platter/internal-pricing.pdf'){const response=await internalPricingPdf(env,actor,url.searchParams);await recordAudit(env.DB,actor,'pricing.export',String(url.searchParams.get('id')));return response}
   if(path==='/api/platter/delivery-review')return json(await reviewDelivery(env.DB,actor,Object.fromEntries(url.searchParams)))
   if(path==='/api/platter/imported-original')return await importedOriginal(env.DB,actor,url.searchParams)
   if(path==='/api/platter/business-original')return await businessOriginal(env,actor,url.searchParams)
   if(path==='/api/platter/client-original'){const response=await clientOriginal(env,actor,url.searchParams);await recordAudit(env.DB,actor,'import.journal',String(url.searchParams.get('job')));return response}
   if(path==='/api/platter/company-records.zip'){const response=await businessFiles(env,actor,url.searchParams);await recordAudit(env.DB,actor,'records.export',url.searchParams.get('movein')??'part '+(url.searchParams.get('part')??'1'));return response}
   if(path==='/api/platter/people.csv'){need(actor.role==='owner','Only the owner downloads the address book',403);const csv=await peopleCsv(env.DB,actor);await recordAudit(env.DB,actor,'people.export','clients');return new Response(csv,{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="platter-people.csv"'}})}
   if(path==='/api/platter/business-records'){need(actor.role==='owner','Only the owner reads imported business records',403);return json(await businessRecords(env.DB,actor))}
   const attachment=path.match(/^\/api\/platter\/attachments\/([\w-]+)(?:\/([\w-]+))?$/);if(attachment){let files;if(attachment[2]){need(actor.role!=='agent','A person downloads proposal files',403);const row=await permitted(env.DB,actor,attachment[1]),paper=await paperRow(env.DB,row.id);files=[...copyAttachments(snapshot(row).attachments),...(paper?[paperFile(paper)]:[])]}else{need(administrators.includes(actor.role),'Only owner and admins read vendor settings',403);files=await vendorDocuments(env.DB)}const file=files.find(f=>f.id===(attachment[2]??attachment[1]));need(file,'Attachment not found',404);await recordAudit(env.DB,actor,'attachment.download',file.id);return downloadAttachment(env.DB,file)}
   if(path==='/app/audit'||path==='/api/platter/audit'||path==='/api/platter/audit.csv'){const rows=await auditRows(env.DB,actor,url.searchParams);if(path==='/app/audit'){const zone=await installationZone(env.DB),person=await env.DB.prepare('SELECT display_name FROM oa_operators WHERE id=?').bind(actor.id).first<{display_name:string}>();const names=await auditNames(env.DB);return document('Audit log',inZone(zone,()=>auditPage(rows,url.searchParams,names)),{actor,path,zone,name:person?.display_name,eyebrow:'<p class="eyebrow">Audit · who did what, and when</p>'})}return path.endsWith('.csv')?new Response(auditCsv(rows),{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename=platter-audit.csv'}}):json({rows})}
   if(path==='/app/proposal'){
    const ids=url.searchParams.getAll('id'),id=ids[0]
    if(ids.length!==1||!id||id!==id.trim())return renderProposalUnavailable(actor)
    try{
     await permitted(env.DB,actor,id)
    }catch(error){
     const status=(error as {status?:number}).status
     if(status===400||status===404)return renderProposalUnavailable(actor)
     if(status===403)return renderProposalUnavailable(actor,403)
     throw error
    }
    await recordAudit(env.DB,actor,'proposal.view',id)
    return await renderPrivateApp(env,actor,path+url.search)
   }
   if(pages.has(path)){if(path==='/app/crm-card')await hubspotCardData(env,actor,url.searchParams.get('dealId'),url.searchParams.get('accountId'));if(path==='/app'&&url.searchParams.get('view')==='recorded-revenue')need(revenueReaders.includes(actor.role),'Your role cannot view revenue reports',403);if(path==='/app/catalog')need(catalogReaders.includes(actor.role),'Your role cannot access catalog prices',403);if(path==='/app/library')need(libraryReaders.includes(actor.role),'Your role cannot access the content library',403);if(['/app/team','/app/approvals','/app/settings'].includes(path))need(administrators.includes(actor.role)||(path==='/app/team'&&actor.role!=='agent'),'Administrator access required',403);return await renderPrivateApp(env,actor,path+url.search)}
   if(path==='/api/platter/offline-invoices'){need(financeRoles.includes(actor.role),'Only owner, admins and billing read accounting invoices',403);const invoices=(await offlineAccountingState(env,actor)).offlineInvoices;const rows=url.searchParams.get('overdue')==='yes'?invoices.filter(x=>x.overdue):invoices;return json({rows,count:rows.length})}
   if(path==='/api/platter/followups'){
    need(reporters.includes(actor.role),'Your role cannot view sales follow-ups',403)
    const owner=url.searchParams.get('owner') || undefined
    return json((await salesReport(env,actor,'queue',{owner})).followups)
   }
   if(path==='/api/platter/questions')return json({questions:await openQuestions(env.DB,actor)})
   if(path==='/api/platter/send-requests')return json({requests:await sendRequests(env.DB,actor)})
   if(path==='/api/platter/pipeline.csv'){need(administrators.includes(actor.role),'Only owner and admins export the pipeline report',403);const s=await state(env,actor),csv=pipelineCsv(pipeline(s.proposals,url.searchParams,await currentTime(env.DB),s.followups));await recordAudit(env.DB,actor,'report.export','pipeline');return new Response(csv,{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="platter-pipeline.csv"'}})}
   if(path==='/api/platter/template-search'){await ensurePdfSearch(env.DB,actor);const rows=searchTemplates(await templateState(env.DB,actor),url.searchParams.get('q')??'',url.searchParams);return json({count:rows.length,rows:rows.map(t=>({id:t.id,name:t.name,version:t.version,shared:Boolean(t.shared),folderId:t.folder_id}))})}
   if(path==='/api/platter/pipeline'){
    need((url.searchParams.get('view')==='recorded-revenue'?revenueReaders:reporters).includes(actor.role),'Your role cannot view this report',403)
    const ids=await searchCandidates(env.DB,actor,url.searchParams.get('q')??'')
    const report=await salesReport(env,actor,'pipeline',{candidateIds:ids})
    return json(pipeline(report.proposals,url.searchParams,report.now,report.followups))
   }
   if(isAgent)need(actor.scopes?.includes('proposals.read'),'Proposal context access required',403)
   if(path==='/api/platter/state'||path==='/api/platter/agent/context')return json(await state(env,actor))
   const file=path.match(/^\/api\/platter\/invoices\/([\w-]+)\.csv$/);if(file){need(actor.role==='owner','Only the owner downloads exports',403);const row=await env.DB.prepare('SELECT csv FROM p_invoices WHERE id=?').bind(file[1]).first<any>();need(row,'Export not found',404);await recordAudit(env.DB,actor,'invoice.download',file[1]);return new Response(row.csv,{headers:{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="platter-deposit.csv"'}})}
  }else if(commandPaths.includes(path)){
   const p=await body(request,path==='/app/action'&&url.searchParams.get('name')?.startsWith('business-import.')?6_200_000:150000),name=path==='/app/action'?url.searchParams.get('name')??'':String(p.name??''),input=path==='/app/action'?p:p.input as Record<string,unknown>;need(input&&typeof input==='object'&&!Array.isArray(input),'Provide an input object');submitted=input
   if(isAgent)need(['proposal.prepare','proposal.revise','proposal.prepare-discovery','client.save'].includes(name),'No grant for this action',403)
   let result=name==='proposal.origin'?await saveOrigin(env.DB,actor,input):name==='member.invite'?await inviteMember(env,actor,input,request):name==='send-request.resolve'?await resolveSendRequest(env.DB,actor,input):name.startsWith('agent.')?await credentialCommand(env.DB,actor,name,input):name.startsWith('document-import.')?await documentImportCommand(env.DB,actor,name,input):name.startsWith('import.')?await importCommand(env.DB,actor,name,input):await command(env,actor,name,input)
   const subject=String(name==='member.zone'?actor.id:name==='workspace.defaults'?'installation':(result as any)?.job?.id??(result as any)?.id??input.id??'clients');if(name!=='invoice.export'&&name!=='proposal.origin'&&name!=='dispute.authorize'&&name!=='payment.recovery-send'&&name!=='payment.reverse'&&!name.startsWith('question.')&&!name.startsWith('input.')&&name!=='proposal.withdraw'&&name!=='proposal.hold'&&name!=='proposal.lose'&&name!=='proposal.test-mail'&&name!=='signer.owner-code'&&name!=='client.message')await recordAudit(env.DB,actor,name,subject)
   if(path==='/app/action'&&name.startsWith('pricing.delivery.')){
    const location=new URL(back,env.AUTH_ORIGIN)
    location.searchParams.set('deliverySaved',name==='pricing.delivery.apply'?'revision':'evidence')
    if(name==='pricing.delivery.apply'&&input.change==='date')location.searchParams.delete('startDate')
    return new Response(null,{status:303,headers:{...headers,location:location.pathname+location.search+'#delivery-feasibility'}})
   }
   if(path==='/app/action'){if(['notification.route','notification.route.remove'].includes(name))return new Response(null,{status:303,headers:{...headers,location:back}});if(name==='document-import.create')return new Response(null,{status:303,headers:{...headers,location:'/app/import'}});if((name==='proposal.prepare'&&input.documentType==='unpriced')||name==='proposal.prepare-discovery'||name==='proposal.duplicate'||name==='proposal.change-order'||name==='template.start'||name==='crm.deal.apply'||name==='crm.pipedrive.apply'||name==='crm.zoho.apply'||name==='document-import.reissue')return new Response(null,{status:303,headers:{...headers,location:'/app/proposal?id='+encodeURIComponent(String((result as any).id))}});if(name.startsWith('document-import.'))result={...result as any,documentMovein:true};if(name.startsWith('business-import.'))result={...result as any,businessInput:input};if(['import.preview','import.apply'].includes(name))result={...result as any,csv:input.csv};const returnPath=back==='/app/proposal'?back+'?id='+encodeURIComponent(String(input.id??(result as any)?.id??'')):back;return await renderPrivateApp(env,actor,returnPath,{message:name==='dispute.submit'?String(result.message??'This submission is already recorded. Check its status below.'):name==='member.invite'||name==='client.message'?String(result.message):name==='payment.refund'?String(result.message??'Refund request already recorded. Check its status below.'):name==='proposal.test-mail'?'Test queued to your sign-in address. No client invitation was sent.':name==='signer.owner-code'?'Acceptance code made. Any earlier code for this offer has ended.':'Saved.',result})}
   return json(result)
  }
  return path.startsWith('/app')?renderMissing():json({error:'Not found'},404)
 }catch(error){const status=Number((error as any)?.status)||500;const message=status<500?(error as Error).message:commandPaths.includes(path)?'Platter could not confirm this. It may be saved, and a message or refund may already have left. Reload and check the record before you do it again.':'The change could not be completed. Reload and try again.';if(status>=500)console.error(error)
  const step=context&&request.method==='POST'?buyingStep(path,url.searchParams.get('name')):null
  // The buyer still gets the answer they were owed when the note of it cannot be kept.
  if(step)await recordRefusal(env,context.row,step,context.verified,status,message).catch(problem=>console.error(problem))
  if(isSigningForm&&status===410)return publicSigningPage(path,'Signing link unavailable',410,undefined,await firmName(env))
  if(isSigningForm&&status===400)return publicSigningPage(path,'Public signing form',400,message,await firmName(env))
  if(isClient&&path.endsWith('.json'))return json({error:context?clientText(message,clientLocale(context.row)):message},status)
  if(isClient&&context&&status!==403&&(!context.publicSubmission||context.verified||path.endsWith('/action'))){const r=renderClient(await clientView(env,context),context.token,{error:message});return new Response(r.body,{status,headers:r.headers})}
  if((path==='/app/attachment'||path==='/app/document-media'||path==='/app/paper-acceptance')&&actor){return renderPrivateApp(env,actor,back,{error:message,status})}
  if(path==='/app/action'&&actor)return renderPrivateApp(env,actor,back,{error:message,status,field:(error as any)?.field,command:url.searchParams.get('name')??undefined,input:submitted})
  if(pages.has(path)&&status===401)return new Response(null,{status:303,headers:{...headers,location:'/signin?returnTo='+encodeURIComponent(path+url.search)}})
  return json({error:message},status)
 }
}
