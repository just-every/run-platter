import type { Actor } from './model'
import { scope } from './permissions'
import type { PriceLine, PriceTable } from './pricing'
import { clientSegmentKey } from './reports/client-segments'

type PriceBounds = {low: number; high: number}
type Example = PriceBounds & {id: string; revision: number; title: string; outcome: 'won'|'lost'}
export type PriceSuggestion = PriceBounds & {sampleSize: number; suggestedCents: number; examples: Example[]}
export type PriceSuggestions = {segment: string; byLine: Map<string, PriceSuggestion>}
type Option = {id: string; tables?: PriceTable[]}
type Decision = {id: string; revision: number; outcome: Example['outcome']; option_id: string|null; segment: string; snapshot: string}

export const priceLineKey = (line: PriceLine) => JSON.stringify([line.catalogId, line.unit])

export async function priceSuggestions(db: D1Database, actor: Actor, draft: {id: string; currency: string; options: Option[]}, segment: string): Promise<PriceSuggestions> {
 const byLine = new Map<string, PriceSuggestion>()
 const keys = new Set(draft.options.flatMap(option => (option.tables ?? [])
  .flatMap(table => table.lines.filter(line => line.catalogId).map(priceLineKey))))
 if (!segment || !keys.size) return {segment, byLine}

 const visible = scope(actor, 'view')
 const decisions = (await db.prepare(`WITH decisions AS (
  SELECT proposal_id,revision,'won' AS outcome,option_id,accepted_at AS decided_at,0 AS priority FROM p_acceptances
  UNION ALL SELECT proposal_id,revision,kind,NULL,occurred_at,1 FROM p_outcome_records WHERE kind IN ('won','lost')
  UNION ALL SELECT proposal_id,revision,kind,NULL,occurred_at,2 FROM p_outcomes WHERE kind='lost'
 ), ranked AS (
  SELECT *,ROW_NUMBER() OVER(PARTITION BY proposal_id ORDER BY revision DESC,priority,decided_at DESC) AS rank FROM decisions
 )
 SELECT p.id,d.revision,d.outcome,d.option_id,r.snapshot,json_extract(c.variable_fields,'$.segment') AS segment
 FROM ranked d JOIN p_proposals p ON p.id=d.proposal_id
 JOIN p_revisions r ON r.proposal_id=p.id AND r.revision=d.revision
 JOIN p_clients c ON c.id=json_extract(r.snapshot,'$.client_id')
 WHERE d.rank=1 AND r.currency=? AND p.id<>? AND (${visible.sql}) AND segment<>''
 ORDER BY d.decided_at DESC,p.id`).bind(draft.currency,draft.id,...visible.values).all<Decision>()).results

 const samples = new Map<string, Example[]>()
 const segmentKey = clientSegmentKey(segment)
 for (const decision of decisions) {
  if (clientSegmentKey(decision.segment) !== segmentKey) continue
  const {title, options} = JSON.parse(decision.snapshot) as {title: string; options: Option[]}
  const matched = new Map<string, PriceBounds>()
  for (const option of options) {
   if (decision.option_id !== null && option.id !== decision.option_id) continue
   for (const table of option.tables ?? []) for (const line of table.lines) {
    const key = priceLineKey(line)
    if (!keys.has(key)) continue
    const cents = Math.round(Number(line.unitPrice) * 100), bounds = matched.get(key)
    if (!Number.isSafeInteger(cents) || cents <= 0) continue
    matched.set(key, {low: Math.min(bounds?.low ?? cents,cents), high: Math.max(bounds?.high ?? cents,cents)})
   }
  }
  for (const [key, bounds] of matched) {
   const sample = samples.get(key) ?? []
   sample.push({...bounds,id:decision.id,revision:decision.revision,title,outcome:decision.outcome})
   samples.set(key,sample)
  }
 }

 for (const [key, sample] of samples) {
  const lowest = sample.reduce((best, item) => item.low < best.low ? item : best)
  const highest = sample.reduce((best, item) => item.high > best.high ? item : best)
  const examples = Array.from(new Set([lowest,highest]))
  // Include both outcomes when possible, then fill with the most recent distinct proposals.
  const otherOutcome = lowest.outcome === highest.outcome && sample.find(item => item.outcome !== lowest.outcome)
  if (otherOutcome) examples.push(otherOutcome)
  for (const item of sample) {
   if (examples.length === 3) break
   if (!examples.includes(item)) examples.push(item)
  }
  const {low} = lowest, {high} = highest
  byLine.set(key,{low,high,sampleSize:sample.length,suggestedCents:Math.round((low+high)/2),examples})
 }
 return {segment, byLine}
}
