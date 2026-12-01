import { documentOf } from '../documents/blocks'
import { currentTime } from '../expiry-time'
import { need, type Actor } from '../model'
import { reporters, scope } from '../permissions'
import { starterTemplates } from '../starter-templates'
import { rankedDecisions } from './decisions'

export const contentPerformancePath = '/app/reports/content-performance'
export const contentPerformanceReaders = [...reporters, 'content_editor']

interface Appearance {
 name: string
 won: number
 lost: number
}

interface TakeUp extends Appearance {
 offered: number
 chosen: number
}

interface LibraryUse {
 itemId: string
 blockId: string
 name: string
 milliseconds: number | null
}

interface DecisionRow {
 basis: 'signed' | 'recorded-won' | 'lost' | 'declined'
 snapshot: string
 template_id: string | null
 template_name: string | null
 option_id: string | null
 selected_items: string | null
 library_uses: string
}

interface OfferItem { id: string; label: string }
interface Package extends OfferItem { optionalItems?: OfferItem[] }

function countAppearance(row: Appearance, won: boolean) {
 if (won) row.won++
 else row.lost++
}

function countOffers(rows: Map<string, TakeUp>, offered: string[], chosen: Set<string>, won: boolean) {
 // Pricing IDs are local to an offer. Use them to resolve signed selections,
 // then group and deduplicate across proposals by the recorded names.
 for (const name of new Set(offered)) {
  const row = rows.get(name) ?? { name, won: 0, lost: 0, offered: 0, chosen: 0 }
  countAppearance(row, won)
  row.offered++
  if (chosen.has(name)) row.chosen++
  rows.set(name, row)
 }
}

function median(values: number[]) {
 if (!values.length) return null
 values.sort((a, b) => a - b)
 const middle = Math.floor(values.length / 2)
 return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
}

export async function contentPerformance(db: D1Database, actor: Actor) {
 need(contentPerformanceReaders.includes(actor.role), 'Your role cannot view content and pricing performance', 403)
 const access = scope(actor, actor.role === 'content_editor' ? 'view' : 'report')
 const { results } = await db.prepare(`${rankedDecisions}
 SELECT d.basis, r.snapshot, s.template_id, COALESCE(tv.name,t.name) AS template_name,
  a.option_id, json_extract(a.snapshot,'$.selection.items') AS selected_items,
  (SELECT json_group_array(json_object(
    'itemId',u.item_id,'blockId',u.block_id,'name',u.title,'milliseconds',
    (SELECT SUM(reading.milliseconds) FROM p_views v
     JOIN p_tracking_reading reading ON reading.view_id=v.id AND reading.section='block:'||u.block_id
     WHERE v.proposal_id=p.id AND v.revision=d.revision
       AND (v.viewed_at>=?-86400000*(SELECT retention_days FROM p_tracking_settings WHERE singleton=1)
         OR EXISTS(SELECT 1 FROM p_tracking_holds h WHERE h.proposal_id=p.id)))
   )) FROM p_library_uses u WHERE u.proposal_id=p.id) AS library_uses
 FROM ranked d
 JOIN p_proposals p ON p.id=d.proposal_id
 JOIN p_revisions r ON r.proposal_id=d.proposal_id AND r.revision=d.revision
 LEFT JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=d.revision AND d.basis='signed'
 LEFT JOIN p_template_sources s ON s.proposal_id=p.id
 LEFT JOIN p_template_learning_versions tv ON tv.template_id=s.template_id AND tv.version=s.template_version
 LEFT JOIN p_personal_templates t ON t.id=s.template_id
 WHERE d.n=1 AND (${access.sql})
 ORDER BY d.decided_at DESC,p.id`).bind(await currentTime(db), ...access.values).all<DecisionRow>()

 const templates = new Map<string, Appearance>()
 const packages = new Map<string, TakeUp>()
 const addOns = new Map<string, TakeUp>()
 const library = new Map<string, Appearance & { readingTimes: number[] }>()
 const starterNames = new Map(starterTemplates().map(t => [t.id, t.name]))

 for (const decision of results) {
  const won = decision.basis === 'signed' || decision.basis === 'recorded-won'
  if (decision.template_id) {
   const name = decision.template_name ?? starterNames.get(decision.template_id) ?? 'Unavailable template'
   const row = templates.get(decision.template_id) ?? { name, won: 0, lost: 0 }
   countAppearance(row, won)
   templates.set(decision.template_id, row)
  }

  const snapshot = JSON.parse(decision.snapshot)
  const options: Package[] = snapshot.options
  const selected = options.find(option => option.id === decision.option_id)
  const signedItems: { id: string; quantity: number }[] = JSON.parse(decision.selected_items ?? '[]')
  const selectedIds = new Set(signedItems.filter(item => item.quantity > 0).map(item => item.id))
  countOffers(packages, options.map(option => option.label), new Set(selected ? [selected.label] : []), won)
  countOffers(addOns, options.flatMap(option => (option.optionalItems ?? []).map(item => item.label)),
   new Set(selected?.optionalItems?.filter(item => selectedIds.has(item.id)).map(item => item.label)), won)

  const uses: LibraryUse[] = JSON.parse(decision.library_uses)
  if (!uses.length) continue
  const blockIds = new Set(documentOf(snapshot).blocks.map(block => block.id))
  const readings = new Map<string, number | null>()
  for (const use of uses) {
   if (!blockIds.has(use.blockId)) continue
   if (!library.has(use.itemId)) library.set(use.itemId, { name: use.name, won: 0, lost: 0, readingTimes: [] })
   if (!readings.has(use.itemId)) readings.set(use.itemId, null)
   if (use.milliseconds !== null) readings.set(use.itemId, (readings.get(use.itemId) ?? 0) + use.milliseconds)
  }
  // Each proposal contributes one reading sample per item, even if the client
  // revisited the decision revision or the item spans several document blocks.
  for (const [itemId, milliseconds] of readings) {
   const row = library.get(itemId)!
   countAppearance(row, won)
   if (milliseconds !== null) row.readingTimes.push(milliseconds)
  }
 }

 const byName = (a: Appearance, b: Appearance) => a.name.localeCompare(b.name)
 const takeUp = (rows: Map<string, TakeUp>) => [...rows.values()].sort(byName)
  .map(row => ({ ...row, takeUp: row.chosen / row.offered }))
 return {
  decided: results.length,
  templates: [...templates.values()].sort(byName).map(row => ({ ...row, winRate: row.won / (row.won + row.lost) })),
  packages: takeUp(packages),
  addOns: takeUp(addOns),
  libraryItems: [...library.values()].sort(byName).map(({ readingTimes, ...row }) => ({
   ...row, measured: readingTimes.length, medianMilliseconds: median(readingTimes)
  }))
 }
}
