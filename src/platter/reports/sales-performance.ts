import { resourceScope } from '../folders'
import { cell } from '../invoices'
import { need, type Actor } from '../model'
import { administrators, reporters, scope } from '../permissions'
import { starterTemplates } from '../starter-templates'

export const salesPerformanceView = 'sales-performance'
export const salesPerformanceTitle = 'Sales performance'
export const salesGroups = { owner:'Owner', template:'Template', service:'Service', segment:'Client segment', quarter:'Quarter' }
type Group = keyof typeof salesGroups

interface Decision {
 ownerId: string | null
 ownerName: string | null
 templateId: string | null
 templateName: string | null
 templateVisible: number
 service: string | null
 segment: string
 decidedAt: number
 acceptedAt: number | null
 paperSignedOn: string | null
 sentAt: number | null
 paidOn: string | null
 currency: string
 won: number
 reason: string | null
 valueCents: number | null
}

const dayMs = 86_400_000
const starters = new Map(starterTemplates().map(template => [template.id, template]))

function decisionQuarter(at: number) {
 const date = new Date(at)
 return `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`
}

function median(samples: number[]) {
 if (!samples.length) return null
 samples.sort((a, b) => a - b)
 const middle = Math.floor(samples.length / 2)
 return samples.length % 2 ? samples[middle] : (samples[middle - 1] + samples[middle]) / 2
}

function summarize(decisions: Decision[]) {
 let won = 0
 const signDays: number[] = [], payDays: number[] = []
 const values = new Map<string, { totalCents: number; count: number }>()
 const reasons = new Map<string, number>()
 for (const decision of decisions) {
  if (decision.won) {
   won++
   if (decision.valueCents !== null) {
    const value = values.get(decision.currency) ?? { totalCents: 0, count: 0 }
    value.totalCents += decision.valueCents
    need(Number.isSafeInteger(value.totalCents), 'Deal value exceeds the exact reporting limit', 409)
    value.count++
    values.set(decision.currency, value)
   }
  } else {
   const reason = decision.reason?.trim() || 'Not recorded'
   reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  }
  if (decision.acceptedAt === null) continue
  const signedDay = decision.paperSignedOn
   ? Date.parse(decision.paperSignedOn + 'T00:00:00Z') / dayMs
   : Math.floor(decision.acceptedAt / dayMs)
  if (decision.sentAt !== null) {
   const elapsed = decision.paperSignedOn
    ? signedDay - Math.floor(decision.sentAt / dayMs)
    : (decision.acceptedAt - decision.sentAt) / dayMs
   if (elapsed >= 0) signDays.push(elapsed)
  }
  if (decision.paidOn) {
   const receipt = Date.parse(decision.paidOn + 'T00:00:00Z')
   if (Number.isFinite(receipt)) payDays.push(receipt / dayMs - signedDay)
  }
 }
 return {
  decided: decisions.length, won, lost: decisions.length - won, winRate: decisions.length ? won / decisions.length : null,
  medianSignDays: median(signDays), signedSamples: signDays.length,
  medianPayDays: median(payDays), paidSamples: payDays.length,
  averageValues: [...values].sort(([a], [b]) => a.localeCompare(b)).map(([currency, value]) => ({
   currency, count: value.count, cents: Math.round(value.totalCents / value.count),
  })),
  lossReasons: [...reasons].sort(([a], [b]) => a.localeCompare(b)).map(([reason, count]) => ({ reason, count })),
 }
}

function cohort(decision: Decision, groupBy: Group): { key: string | null; label: string } {
 const starter = decision.templateId ? starters.get(decision.templateId) : undefined
 switch (groupBy) {
  case 'owner': return { key:decision.ownerId, label:decision.ownerId && decision.ownerName || 'Not recorded' }
  case 'template': {
   if (decision.templateId && !starter && !decision.templateVisible) return { key:'restricted', label:'Restricted template' }
   return { key:decision.templateId, label:starter?.name ?? decision.templateName ?? (decision.templateId ? 'Recorded template' : 'No template recorded') }
  }
  case 'service': {
   const service = decision.service ?? starter?.description
   return { key:service || null, label:service || 'Not recorded' }
  }
  case 'segment': return { key:decision.segment || null, label:decision.segment || 'Not recorded' }
  case 'quarter': {
   const quarter = decisionQuarter(decision.decidedAt)
   return { key:quarter, label:quarter }
  }
 }
}

