import { agreementsPerPart } from '../takeaway-limits'
import { importJournal, importStatus } from './import-journal'
import { documentImportsPage } from './ignition-movein'
import { businessImportPage } from './business-import'
import { area, date, empty, escape, field, form, hidden, ownerOnly, panel, proposalPath, statusPill, type Feedback } from './shared'

export function accessPage(state: any): string {
  if (state.actor?.role !== 'owner') return ownerOnly()
  const issued = state.agentKeys ?? [], keys = issued.filter((key: any) => !key.business)
  const business = issued.filter((key: any) => key.business && !key.revokedAt && !key.inactive)
  const rights = [
    ['proposals.read', 'Read proposal and client context, templates and follow-ups'],
    ['followups.private.read', 'Read private due questions, answers and saved actions, plus closed unanswered payment questions on my signed agreements (also select proposal access)'],
    ['questions.answer', 'Post one buyer-visible reply per open payment question on my signed agreements with a balance due, including after partial payment (also select both reads above). No email.'],
    ['offers.answer', 'Answer open buyer questions on my sent, unsigned offers. While approvals are required, each answer waits on the proposal for a person to send it. With approvals off, the buyer sees it at once and gets an email (also select proposal access and private due questions)'],
    ['proposals.write', 'Prepare and revise proposal drafts'],
    ['requests.write', 'Request review of a revision'],
    ['proposals.deliver', 'Send the first invitation for my priced offers to the existing client (also select proposal read access)'],
    ['inputs.manage', 'Ask the buyer for items on a proposal or agreement, read what they send, confirm it fits and draft reminders for me to send (also select proposal access)'],
    ['clients.write', 'Create client contacts'],
    ['stops:read', 'Read who said not to email them, with when and where they said it, to carry it to the company’s other tools'],
    ['stops:write', 'Record who told the company or another of its tools not to email them. It can only add people, never allow email again.'],
    ['catalog.read', 'Read catalog prices'],
    ['discovery.write', 'Draft from discovery notes'],
    ['settlements.read', 'Read settlement evidence and, with proposal access, list signed deposit gaps and what to bill'],
    ['revisions.deliver', 'Send a revised offer after a person approves it, replacing the one the buyer has (also select proposal access and sending)'],
    ['reminders.schedule', 'Schedule reminder emails in the firm’s own wording for an offer it sends or one already with the client (also select proposal access and sending)'],
    ['offers.suggest', 'Suggest a reply or a revised price on a sent offer for a person to approve, change or dismiss (also select proposal access). The buyer sees nothing before that.'],
    ['changes.read', 'List what changed on offers, such as sent, asked, signed, declined and expired (also select proposal access)'],
    ['engagement.read', 'See how far each buyer got: openings, signing and payment steps, and what was refused (also select proposal access). Openings and refusals show only while client views are measured.'],
    ['payments.record', 'Record money my billing tool or bank already shows as received or returned on signed agreements (also select proposal and settlement access). It charges, refunds and messages nobody.'],
    ['agreements.change', 'Record that a client and I agreed a lower price after signing, or that a job was cancelled (also select proposal and settlement access). It can only lower what the client owes.'],
  ]
  const options = rights.map(([scope, label]) => `<label class="choice"><input type="checkbox" name="scope:${scope}" value="yes">${label}</label>`).join('')
  const list = keys.length ? `<ul class="records">${keys.map((key: any) => `<li><div><strong>${escape(key.label)}</strong>
    <p>${key.agent ? 'Agent' : 'REST'} · ${escape(key.scopes.join(', '))}</p>
    <p>Created ${date(key.createdAt)} · ${key.expiresAt === null ? 'No expiry' : 'Expires ' + date(key.expiresAt)}</p>
    ${key.scopes.some((s:string)=>s==='proposals.write'||s==='discovery.write'||s==='proposals.deliver')?`<p>${key.review==='policy'?'Workspace approval policy':'Review required'}</p>`:''}</div>
    <div class="actions">${key.revokedAt ? `<span class="muted">Revoked ${date(key.revokedAt)}</span>` : key.inactive ? statusPill('Inactive') : key.expired ? statusPill('Expired') : statusPill('Active') + form('agent.revoke', '/app/access', hidden('id', key.id) + '<button class="secondary">Revoke key</button>')}</div></li>`).join('')}</ul>` : empty('No agent keys yet.')
  const create = field('Key label', 'label', '', 'required placeholder="Proposal assistant"') +
    '<fieldset><legend>Choose access</legend>' + options + '</fieldset>' +
    '<label>Draft and delivery review<select name="review"><option value="required">Always require review</option><option value="policy">Follow workspace approval policy</option></select></label>' +
    field('Expires at (UTC, leave blank for no expiry)', 'expiryUtc', '', 'type="datetime-local"') +
    '<p>Delivery can freeze an offer and email the client. Always require review limits it to approved offers. Follow workspace approval policy also permits delivery when no approval step applies.</p>' +
    '<p>Keys cannot approve, sign or move money. Store the key securely. It is shown only once.</p><button>Create key</button>'
  const stop = form('agent.stop','/app/access',`<label class="choice"><input type="checkbox" name="confirm" value="yes" required>Revoke all my agent and REST keys permanently${business.length ? ', and end access for the Business agents below until each is connected again' : ''}</label><button class="secondary">Stop agent access</button>`)
  return panel('Create agent key', form('agent.create', '/app/access', create, 'agent-new'), 'agent-key-form') + panel('Agent keys', list + (keys.length || business.length ? stop : ''))
    + panel('Business agents', (business.length ? `<ul class="records">${business.map((key: any) => `<li><div><strong>${escape(key.label)}</strong><p>Connected ${date(key.createdAt)}</p></div></li>`).join('')}</ul>` : '<p>None has worked here yet.</p>') + '<p>Agents your Business connects need no key. <a href="/agents">See what they did, decide what waits for you, or pause them</a>.</p>') + sendRequestPanel(state)
}
function reviewPreview(preview: any): string {
  const counts = preview.counts ?? {}
  const summary = `<dl>${[['Input rows', 'input'], ['Unique clients', 'unique'], ['Duplicates', 'duplicates'], ['Rejected rows', 'rejected'], ['Changes to apply', 'effects']].map(([label, key]) => `<dt>${label}</dt><dd>${escape(counts[key] ?? 0)}</dd>`).join('')}</dl>`
  const clients = preview.clients?.length ? `<h3>Reviewed clients</h3><ul class="records">${preview.clients.map((client: any) => `<li><span>${escape(client.name)}</span><span>${escape(client.email)}</span></li>`).join('')}</ul>` : ''
  const diagnostics = preview.diagnostics?.length ? `<h3>Review notes</h3><ul>${preview.diagnostics.map((note: any) => `<li>${escape(note.severity)}: ${escape(note.message)}</li>`).join('')}</ul>` : ''
  const conflicts = preview.conflicts?.length ? `<h3>Conflicts</h3><ul>${preview.conflicts.map((conflict: any) => `<li>${escape(conflict.message ?? 'This row conflicts with an existing client. Keep the existing client or remove the row, then preview again.')}</li>`).join('')}</ul>` : ''
  return summary + clients + diagnostics + conflicts
}
/** The way out sits beside the way in. */
function takeawayPanel(state: any) {
  const signed = (state.proposals ?? []).filter((p: any) => p.acceptance).length, parts = Math.max(1, Math.ceil(signed / agreementsPerPart))
  const link = (query: string, label: string) => '<li><a href="/api/platter/company-records.zip' + query + '" download>' + escape(label) + '</a></li>'
  const moves = (state.documentMoveins ?? []).filter((move: any) => move.state === 'completed' && move.provider !== 'qwilr')
  return panel('Download your records', '<p>Take your clients, prices, proposals, payments and signed agreements as CSV and PDF files that a spreadsheet or another service can read. Nothing here changes.</p><ul>'
    + Array.from({ length: parts }, (_, i) => link(parts === 1 ? '' : '?part=' + (i + 1), parts === 1 ? 'All records' : i ? 'Signed agreements, part ' + (i + 1) + ' of ' + parts : 'All records, with signed agreements part 1 of ' + parts)).join('')
    + moves.map((move: any) => link('?movein=' + encodeURIComponent(move.id), 'Files kept from ' + move.label + ': ' + (move.uploads ?? []).map((u: any) => u.filename).join(', '))).join('') + '</ul>')
}

