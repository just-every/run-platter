import { selectedContent } from '../conditional'
import { originPanel } from './proposal-origin'
import { recipientPlan } from '../recipients'
import { depositMismatchNotice, failureHistoryPanel } from './collection'
import { firstRelease, pricesSentence } from '../currency'
import { companyPricesSentence, isCompanyTax } from '../company-tax'
import { optionTax, packageTotal } from '../taxes'
import { renewalNoticePanel } from './renewal-notices'
import { expiryNoticePanel } from './expiry-notices'
import { smsPanel } from './sms'
import { documentImportPanel } from './document-import'
import { variablesPanel } from './variables'
import { recipientsPanel } from './recipients'
import { trackingPanel } from './tracking'
import { collaborationPanel, dismissSuggestion, waitingSuggestions } from './collaboration'
import { collectionPolicyPanel } from './collection-policy'
import { schedulePanel } from './payment-terms'
import { depositCents, paymentDaysSentence, paymentTerms, upFront } from '../payment-terms'
import { folderSelect } from './folders'
import { libraryInsertion } from './library'
import { blockEditor, documentBlocks } from './blocks'
import { reminderPanel } from './reminders'
import { disputesPanel } from './disputes'
import { catalogPanel } from './catalog'
import { changeRequestLimit, scopeExcerptLimit } from '../change-orders'
import { sectionLocksPanel } from './section-locks'
import { paymentsPanel } from './payments'
import { deliveryFeasibilityPanel, internalPricingPanel } from './internal-pricing'
import { limitsPanel } from './offer-limits'
import { approvalPanel } from './approvals'
import { sharingPanel } from './team'
import { invitationComposer, invitationTimeline, signerReplacementPanel } from './invitation-mail'
import { testMailPanel } from './test-mail'
import { selectedSummary } from './packages'
import { personalTemplates, savePersonalTemplate, starterTemplatesPanel } from './templates'
import { pricingTables } from './pricing'
import { followupQueuePanel, followupPanel } from './followup'
import { duplicatePanel } from './duplicate'
import { withdrawalPanel } from './withdrawal'
import { ownerQuestions, openQuestionsPanel } from './questions'
import { expiryPanel } from './expiry'
import { pdfPanel } from './client-pdf'
import { bounceInbox, deliveryPanel } from './delivery'
import { proposalAttachments } from './attachments'
import { suggestionsPanel } from './suggestions'
import { inputsToCheck, staffInputs } from './inputs'
import { clientMessagePanel } from './client-message'
import { historyPanel } from './history'
import { acceptanceMethod, paperAcceptanceForm, signedCopyLinks } from './paper'
import { acceptanceCodePanel, inPersonWithoutMail, ownerWithoutMail } from './no-mail'
import { pipelinePanel } from './pipeline'
import { proposalReferenceLabel } from '../customization'
import { reportSchedulesPanel } from './report-schedules'
import { composerForm, composerShelf, discoveryComposer, discoveryReview, exceptionBand, preparedLine, receipt, receiptSum } from './composer'
import { hostedPath } from '../hosted-session'
import { area, balanceLabel, date, empty, escape, field, form, hidden, money, notices, panel, proposalPath, statusPill, taxNote, type Feedback } from './shared'

