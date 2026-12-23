import { electronicRecordsPanel } from './electronic-records'
import { electronicConsent, signingDecision } from '../electronic-records'
import { inClientLocale, ui, clientText, clientLocale } from '../locales'
import { recipientClientPanel } from './recipients'
import { clientChangePanel } from './agreement-changes'
import { collectionPanel } from './collection'
import { companyPricesSentence, isCompanyTax } from '../company-tax'
import { optionTax, packageTotal } from '../taxes'
import { paymentDaysSentence, paymentTerms, upFront } from '../payment-terms'
import { schedulePanel } from './payment-terms'
import { documentBlocks, documentBrandCss, signatureMarkImage } from './blocks'
import { documentOf } from '../documents/blocks'
import { signatureImageLimit, signatureSlot } from '../documents/signature-marks'
import { hasExpandedSelection, itemChoices, selectedSummary, selectionChoices } from './packages'
import { pricingTables } from './pricing'
import { sectionConditions } from '../conditional'
import { previewBanner, previewSelection } from './preview'
import { offerSelection } from '../selection'
import { clientQuestions } from './questions'
import { clientInputsPanel } from './inputs'
import { clientExpiryPanel } from './expiry'
import { attachmentList } from './attachments'
import { clientSuggestions } from './suggestions'
import { changes } from './history'
import { acceptanceMethod } from './paper'
import { clientWithoutMail, closedWithoutMail, ownerCodePanel } from './no-mail'
import { ownerCode } from '../signer-methods'
import { date, escape, field, hidden, inCurrency, inZone, money, optionPair, panel, type Feedback } from './shared'
import { firstRelease, pricesSentence } from '../currency'
import { document } from './shell'
import { hostedPath } from '../hosted-session'
import branding from '#platter-branding'

// The client reads every time in the installation's zone, the same as the owner sees the same event.
export function renderClient(view: any, token: string, feedback?: Feedback): Response {
  view={...view,clientLocale:view.clientLocale??clientLocale(view)}
  feedback=feedback?{...feedback,...(feedback.error?{error:clientText(feedback.error,view.clientLocale??'en')}:{}),...(feedback.message?{message:clientText(feedback.message,view.clientLocale??'en')}:{})}:feedback
  const response=inClientLocale(view.clientLocale??'en',()=>inCurrency(view.currency??'AUD',()=>inZone(view.timeZone, () => view.verificationRequired&&!view.verified?(view.hosted?hostedVerification(view,feedback):recipientVerification(view,token,feedback)):clientDocument(view, token, feedback))))
  if(view.embedOrigin)response.headers.set('Content-Security-Policy',response.headers.get('Content-Security-Policy')!.replace("frame-ancestors 'none'",'frame-ancestors '+view.embedOrigin))
  if(view.verified&&!view.preview)response.headers.set('Content-Security-Policy',response.headers.get('Content-Security-Policy')!.replace("img-src 'self'","img-src 'self' data:"))
  return response
}

function signatureControls() {
  const invalidUpload=escape(ui('Choose a readable PNG up to 64 KiB and 1024 × 512 pixels.'))
  const missingDrawing=escape(ui('Draw your signature before adopting it.'))
  return ui`<fieldset data-signature-controls data-max-bytes="${signatureImageLimit}" data-invalid-upload="${invalidUpload}" data-missing-drawing="${missingDrawing}" hidden disabled>
    <legend>Your signature</legend>
    <label>Signature method<select name="signatureMethod">
      <option value="typed">Type my name</option><option value="drawn">Draw my signature</option><option value="uploaded">Upload a PNG</option>
    </select></label>
    <div data-signature-draw hidden>
      <p>Draw with your finger, mouse or pen.</p>
      <canvas class="signature-pad" width="640" height="200" aria-label="Signature drawing area" role="img"></canvas>
      <button type="button" class="secondary" data-signature-clear>Clear drawing</button>
    </div>
    <div data-signature-upload hidden>
      <label>Signature PNG<input type="file" accept="image/png"></label>
      <p>Up to 64 KiB and 1024 × 512 pixels.</p>
      <img class="signature-mark" alt="${escape(ui('Signature preview'))}" hidden>
    </div>
    <label class="choice" data-signature-adoption hidden><input type="checkbox" name="signatureAdoption" value="yes" disabled><span>I adopt this image as my signature for this agreement.</span></label>
    <input type="hidden" name="signatureImage" disabled>
    <p data-signature-status role="status" hidden></p>
  </fieldset><script src="/signature-capture.js" defer></script>`
}

