import type { contentPerformance } from '../reports/content-performance'
import { empty, escape, panel } from './shared'

type Report = Awaited<ReturnType<typeof contentPerformance>>
const percent = (rate: number) => (100 * rate).toFixed(1) + '%'
const duration = (milliseconds: number | null) => {
 if (milliseconds === null) return 'No recorded reading time'
 const seconds = Math.round(milliseconds / 1000)
 const minutes = Math.floor(seconds / 60)
 return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`
}

function rows<T extends {name: string; won: number; lost: number}>(entries: T[], detail: (row: T) => string) {
 if (!entries.length) return empty('No results for the decided proposals you can report on.')
 return '<ul class="records">' + entries.map(row => `<li><article class="wrap"><h3>${escape(row.name)}</h3>
  <p>${row.won} won · ${row.lost} lost</p><p>${detail(row)}</p></article></li>`).join('') + '</ul>'
}

export function contentPerformancePage(report: Report) {
 const takeUp = (row: Report['packages'][number]) =>
  `<strong>${percent(row.takeUp)} take-up</strong> · ${row.chosen} chosen in signed agreements · ${row.offered} offered`
 return `<p>${report.decided} decided proposal${report.decided === 1 ? '' : 's'}.
  Each counts once at its latest recorded decision revision. Lost includes declines.</p>`
  + panel('Templates', rows(report.templates, row => `<strong>${percent(row.winRate)} win rate</strong>`))
  + panel('Packages', rows(report.packages, takeUp))
  + panel('Add-ons', rows(report.addOns, takeUp))
  + panel('Library items', rows(report.libraryItems, row =>
   `<strong>${duration(row.medianMilliseconds)}</strong> · Median reading time across ${row.measured} measured proposal${row.measured === 1 ? '' : 's'}`))
}
