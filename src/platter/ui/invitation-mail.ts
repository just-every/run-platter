import { clientLocale } from '../locales'
import { proposalMail } from '../mail'
import { recipientPlan } from '../recipients'
import { ownMailbox, sendingWithoutMail } from './no-mail'
import { action, date, escape, field, hidden, panel, proposalPath, type Feedback } from './shared'

export function invitationComposer(state: any, p: any, feedback?: Feedback) {
 if (!p.canSend || (!p.approval?.complete && !['sent','expired'].includes(p.status))) return ''
 const defaults=proposalMail(p.title,'',clientLocale(p),state.companyName)
 const localizedDefaults=recipientPlan(p).length&&(p.recipientLocales??[]).some((r:any)=>r.locale!=='en')?'<p>Use the standard invitation in each recipient’s selected language instead of the personal text above.</p><button class="secondary" name="localizedDefaults" value="yes">Send recipient-language defaults</button>':''
 const retry = feedback?.command === 'proposal.send' && feedback.input?.id === p.id ? feedback.input : undefined
 const there = (o: any) => '<li>' + [o.title, o.status, ...(o.recipients ?? []).map((r: any) => [r.name, r.email].filter(Boolean).join(', '))].filter(Boolean).map(escape).join(' · ') + '</li>'
 const elsewhere = (p.openElsewhere ?? []).length ? '<p><strong>This buyer still has an offer open in the product you moved from.</strong> If this one is for the same work, finish the old one there or have it voided there first.</p><ul>' + p.openElsewhere.map(there).join('') + '</ul>' : ''
 // What they accepted there may be the same work. The newest few are named, so that nobody is offered agreed work again.
 const signed = p.signedElsewhere
 const agreed = signed ? '<p><strong>This buyer already accepted this in the product you moved from.</strong> If this one is for the same work, do not send it.</p><ul>' + signed.offers.map(there).join('') + (signed.count > signed.offers.length ? '<li>and ' + (signed.count - signed.offers.length) + ' earlier</li>' : '') + '</ul>' : ''
 const noMail = sendingWithoutMail(state, p)
 // Nobody would read a subject or message, so it asks for none.
 if (noMail && !ownMailbox(state) && !state.smsTransportAvailable) return panel('Send without email', elsewhere + agreed + noMail +`<form id="invitation-${escape(p.id)}" method="post" action="${action('proposal.send', proposalPath(p.id))}">${hidden('id', p.id)}${hidden('version', p.version)}<button>Send this invitation</button></form>`)
 // The client asked for no email, so what is offered here writes none.
 const byHand = !p.noEmail || recipientPlan(p).length ? '' : panel('Send without email', elsewhere + agreed + '<p><strong>' + escape(p.noEmail) + '</strong> Platter emails them no offer. Make the client link here and pass it on yourself. This freezes the offer and sends no email.</p><p>They can accept at the link, where they ask for a code by email themselves, or sign on your device under <strong>In-person signing</strong>. For paper, download <strong>Export A4 PDF</strong> or <strong>Export US Letter PDF</strong> once the link is made, and the owner uploads the signed copy under <strong>Record acceptance signed outside Platter</strong>.</p>' + `<form id="${state.smsTransportAvailable ? 'by-hand' : 'invitation'}-${escape(p.id)}" method="post" action="${action('proposal.send', proposalPath(p.id))}">${hidden('id', p.id)}${hidden('version', p.version)}${hidden('delivery', 'by_hand')}<button>Make the client link without email</button></form>`)
 if (byHand && !state.smsTransportAvailable) return byHand
 return byHand + panel('Review invitation email', elsewhere + agreed + noMail +`<form id="invitation-${escape(p.id)}" method="post" action="${action('proposal.send', proposalPath(p.id))}">${hidden('id', p.id)}${hidden('version', p.version)}<p>The personal message goes with a new client link. Sending freezes this revision’s content.</p>` +
  (p.linkRecipient&&!recipientPlan(p).length?`<p>Recipient <strong>${escape(p.linkRecipient)}</strong>, where the last link went. The client’s saved address is ${escape(p.clientEmail)}. To use another one, choose Signer replacement.</p>`:'')+
  (p.changeOrderRecipient&&!recipientPlan(p).length?`<p>Recipient <strong>${escape(p.changeOrderRecipient)}</strong></p>`:'')+
  (state.smsTransportAvailable&&!recipientPlan(p).length?'<label for="invitation-delivery-'+escape(p.id)+'">Invitation delivery</label><select id="invitation-delivery-'+escape(p.id)+'" name="delivery"><option value="email">Email invitation</option><option value="sms"'+(retry?.delivery==='sms'?' selected':'')+'>Prepare text-only invitation</option></select><p>Text-only preparation sends no email. After preparing the link, record recipient assent and explicitly send the text in SMS Settings.</p>':'')+
  hidden('defaultInvitation', 'yes') + field('Invitation subject', 'mailSubject', retry?.mailSubject ?? defaults[0].slice(0, 200), 'required maxlength="200"') +
  `<label for="invitation-message-${escape(p.id)}">Invitation message</label><textarea id="invitation-message-${escape(p.id)}" name="mailMessage" rows="4" required maxlength="10000">${escape(retry?.mailMessage ?? defaults[1].trimEnd())}</textarea><p class="muted">Platter appends the new client link. Fill all variables before sending.</p>${state.clientMailRepliesAvailable?'<label><input type="checkbox" name="mailRepliesConsent" value="yes"> Allow one client email reply to be saved on this proposal, visible to its collaborators. The email is a record, not an approval or signature. From is not proven identity; Resend SPF/DKIM results are shown. Automatic replies and bulk mail are dropped. The owner receives one in-app notice if the one-reply limit is reached. This consent is audited.</label>':''}<button>Send this invitation</button>${localizedDefaults}</form>`)
}

