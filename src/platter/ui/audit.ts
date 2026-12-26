import { sumText } from '../deposit-mismatch'
import { date, escape, field, panel } from './shared'

// Each recorded action reads as a sentence: who did it, what they did and to which proposal, client, key or
// person. The raw action, actor and subject ids stay under it for search; the CSV and JSON keep the stored rows.
export interface AuditNames { proposals: Map<string, string>; clients: Map<string, string>; people: Map<string, string>; keys: Map<string, string>; invoices: Map<string, string> }

const verbs: Record<string, string> = {
 'mail.client-reply':'recorded an email reply for',
 'mail.accepted':'sent mail accepted by the provider for','mail.uncertain':'recorded an uncertain sending result for','mail.withheld':'refused mail for','mail.rejected':'recorded mail the service refused for',
 'team.create':'created the team','member.set':'changed membership for','member.reduced':'reduced the role of','member.zone':'changed the personal time zone of','member.invite':'issued the member invitation',
 'proposal.share':'changed collaborator access to','proposal.unlock':'unlocked a section in','template.save':'saved the template','template.start':'started a draft from a template:', 'template.locks':'changed section locks in',
 'folder.save':'changed the shared resource folder','library.save':'saved the library item','catalog.save':'saved the catalog item','catalog.insert':'copied a catalog price into',
 'workspace.defaults':'changed workspace defaults for','approval.policy':'changed the approval policy for','approval.rule':'saved the approval rule','approval.rule.delete':'removed the approval rule',
 'pricing.cost':'saved private costing for','pricing.export':'downloaded private costing for','provider.connect':'verified the provider connection','provider.disconnect':'disconnected the provider',
 'payment.reverse':'recorded a confirmed offline payment reversal','payment.change':'recorded an agreed lower price or cancellation on',
 'payment.record.replay':'returned to the existing payment record',
 'payment.record':'recorded received money','payment.status':'recorded what Stripe reported about the deposit for','payment.matched':'saw the accepted deposit sum at Stripe again for','payment.bind':'verified a Stripe deposit','payment.refund':'requested the deposit refund','dispute.import':'verified the Stripe dispute','dispute.submit':'submitted the available dispute evidence','dispute.evidence':'downloaded available dispute evidence for',

 'proposal.origin':'updated the private booking link for', 'api.proposal.origin.read':'read the private booking history of',
 'proposal.data':'read structured proposal data for',
 'invitation.by-hand': 'made a client link to pass on without email for',
 'sms.invitation.prepare':'prepared a text-only invitation for', 'sms.reenable':'SMS number explicitly re-enabled', 'sms.consent': 'recorded recipient SMS assent for', 'sms.revoke': 'revoked SMS authorization for',
 'client.save': 'saved the client', 'client.correct': 'corrected the saved address of', 'client.stop': 'recorded who asked for no email', 'client.unstop': 'recorded that a person wants email again', 'client.erase': 'erased an unused client',
 'proposal.prepare': 'prepared', 'proposal.prepare-discovery': 'drafted from discovery notes:', 'proposal.revise': 'saved a new revision of', 'proposal.restore': 'restored an earlier revision of',
 'template.public.publish': 'published a public signing form for', 'template.public.disable': 'disabled the public signing form for',
 'public-signing.submit': 'requested a public signing invitation for',
 'proposal.approve': 'approved', 'proposal.send': 'sent', 'proposal.negotiate': 'prepared a negotiated revision of',
 'proposal.duplicate': 'duplicated', 'proposal.withdraw': 'withdrew', 'proposal.hold': 'stopped signing until a new version is sent on', 'proposal.view': 'opened', 'proposal.preview': 'previewed the client page of',
 'recipient.sign':'signed a copy of', 'recipient.sign.replay':'returned to their existing signature on',
 'recipient.approve':'approved as a recipient of', 'recipient.approve.replay':'returned to their existing approval of',
 'proposal.pdf.download': 'downloaded the PDF of', 'proposal.accept': 'accepted', 'proposal.accept.replay': 'returned to the existing acceptance of', 'acceptance.upload': 'recorded the signed paper copy of',
 'code.request': 'asked for a verification code for', 'code.verify': 'verified their email for',
 'client.message': 'wrote to the client who signed', 'question.agreement': 'asked a payment question on a signed agreement',
 'question.create': 'asked a question', 'question.answer': 'answered a client question', 'question.email': 'emailed an answer to a client question',
 'question.approve-answer': 'approved a cited answer', 'question.negotiate': 'prepared a revised offer for a client question', 'question.acknowledge': 'acknowledged an answer',
 'offer-suggestion.reply': 'sent an agent’s suggested reply on', 'offer-suggestion.dismiss': 'dismissed an agent’s suggestion on', 'offer.floor': 'changed the internal lowest price on',
 'input.request': 'asked the buyer for items on', 'input.replace': 'changed an item asked for on', 'input.withdraw': 'withdrew an item asked for on',
 'input.answer': 'answered an item asked for on', 'input.permission': 'took back permission to use an item on', 'input.check': 'recorded whether an item fits on',
 'input.draft-notice': 'drafted a reminder about items on', 'input.discard-notice': 'discarded a reminder draft on', 'input.send-notice': 'sent a reminder about items on',
 'input.stop-emails': 'stopped email reminders for', 'input.download': 'downloaded a buyer file from',
 'suggestions.allow': 'changed client suggestions on', 'suggestion.create': 'suggested a change to', 'suggestion.resolve': 'resolved a suggestion on',
 'invoice.export': 'exported the deposit invoice for', 'invoice.export.replay': 'retrieved the existing deposit invoice for', 'invoice.download': 'downloaded the deposit invoice for',
 'expiry.set': 'set the expiry of', 'expiry.warning': 'warned that this offer expires soon:',
 'attachment.upload': 'attached a file to', 'attachment.download': 'downloaded an attachment', 'attachments.refresh': 'refreshed the attachments of',
 'vendor-document.save': 'saved a vendor document', 'pdf.downloads': 'changed PDF downloads for',
 'delivery.correct': 'corrected the client email for',
 'followup.schedule': 'scheduled a sales follow-up for', 'followup.complete': 'completed a sales follow-up for', 'followup.dismiss': 'dismissed a sales follow-up for', 'followup.notify': 'notified the sales owner of', 'followup.draft.save': 'saved a follow-up email draft for',
 'agent.stop': 'revoked all agent and REST keys for', 'agent.create': 'created the agent key', 'agent.revoke': 'revoked the agent key', 'send-request.resolve': 'resolved an agent send request',
 'import.preview': 'previewed a client import', 'import.apply': 'applied a client import', 'import.journal': 'opened an import journal', 'import.undo': 'undid a client import',
 'business-import.promote-preview':'reviewed imported prices','business-import.promote':'promoted reviewed catalog items',
 'business-import.preview': 'previewed a catalog and records import', 'business-import.apply': 'imported catalog and records',
 'report.time-zone': 'set the installation time zone', 'report.schedule': 'scheduled a pipeline report email', 'report.unschedule': 'stopped a pipeline report email', 'report.export': 'exported the pipeline report', 'records.export': 'downloaded the company’s records',
 'native.auth.bootstrap': 'claimed this installation', 'native.setup': 'finished first-run setup', 'native.auth.invite': 'invited',
 'native.auth.magic-link': 'asked for a sign-in link', 'native.auth.confirm': 'signed in', 'native.auth.signout': 'signed out',
 'native.auth.operator.role': 'changed the role of', 'native.auth.operator.status': 'changed the access of', 'native.auth.settings.identity': 'changed the sign-in settings',
}
const spoken = (action: string) => verbs[action] ?? (action.startsWith('payment.mismatch.') ? `saw another sum at Stripe (${sumText(Number(action.split('.')[2]), action.split('.')[3].toUpperCase())}) than the accepted deposit of` :action.startsWith('mcp.') ? `used ${action.slice(4).replaceAll('_', ' ')} through the agent connection on` : action.replace(/^native\./, '').replace(/[._-]+/g, ' '))