export function proposalsPage(state: any, selection = new URLSearchParams(), feedback?: Feedback): string {
  const proposals = state.proposals ?? []
  const list = proposals.length ? `<ul class="records">${proposals.map((p: any) => `<li><a href="${escape(proposalPath(p.id))}">${escape(p.title)}</a><span>${escape(p.clientName)} · ${statusPill(p.status)}${proposalReferenceLabel && p.proposal_reference ? ` · ${escape(proposalReferenceLabel)} ${escape(p.proposal_reference)}` : ''}</span></li>`).join('')}</ul>` : empty('No proposals yet. Prepare your first proposal below.')
  const canPrepare = ['owner','admin','manager','sales','content_editor'].includes(state.actor?.role)
  const owner = ['owner','admin','manager','sales','viewer'].includes(state.actor?.role)||(state.actor?.role==='billing'&&selection.get('view')==='recorded-revenue')
  // Exceptions appear only when there is one, above the line they interrupt (owner pick A).
  const exceptions = (state.openQuestions?.length ? openQuestionsPanel(state) : '') + ((state.bounceNotices?.length || state.replyCapNotices?.length) ? bounceInbox(state) : '') + inputsToCheck(proposals)
  const unpricedComposer = selection.get('compose') === 'document'
  const prepare = canPrepare ? `<section class="prepare" aria-labelledby="prepare-title"><h2 id="prepare-title">${unpricedComposer ? 'Prepare a signing document' : 'Prepare a proposal'}</h2>` + (state.clients?.length
    ? (unpricedComposer
      ? '<p>Write an NDA or other agreement here, or create a draft to upload a fixed-page PDF.</p><p><a href="/app#prepare-title">Prepare a priced proposal</a></p>' + composerForm(state, undefined, 'prepare', 'composer-document', 'Prepare signing document', true)
      : '<p><a href="/app?compose=document#prepare-title">Prepare a document without pricing</a></p>' + discoveryComposer(state, feedback) + composerShelf(state) + composerForm(state, undefined, 'prepare', 'composer-new') + (exceptionBand(state, undefined, feedback, 'composer-new') ?? '') + receipt('<p class="receipt-sum muted">The client chooses one of the two options and pays the deposit percentage of it.</p>', '<button form="composer-new">Prepare proposal</button>'))
    : '<p>Add a client before preparing a proposal.</p>' + (owner ? '<a href="/app/clients">Manage clients</a>' : '<p>Ask the owner to add a client.</p>')) + '</section>' : ''
  return (exceptions ? `<div class="exceptions">${exceptions}</div>` : '') + (['owner','admin','manager','sales','viewer','billing'].includes(state.actor?.role)?panel('Report views','<a href="/app?view=recorded-revenue">Recorded revenue</a>'+(state.actor?.role==='owner'?' · <a href="/app/template-learning">Template learning</a>':'')+ (state.actor?.role!=='billing'?' · <a href="/app">Proposal pipeline</a>':'')):'') + followupQueuePanel(state, selection.get('owner')) + (owner ? pipelinePanel(proposals, selection, state.followups) + reportSchedulesPanel(state, selection) : panel('Your proposals', list)) + personalTemplates(state,selection.get('q')??'',selection) + starterTemplatesPanel(state) + prepare
}

/** The tracked-caps line over the heading: stage, status, revision and client. */
export function proposalEyebrow(state: any, id: string): string {
  const p = state.proposals?.find((item: any) => String(item.id) === id)
  if (!p) return ''
  const editable = ['draft', 'approved'].includes(p.status) && ['owner','admin','manager','sales','content_editor'].includes(state.actor?.role)
  return `<p class="eyebrow proposal-status">${editable ? 'Compose · ' : ''}${escape(p.collection?.enabled&&p.acceptance?(p.collection.complete||p.collection.closed?'accepted':'signed · payment pending'):p.status)} · Revision ${escape(p.revision)} · To ${escape(p.clientName)}${p.negotiating ? ` · Revision ${escape(p.sentRevision)} ${p.clientHas?.canSign ? 'still with the client' : p.clientHas?.state === 'stopped' ? 'stopped' : 'closed'}` : ''}</p>`
}

function offerCards(p: any): string {
  const chosen = p.acceptance?.optionId, asked = upFront(p)
  const card = (o: any, i: number) => {
    const signed = o.id === chosen ? p.acceptance : undefined
    const total = signed?.totalCents ?? packageTotal(o)
    const deposit = signed?.depositCents ?? depositCents(total, p.deposit_bps, p)
    const full = deposit === total
    const raised = chosen ? Boolean(signed) : i === 1
    const legend = chosen ? (signed ? 'Chosen option' : 'Not chosen') : (['Option one', 'Option two'][i] ?? 'Option ' + (i+1))
    const price = `<h2 class="tier-title">${escape(o.label)}</h2><p class="tier-amount">${money(total, p.currency)}</p>`
    const note = signed?.selection?.items?.length ? '<p>Includes selected optional items</p>' : taxNote(o, p.currency)
    const amounts = deposit ? `<dl class="tier-lines"><dt>${full?'Full price':'Deposit'} at acceptance</dt><dd>${money(deposit, p.currency)}</dd>${full?'':`<dt>${balanceLabel(o)}</dt><dd>${money(total - deposit, p.currency)}</dd>`}</dl>` : ''
    const kind = asked==='nothing'?'No deposit':full?'Full price due on signing':paymentTerms(p)?.depositFixedCents!=null?'Fixed deposit':escape(Number(p.deposit_bps) / 100)+'% deposit'
    const chip = `<p class="chip sage"><span class="tick" aria-hidden="true"></span>${kind}</p>`
    return `<article class="tier${raised ? ' raised' : ''}"><p class="tier-legend">${legend}</p>${price}${note}${chosen&&!signed?'':amounts+chip}</article>`
  }
  const scope = p.hiddenSections?.includes('scope') ? '' : `<h2 class="tier-legend">Scope of work</h2><p class="preserve">${escape(p.scope)}</p>`
  const terms = p.hiddenSections?.includes('terms') ? '' : `<h2 class="tier-legend">Terms</h2><p class="preserve">${escape(p.terms || 'No additional terms.')}</p>`
  const sections = scope || terms ? `<article class="tier scope-tier">${scope}${terms}</article>` : ''
  return `<div class="tiers">${(p.options ?? []).map(card).join('')}${paymentDaysSentence(p)?`<p>${escape(paymentDaysSentence(p))}</p>`:''}${sections}</div>`
}