/** Read current decisions using the same live team, collaborator and folder scope as the pipeline. */
export async function salesPerformance(db: D1Database, actor: Actor, params: URLSearchParams) {
 need(reporters.includes(actor.role), 'Your role cannot view sales performance reports', 403)
 const groupBy = (params.get('groupBy') || 'owner') as Group
 const quarter = params.get('quarter') || ''
 need(Object.hasOwn(salesGroups, groupBy), 'Choose a sales performance grouping')
 need(!quarter || /^\d{4}-Q[1-4]$/.test(quarter), 'Choose a valid UTC quarter')
 const visibility = scope(actor, 'view')
 const allTemplates = administrators.includes(actor.role)
 const templateFolder = resourceScope(actor, 't')
 const templateAccess = allTemplates ? {sql:'1',values:[]} : {
  sql:`(t.owner_id=? OR t.shared=1) AND ${templateFolder.sql}`, values:[actor.id,...templateFolder.values],
 }
 // A signed agreement outranks an outcome record. Prefer the current outcome
 // table to its legacy counterpart. A pending replacement reopens an outcome.
 const decisions = (await db.prepare(`
  SELECT p.sales_owner_id AS ownerId, p.sales_owner_name AS ownerName,
   s.template_id AS templateId, COALESCE(v.name,t.name) AS templateName,
   (${allTemplates ? '1' : 't.id IS NOT NULL'}) AS templateVisible, NULLIF(tag.service,'') AS service, c.segment,
   COALESCE(unixepoch(paper.signed_on)*1000,a.accepted_at,o.occurred_at,l.occurred_at) AS decidedAt,
   a.accepted_at AS acceptedAt, paper.signed_on AS paperSignedOn, e.sent_at AS sentAt,
   (SELECT MIN(payment.received_on) FROM p_payment_records payment
    WHERE payment.proposal_id=a.proposal_id AND payment.revision=a.revision AND payment.currency=a.currency
     AND payment.received_on>=COALESCE(paper.signed_on,strftime('%Y-%m-%d',a.accepted_at/1000.0,'unixepoch'))) AS paidOn,
   COALESCE(a.currency,r.currency,p.currency) AS currency,
   a.proposal_id IS NOT NULL OR o.kind IS 'won' AS won,
   COALESCE(o.reason,l.reason) AS reason,
   CASE WHEN a.proposal_id IS NOT NULL THEN a.total_cents
    WHEN o.kind='won' THEN (SELECT MAX(json_extract(option.value,'$.cents'))
     FROM json_each(COALESCE(json_extract(r.snapshot,'$.options'),p.options)) option)
   END AS valueCents
  FROM p_proposals p
  JOIN p_clients c ON c.id=p.client_id
  LEFT JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision
  LEFT JOIN p_paper_acceptances paper ON paper.proposal_id=a.proposal_id
  LEFT JOIN p_outcome_records o ON o.proposal_id=p.id AND o.revision=p.revision
  LEFT JOIN p_outcomes l ON l.proposal_id=p.id AND l.revision=p.revision
  LEFT JOIN p_revisions r ON r.proposal_id=p.id AND r.revision=p.revision
  LEFT JOIN p_expiry e ON e.proposal_id=p.id
  LEFT JOIN p_template_sources s ON s.proposal_id=p.id
  LEFT JOIN p_personal_templates t ON t.id=s.template_id AND (${templateAccess.sql})
  LEFT JOIN p_template_learning_versions v ON v.template_id=t.id AND v.version=s.template_version
  LEFT JOIN p_proposal_services tag ON tag.proposal_id=p.id
  WHERE (a.proposal_id IS NOT NULL OR (
   (o.proposal_id IS NOT NULL OR l.proposal_id IS NOT NULL)
   AND NOT EXISTS (SELECT 1 FROM p_negotiations n WHERE n.proposal_id=p.id)
  ))
   AND (${visibility.sql}) ORDER BY decidedAt DESC,p.id
 `).bind(...templateAccess.values,...visibility.values).all<Decision>()).results
 const quarters = [...new Set(decisions.map(decision => decisionQuarter(decision.decidedAt)))].sort().reverse()
 const selected = quarter ? decisions.filter(decision => decisionQuarter(decision.decidedAt) === quarter) : decisions
 const cohorts = new Map<string | null, { label:string; decisions:Decision[] }>()
 for (const decision of selected) {
  const { key, label } = cohort(decision, groupBy)
  const entry = cohorts.get(key)
  if (entry) entry.decisions.push(decision)
  else cohorts.set(key, { label, decisions:[decision] })
 }
 const rows = [...cohorts].map(([key, entry]) => ({ key, label:entry.label, ...summarize(entry.decisions) }))
 rows.sort((a, b) => a.label.localeCompare(b.label) || (a.key ?? '').localeCompare(b.key ?? ''))
 if (groupBy === 'quarter') rows.reverse()
 return { view:salesPerformanceView, groupBy, quarter, quarters, overall:summarize(selected), rows }
}

export type SalesPerformance = Awaited<ReturnType<typeof salesPerformance>>
export const percentage = (rate: number | null) => rate === null ? '' : (rate * 100).toFixed(1) + '%'
export const durationDays = (days: number | null) => days === null ? '' : Number(days.toFixed(2)).toString()

export function salesPerformanceCsv(report: SalesPerformance) {
 const lines = [[salesGroups[report.groupBy], 'Decided', 'Won', 'Lost', 'Win rate', 'Median time to sign (days)', 'Sign samples',
  'Median time to pay (days)', 'Payment samples', 'Average deal value', 'Loss reasons']]
 for (const row of [{ label:'Overall', ...report.overall }, ...report.rows]) {
  lines.push([row.label, String(row.decided), String(row.won), String(row.lost), percentage(row.winRate),
   durationDays(row.medianSignDays), String(row.signedSamples), durationDays(row.medianPayDays), String(row.paidSamples),
   row.averageValues.map(value => `${value.currency} ${(value.cents / 100).toFixed(2)} (${value.count})`).join(' · '),
   row.lossReasons.map(item => `${item.reason} (${item.count})`).join(' · ')])
 }
 return lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n'
}