function unplacedSignatures(view:any) {
  const signers=view.signatures??(view.signatureMark?[{name:view.acceptance.name,signatureMark:view.signatureMark}]:[])
  const placed=new Set(documentOf(view).blocks.filter(block=>block.type==='signature').map(block=>signatureSlot(view,block)))
  return signers.filter((signer:any)=>signer.signatureMark&&!placed.has(signer.slotId)).map((signer:any)=>'<p>'+escape(signer.name)+'</p>'+signatureMarkImage(signer.signatureMark)).join('')
}
/** Everyone else whose signature completed the agreement. */
const alsoSigned = (view: any) => (view.recipientProgress?.signatures ?? []).filter((s: any) => ['signer', 'countersigner'].includes(s.role) && !s.voidedAt && s.slotId !== view.recipientProgress.clientSlot).map((s: any) => `<br>${escape(s.name)}`).join('')
/** What choosing this option asks for on signing. An offer with nothing up front says nothing here. */
const dueNote = (selected: any, currency: string) => selected.deposit ? `<br><span class="muted">${ui(selected.deposit === selected.option.cents ? 'Full price due on signing: ' : 'Deposit due: ')}${money(selected.deposit, currency)}</span>` : ''
function clientDocument(view: any, token: string, feedback?: Feedback): Response {
  const options = view.options ?? []
  const unpriced = options.length === 0, asked = upFront(view)
  const selectedId = view.acceptance?.optionId ?? view.preview?.selection?.option.id ?? view.selectedOptionId ?? options[0]?.id ?? ''
  const base=view.hosted?hostedPath:`/p/${encodeURIComponent(token)}`
  const endpoint = view.preview ? '/app/preview/client/action?name=' : base+'/action?name='
  const items=selectionChoices(view.selection),embedQuery=view.embedded?'&amp;embed=1':'',itemsQuery=items.length?'&amp;items='+encodeURIComponent(JSON.stringify(items)):''
  const publicForm = (name: string, body: string, fragment = ''): string => `<form${['accept','recipient.approve'].includes(name)?' id="platter-acceptance"':''} method="post" action="${endpoint}${name}${embedQuery}${unpriced?'':'&amp;optionId='+encodeURIComponent(selectedId)+itemsQuery}${fragment}">${hidden('items',JSON.stringify(items))}${view.hosted?hidden('step',view.hosted.step):''}${view.preview ? `<fieldset disabled>${body}</fieldset>` : body}</form>`
  const currency = view.currency ?? 'AUD'
  const acceptanceLabel=signingDecision(view)
  const hostedChoice=view.hosted&&view.recipientProgress?.choice
  const expanded=hasExpandedSelection(options),conditional=!unpriced&&(Boolean(paymentTerms(view))||Boolean(view.documentConditional)||expanded||Object.keys(sectionConditions(view.section_conditions)).length>0)
  const tax = optionTax(options), pricing = isCompanyTax(tax) ? escape(companyPricesSentence(tax, currency, ui)) : firstRelease(currency, view.workspaceCurrency) ? ui('All prices are GST-free in AUD.') : ui(pricesSentence(currency, options.some((o:any)=>o.tax), true))
  let html = view.preview ? previewBanner(view) : view.hosted?hostedIntro(view):''
  if (branding.clientIntro && view.status !== 'accepted') html += '<p>' + escape(branding.clientIntro) + '</p>'
  html+=clientWithoutMail(view)
  if(!view.hosted)html+=panel(ui('View privacy'),view.tracking?.enabled?ui('<p>Views of this page are measured. The firm records the invitation recipient, time, device class and approximate city, region and country. A link view is unverified until mailbox verification. No full IP address is stored. Engagement is retained for ')+escape(view.tracking.retention_days)+ui(' days, unless held, and the firm can erase it.</p>')+ui('<p>If a signing or payment step is refused here, the firm sees which step, why and when. What you typed is not kept.</p>'):ui('<p>View measurement is off for this proposal. No third-party trackers are used.</p>'))
  html += documentBlocks(view,view.preview?'/app/preview/client/media/':base+'/media/',view.preview?'?'+view.preview.query:(view.selectedOptionId?'?optionId='+encodeURIComponent(view.selectedOptionId)+(items.length?'&items='+encodeURIComponent(JSON.stringify(items)):''):''))
  if(view.measured)html+=`<div data-engagement-view="${escape(view.measured.id)}" data-engagement-endpoint="/p/${encodeURIComponent(token)}/engagement" data-engagement-option="${escape(selectedId)}" data-engagement-items="${escape(JSON.stringify(items))}"></div>`
  if(view.status==='accepted'&&!view.hosted)html+=clientInputsPanel(view,publicForm)
  if(!view.hiddenSections?.includes('scope')&&(!unpriced||view.scope)) html += panel(unpriced?ui('Document text'):ui('Scope of work'), `<p class="preserve">${escape(view.scope)}</p>`)
  if(!unpriced)html += panel(ui('Offer options'), ui`${expanded?asked==='part'?ui('<p>Package prices below exclude optional items. Your selection shows the final total and deposit.</p>'):ui('<p>Package prices below exclude optional items. Your selection shows the final total.</p>'):''}<p>${pricing}${asked==='nothing'?'':asked==='full'?' '+ui('The full price is due on signing.'):' '+ui('Deposit: ')+(paymentTerms(view)?.depositFixedCents!=null?money(paymentTerms(view).depositFixedCents,currency)+ui(' fixed deposit.'):escape(Number(view.deposit_bps) / 100)+ui('% of the chosen option.'))}</p>${paymentDaysSentence(view)?'<p>'+escape(paymentDaysSentence(view,ui))+'</p>':''}${optionPair(options, view.deposit_bps, view.acceptance?.optionId, currency,view)}${pricingTables(options,currency)}`)
  html+=schedulePanel(view.acceptance?.paymentSchedule??view.selection?.paymentSchedule,currency,view.acceptance?.totalCents??view.selection?.totalCents??view.selection?.option?.cents)
  html+=options.filter((o:any)=>o.discountExpiresOn).map((o:any)=>'<p>'+escape(o.label)+ui(' offer price expires on ')+escape(o.discountExpiresOn)+ui(' (UTC). After expiry, contact the firm for a new revision.</p>')).join('')
  if(options.some((o:any)=>o.discount&&!o.concealDiscount))html+=panel(ui('Package discounts'),options.filter((o:any)=>o.discount&&!o.concealDiscount).map((o:any)=>!o.discount.bps?'<p>'+escape(o.label)+': '+money(o.discount.grossCents,currency)+ui(' with a fixed reduction of ')+money(o.discount.fixedCents,currency)+' = '+money(o.cents,currency)+'</p>':'<p>'+escape(o.label)+': '+escape(o.discount.bps/100)+ui('% off ')+money(o.discount.grossCents,currency)+' = '+money(o.cents,currency)+(o.discount.fixedCents?ui(' with a fixed reduction of ')+money(o.discount.fixedCents,currency):'')+ui('. The percentage applies to selected optional items; a fixed reduction applies once.</p>')).join(''))
  if(!view.hiddenSections?.includes('terms')&&(!unpriced||view.terms)) html += panel(ui('Terms'),`<p class="preserve">${escape(view.terms||ui('No additional terms.'))}</p>`)
  html += panel(view.status==='accepted'?ui('Signed agreement package attachments'):ui('Proposal attachments'),attachmentList(view.attachments??[],view.preview?'/app/preview/client/attachments/':base+'/attachments/',view.preview?'?id='+encodeURIComponent(view.id)+'&revision='+encodeURIComponent(view.revision):''))
  if(view.status!=='accepted'&&!view.hosted)html+=clientInputsPanel(view,publicForm)
  if(!view.hosted)html += clientExpiryPanel(view,publicForm)
  if(!view.hosted&&view.verified&&!view.preview&&view.status==='sent')html+=panel(ui('Email reminders'),view.reminderOptedOut?ui('<p>Email reminders are stopped for this revision. Your proposal decision is unchanged.</p>'):ui('<p>You can stop reminder email for this revision without accepting or declining the proposal.</p>')+publicForm('reminder.opt-out',ui('<button class="secondary">Stop email reminders</button>')))
  if(!view.hosted&&!view.noCode){
    html += clientQuestions(view,publicForm)
    if(!view.expiry?.expired) html += clientSuggestions(view,publicForm)
  }
  if(view.previous) html += panel(ui('Changes since your previous offer'), ui`<p>Revision ${escape(view.previous.revision)} compared with revision ${escape(view.revision)}</p>${changes(view.previous,view)}`)
  if(conditional&&!view.preview)html+=selectedSummary(view.selection,currency,options.find((o:any)=>o.id===selectedId)?.label)
  if(view.preview&&!unpriced)html+=previewSelection(view)
  else if(conditional&&view.status!=='accepted'&&!view.recipientProgress?.choice)html+=panel(ui('Choose your package'),ui`<form method="get" action="${base}#selection-review">${hidden('itemsOptionId',selectedId)}<label>Review sections for<select name="optionId">${options.map((o:any)=>`<option value="${escape(o.id)}"${o.id===selectedId?' selected':''}>${escape(o.label)}</option>`).join('')}</select></label>${itemChoices(options.find((o:any)=>o.id===selectedId),view.selection)}<button>Review package</button></form><p>Scope and terms above match this selection. Review them before accepting.</p>`)
  if(view.measured&&!view.verified&&!view.noCode)html+=panel(ui('Received a forwarded link?'),ui`<p>Identify yourself using your own mailbox. Your verified name and email will be shared with the proposal owner. This grants no signing authority.</p><form method="post" action="/p/${encodeURIComponent(token)}/stakeholder">${field(ui('Your stakeholder name'),'name','','required maxlength="200"')}${field(ui('Your stakeholder email'),'email','','required type="email"')}<label class="choice"><input type="checkbox" name="consent" value="yes" required><span>Send me a verification code and share my verified identity with the owner.</span></label><button>Identify stakeholder</button></form>`)
  if(!view.hosted)html+=recipientClientPanel(view,publicForm)
  html+=electronicRecordsPanel(view,publicForm)
  if(view.hosted&&view.recipientProgress?.recipient.role==='approver')html+=recipientClientPanel(view,publicForm)
  const maySign=(!view.recipientProgress||['signer','countersigner'].includes(view.recipientProgress.recipient.role)&&(view.preview||view.recipientProgress.ready&&!view.recipientProgress.signed))&&!view.electronic?.blocked
  const waitingForPayment=view.collection?.enabled&&!view.collection.complete&&!view.collection.closed
  const depositVerification=view.status==='accepted'&&!view.verified&&view.collection?.enabled&&Boolean(view.collection.payment)
  if (view.acceptance) {
    const accepted = view.acceptance
    html += panel(waitingForPayment?ui('Agreement signed — waiting for payment'):unpriced?ui('Document signed'):ui('Proposal accepted'), ui`<p>${waitingForPayment?ui('Your signature is retained. Acceptance completes when the deposit succeeds.'):view.agreementChange?ui('A change was agreed after signing. See it below.'):ui('This agreement is complete and cannot be changed.')}</p><dl><dt>${view.collection?.enabled?ui('Signed by'):ui('Accepted by')}</dt><dd>${escape(accepted.name)}${accepted.email && accepted.method !== 'upload' ? ` · ${escape(accepted.email)}` : ''}${alsoSigned(view)}</dd>${unpriced?ui('<dt>Agreed amount</dt><dd>No amount agreed</dd>'):ui`<dt>Chosen option</dt><dd>${escape(options.find((option: any) => option.id === accepted.optionId)?.label)}</dd><dt>${view.agreementChange?ui('Total as signed'):ui('Total')}</dt><dd>${money(accepted.totalCents,accepted.currency??currency)}</dd>${accepted.depositCents?`<dt>${accepted.depositCents===accepted.totalCents?ui('Full price due on signing'):view.collection?.enabled||view.agreementChange?ui('Agreed deposit'):ui('Deposit due')}</dt><dd>${money(accepted.depositCents,accepted.currency??currency)}</dd>`:''}`}<dt>${view.collection?.enabled?ui('Signed at'):ui('Accepted at')}</dt><dd>${date(accepted.acceptedAt)}</dd>${acceptanceMethod(accepted)}</dl>${accepted.depositCents&&!view.collection?.enabled&&!view.agreementChange?`<p>${ui('What is due on signing goes directly to the firm, not through this page. The terms above say how to pay. If they do not, ask the firm.')}</p>`:''}`+unplacedSignatures(view))
    html += clientChangePanel(view)
    if(view.certificateAvailable&&view.collection?.complete)html+=panel(ui('Agreement downloads'),(accepted.verificationMethod===ownerCode?'<p>'+ui('No copy was emailed to you. Open these files and keep them now. Later, ask the firm for them.')+'</p>':'')+ui`<p><a href="/p/${encodeURIComponent(token)}/agreement.pdf">Signed agreement PDF</a></p><p><a href="/p/${encodeURIComponent(token)}/certificate.pdf">Certificate of completion</a></p>`)
  } else if (view.status === 'accepted'&&!depositVerification) {
    html += panel(unpriced?ui('Document signed'):ui('Proposal accepted'), ui('<p>This agreement is complete and cannot be changed.</p>'))
  }
  if(!view.hosted)html+=ownerCodePanel(view,publicForm)
  // Reuse the original verification flow when a buyer returns after their
  // session ends. The sign-in prompt is independent of question presence.
  if (!view.verified&&!view.noCode&&(view.status!=='accepted'||depositVerification||((!unpriced||view.inputs)&&!view.hosted&&!view.preview))) {
    const fragment=depositVerification?'#deposit-payment':''
    const instructions=view.verificationMethod==='SMS code'?ui('<p>A verification code will be sent to the mobile number recorded with your consent. Texts respect your quiet hours. Reply STOP to stop or HELP for help.</p>'):ui`<p>A verification code will be sent to ${escape(view.clientEmail)}. ${ui(depositVerification?'Verify your email to review the deposit.':view.status==='accepted'?'Verify your email to review the agreement.':unpriced?'Verify your email to sign the document.':'Verify your email to accept this offer.')}</p>`
    const verification=panel(view.verificationMethod==='SMS code'?ui('Verify by text'):ui('Verify your email'),instructions+
      publicForm('code.request',ui('<button>Send verification code</button>'),fragment)+
      publicForm('code.verify',field(view.verificationMethod==='SMS code'?ui('Text verification code'):ui('Email verification code'),'code','','required autocomplete="one-time-code" inputmode="numeric"')+
        (view.verificationMethod==='SMS code'?ui('<button>Verify text code</button>'):ui('<button>Verify email</button>')),fragment))
    html += depositVerification?'<div id="deposit-payment">'+verification+'</div>':verification
  } else if (view.verified&&!view.acceptance&&view.status!=='accepted'&&!view.expiry?.expired&&maySign) {
    const signIntro = view.hosted ? ui('<p>Confirm the name shown above and sign for yourself.</p>')
      : view.verificationMethod===ownerCode ? '<p>'+(unpriced?ui('Your code from the firm was accepted. Review this revision and sign below.'):ui('Your code from the firm was accepted. Choose one option and confirm your acceptance below.'))+'</p>'
      : ui('<p>Your ')+(view.verificationMethod==='SMS code'?ui('text code'):clientText('email',view.clientLocale??'en'))+
        (unpriced?ui(' is verified. Review this revision and sign below.</p>'):ui(' is verified. Choose one option and confirm your acceptance below.</p>'))
    const packageChoices = unpriced ? '' : ui`<fieldset><legend>Choose one option</legend>${options.filter((o:any)=>!(conditional||hostedChoice)||o.id===selectedId).map((option: any) => ui`<label class="choice option-choice"><input type="radio" name="optionId" value="${escape(option.id)}"${conditional||hostedChoice||view.preview?.selection?.option.id===option.id?' checked':''} required><span>${escape(option.label)} — ${money(expanded&&option.id===selectedId?(view.selection?.option?.cents??view.acceptance?.totalCents??packageTotal(option)):packageTotal(option),currency)}${dueNote(offerSelection(options,view.deposit_bps,option.id,expanded&&option.id===selectedId?items:[],view),currency)}</span></label>`).join('')}</fieldset>`
    const signer = field(ui('Your full name'), 'name', view.hosted?'':view.publicSignerName??'',
      view.hosted?'required maxlength="200" autocomplete="off"':'required autocomplete="name"')
    const consent = '<label class="choice"><input type="checkbox" name="consent" value="yes" aria-label="'+escape(acceptanceLabel)+'" aria-describedby="platter-electronic-consent" required><span><span id="platter-electronic-consent">'+escape(electronicConsent(view.clientLocale??'en'))+'</span>'+escape(acceptanceLabel)+'</span></label>'
    const submit = unpriced
      ? ui('<p>Your signature is permanent.</p><button type="submit">Sign document</button>')
      : ui('<p>Acceptance is permanent. Check your chosen option before continuing.</p><button type="submit">Accept proposal</button>')
    const download = view.pdfDownloadsEnabled
      ? ui`${unpriced?'':ui('<p>Choose an option above to download the unsigned revision.</p>')}<button formnovalidate formaction="${view.preview?'/app/preview/client/download.pdf':base+'/download.pdf'}">${unpriced?ui('Download unsigned document PDF'):ui('Download unsigned proposal PDF')}</button>`
      : ''
    html += panel(unpriced?ui('Sign this document'):ui('Accept this proposal'),
      signIntro+publicForm('accept',packageChoices+signer+consent+(!view.preview?signatureControls():'')+submit+download))
  }
  if(view.verified&&view.offlineInvoices?.length)html+=panel('Invoices',view.offlineInvoices.map((i:any)=>'<article data-client-invoice><h3>Invoice '+escape(i.number)+' · '+escape(i.status)+'</h3>'+(i.status==='price changed'?'<p>The price changed after this invoice. Do not pay it as it stands. Contact the firm.</p></article>':'<p>Total '+money(i.totalCents,i.currency)+' · Remaining '+money(i.balanceCents,i.currency)+'</p><p>Issued '+escape(i.issuedOn??'Not recorded')+' · Due '+escape(i.dueOn)+'</p><p>Remittance instructions: '+escape(i.remittance)+'</p></article>')).join(''))
  if(!view.hosted&&(!view.recipientProgress||['signer','countersigner'].includes(view.recipientProgress.recipient.role)))html+=collectionPanel(view,token)
  if(!view.hosted&&view.status!=='accepted'&&view.verified&&maySign)html+=panel(ui('Decline this proposal'),ui('<p>Declining closes this offer and revokes its client links. The firm can send a new revision for a fresh decision.</p>')+publicForm('decline',hidden('revision',view.revision)+field(ui('Decline reason'),'reason','','required maxlength="1000"')+ui('<button class="secondary">Decline proposal</button>')))
  for(const [heading,key] of [[unpriced?ui('Document text'):ui('Scope of work'),'scope'],[ui('Offer options'),'pricing'],[ui('Terms'),'terms'],[view.status==='accepted'?ui('Signed agreement package attachments'):ui('Proposal attachments'),'attachments']])html=html.replace('<h2>'+heading+'</h2>','<h2 data-engagement-section="'+key+'">'+heading+'</h2>')
  return document(view.title, html, { client: true, firm:view.firm, handoff:Boolean(view.hosted), status:feedback?.status, collection:Boolean(view.collection?.enabled&&view.verified), styles:documentBrandCss(view)+(view.collection?.enabled?'[data-stripe-payment][hidden],[data-collection][hidden]{display:none}':''), feedback, eyebrow: ui`<p class="eyebrow">Proposal · Revision ${escape(view.revision)}${view.status === 'accepted' ? waitingForPayment?ui(' · signed · payment pending'):ui(' · accepted') : ''}</p>` })
}

