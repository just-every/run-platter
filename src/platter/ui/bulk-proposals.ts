import { bulkTemplateColumns, type bulkProposalState } from '../bulk-proposals'
import { date, escape, field, form, hidden, panel, proposalPath, statusPill, type Feedback } from './shared'

export const bulkPath = '/app/bulk-proposals'
type Review = Awaited<ReturnType<typeof bulkProposalState>>
type TemplateChoice = { id: string; name: string; version: number; snapshot: unknown }
const reviewPath = (id: string) => bulkPath + '?id=' + encodeURIComponent(id)

export function bulkProposalsPage(review: Review, templates: TemplateChoice[], params: URLSearchParams, owner: boolean, feedback?: Feedback) {
 if (review.batch) return reviewBatch(review.batch, review.rows, owner)
 const selected = templates.find(t => t.id === (params.get('template') ?? feedback?.input?.templateId)) ?? templates[0]
 const choices = templates.map(t => '<option value="'+escape(t.id)+'"'+(t.id === selected?.id ? ' selected' : '')+'>'+escape(t.name)+'</option>').join('')
 let create = '<p>Save a personal or shared template from a proposal to prepare a batch.</p>'
 if (selected) {
  const columns = bulkTemplateColumns(selected.snapshot)
  const example = ['client_email', ...columns.variables.map(v => v.column), ...columns.recipients.map(r => r.column)].join(',')
  const slots = columns.recipients.map(r => '<li><code>'+escape(r.column)+'</code> '+escape(r.name)+(r.required ? ' (required)' : ' (optional)')+'</li>').join('')
  create = `<form action="${bulkPath}" method="get"><label for="batch-template">Template</label><select id="batch-template" name="template">${choices}</select><button class="secondary">Choose template</button></form>`
   + `<h3>${escape(selected.name)} · version ${escape(selected.version)}</h3><p>Use <code>client_email</code> or <code>client_id</code> to match existing clients. Copy the headers below into your spreadsheet. Leave client-profile variables blank to use their saved values. Use a template price variable for a different price per client. Platter assigns any countersigner slot to the owner.</p><p class="wrap"><code>${escape(example)}</code></p>`
   + (slots ? '<ul>'+slots+'</ul>' : '<p>Each client’s saved email is used for signing.</p>')
   + form('bulk-proposal.prepare', bulkPath, hidden('templateId', selected.id) + hidden('templateVersion', selected.version)
    + '<label for="batch-csv">Client CSV</label><textarea id="batch-csv" name="csv" rows="7" required>'+escape(feedback?.input?.csv ?? '')+'</textarea>'
    + field('Minutes between proposals', 'paceMinutes', feedback?.input?.paceMinutes ?? '15', 'type="number" required min="15" max="1440" step="15"')
    + '<button>Prepare batch for review</button>')
 }
 const history = review.batches.length ? '<ul class="records">'+review.batches.map(b => `<li><a href="${escape(reviewPath(b.id))}">${escape(b.template_name)} · version ${escape(b.template_version)}</a><span>${date(b.created_at)} · ${b.restored ? 'Restored' : b.approved_at === null ? 'Review' : 'Results'}</span></li>`).join('')+'</ul>' : '<p>No proposal batches yet.</p>'
 return panel('Prepare from a template', create) + panel('Batch history', history)
}

function reviewBatch(batch: NonNullable<Review['batch']>, rows: Review['rows'], owner: boolean) {
 const held = rows.filter(r => r.status === 'held' || (r.status === 'ready' && !r.unchanged))
 const ready = rows.filter(r => r.status === 'ready' && r.unchanged)
 const queued = rows.filter(r => r.status === 'queued')
 const sent = rows.filter(r => r.status === 'sent')
 const item = (r: Review['rows'][number]) => {
  const preview = `/app/preview?id=${encodeURIComponent(r.proposal_id ?? '')}&amp;revision=${encodeURIComponent(r.proposal_revision ?? '')}`
  const link = r.title && r.proposal_id && (r.status === 'sent' || r.status === 'held' || !r.unchanged)
   ? `<a href="${escape(proposalPath(r.proposal_id))}">Open proposal and timeline</a>`
   : r.proposal_id && r.unchanged ? `<a href="${preview}">Preview draft</a>` : ''
  return `<li><article><h3>${escape(r.client_label)}</h3><p>CSV line ${escape(r.line)}${r.title ? ' · '+escape(r.title) : ''}</p>${link}`
   + (r.recipients.length ? '<ul>'+r.recipients.map(recipient => '<li>'+escape(recipient.name)+' · '+escape(recipient.email ?? 'No mailbox')+'</li>').join('')+'</ul>' : '')
   + (r.status === 'sent' ? `<p>Invitations created ${date(r.sent_at)}${r.deliveries.length ? ' · '+r.deliveries.map(deliveryLabel).join(' · ') : ''}</p>` : '')
   + (r.issue || !r.unchanged && r.status === 'ready' ? '<p>'+escape(r.issue ?? 'Draft changed after batch preparation.')+'</p>' : '') + '</article></li>'
 }
 const list = (items: Review['rows'], empty: string) => items.length ? '<ul class="records">'+items.map(item).join('')+'</ul>' : '<p>'+empty+'</p>'
 const approve = owner && ready.length && batch.approved_at === null && !batch.restored
  ? form('bulk-proposal.approve', reviewPath(batch.id), hidden('id', batch.id)
   + '<label><input type="checkbox" name="consent" value="yes" required> I reviewed the sample drafts and held rows. Send the ready proposals using the standard invitation email at this interval.</label><button>Approve batch and schedule sends</button>')
  : !owner && batch.approved_at === null && !batch.restored ? '<p>The owner reviews the drafts and approves scheduled sending.</p>' : ''
 const count = (n: number, label: string) => statusPill(n+' '+label)
 return '<p><a href="'+bulkPath+'">All batches</a></p>'
  + panel(batch.template_name, `<p>Template version ${escape(batch.template_version)} · One proposal every ${escape(batch.pace_minutes)} minutes</p><p>${[count(ready.length,'ready'), count(held.length,'held'), count(queued.length,'queued'), count(sent.length,'with invitations')].join(' ')}</p>`
   + (batch.approved_at === null ? '' : '<p>Approved '+date(batch.approved_at)+(batch.next_at === null ? '' : ' · Next check '+date(batch.next_at))+'</p>')
   + (batch.restored ? '<p>Restored batch history. Review and send any remaining drafts individually.</p>' : ''))
  + (batch.approved_at === null ? panel('Sample drafts', list(ready.slice(0, 3), 'No drafts are ready to send.')
   + (ready.length > 3 ? '<details><summary>Other ready drafts</summary>'+list(ready.slice(3), '')+'</details>' : '')) : '')
  + panel('Held rows', list(held, 'No exceptions.'))
  + approve
  + (batch.approved_at === null ? '' : panel('Send results', list([...sent, ...queued], 'No proposals queued.')))
}

function deliveryLabel(status: string) {
 return escape(({ local: 'Captured locally', pending: 'Waiting for mail', sending: 'Outcome unconfirmed', accepted: 'Accepted by mail provider', uncertain: 'Delivery unconfirmed', interrupted: 'Delivery interrupted by restore' } as Record<string, string>)[status] ?? status)
}
