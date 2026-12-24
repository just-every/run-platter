import { companyName } from './firm-name'
import { offlineAccountingState } from './offline-accounting'
import { providerSyncHistory } from './crm/provider-sync'
import { failureNoticeSettings } from './payment-failure-notices'
import { renewalNoticeState } from './notifications/renewal'
import { expiryNoticeState } from './notifications/expiry'
import { xeroState } from './accounting/xero-jobs'
import { smsStates, smsTransportConfigured } from './sms'
import { syncHistory } from './crm/hubspot-sync'
import { notificationSettingsState, requestStates } from './notifications/commands'
import { archiveState } from './archiving/jobs'
import { companyTax, taxSettings } from './taxes'
import { taxChoices } from './tax-summary'
import { proposalSignatures, recipientPlan } from './recipients'
import { offerSigners } from './named-signers'
import { engagement as engagementDetails, proposalEngagement } from './tracking/index'
import { trackingState, trackingSettings, senderAlerts, purgeTracking } from './tracking'
import { collaborationStates } from './collaboration'
import { surchargeSettings } from './collection-fees'
import { proposalCollections } from './collection'
import { policyFromSettings, type CollectionCompletion } from './collection-policy'
import { outcomeSettings, crmOutcomeState } from './outcomes'
import { ensurePdfSearch } from './documents/pdf-search'
import { proposalMedia } from './documents/media'
import { documentOf } from './documents/blocks'
import { agentProposalDefaults } from './reminder-message-defaults'
import { reminderTemplates } from './reminder-messages'
import { upcomingReminders } from './reminder-schedule'
import { reminderOutlooks } from './reminder-outlook'
import { expiryDeadline } from './expiry-time'
import { reminderState } from './reminders'
import { resendReplyAvailable } from './question-reply-mail'
import { depositMismatches } from './deposit-mismatch'
import { recordedRevenue, revenueReaders } from './reports/recorded-revenue'
import { disputeState } from './disputes'
import { catalogState } from './catalog'
import { changeOrderEditors, changeOrderRecipient, signedScope } from './change-orders'
import { resourceFolders, proposalFolders } from './folders'
import { agreementChanges } from './agreement-position'
import { allocationState } from './payment-allocations'
import { paymentState } from './payments'
import { connectionState } from './connections'
import { salesConnectionState } from './sales-connection'
import { workspaceDefaults } from './workspace'
import { proposalPricing } from './internal-pricing'
import { libraryState } from './library'
import { administrators, scope, senders, editors, reporters, teamState } from './permissions'
import { approvalSettings, proposalApprovals } from './approvals'
import { followupQueue, type QueueOptions } from './followup/queue'
import { followupDrafts } from './followup/drafts'
import { starterTemplates } from './starter-templates'
import { templateState } from './templates'
import { installationZone } from './reports/report-state'
import { workspaceCurrency } from './currency-setting'
import { questionState, openQuestions } from './questions'
import { proposalInputState } from './inputs'
import { clientMessages } from './client-message'
import { clientOffers, heldRecipients } from './open-offer'
import { proposalExpiries, currentTime } from './expiry'
import { pdfState } from './documents/client-pdf'
import { businessState } from './business-records'
import { deliveryState } from './delivery'
import { vendorDocuments } from './attachments'
import { proposalSuggestions } from './suggestions'
import { sendRequests } from './send-requests'
import type { Bindings } from '../auth.server'
import { mailOff } from '../mail.server.mjs'
import { mailStatusSql } from './mail-outcome'
import { agentKeys } from './credentials'
import { acceptanceView } from './signing'
import { paperRows,paperView } from './paper-record'
import { reportState } from './reports/report-state'
import { importJobs, documentMoveinState } from './movein'
import { currentOffers, elsewhereAmong } from './movein/elsewhere'
import { countStops, erasedStops, listStops, saidStop, stoppedAmong } from './stops'
import { askedDeposit, type Actor } from './model'
import { capturesMail } from './mail'
import { revisionHistory } from './history'
import { negotiatedView } from './negotiation'
// Use only the proposals visible to the current actor. Queue filters never grant access.
export async function readFollowups(db:D1Database, proposals:any[], zone:string, now:number, options:QueueOptions) {
 const ids=JSON.stringify(proposals.map(p=>p.id))
 const visible=' WHERE proposal_id IN (SELECT value FROM json_each(?))'
 const [records,notices,renewals]=await db.batch([
  db.prepare('SELECT proposal_id,revision,due_date,action,closed_at FROM p_followups'+visible).bind(ids),
  db.prepare('SELECT proposal_id,closed_at FROM p_bounce_notices'+visible).bind(ids),
  db.prepare('SELECT proposal_id,due_date,action,closed_at,term_end FROM p_renewal_followups'+visible).bind(ids),
 ])
 return followupQueue(proposals,records.results,notices.results,zone,now,renewals.results,options)
}

