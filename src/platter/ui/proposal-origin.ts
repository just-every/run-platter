import type { proposalOrigin } from '../proposal-origin'
import { date, escape, field, form, hidden, panel, proposalPath } from './shared'

const attribution = (source: string) => source === 'integration' ? 'Integration' : 'Human testimony'

export function originPanel(p: any, origin: Awaited<ReturnType<typeof proposalOrigin>>) {
 if (!p.canEdit) return ''
 const current = origin?.current
 const path = proposalPath(p.id)
 const guard = hidden('id', p.id) + hidden('revision', p.revision) + hidden('version', p.version)
  + hidden('originVersion', origin?.version ?? 0)
 const history = origin?.history.map(entry => {
  const record = entry.bookingId ? 'Linked ' + escape(entry.bookingId) : 'Retired link'
  return `<li class="wrap">${record} · ${escape(entry.installationId)} · revision ${entry.revision}${entry.afterAcceptance ? ' · after acceptance' : ''}
    <br>${attribution(entry.source)} · ${escape(entry.actorId)} · ${date(entry.recordedAt)}</li>`
 }).join('')
 const input = 'required maxlength="128" autocomplete="off"'
 return panel('Private booking origin',
  '<p>Keep booking IDs out of client scope. Check the booking separately. A link alone cannot establish attendance or explain a sale.</p>'
  + (current ? `<p class="wrap">Current booking <strong>${escape(current.bookingId)}</strong> at ${escape(current.installationId)} · ${attribution(current.source)}</p>` : '<p>No current booking link.</p>')
  + (history ? '<details><summary>Link history</summary><ol>' + history + '</ol></details>' : '')
  + (p.negotiating ? '<p>Finish negotiation before changing this link.</p>' :
    form('proposal.origin', path, guard + hidden('action', 'link')
     + field('Booking installation ID', 'installationId', current?.installationId, input)
     + field('Booking ID', 'bookingId', '', input)
     + '<button>' + (current ? 'Correct booking link' : 'Link booking') + '</button>')
    + (current ? form('proposal.origin', path, guard + hidden('action', 'retire') + hidden('installationId', current.installationId)
      + '<button class="secondary">Retire link and keep history</button>') : '')))
}
