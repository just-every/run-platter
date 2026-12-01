import { revenueKeys, revenueLabels } from './recorded-revenue'
import { cell } from '../invoices'
import { nextActions } from '../pipeline'

type Report = { rows: any[]; count: number; totals: { currency: string; count: number; valueCents: number }[]; generatedAt: number }
const decimal = (cents: number) => (cents / 100).toFixed(2)
const shown = (cents: number, currency: string) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`

/** REPORT-005: the pipeline exactly as filtered and sorted on screen, then per-currency totals. */
export function pipelineCsv(report: Report & {view?:string}) {
 const revenue=report.view==='recorded-revenue'
 const headers=[
  'Title','Client','Owner','Status','Next action','Currency',revenue?'Booked signed value':'Value','Age in days','Follow-up due',
  ...(revenue?['Accepted on (UTC)',...revenueLabels]:['Proposal folder']),
 ]
 const rows=report.rows.map(r=>[
  r.title,r.client,r.owner,r.status,nextActions[r.nextAction as keyof typeof nextActions],r.currency,
  decimal(r.valueCents),String(r.age),r.dueDate??'',
  ...(revenue?[r.bookedOn,...revenueKeys.map(k=>decimal(r.recordedRevenue?.[k]??0))]:[r.folderName??'']),
 ])
 const totals=report.totals.map(t=>[
  `Total (${t.count} proposals)`,'','','','',t.currency,decimal(t.valueCents),'','',
  ...(revenue?['',...revenueKeys.map(k=>decimal((t as any)[k]??0))]:['']),
 ])
 const lines=[headers,...rows,...totals]
 return lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n'
}

/** The mail body repeats the screen's count, totals and rows in its money format, then the CSV. */
export function pipelineMail(report: Report & {view?:string}, filters: string): [string, string] {
 const at = new Date(report.generatedAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
 const financial=(row:any)=>report.view==='recorded-revenue'?' · '+revenueKeys.map((key,i)=>revenueLabels[i]+': '+shown(row[key]??0,row.currency)).join(' · '):''
 const body = [`Platter ${report.view==='recorded-revenue'?'recorded revenue':'pipeline'} report generated ${at}.`, `Filters: ${filters || 'all proposals'}.`, `${report.count} proposals match.`,
  ...report.totals.map(t => `${t.currency} total · ${t.count} proposals: ${shown(t.valueCents, t.currency)}${financial(t)}`), '',
  ...report.rows.map(r => `${r.title} · ${r.status} · ${shown(r.valueCents, r.currency)} · ${r.owner} · ${r.client} · ${r.age} days · ${nextActions[r.nextAction as keyof typeof nextActions]}${report.view!=='recorded-revenue'&&r.folderName?` · ${r.folderName}`:''}${financial({...r.recordedRevenue,currency:r.currency})}`),
  '', 'CSV:', pipelineCsv(report)].join('\n')
 return [`Platter ${report.view==='recorded-revenue'?'recorded revenue':'pipeline'} report · ${at}`, body]
}