// Share the live proposal scope, working revision, clock and status calculation
// with the app. Report requests don't need the rest of the editor or workspace.
async function salesInputs(env: Bindings, a: Actor, view: 'app' | 'queue' | 'pipeline', candidateIds?: string[]) {
 const db = env.DB, visibility = scope(a, 'view')
 const canWork = senders.includes(a.role), canReport = reporters.includes(a.role)
 const proposals = (await db.prepare('SELECT p.*,lang.locale AS client_locale,COALESCE(pub.name,c.name) AS clientName,c.email AS clientEmail,pub.company AS publicSigningCompany FROM p_proposals p JOIN p_clients c ON p.client_id=c.id LEFT JOIN p_client_locales lang ON lang.proposal_id=p.id LEFT JOIN p_public_signing_submissions pub ON pub.proposal_id=p.id WHERE ('+visibility.sql+')'+(candidateIds?' AND p.id IN (SELECT value FROM json_each(?))':'')+' ORDER BY p.created_at DESC,p.id').bind(...visibility.values,...(candidateIds?[JSON.stringify(candidateIds)]:[])).all<any>()).results.map(askedDeposit)
 if (view === 'app') {
  const recipientLocales=(await db.prepare('SELECT proposal_id,slot_id,locale FROM p_recipient_locales WHERE proposal_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(proposals.map(p=>p.id))).all<any>()).results
  for(const proposal of proposals){proposal.recipientLocales=(typeof proposal.recipient_plan==='string'?JSON.parse(proposal.recipient_plan):proposal.recipient_plan??[]).map((r:any)=>({id:r.id,name:r.name,locale:recipientLocales.find(c=>c.proposal_id===proposal.id&&c.slot_id===r.id)?.locale??proposal.client_locale??'en'}))}
 }
 const sendScope=scope(a,'send'),sendIds=new Set((await db.prepare('SELECT p.id FROM p_proposals p WHERE '+sendScope.sql).bind(...sendScope.values).all<any>()).results.map(p=>p.id))
 const memberZones=(await db.prepare('SELECT operator_id,time_zone FROM p_members').all<any>()).results,defaultZone=await installationZone(db)
 const outcomes=(await db.prepare('SELECT * FROM (SELECT * FROM p_outcomes UNION ALL SELECT * FROM p_outcome_records) ORDER BY occurred_at,revision').all<any>()).results
 const withdrawals=(await db.prepare('SELECT * FROM p_withdrawals ORDER BY withdrawn_at,id').all<any>()).results
 if (view !== 'app' || a.role !== 'owner') await purgeTracking(db, await currentTime(db))
 const tracking = view === 'app' ? await trackingState(db,a) : undefined
 const trackingPolicy = await trackingSettings(db)
 const viewed=canReport||canWork?(await db.prepare('SELECT DISTINCT proposal_id,revision FROM p_views').all<any>()).results:[]
 const logicalNow=await currentTime(db)
 const questions=a.role==='agent'?[]:(await questionState(db,undefined,canWork && view === 'app')).questions
 const negotiations=(await db.prepare('SELECT * FROM p_negotiations').all<any>()).results
 const papers=view === 'app' ? await paperRows(db) : []
 const [accepted,invoices]=await Promise.all([
  db.prepare('SELECT a.*,f.method AS verification_method FROM p_acceptances a LEFT JOIN p_signature_facts f ON f.proposal_id=a.proposal_id').all<any>(),
  db.prepare('SELECT id,proposal_id,number,exported_at FROM p_invoices').all<any>(),
 ])
 const personalTimeZone = memberZones.find(m => m.operator_id === a.id)?.time_zone ?? defaultZone
 const revenue=view === 'queue' ? undefined : await recordedRevenue(db,a)
 const pdfText=view === 'queue' ? [] : (await db.prepare('SELECT file_id,content FROM p_attachment_search').all<any>()).results
 const filing=(await db.prepare('SELECT * FROM p_proposal_filing').all<any>()).results

 const expiryFor = await proposalExpiries(db, proposals.map(p => p.id), logicalNow, defaultZone)
 const working = proposals.map(original => {
  const withdrawn = withdrawals.some(w => w.proposal_id === original.id && w.revision === original.revision)
  const p = negotiatedView(withdrawn ? {...original, status:'withdrawn'} : original, negotiations.find(n => n.proposal_id === original.id))
  return {original,p,withdrawn}
 })
 const approvalFor = await proposalApprovals(db, working.map(w => w.p), a)
 const engagementFor = a.role === 'owner' && view === 'app' ? await proposalEngagement(db,a,proposals.map(p => p.id)) : undefined

 async function project({original,p,withdrawn}: typeof working[number]) {
  const expiry = expiryFor(original)
  const approval = await approvalFor(p)
  const editable = ['draft','approved'].includes(p.status)
  const engagement = trackingPolicy.enabled && ['sent','accepted'].includes(p.status) && (canReport || canWork)
   ? (viewed.some(v => v.proposal_id === p.id && v.revision === p.revision) ? 'viewed' : 'unopened') : 'unavailable'
  const details = engagementFor ? engagementFor(p.id)
   : a.role === 'owner' && view === 'queue' && engagement === 'viewed'
    ? (({settings,...rest}) => rest)(await engagementDetails(env,a,p.id,false)) : undefined
  const acceptance = accepted.results.find(x => x.proposal_id === p.id)
  const awaitingApproval = editable && approval.required && !approval.complete
  const summary = {
   ...p, approval, awaitingApproval, expiry, engagement, activeWithdrawal:withdrawn,
   status: withdrawn && !p.negotiating ? 'withdrawn' : expiry.expired && !p.negotiating ? 'expired' : p.status,
   pipelineStatus: withdrawn ? (outcomes.find(o => o.proposal_id === p.id && o.revision === original.revision)?.kind ?? 'withdrawn')
    : expiry.expired ? 'expired' : awaitingApproval ? 'awaiting-approval' : p.status === 'sent' && engagement === 'viewed' ? 'viewed' : p.status,
   ownerTimeZone:memberZones.find(m => m.operator_id === p.sales_owner_id)?.time_zone ?? defaultZone,
   canSend:canWork && sendIds.has(p.id),
   ...(details ? {engagementDetails:details} : {}),
   questions:questions.filter(q => q.proposal_id === p.id),
   folderId:filing.find(f => f.proposal_id === p.id)?.folder_id ?? null,
   attachmentText:copyAttachmentSearch(p.attachments,pdfText), document:documentOf(p),
   options:typeof p.options === 'string' ? JSON.parse(p.options) : p.options,
   acceptance:acceptance ? {...acceptanceView(acceptance), ...(view === 'app' ? paperView(papers.find(x => x.proposal_id === p.id),a.role !== 'agent') : {})} : undefined,
   invoice:invoices.results.find(x => x.proposal_id === p.id),
   ...(revenue && revenueReaders.includes(a.role) ? {recordedRevenue:revenue.get(p.id) ?? {receivedCents:0,refundedCents:0,netReceivedCents:0,uncertainRefundCents:0,exportedDepositCents:0}} : {}),
  }
  return {p, summary, approval, expiry, acceptance}
 }
 return {proposals, working, project, personalTimeZone, logicalNow, trackingPolicy, canWork, canReport, sendIds,
  defaultZone, outcomes, withdrawals, tracking, accepted, filing}
}

export async function salesReport(env: Bindings, a: Actor, view: 'queue' | 'pipeline',
 {candidateIds, owner}: {candidateIds?: string[]; owner?: string} = {}) {
 const inputs = await salesInputs(env,a,view,candidateIds)
 const proposals = await Promise.all(inputs.working.map(async row => (await inputs.project(row)).summary))
 const drafts = view === 'queue' && a.role === 'owner' && inputs.trackingPolicy.enabled
  ? await followupDrafts(env.DB,proposals) : undefined
 const followups = inputs.canReport || inputs.canWork
  ? await readFollowups(env.DB,proposals,inputs.personalTimeZone,inputs.logicalNow,{drafts,owner}) : undefined
 return {proposals, followups, now:inputs.logicalNow}
}

export async function state(env:Bindings,a:Actor,candidateIds?:string[]){
 const db=env.DB
 await ensurePdfSearch(db,a)
 const {proposals, working, project, personalTimeZone, logicalNow, trackingPolicy, canWork, canReport, sendIds,
  defaultZone, outcomes, withdrawals, tracking, accepted, filing} = await salesInputs(env,a,'app',candidateIds)
 // Who prepares offers may choose any client by name and email. The rest of a client's details follow the offers a person may see.
 const known=new Set(proposals.map(p=>p.client_id)),everything=a.role==='agent'||administrators.includes(a.role)
 const clients=(await db.prepare('SELECT * FROM p_clients ORDER BY name,id').all<any>()).results
  .filter(c=>everything||editors.includes(a.role)||known.has(c.id)).map(c=>everything||known.has(c.id)?c:{id:c.id,name:c.name,email:c.email,version:c.version})
 const sectionLocks=(await db.prepare('SELECT * FROM p_proposal_locks UNION ALL SELECT * FROM p_proposal_block_locks ORDER BY section').all<any>()).results
 const ids = proposals.map(p => p.id), visibleIds = JSON.stringify(ids)
 const [defaults,policies] = await db.batch<any>([
  db.prepare('SELECT * FROM p_proposal_defaults WHERE proposal_id IN (SELECT value FROM json_each(?))').bind(visibleIds),
  db.prepare('SELECT proposal_id,completion FROM p_collection_policy WHERE proposal_id IN (SELECT value FROM json_each(?))').bind(visibleIds),
 ])
 const savedDefaults = new Map(defaults.results.map(r => [r.proposal_id,JSON.parse(r.settings)]))
 const completions = new Map<string,CollectionCompletion>(policies.results.map(r => [r.proposal_id,r.completion]))
 const owner = a.role==='owner' ? {env,actor:a} : undefined
 const collectionFor = a.role==='agent' ? undefined : await proposalCollections(db,ids,Boolean(owner),owner)
 const mismatches = a.role!=='agent'||a.scopes?.includes('settlements.read') ? await depositMismatches(db,ids,a.role!=='agent'||a.scopes!.includes('payments.record')) : undefined
 const testMail=(await db.prepare("SELECT actor_id,subject AS proposal_id,occurred_at FROM p_audit WHERE action='proposal.test-mail' ORDER BY occurred_at DESC,id DESC").all<any>()).results
 const replacements=a.role==='agent'?[]:(await db.prepare('SELECT * FROM p_signer_replacements ORDER BY replaced_at,id').all<any>()).results
 const invitationMessages=a.role==='agent'?[]:(await db.prepare('SELECT * FROM p_invitation_messages ORDER BY queued_at DESC,id DESC').all<any>()).results
 const pdf=await pdfState(db)
 const delivery=await deliveryState(env,a)
 const deliveries=(await db.prepare("SELECT m.proposal_id,"+mailStatusSql()+" AS status FROM p_mail m WHERE m.subject LIKE 'Your proposal:%' ORDER BY m.created_at DESC").all<any>()).results
 const shares=canWork?await db.prepare('SELECT proposal_id,token,slot_id,embed_origin,recipient FROM p_shares').all<any>():{results:[]}
 const approvalRequests=await requestStates(env,a,ids)
 const visible=new Set(ids)
 // Use working prices during negotiations and keep signatures on the sent revision.
 const pricesFor = await proposalPricing(db,a,working.map(w => w.p))
 const signaturesFor = a.role==='agent' ? undefined : await proposalSignatures(db,proposals)
 // An agent learns who signed and who has not, never the private links or what they wrote.
 const signersFor = a.role==='agent' ? await offerSigners(db,working.map(w => w.p)) : undefined
 const mediaFor = editors.includes(a.role) ? await proposalMedia(db,ids) : undefined
 const suggestionsFor = await proposalSuggestions(db,ids)
 const messages = a.role==='agent'?[]:await clientMessages(db,ids)
 const inputsFor = await proposalInputState(db,a,ids), changesFor = await agreementChanges(db,ids)
 const smsFor = canWork ? await smsStates(env,a,ids.filter(id => sendIds.has(id))) : undefined
 const visibleOrders=a.role==='agent'?[]:(await db.prepare('SELECT proposal_id AS proposalId,agreement_id AS agreementId FROM p_change_orders').all<{proposalId:string,agreementId:string}>()).results
  .filter(link=>visible.has(link.proposalId))
 const oldOffers=canWork&&a.role!=='agent'?await currentOffers(db):[],buyers=oldOffers.length?(await db.prepare('SELECT id,name,email,variable_fields FROM p_clients').all<{id:string;name:string;email:string;variable_fields:string|null}>()).results:[]
 const changeOrders=visibleOrders.filter(link=>visible.has(link.agreementId))
 const changeOrderDetails=new Map(await Promise.all(visibleOrders.map(async ({proposalId})=>[proposalId,{
  changeOrder:true,
  ...(sendIds.has(proposalId)?{changeOrderRecipient:await changeOrderRecipient(db,proposalId)}:{}),
 }] as const)))
 const currency=await workspaceCurrency(db)
 const changeOrderScopes=changeOrderEditors.includes(a.role)?Object.fromEntries(accepted.results
  .filter(row=>visible.has(row.proposal_id)&&row.currency===currency)
  .map(row=>[row.proposal_id,signedScope(row)])):{}
 const mailReplies=(await db.prepare('SELECT id,proposal_id,revision,client_id,client_email,claimed_from,spf_result,dkim_result,text,received_at FROM p_mail_replies ORDER BY received_at,id').all<any>()).results
 const mailAttributions=(await db.prepare('SELECT m.*,o.email AS actor_email FROM p_mail_attributions m JOIN oa_operators o ON o.id=m.actor_id ORDER BY m.occurred_at DESC,m.mail_id').all<any>()).results
 const deliveryChanges=(await db.prepare('SELECT * FROM p_delivery_changes ORDER BY occurred_at,sequence').all<any>()).results
 const clientHas=await clientOffers(db,working.map(w=>w.p.id),a)
 // Open offers to somebody who asked not to be emailed, so the sender is offered the link to pass on instead. It goes by the address the send itself uses.
 const reached=a.role!=='agent'&&await countStops(db)?(await db.prepare("SELECT p.id,COALESCE(s.recipient,(SELECT a.email FROM p_change_orders o JOIN p_acceptances a ON a.proposal_id=o.agreement_id WHERE o.proposal_id=p.id),c.email) AS email FROM p_proposals p JOIN p_clients c ON c.id=p.client_id LEFT JOIN p_shares s ON s.proposal_id=p.id AND s.slot_id='client' WHERE p.id IN (SELECT value FROM json_each(?)) AND p.status IN ('draft','approved','sent')").bind(visibleIds).all<{id:string;email:string}>()).results:[]
 for(const offer of reached)if(clientHas.get(offer.id)?.state==='stopped')offer.email=(await heldRecipients(db,working.find(w=>w.p.id===offer.id)!.p))[0]?.email??offer.email
 const stopsOf=await stoppedAmong(db,reached.map(offer=>offer.email)),noEmail=new Map(reached.flatMap(offer=>{const stop=stopsOf.get(offer.email);return stop?[[offer.id,saidStop(stop,'This client')] as const]:[]}))
 const reminders=await reminderState(db,a),outlookFor=await reminderOutlooks(env,ids,a)
 const replyCapNotices=a.role==='owner'?(await db.prepare('SELECT n.*,p.title FROM p_mail_reply_cap_notices n JOIN p_proposals p ON p.id=n.proposal_id ORDER BY n.created_at DESC,n.mail_id').all<any>()).results:[]
 const proposalFolderNames=await proposalFolders(db,a)
 const collaboration=await collaborationStates(db,a,visible)
 const companySetting=(await companyTax(db,logicalNow)).current
 const result={...await offlineAccountingState(env,a),...await allocationState(env,a),electronicRequests:a.role==='owner'?(await db.prepare('SELECT r.*,p.title FROM p_electronic_requests r JOIN p_proposals p ON p.id=r.proposal_id WHERE r.proposal_id IN (SELECT value FROM json_each(?)) ORDER BY r.sequence DESC').bind(JSON.stringify([...visible])).all<any>()).results:[],paymentFailureNotices:await failureNoticeSettings(db,a),notificationSettings:await notificationSettingsState(env,a),...await documentMoveinState(db,a),origin:env.AUTH_ORIGIN,companyName:await companyName(env),tracking,trackingAlerts:await senderAlerts(db,a),collaborationPeople:a.role==='agent'?undefined:Object.fromEntries([...collaboration].map(([id,value])=>[id,value.people])),collaborationRoutes:['owner','admin'].includes(a.role)?(await db.prepare('SELECT r.id,r.provider,r.kind,r.destination,c.route_id AS enabled FROM p_notification_routes r JOIN p_notification_route_authority auth ON auth.route_id=r.id LEFT JOIN p_collaboration_routes c ON c.route_id=r.id').all<any>()).results:[],outcomeSettings:senders.includes(a.role)?await outcomeSettings(db):undefined,crmOutcomes:await crmOutcomeState(db,a),reminderTemplates:await reminderTemplates(db,a),reminderPolicy:reminders.policy,replyCapNotices,clientMailRepliesAvailable:resendReplyAvailable(env),smsTransportAvailable:smsTransportConfigured(env),disputes:await disputeState(env,a),catalogItems:await catalogState(db,a),resourceFolders:[...await resourceFolders(db,a),...await proposalFolders(db,a)],paymentRecords:await paymentState(env,a),archiving:await archiveState(env,a),connections:await connectionState(env,a),salesConnection:await salesConnectionState(env,a),driveOAuth:Boolean(env.GOOGLE_DRIVE_CLIENT_ID&&env.GOOGLE_DRIVE_CLIENT_SECRET),mailboxOAuth:{gmail:Boolean(env.GOOGLE_MAIL_CLIENT_ID&&env.GOOGLE_MAIL_CLIENT_SECRET),microsoft:Boolean(env.MICROSOFT_MAIL_CLIENT_ID&&env.MICROSOFT_MAIL_CLIENT_SECRET)},...(['owner','admin'].includes(a.role)?{collectionFees:await surchargeSettings(db),taxSettings:a.role==='owner'?await taxSettings(db):undefined,workspaceDefaults:await workspaceDefaults(db)}:{}),libraryItems:await libraryState(db,a),personalTimeZone,workspaceCurrency:currency,companyTax:companySetting&&a.role!=='agent'?taxChoices(companySetting):undefined,...await teamState(db,a),...(['owner','admin'].includes(a.role)?{approvalSettings:await approvalSettings(db)}:{}),...await businessState(db,a),...await reportState(env,a),actor:{id:a.id,email:a.email,role:a.role},clients,openQuestions:canWork?await openQuestions(db,a):[],mailTransport:env.MAIL_PROVIDER,mailOff:mailOff(env),bounceNotices:delivery.bounceNotices,deliveryEventsAvailable:['resend','sendgrid'].includes(env.MAIL_PROVIDER??'')&&Boolean(env.MAIL_WEBHOOK_KEY),vendorDocuments:['owner','admin'].includes(a.role)?await vendorDocuments(db):[],stops:a.role==='owner'?await listStops(db):[],stopsErased:a.role==='owner'?await erasedStops(db):0,importedClients:a.role==='owner'?(await db.prepare('SELECT DISTINCT client_id FROM p_import_client_revisions').all<any>()).results.map(r=>r.client_id):[],sendRequests:a.role==='owner'?await sendRequests(db,a):[],revisions:await revisionHistory(db,visible,a.role!=='agent'),proposals:await Promise.all(working.map(async row=>{
  const {p,summary,approval,expiry,acceptance}=await project(row)
  const costs = await pricesFor?.(p,acceptance)
  const deliveryDefault = savedDefaults.get(p.id), outlook = await outlookFor(p.id)
  const collectionPolicy = policyFromSettings(completions.get(p.id),deliveryDefault ?? {})
  const collection = await collectionFor?.(p.id,acceptance,() => collectionPolicy)
  const reminder=reminders.settings.find(s=>s.proposal_id===p.id&&s.revision===p.revision),provisional=['draft','approved'].includes(p.status)||Boolean(p.negotiating),previewSentAt=provisional?logicalNow:expiry.sentAt,previewZone=provisional?defaultZone:expiry.timeZone,previewExpiry=provisional?expiryDeadline(expiry.mode,expiry.days,expiry.date,previewSentAt,previewZone):{expiresOn:expiry.date,deadlineAt:expiry.deadlineAt},claimed=reminders.runs.filter(r=>r.proposal_id===p.id&&r.revision===p.revision&&r.recipient===reminder?.recipient&&r.kind==='scheduled'),reminderSettings=reminder?JSON.parse(reminder.settings):null,preview={expiryDate:previewExpiry.expiresOn,timeZone:previewZone,provisional,reminders:reminder&&previewSentAt!==null?upcomingReminders(reminderSettings,previewSentAt,reminder.time_zone,previewExpiry,reminders.policy,claimed.map(r=>r.slot),logicalNow):[]};
  const buyer=oldOffers.length&&sendIds.has(p.id)&&['draft','approved'].includes(p.status)?buyers.find(c=>c.id===p.client_id):undefined
  const signers = signersFor?.(summary)
  const linkRecipient=sendIds.has(p.id)&&p.status==='sent'&&!recipientPlan(p).length?shares.results.find(s=>s.proposal_id===p.id)?.recipient:null
  return {...summary,
   ...(signers?{signers}:{}),
   ...(linkRecipient&&linkRecipient!==p.clientEmail?{linkRecipient}:{}),
   ...(clientHas.has(p.id)?{clientHas:clientHas.get(p.id)}:{}),
   ...(buyer?{openElsewhere:[],...elsewhereAmong(oldOffers,buyer)}:{}),
   ...(sendIds.has(p.id)&&noEmail.has(p.id)?{noEmail:noEmail.get(p.id)}:{}),
   canChooseClientLanguage:a.role==='owner',
   ...(smsFor&&sendIds.has(p.id)?{sms:await smsFor(p.id)}:{}),
   ...(signaturesFor?{recipientLinks:recipientPlan(p).length&&sendIds.has(p.id)?shares.results.filter(s=>s.proposal_id===p.id):[],recipientSignatures:signaturesFor(p.id)}:{}),
   collaboration:a.role==='agent'?undefined:{threads:collaboration.get(p.id)?.threads??[]},
   ...(mismatches?.has(p.id)?{depositMismatch:mismatches.get(p.id)}:{}),
   collection,collectionPolicy,collectionPolicyEditable:['owner','admin'].includes(a.role),
   folderVersion:filing.find(f=>f.proposal_id===p.id)?.version??0,folderName:proposalFolderNames.find(f=>f.id===filing.find(f=>f.proposal_id===p.id)?.folder_id)?.name??null,
   documentMedia:mediaFor?.(p.id)??[],
   inputs:inputsFor(p.id),
   ...(acceptance&&changesFor(p.id).length?{agreementChanges:changesFor(p.id).map(({reason,...change})=>a.role==='agent'?change:{...change,reason})}:{}),
   lockedSections:sectionLocks.filter(l=>l.proposal_id===p.id).map(l=>l.section),
   ...(deliveryDefault?{deliveryDefaults:a.role==='agent'?agentProposalDefaults(deliveryDefault):deliveryDefault}:{}),
   ...(outlook?{reminders:outlook}:{}),
   ...(costs?{internalPricing:costs}:{}),approvalRequests:approvalRequests.get(p.id)??[],
   canEditExternal:['owner','admin'].includes(a.role),canEdit:editors.includes(a.role),canUnlock:['owner','admin','manager'].includes(a.role)&&sendIds.has(p.id),canApprove:approval.steps.some(s=>s.canApprove),
   ...(a.role!=='agent'?{clientMessages:messages.filter(m=>m.proposal_id===p.id),signerReplacements:replacements.filter(m=>m.proposal_id===p.id),invitationMessages:invitationMessages.filter(m=>m.proposal_id===p.id)}:{}),
   testMail:testMail.filter(t=>t.proposal_id===p.id&&(a.role==='owner'||t.actor_id===a.id)),outcomes:outcomes.filter(o=>o.proposal_id===p.id),withdrawals:withdrawals.filter(w=>w.proposal_id===p.id),
   pdfDownloadsEnabled:pdf.settings.find(r=>r.proposal_id===p.id)?.enabled!==0,pdfDownloads:pdf.downloads.filter(r=>r.proposal_id===p.id),
   attachments:typeof p.attachments==='string'?JSON.parse(p.attachments):p.attachments??[],
   ...suggestionsFor(p.id),
   ...(a.role!=='agent'?{deliveryPreview:preview,deliveryChanges:deliveryChanges.filter(c=>c.proposal_id===p.id)}:{}),
   reminderSettings:a.role==='agent'?null:reminders.settings.find(s=>s.proposal_id===p.id)??null,reminderRuns:a.role==='agent'?[]:reminders.runs.filter(r=>r.proposal_id===p.id),reminderOptouts:a.role==='agent'?[]:reminders.optouts.filter(r=>r.proposal_id===p.id),
   mailReplies:a.role==='agent'?[]:mailReplies.filter(m=>m.proposal_id===p.id),mailAttributions:mailAttributions.filter(m=>m.proposal_id===p.id),
   deliveries:delivery.deliveries.filter(d=>d.proposal_id===p.id),delivery:delivery.deliveries.find(d=>d.proposal_id===p.id)?.status??deliveries.find(d=>d.proposal_id===p.id)?.status,
   preparedByName:p.prepared_by.startsWith('agent:')?'Agent':p.prepared_by,shareToken:sendIds.has(p.id)?shares.results.find(x=>x.proposal_id===p.id)?.token:undefined}
 })),agentKeys:await agentKeys(db,a),importJobs:a.role==='owner'?await importJobs(db,a):[],outbox:a.role==='owner'&&capturesMail(env)?(await db.prepare('SELECT id,proposal_id,recipient,subject,body,status FROM p_mail ORDER BY created_at DESC LIMIT 30').all()).results:[]}
 const noticeState={...await expiryNoticeState(env,a,sendIds),...await renewalNoticeState(env,a,sendIds)}
 for(const row of result.proposals){
  Object.assign(row,changeOrderDetails.get(row.id))
  if(a.role==='agent'){
   row.canEdit=Boolean(a.scopes?.includes('proposals.write'))
   // A proposal reader needs the decision, not the signature or field values.
   if(row.acceptance){
    const {revision,optionId,totalCents,depositCents,acceptedAt,currency,documentType}=row.acceptance
    row.acceptance={revision,optionId,totalCents,depositCents,acceptedAt,currency,documentType}
   }
  }
 }
 const drafts=a.role==='owner'&&trackingPolicy.enabled?await followupDrafts(db,result.proposals):undefined
 return {...result,changeOrders,changeOrderScopes,crmProviderSyncHistory:await providerSyncHistory(env,a),...noticeState,xero:await xeroState(env,a),crmSyncHistory:await syncHistory(env,a),crmDraftSources:['owner','admin'].includes(a.role)?(await db.prepare('SELECT * FROM p_crm_draft_sources').all<any>()).results:[],starterTemplates:starterTemplates(),templates:await templateState(db,a),...(canReport||canWork?{followups:await readFollowups(db,result.proposals,personalTimeZone,logicalNow,{drafts}),followupActions:(await db.prepare('SELECT * FROM p_followup_actions ORDER BY occurred_at,id').all<any>()).results.filter(r=>visible.has(r.proposal_id))}:{})}
}

function copyAttachmentSearch(value:any,rows:any[]){const files=typeof value==='string'?JSON.parse(value):value??[];return files.map((file:any)=>rows.find(row=>row.file_id===file.id)?.content??'').join('\n')}