export function invitationTimeline(p: any) {
 if (!p.invitationMessages?.length) return ''
 return panel('Invitation email history', '<p>Exact subject and personal message queued for each invitation. Client links are excluded from this retained history. Queuing does not confirm delivery.</p><ol>' + p.invitationMessages.map((m: any) =>
  `<li><p>Revision ${escape(m.revision)} · ${escape(m.recipient)} · Queued ${date(m.queued_at)}</p><h3>${escape(m.subject)}</h3><p class="preserve">${escape(m.message)}</p></li>`).join('') + '</ol>')
}

export function signerReplacementPanel(p:any,company=''){
 const slots=recipientPlan(p).filter(r=>['signer','countersigner'].includes(r.role)&&!p.recipientSignatures?.some((s:any)=>s.slot_id===r.id)),slotSelector=recipientPlan(p).length?'<label>Signer slot<select name="recipientId" aria-label="Signer slot">'+slots.map(r=>'<option value="'+escape(r.id)+'">'+escape(r.name)+'</option>').join('')+'</select></label>':''
 const localeSelector=p.canChooseClientLanguage?'<label>Replacement client language<select name="locale" aria-label="Replacement client language"><option value="inherit">Keep the selected slot language</option>'+[['en','English'],['es','Español'],['fr','Français'],['de','Deutsch'],['pt','Português'],['auto','Browser language']].map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')+'</select></label>':''
 const history=p.signerReplacements??[]
 const rows=history.length?'<ol>'+history.map((r:any)=>`<li><p>${escape(r.old_recipient)} → ${escape(r.new_recipient)} · Position ${escape(r.signing_position)}</p><p>${escape(r.actor_email)} · ${date(r.replaced_at)}</p><p>${escape(r.reason)}</p><p>Required identity: ${escape(r.required_method)}</p></li>`).join('')+'</ol>':''
 const controls=p.canSend&&p.status==='sent'&&!p.negotiating?`<form method="post" action="${action('signer.replace',proposalPath(p.id))}">${hidden('id',p.id)}${hidden('version',p.version)}${slotSelector}${localeSelector}<p>The new signer keeps this signing position and identity requirement. The previous link and verification are revoked. SMS consent and reminders require fresh authorization.</p>${field('Replacement signer email','recipient','','type="email" required maxlength="254"')}${field('Replacement reason','reason','','required maxlength="1000"')}${field('Replacement invitation subject','mailSubject',('Your proposal: '+p.title).slice(0,200),'required maxlength="200"')}<label>Replacement invitation message<textarea name="mailMessage" required maxlength="10000" rows="4">${escape(proposalMail(p.title,'','en',company)[1].trimEnd())}</textarea></label><button>Replace unsigned signer</button><button class="secondary" name="localizedDefaults" value="yes">Replace using recipient-language defaults</button></form>`:p.acceptance?'<p>A signed recipient cannot be replaced.</p>':''
 return controls||rows?panel('Signer replacement',controls+rows):''
}