/** A person's name on record, from the email Platter stores for them. */
export const personName = (state: any, email: unknown) => (state.reportPeople ?? []).find((person: any) => person.email === email)?.name || email

function people(state: any, p: any): string {
  const name = (email: unknown) => personName(state, email)
  return `<dl class="offer-people"><dt>Client</dt><dd>${escape(p.clientName)} · ${escape(p.clientEmail)}</dd>${p.publicSigningCompany?'<dt>Company from public signing form</dt><dd>'+escape(p.publicSigningCompany)+'</dd>':''}${proposalReferenceLabel && p.proposal_reference ? `<dt>${escape(proposalReferenceLabel)}</dt><dd>${escape(p.proposal_reference)}</dd>` : ''}<dt>Prepared by</dt><dd>${escape(p.preparedByName === 'Agent' ? 'Agent' : name(p.preparedByName || p.prepared_by))}</dd><dt>Approved by</dt><dd>${escape(p.approved_by ? name(p.approved_by) : 'Awaiting approval')}</dd><dt>Approved at</dt><dd>${date(p.approved_at)}</dd></dl>`
}

function changeOrderPanel(state: any, p: any, feedback?: Feedback): string {
  const links = state.changeOrders ?? []
  const parent = links.find((order: any) => order.proposalId === p.id)
  const agreement = parent && state.proposals.find((proposal: any) => proposal.id === parent.agreementId)
  const linkedAgreement = agreement ? panel('Original agreement', `<p><a href="${escape(proposalPath(agreement.id))}">${escape(agreement.title)}</a> · Signed revision ${escape(agreement.acceptance?.revision)}</p>`) : ''
  const children = links.filter((order: any) => order.agreementId === p.id)
  const linkedOrders = state.proposals.filter((proposal: any) => children.some((order: any) => order.proposalId === proposal.id))
  const orderList = linkedOrders.length ? '<ul class="records">' + linkedOrders.map((order: any) => `<li><a href="${escape(proposalPath(order.id))}">${escape(order.title)}</a>${statusPill(order.status)}</li>`).join('') + '</ul>' : ''
  const scope = state.changeOrderScopes?.[p.id]
  if (p.status !== 'accepted' || scope === undefined) return linkedAgreement + (orderList ? panel('Change orders', orderList) : '')
  if (!scope) return linkedAgreement + panel('Change orders', orderList + '<p>This agreement has no text in its signed Scope of work section.</p>')

  const items = (state.catalogItems ?? []).filter((item: any) => item.default_recurrence === 'one-off')
  const input = feedback?.command === 'proposal.change-order' ? feedback.input : undefined
  const options = items.map((item: any) => {
    const value = item.id + ':' + item.version
    return `<option value="${escape(value)}"${value === input?.catalogItem ? ' selected' : ''}>${escape(item.name)} · ${money(item.unit_cents, state.workspaceCurrency)} / ${escape(item.unit)}</option>`
  }).join('')
  const draftForm = items.length ? form('proposal.change-order', proposalPath(p.id),
    hidden('id', p.id) + hidden('version', p.version)
    + area('Pasted change request', 'request', input?.request, `required maxlength="${changeRequestLimit}"`)
    + `<label>Catalog item<select name="catalogItem" required><option value="">Choose an item</option>${options}</select></label>`
    + field('Quantity', 'quantity', input?.quantity ?? '1', 'required inputmode="decimal"')
    + `<details><summary>Read the signed scope</summary><p class="preserve">${escape(scope)}</p></details>`
    + area('Signed scope excerpt', 'scopeExcerpt', input?.scopeExcerpt, `rows="3" maxlength="${scopeExcerptLimit}"${scope.length > scopeExcerptLimit ? ' required' : ''}`)
    + `<p class="muted">${scope.length > scopeExcerptLimit ? 'Copy the relevant text from the signed scope.' : 'Copy the relevant text from the signed scope, or leave this blank to cite the full scope.'}</p>`
    + '<button>Draft change order</button>') : '<p><a href="/app/catalog">Add a one-off priced catalog item</a> to draft a change order.</p>'
  return linkedAgreement + panel('Change orders', orderList + draftForm)
}

