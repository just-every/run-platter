import { date, empty, escape, field, form, hidden, money, ownerOnly, panel, proposalPath, statusPill } from './shared'
import { packageTotal } from '../taxes'

// The client cards (owner pick A's dense, cared-for screen): each client's proposals, the value still open and
// the last thing that happened. Erase sits behind a quiet disclosure, offered only where client.erase can succeed.
const open = ['draft', 'approved', 'sent']
const shown = (cents: number, currency: string) => money(cents, currency === 'USD' ? undefined : currency)

function lastActivity(state: any, proposals: any[]): [number, string] | undefined {
  const events: [number, string][] = []
  for (const p of proposals) {
    for (const r of state.revisions ?? []) if (r.proposal_id === p.id && r.prepared_at) events.push([Number(r.prepared_at), `revision ${r.revision} prepared`])
    if (p.approved_at) events.push([Number(p.approved_at), 'approved'])
    if (p.acceptance?.acceptedAt) events.push([Number(p.acceptance.acceptedAt), 'accepted'])
    if (p.invoice?.exported_at) events.push([Number(p.invoice.exported_at), 'deposit exported'])
  }
  return events.sort((a, b) => b[0] - a[0])[0]
}

function card(state: any, client: any): string {
  const proposals = (state.proposals ?? []).filter((p: any) => p.client_id === client.id)
  const value = new Map<string, number>()
  for (const p of proposals) if (open.includes(p.status)) value.set(p.currency ?? 'USD', (value.get(p.currency ?? 'USD') ?? 0) + Math.max(0, ...(p.options ?? []).map((o: any) => Number(packageTotal(o)))))
  const last = lastActivity(state, proposals)
  const owner = state.actor?.role === 'owner', erasable = owner && !proposals.length && !(state.importedClients ?? []).includes(client.id)
  const facts = `<dl class="client-facts"><dt>Proposals</dt><dd>${proposals.length}</dd><dt>Open value</dt><dd>${value.size ? [...value].map(([currency, cents]) => shown(cents, currency)).join(' · ') : '—'}</dd><dt>Last activity</dt><dd>${last ? `${date(last[0])} · ${escape(last[1])}` : 'No proposals yet'}</dd></dl>`
  const list = proposals.length ? `<ul class="client-proposals">${proposals.slice(0, 4).map((p: any) => `<li><a href="${escape(proposalPath(p.id))}">${escape(p.title)}</a>${statusPill(p.status)}</li>`).join('')}${proposals.length > 4 ? `<li class="muted">${proposals.length - 4} more</li>` : ''}</ul>` : ''
  const erase = erasable ? `<details class="quiet-disclosure"><summary>Erase this client</summary>${form('client.erase', '/app/clients', hidden('id', client.id) + `<p>This client has no proposal or import history, so it can be erased. Type <strong>${escape(client.name)}</strong> to confirm.</p>` + field('Confirm client name', 'confirmName', '', 'required autocomplete="off"') + '<button class="danger">Erase unused client</button>')}</details>` : ''
  const correct = `<details class="quiet-disclosure"><summary>Correct the email address</summary>${form('client.correct', '/app/clients', hidden('id', client.id) + hidden('from', client.email) + field('Correct email', 'email', '', 'type="email" required autocomplete="off"') + '<p>Drafts go to the new address. An offer already sent or signed stays with the address it went to: to send its link to the new one, use <strong>Signer replacement</strong> on that offer. A request for no email goes along to the new address. Reminders on a draft need your yes again.</p><button>Save the correct address</button>')}</details>`
  return panel(client.name, `<p class="client-email">${escape(client.email)}</p>` + facts + list + correct + erase, 'client-card')
}

const shownStops = 200
function stopList(state: any): string {
  const stops = state.stops ?? []
  const add = form('client.stop', '/app/clients', field('Email address', 'emails', '', 'type="email" required autocomplete="off"') + field('Reason (optional)', 'reason', '', 'maxlength="300"') + '<button>Do not email this person</button>')
  const again = (address: string) => `<details class="quiet-disclosure"><summary>They want email again</summary>${form('client.unstop', '/app/clients', address + '<label><input type="checkbox" name="confirm" value="yes" required> This person asked for email again</label><button>Allow email again</button>')}</details>`
  const list = stops.slice(0, shownStops).map((stop: any) => `<li><strong class="wrap">${escape(stop.email)}</strong><p>${escape(stop.reason)} · ${date(Date.parse(stop.at))}</p>${again(hidden('email', stop.email))}</li>`).join('')
  // An erased person has no address left to show, and a long list is not shown whole. Both are found by typing the address.
  const more = Math.max(0, stops.length - shownStops), erased = state.stopsErased ?? 0
  const unnamed = [more ? `${more} more people are on this list and not shown.` : '', erased ? `${erased === 1 ? '1 person was' : erased + ' people were'} erased, so no address is left here. They still get no email.` : ''].filter(Boolean).join(' ')
  const typed = unnamed ? `<p>${unnamed}</p>` + again(field('Their email address', 'email', '', 'type="email" required autocomplete="off"')) : ''
  return panel('Do not email', '<p>Nobody here gets an offer, a reminder, a request for items or any other letter by email from Platter, whoever tries to send it. Codes they ask for, answers to their own questions and notices about their own payment still reach them. Give a person who said stop here their signed copy yourself. People who said stop to another tool of the company, and people the mail service refuses for good, are added here. Allowing email again here does not change the mail service’s own list.</p>' + (stops.length ? `<ul class="records">${list}</ul>` : '') + typed + add)
}

export function clientsPage(state: any): string {
  if (!['owner', 'admin'].includes(state.actor?.role)) return ownerOnly()
  const clients = state.clients ?? []
  const add = panel('Add a client', form('client.save', '/app/clients', field('Client name', 'name', '', 'required autocomplete="organization"') + field('Client email', 'email', '', 'type="email" required autocomplete="email"') + field('Contact name (optional)','contactName','')+field('Contact title (optional)','title','')+field('Postal address (optional)','address','')+ '<button>Add client</button>', 'client-new'), 'slim-form')
  const download = panel('Address book for another program', '<p>Every client and imported contact once, and who is not to be emailed. Keep the file private.</p><p><a href="/api/platter/people.csv" download>Download people CSV</a></p>')
  return add + (state.actor.role === 'owner' ? stopList(state) + download : '') + (clients.length ? `<div class="client-grid">${clients.map((client: any) => card(state, client)).join('')}</div>` : empty('No clients have been added.'))
}
