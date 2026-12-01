import { durationDays, percentage, salesGroups, salesPerformanceTitle, salesPerformanceView, type SalesPerformance } from '../reports/sales-performance'
import { empty, escape, field, form, hidden, money, panel, proposalPath } from './shared'

const reportPath = '/app?view=' + salesPerformanceView
export const salesPerformanceLink = `<a href="${reportPath}">${salesPerformanceTitle}</a>`

export function proposalServicePanel(proposal: {id:string; service:string | null; serviceVersion:number}) {
 const fields = hidden('id', proposal.id) + hidden('serviceVersion', proposal.serviceVersion)
  + field('Service', 'service', proposal.service, 'maxlength="100"')
  + '<button class="secondary">Save service</button>'
 return panel('Sales reporting', form('proposal.service', proposalPath(proposal.id), fields))
}

function cadence(days: number | null, samples: number) {
 return days === null ? 'No recorded timing' : `${durationDays(days)} days (${samples})`
}

function metrics(row: SalesPerformance['overall']) {
 const reasons = row.lossReasons.map(({ reason, count }) => `<li>${escape(reason)} (${count})</li>`).join('')
 return `<dl class="client-facts">
  <dt>Decided</dt><dd>${row.decided}</dd>
  <dt>Won</dt><dd>${row.won}</dd>
  <dt>Lost</dt><dd>${row.lost}</dd>
  <dt>Win rate</dt><dd>${percentage(row.winRate) || '—'}</dd>
  <dt>Median time to sign</dt><dd>${cadence(row.medianSignDays, row.signedSamples)}</dd>
  <dt>Median time to pay</dt><dd>${cadence(row.medianPayDays, row.paidSamples)}</dd>
  <dt>Average deal value</dt><dd>${row.averageValues.map(value => `${money(value.cents, value.currency)} (${value.count})`).join('<br>') || '—'}</dd>
 </dl><h3>Loss reasons</h3>${reasons ? `<ul>${reasons}</ul>` : '<p>None</p>'}`
}

export function salesPerformancePage(report: SalesPerformance, canExport: boolean) {
 const options = (choices: [string, string][], selected: string) => choices.map(([value, label]) =>
  `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`).join('')
 const query = new URLSearchParams({ view:salesPerformanceView, groupBy:report.groupBy })
 if (report.quarter) query.set('quarter', report.quarter)
 const exportLink = canExport ? `<a href="/api/platter/pipeline.csv?${escape(query.toString())}">Download sales performance CSV</a>` : ''
 const selectedQuarters = report.quarter && !report.quarters.includes(report.quarter) ? [...report.quarters, report.quarter] : report.quarters
 const filters = `<form action="/app" method="get" class="filters">
  ${hidden('view', salesPerformanceView)}
  <div class="filter-grid">
   <label>Group by<select name="groupBy">${options(Object.entries(salesGroups), report.groupBy)}</select></label>
   <label>Decision quarter (UTC)<select name="quarter">${options([['', 'All quarters'], ...selectedQuarters.map((q): [string,string] => [q, q])], report.quarter)}</select></label>
  </div>
  <div class="filter-actions"><button class="secondary">Update report</button><a href="${reportPath}">Clear filters</a>${exportLink}</div>
 </form>`
 return '<p><a href="/app">Proposal pipeline</a> · <a href="/app?view=recorded-revenue">Recorded revenue</a></p>'
  + panel('Report filters', filters)
  + panel('Overall', metrics(report.overall) + '<p class="muted">Win rate uses signed and recorded wins divided by current decisions. Deal value averages wins within each currency, using signed totals or the highest offer for a recorded win. Signing time starts when the accepted revision was sent. Payment time counts UTC calendar days from signing to the first dated receipt. The counts in parentheses show how many proposals contribute to each metric.</p>', 'wrap')
  + (report.rows.length
   ? `<div class="client-grid">${report.rows.map(row => panel(row.label, metrics(row), 'wrap')).join('')}</div>`
   : empty('No decided proposals match these filters.'))
}