function recipientVerification(view:any,token:string,feedback?:Feedback){
 if(view.noCode)return document(ui('Personal invitation'),panel(ui('Personal invitation'),closedWithoutMail()),{client:true,firm:view.firm,feedback})
 const endpoint='/p/'+encodeURIComponent(token)+'/action?'+(view.embedded?'embed=1&amp;':'')+'name='
 const body=ui('<p>Verify the mailbox assigned to this personal invitation before viewing the proposal: ')+escape(view.clientEmail)+'.</p>'+
  '<form method="post" action="'+endpoint+ui('code.request"><button>Send verification code</button></form>')+
  '<form method="post" action="'+endpoint+'code.verify">'+field(ui('Email verification code'),'code','','required autocomplete="one-time-code" inputmode="numeric"')+ui('<button>Verify email</button></form>')+
  (view.embedded?ui`<p><a href="/p/${encodeURIComponent(token)}" target="_blank" rel="noopener noreferrer">Open proposal in a new tab</a> if your browser blocks embedded verification.</p>`:'')
 return document(ui('Verify your email'),panel(ui('Personal invitation'),body),{client:true,firm:view.firm,feedback})
}

function hostedIntro(view:any){
 return panel(ui('In-person signing'),ui('<p>Signing as ')+escape(view.hosted.name)+ui('. Return the device to the host when you finish.</p>')+
  `<p><a href="/signin?returnTo=${encodeURIComponent(hostedPath)}">${ui('Staff sign-in')}</a></p>`)
}

function hostedVerification(view:any,feedback?:Feedback){
 if(view.noCode)return document(ui('Signer verification'),hostedIntro(view)+panel(ui('Signer verification'),'<p>'+ui('The firm’s email is off, so no code can be sent. This signing step waits until email is on.')+'</p>'),{client:true,handoff:true,firm:view.firm,feedback,status:feedback?.status})
 const sms=view.verificationMethod==='SMS code',step=hidden('step',view.hosted.step)
 const endpoint=hostedPath+'/action?name='
 const controls=ui('<p>Send a code to the contact details on file for this signer.</p>')+
  '<form method="post" action="'+endpoint+'code.request">'+step+ui('<button>Send verification code</button></form>')+
  '<form method="post" action="'+endpoint+'code.verify">'+step+
  field(sms?ui('Text verification code'):ui('Email verification code'),'code','','required autocomplete="off" inputmode="numeric"')+
  ui('<button>Verify code</button></form>')
 return document(sms?ui('Verify by text'):ui('Verify your email'),hostedIntro(view)+panel(ui('Signer verification'),controls),
  {client:true,handoff:true,firm:view.firm,feedback,status:feedback?.status})
}