function actor(row: any, names: AuditNames): string {
 const id = String(row.actor_id ?? '')
 if (id.startsWith('agent:')) return `<strong>${escape(names.keys.get(id.slice(6)) ?? 'An agent key')}</strong> (agent)`
 if (row.actor_role === 'email') return '<strong>An email sender (identity unproven)</strong>'
 if (row.actor_role === 'client') return `<strong>${escape(names.clients.get(id) ?? 'The client')}</strong> (client)`
 if (row.actor_role === 'recipient') return '<strong>A verified recipient</strong>'
 if (row.actor_role === 'invitation') return '<strong>Someone with the client link</strong>'
 if (id === 'scheduler') return '<strong>Platter</strong>'
 if (row.actor_role === 'visitor') return '<strong>A visitor</strong>'
 return `<strong>${escape(names.people.get(id) ?? 'A person no longer in this installation')}</strong>`
}

function subject(row: any, names: AuditNames): string {
 const id = String(row.subject ?? '')
 const named = names.invoices.get(id) ?? names.proposals.get(id) ?? names.clients.get(id) ?? names.keys.get(id) ?? names.people.get(id)
 return named ? ` <em class="audit-subject">${escape(named)}</em>` : ''
}

export function auditPage(rows: any[], query: URLSearchParams, names: AuditNames) {
 const filters = `<form method="get" action="/app/audit">${field('Search activity', 'q', query.get('q'))}${field('Actor ID', 'actor', query.get('actor'))}${field('Action', 'action', query.get('action'))}${field('Subject ID', 'subject', query.get('subject'))}<button>Search audit log</button></form>`
 const csv = '/api/platter/audit.csv?' + query.toString()
 const line = (row: any) => `<li class="audit-row"><article><h3 class="audit-key">${escape(row.action)}</h3><p class="audit-what">${actor(row, names)} ${escape(spoken(row.action))}${subject(row, names)}</p><p class="audit-when">${date(row.occurred_at)}</p>${row.mail_route ? '<p>'+escape(row.mail_route==='installation'?'Installation sender':row.mail_route+' mailbox')+' · '+escape(row.sender_address)+'</p>' : ''}${row.reason ? `<p class="preserve">${escape(row.reason)}</p>` : ''}<p class="audit-ids wrap">${escape(row.actor_role)} ${escape(row.actor_id)} · ${escape(row.subject)}</p></article></li>`
 return panel('Search activity', '<p>Successful product actions recorded from this version onward. Times show in the installation time zone. Earlier activity has not been reconstructed. Search and the CSV use the ids under each line.</p>' + filters + `<p><a href="${escape(csv)}">Download audit CSV</a> · <a href="/app/audit">Clear search</a></p>`, 'audit-search')
  + panel('Recorded activity', rows.length ? `<ul class="records audit-log">${[...rows].reverse().map(line).join('')}</ul>` : '<p>No activity matches this search.</p>')
}
