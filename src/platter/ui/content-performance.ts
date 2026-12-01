import { contentPerformanceApi, performancePercent, readingDuration, type contentPerformance } from '../reports/content-performance'
import { empty, escape, panel } from './shared'

type Report = Awaited<ReturnType<typeof contentPerformance>>
function reading(row: Report['libraryItems'][number]) {
 const duration = readingDuration(row.medianMilliseconds)
 if (!row.measured) return '<p>' + duration + '</p>'
 return `<p><strong>${duration}</strong> · Median reading time across ${row.measured} measured proposal${row.measured === 1 ? '' : 's'}</p>`
}

function rows<T extends {name: string; won: number; lost: number}>(entries: T[], detail: (row: T) => string) {
 if (!entries.length) return empty('No results for the decided proposals you can report on.')
 return '<ul class="records">' + entries.map(row => `<li><article class="wrap"><h3>${escape(row.name)}</h3>
  <p>${row.won} won · ${row.lost} lost</p>${detail(row)}</article></li>`).join('') + '</ul>'
}

export function contentPerformancePage(report: Report) {
 const takeUp = (row: Report['packages'][number]) =>
  `<p><strong>${performancePercent(row.takeUp)} take-up</strong> · ${row.chosen} chosen in signed agreements · ${row.offered} offered</p>${reading(row)}`
 return `<p>${report.decided} decided proposal${report.decided === 1 ? '' : 's'}.
  Each counts once at its latest recorded decision revision. Lost includes declines.</p>
  <p><a href="${contentPerformanceApi}.csv">Download CSV</a></p>`
  + panel('Templates', rows(report.templates, row => `<p><strong>${performancePercent(row.winRate)} win rate</strong></p>${reading(row)}`))
  + panel('Packages', rows(report.packages, takeUp))
  + panel('Add-ons', rows(report.addOns, takeUp))
  + panel('Library items', rows(report.libraryItems, reading))
}