export function importPage(state: any, feedback?: Feedback): string {
  if (state.actor?.role !== 'owner') return ownerOnly()
  const result = (feedback?.result?.businessInput||feedback?.result?.documentMovein)?undefined:feedback?.result
  const preview = result?.preview ?? result
  const fingerprint = preview?.fingerprint ?? result?.fingerprint
  const csv = result?.csv ?? preview?.csv
  let html = documentImportsPage(state,feedback) + businessImportPage(state,feedback) + panel('Preview client CSV', '<p>Paste a CSV with client_id, name, and email columns. Review the preview before applying it.</p>' + form('import.preview', '/app/import', area('CSV content', 'csv', csv ?? '', 'required spellcheck="false"') + '<button>Preview import</button>', 'import-preview'))
  if (fingerprint && preview.counts) html += panel('Review import', reviewPreview(preview) + (typeof csv === 'string' && preview.canApply ? form('import.apply', '/app/import', hidden('csv', csv) + hidden('fingerprint', fingerprint) + '<p>Apply this exact reviewed CSV. Changes require a new preview.</p><button>Apply reviewed import</button>') : (preview.canApply ? '<p>Preview the CSV again to attach the reviewed source before applying.</p>' : '<p>Resolve the review notes and preview the corrected CSV before applying.</p>')))
  else if (result?.originals || result?.batches || result?.provenance) html += panel('Import journal', importJournal(result))
  else if (result?.job) html += panel('Import result', `<p>${escape(importStatus(result.job.state))}. ${escape(result.job.checkpoint ?? 0)} of ${escape(result.job.total ?? 0)} changes processed.</p>` + (typeof csv === 'string' && fingerprint && ['queued', 'applying', 'failed'].includes(result.job.state) ? form('import.apply', '/app/import', hidden('csv', csv) + hidden('fingerprint', fingerprint) + '<button>Resume reviewed import</button>') : ''))
  const jobs = state.importJobs ?? []
  html += takeawayPanel(state)
  html += panel('Import history', jobs.length ? `<ul class="records">${jobs.map((job: any, index: number) => `<li><div><strong>Import ${index + 1}</strong><p>${escape(importStatus(job.state ?? job.status))} · ${escape(job.checkpoint ?? 0)} of ${escape(job.total ?? 0)} changes</p></div><div class="actions">${form('import.journal', '/app/import', hidden('id', job.id) + '<button class="secondary">View journal</button>')}${job.undoneAt || job.undone_at || job.state === 'undone' || job.status === 'undone' ? '<span>Undone</span>' : (['completed', 'undoing'].includes(job.state) ? form('import.undo', '/app/import', hidden('id', job.id) + `<button class="secondary">${job.state === 'undoing' ? 'Continue undo' : 'Undo import'}</button>`) : '')}</div></li>`).join('')}</ul>` : empty('No imports have been applied.'))
  return html
}

