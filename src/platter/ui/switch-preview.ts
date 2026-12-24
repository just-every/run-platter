import type { switchPreview } from '../movein/switch-preview'
import { isCurrency } from '../currency'
import { localDate } from '../expiry-time'
import { empty, escape, field, money, panel } from './shared'

const verdicts = { old: 'The old service did better', new: 'Platter would have done better', same: 'The same' }
const verdict = (better: keyof typeof verdicts | null) => better ? verdicts[better] : 'The records do not show which is better'
/** The same comparison an agent reads, with every offer named. Only the owner opens it. */
export function switchPreviewPage({ answer, cases, zone }: Awaited<ReturnType<typeof switchPreview>>) {
 const on = (at: number) => localDate(at, zone), from = on(Date.parse(answer.period.from)), to = on(Date.parse(answer.period.to) - 1), days = (times: number[]) => times.map(on).join(', ')
 const cash = (cents: number, currency: string) => isCurrency(currency) ? money(cents, currency) : escape(currency) + ' ' + (cents / 100).toFixed(2)
 const list = (rows: (string | [string, string])[][]) => '<dl>' + rows.map(([label, value]) => `<dt>${escape(label)}</dt><dd>${value}</dd>`).join('') + '</dl>', say = (value: string | null) => escape(value ?? 'Not known')
 let html = '<p><a href="/app/import">Back to Import</a></p>' + panel('In one sentence', `<p>${escape(answer.headline)}</p><p class="muted">This replays the old service’s records through this workspace’s rules. Opening it changes nothing and emails nobody.</p>`
  + `<form method="get" action="/app/switch-preview" class="filters"><div class="filter-grid">${field('From','from', from, 'type="date" required')}${field('To','to', to, 'type="date" required')}</div><button>Show these days</button></form>`)
 if (answer.measures.length) html += panel('Side by side', '<ul class="records">' + answer.measures.map(row => `<li><article><h3>${escape(row.label)}</h3>${list([['Old service', say(row.old)], ['Platter', say(row.new)]])}<p class="muted">${verdict(row.better)}</p></article></li>`).join('') + '</ul>')
 html += panel('What this cannot show', '<ul>' + answer.not_compared.map(text => `<li>${escape(text)}</li>`).join('') + '</ul>')
 return html + panel('Every offer', cases.length ? '<ul class="records">' + cases.map(row => `<li id="case-${escape(row.documentId)}"><article><h3>${escape(row.title)}</h3><p>${escape(row.client || 'Nobody named')}</p>` + list([
  ['Old service', [`Sent ${on(row.sentAt)}`, row.signedAt !== null ? `signed ${on(row.signedAt)}` : row.fate.endsWith(' later') ? `${row.fate}, on ${on(row.endedAt!)}` : '',row.declinedAt !== null ? `declined ${on(row.declinedAt)}` : '', row.expiredAt !== null ? `ran out ${on(row.expiredAt)}` : '', row.reopened !== null ? `ran out ${on(row.reopened)} and opened again` : '', 'last status ' + escape(row.status), row.cents === null ? 'no readable total' : cash(row.cents, row.currency), row.paidPart === null ? '' : cash(row.paidPart, row.currency) + ' of it paid there'].filter(Boolean).join(' · ')],
  ['Platter’s total', 'reason' in row.total ? `Not worked out: ${escape(row.total.reason)}` : cash(row.total.cents, row.currency) + (row.total.differs ? ' · different' : ' · the same')],
  ['Closes in Platter', row.foreign ? 'It cannot be made here in that currency' : row.closesAt === null ? 'Never' : row.resent ? 'Not known: the report shows only the day it was sent again' : on(row.closesAt) + (row.late ? ' · before the signature' : row.ranOutHere && row.reopened !== null ? ' · to be opened again, as there' : row.ranOutHere ? ' · with no answer' : '')],
  ['Reminders in these days, if a person had said yes', row.noReminders ? `None: ${row.noReminders}` : row.reminders === null ? row.resent ? 'Not known: its first day is not in the report' : 'Not known: its answer has no date' : row.reminders.length ? days(row.reminders) : 'None'],
  ...(row.warning === null ? [] : [['Automatic expiry warning', on(row.warning)] as [string, string]]),
  ...(row.afterNo.length ? [['Emails after a no to another offer', days(row.afterNo)] as [string, string]] : []),
  ['Could be billed after signing', row.billable === null ? 'Nothing in these days' : cash(row.billable, row.currency)],
 ]) + '</article></li>').join('') + '</ul>' : empty('No offer to show for these days.'))
}