export function proposalPage(state: any, id: string, selection = new URLSearchParams(), feedback?: Feedback): string | null {
  const p = state.proposals?.find((item: any) => String(item.id) === id)
  if (!p) return null
  const path = proposalPath(p.id)
  const owner = state.actor?.role === 'owner'
  const person = Boolean(p.canEdit)
  const frozen = p.status === 'sent' || p.status === 'accepted' || p.status === 'expired' || p.status === 'withdrawn'
  const unpriced = p.options.length === 0
  const offerTax = optionTax(p.options), pricing = unpriced ? 'Document for signing.' : isCompanyTax(offerTax) ? escape(companyPricesSentence(offerTax, p.currency)) : firstRelease(p.currency, state.workspaceCurrency) ? 'All prices are GST-free in AUD.' : pricesSentence(p.currency, Boolean(p.options?.some((o:any)=>o.tax)))
  const accepted = p.acceptance
  const content = accepted ? selectedContent(p, accepted.optionId, accepted.selection?.items) : p
  const chosen = p.options.find((o: any) => o.id === accepted?.optionId)
  const sum = unpriced ? '<p class="receipt-sum">Document without pricing</p>'
    : chosen ? `<p class="receipt-sum"><span class="picked"><strong class="serif">${escape(chosen.label)}</strong> ${money(accepted.totalCents,p.currency)}</span>${accepted.depositCents?` · ${accepted.depositCents===accepted.totalCents?'Full price':'Agreed deposit'} ${money(accepted.depositCents,p.currency)}`:''}</p>`
    : receiptSum(p.options, Number(p.deposit_bps), p.currency, undefined, p, state.workspaceCurrency)
  const withdrawn = p.withdrawals?.some((w: any) => w.revision === p.sentRevision)
  const clientView = owner && p.shareToken && !withdrawn ? `<div class="band-actions"><a class="button-link secondary" href="/p/${encodeURIComponent(p.shareToken)}">Open revision ${escape(p.sentRevision)} as ${escape(p.clientName)} sees it</a></div>` : ''
  const has = p.clientHas
  const negotiated = p.negotiating ? `<div class="band caution" role="note"><p><strong>Negotiated draft · revision ${escape(p.sentRevision)} ${has?.state === 'open' ? 'is still with ' + escape(p.clientName) : has?.state === 'stopped' ? 'can no longer be signed' : 'is not open to sign'}.</strong> ${escape(has?.says ?? '')}${has?.canSign ? ' If they sign it first, this draft cannot be sent.' : ''}</p>${clientView}${has?.canSign && p.canSend ? form('proposal.hold', path, hidden('id', p.id) + hidden('version', p.version) + `<p>If they should not sign revision ${escape(p.sentRevision)} any more, stop signing. Their link then says that a new version is coming. Nothing is emailed, and the offer is not withdrawn.</p><button class="secondary">Stop signing until the new version is sent</button>`) : ''}</div>` : ''
  const priced = p.negotiating && p.canSend ? waitingSuggestions(p, 'price', String(p.revision)).map((note: any) => `<div class="band caution" role="note"><p><strong>An agent suggested this ${note.block_title.startsWith('Suggested wording') ? 'wording' : 'price'}.</strong></p><p class="preserve">${escape(note.text)}</p><p>Approve it below, change it and save a revision, or dismiss it. ${has?.state === 'stopped' ? 'Signing stays stopped if you dismiss it: then send a fresh client link to open revision ' + escape(p.sentRevision) + ' again.' : 'The client keeps revision ' + escape(p.sentRevision) + ' until you approve and send.'}</p>${dismissSuggestion(p, note)}</div>`).join('') : ''
  let html = preparedLine(state, p) + discoveryReview(state, p.id)
  if (!frozen && person) {
    const actions = `<a class="button-link secondary" aria-label="Preview client page" href="/app/preview?id=${encodeURIComponent(p.id)}&amp;revision=${encodeURIComponent(p.revision)}">Preview</a><button form="composer-${escape(p.id)}" class="secondary">Save revision</button>`
      + (p.canApprove && ['draft','approved'].includes(p.status) ? form('proposal.approve', path, hidden('id', p.id) + hidden('version', p.version) + hidden('revision', p.revision) + '<button aria-label="Approve this revision"><span>Approve<span class="wide-only"> this revision</span></span></button>') : '')
      + (p.canSend && p.approval?.complete ? `<button form="invitation-${escape(p.id)}" aria-label="${p.approval.required?'Send approved proposal':'Send proposal'}"><span>Send<span class="wide-only"> ${p.approval.required?'approved proposal':'proposal'}</span></span></button>` : '')
    const note = p.approval?.complete&&!p.approval?.required ? 'Approval is not required under the current policy. Sending freezes this revision.' : p.status === 'approved' ? `Approved by ${escape(personName(state, p.approved_by))} · ${date(p.approved_at)}. Sending freezes this offer; saving a revision clears the approval.` : unpriced ? 'Review the document and recipient fields before approving this revision.' : owner ? 'Confirm the scope and exact offered prices before approving this revision. Saving a revision clears any previous approval.' : 'Saving a revision clears any previous approval. An eligible approver reviews the offer before it is sent.'
    html += `<div class="composer-page">${unpriced ? '' : composerShelf(state)}${composerForm(state, p, 'revise', `composer-${p.id}`)}${negotiated}${priced}${exceptionBand(state, p, feedback, `composer-${p.id}`) ?? notices(feedback)}${receipt(sum, actions, note)}</div>`
  } else {
    const share = owner && p.shareToken && frozen ? `<a class="button-link" href="/p/${encodeURIComponent(p.shareToken)}">Open client proposal</a>` : ''
    const fresh = p.canSend && ['sent', 'expired'].includes(p.status) ? `<button form="invitation-${escape(p.id)}" class="secondary">Send fresh client link</button>` : ''
    const note = frozen ? `${pricing} ${unpriced?'This document is frozen.':'This offer is frozen. Its scope, options, and prices can no longer be revised.'}${fresh ? ' A fresh invitation replaces any previous client link and verification session while keeping the offer frozen.' : ''}` : pricing
    const stopped = has?.state === 'stopped' ? `<div class="band caution" role="note"><p>${escape(has.says)}</p></div>` : ''
    html += `<div class="composer-page frozen">${offerCards(content)}${stopped}${exceptionBand(state, p, feedback, `negotiate-${p.id}`) ?? notices(feedback)}${receipt(sum, fresh + share, note)}</div>`
  }
  if(['owner','admin'].includes(state.actor.role))html+=panel('Proposal folder',form('proposal.folder',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+hidden('folderVersion',p.folderVersion)+folderSelect(state,'proposal',p.folderId)+'<label><input type="checkbox" name="shareConsent" value="yes" required>I confirm this folder audience. Existing proposal permissions still apply.</label><button>File proposal</button>'))
  html += !frozen&&person?blockEditor(p):documentBlocks(content,'/api/platter/document-media/'+encodeURIComponent(p.id)+'/')
  const itemised = pricingTables(p.options ?? [], p.currency)
  const dossier: string[] = [failureHistoryPanel(p.collection),expiryNoticePanel(state,p),renewalNoticePanel(state,p),trackingPanel(state,p),collaborationPanel(state,p),p.canSend&&!unpriced?collectionPolicyPanel(p):'',p.acceptance&&p.collection?.enabled?panel('Deposit status',depositMismatchNotice(p)+(p.collection.closed?'<p>The price changed after signing, so the signed deposit is no longer requested online. Last Stripe status: '+escape(p.collection.payment?.status??'none')+'.</p>':'<p>'+escape(p.collection.depositRecorded?'Deposit paid, recorded under Payments':p.collection.payment?.status??'Deposit due')+' · '+(p.collection.complete?'Acceptance complete':'Acceptance waiting for payment')+'</p>')):'',libraryInsertion(state,p),disputesPanel(state,p),unpriced?'':catalogPanel(state,p),sectionLocksPanel(state,p),unpriced?'':paymentsPanel(state,p),limitsPanel(p),unpriced?'':internalPricingPanel(p,selection.get('costOption')),unpriced?'':deliveryFeasibilityPanel(p,state.deliveryReview,selection),approvalPanel(p),sharingPanel(state,p),followupPanel(state, p), withdrawalPanel(state, p), itemised ? `<section class="panel wide"><h2>Itemised pricing</h2>${itemised}</section>` : '', panel('Offer record', people(state, p)), proposalAttachments(state, p), p.status === 'withdrawn' ? '' : pdfPanel(state, p), expiryPanel(state, p), reminderPanel(state,p),smsPanel(p)]
  dossier.push(originPanel(p, state.bookingOrigin))
  // Lead with items only when there are some. Otherwise this is one quiet way to ask.
  dossier[p.inputs?.items?.length ? 'unshift' : 'push'](staffInputs(p))
  if(!unpriced)dossier.unshift(changeOrderPanel(state, p, feedback))
  if (['sent', 'expired', 'withdrawn'].includes(p.status) && person) dossier.push(`<section class="panel wide"><h2>Negotiate a new revision</h2><p>The sent offer stays frozen. Prepare changed terms for a new approval before replacing the client invitation.</p>${composerForm(state, p, 'negotiate', `negotiate-${p.id}`, 'Prepare negotiated revision')}</section>`)
  dossier.unshift(acceptanceCodePanel(state,p))
  const inPerson=inPersonWithoutMail(ownerWithoutMail(state,p))
  if(p.canSend&&p.status==='sent'&&!p.negotiating)dossier.unshift(panel('In-person signing',
    '<p>Pass this device to each signer in order. You’ll need to sign in again before opening the workspace.</p>'
    +inPerson.note+(!inPerson.open?'':`<form method="post" action="${hostedPath}/start">`+hidden('id',p.id)+hidden('version',p.version)
    +(recipientPlan(p).length?'':field('Name of the person signing','signerName',p.clientName,'required maxlength="200" autocomplete="off"'))
    +(inPerson.codes?'<label class="choice"><input type="checkbox" name="requireMailbox" value="yes"><span>Require a code for each signer. Codes go by email unless text verification is already required.</span></label>':'')+'<button>Start in-person signing</button></form>')))
  dossier.push(paperAcceptanceForm(state, p, selection))
  if (p.acceptance) dossier.push(panel(p.collection?.enabled?'Signature record':'Client acceptance', `<dl><dt>${p.collection?.enabled?'Signed by':'Accepted by'}</dt><dd>${escape(p.acceptance.name)}${p.acceptance.method === 'upload' ? '' : ` · ${escape(p.acceptance.email)}`}</dd>${unpriced?'<dt>Agreed amount</dt><dd>No amount agreed</dd>':`<dt>Chosen option</dt><dd>${escape(p.options?.find((o: any) => o.id === p.acceptance.optionId)?.label)}</dd><dt>Total</dt><dd>${money(p.acceptance.totalCents, p.currency)}</dd>${p.acceptance.depositCents?`<dt>${p.acceptance.depositCents===p.acceptance.totalCents?'Full price due on signing':'Agreed deposit'}</dt><dd>${money(p.acceptance.depositCents, p.currency)}</dd>`:''}`}<dt>${p.collection?.enabled?'Signed at':'Accepted at'}</dt><dd>${date(p.acceptance.acceptedAt)}</dd>${acceptanceMethod(p.acceptance, '/api/platter/attachments/' + encodeURIComponent(p.id) + '/')}</dl><p>${p.collection?.enabled?'The signature record is permanent.':'The accepted agreement is permanent.'}</p>${signedCopyLinks(p)}`))
  if(p.acceptance?.paymentSchedule)dossier.push(schedulePanel(p.acceptance.paymentSchedule,p.currency,p.acceptance.totalCents))
  if (p.acceptance?.selection) dossier.push(selectedSummary(p.acceptance.selection, p.currency))
  if (owner && p.acceptance?.depositCents && !unpriced) dossier.push(panel('Invoice export', form('invoice.export', path, hidden('id', p.id) + '<button>Export invoice CSV</button>') + (p.invoice ? `<p>Invoice ${escape(p.invoice.number)} · Exported ${date(p.invoice.exported_at)}</p><a href="/api/platter/invoices/${encodeURIComponent(p.invoice.id)}.csv">Download deposit invoice CSV</a>` : '')))
  dossier.push(clientMessagePanel(p),documentImportPanel(p),variablesPanel(p),recipientsPanel(state,p),signerReplacementPanel(p,state.companyName), invitationComposer(state, p, feedback), invitationTimeline(p), testMailPanel(state, p, feedback), p.changeOrder?'':duplicatePanel(state, p), p.changeOrder?'':savePersonalTemplate(state, p), ownerQuestions(state, p), deliveryPanel(state, p), p.status === 'withdrawn' ? '' : suggestionsPanel(state, p), historyPanel(state, p, selection))
  return html + `<div class="dossier">${dossier.join('')}</div>`
}