export function sendRequestPanel(state: any): string {
 const requests = state.sendRequests ?? []
 return panel('Agent send requests', '<p>Requests are for owner review. They do not approve a revision or send an invitation.</p>' + (requests.length ? `<ul class="records">${requests.map((request: any) => `<li><article><h3><a href="${escape(proposalPath(request.proposal_id))}">${escape(request.title)}</a></h3><p>Revision ${escape(request.revision)} · ${date(request.requested_at)} · ${escape(request.status)}</p><p>Requested by ${escape((state.agentKeys ?? []).find((key: any) => key.id === request.agent_key_id)?.label ?? 'an agent whose access is no longer available')}</p>${request.status === 'pending' ? `<p>${request.actionable ? 'Ready for review: open the proposal to approve and send.' : request.revision !== request.current_revision ? 'Stale request: the proposal revision has changed.' : 'The proposal is no longer awaiting sending.'}</p>` + form('send-request.resolve', '/app/access', hidden('id', request.id) + hidden('status', 'dismissed') + '<button class="secondary">Dismiss request</button>') + (request.revision === request.current_revision && ['sent', 'accepted'].includes(request.proposal_status) ? form('send-request.resolve', '/app/access', hidden('id', request.id) + hidden('status', 'fulfilled') + '<button>Mark request fulfilled</button>') : '') : ''}</article></li>`).join('')}</ul>` : '<p>No send requests yet.</p>'))
}
