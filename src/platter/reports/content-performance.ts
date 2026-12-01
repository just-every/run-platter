import { documentOf } from '../documents/blocks'
import { currentTime } from '../expiry-time'
import { cell } from '../invoices'
import { need, type Actor } from '../model'
import { reporters, scope } from '../permissions'
import { starterTemplates } from '../starter-templates'
import { addOnReading, packageReading, proposalReading } from '../tracking/sections'
import { rankedDecisions } from './decisions'

export const contentPerformancePath = '/app/reports/content-performance'
export const contentPerformanceApi = '/api/platter/reports/content-performance'
export const contentPerformanceReaders = [...reporters, 'content_editor']

interface Appearance {
 name: string
 won: number
 lost: number
 readingTimes: number[]
}

interface TakeUp extends Appearance {
 offered: number
 chosen: number
}

interface LibraryUse {
 itemId: string
 blockId: string
 name: string
}

interface DecisionRow {
 basis: 'signed' | 'recorded-won' | 'lost' | 'declined'
 snapshot: string
 template_id: string | null
 template_name: string | null
 option_id: string | null
 selected_items: string | null
 library_uses: string
 reading_totals: string
}

interface OfferItem { id: string; label: string }
interface Package extends OfferItem { optionalItems?: OfferItem[] }

function countAppearance(row: Appearance, won: boolean, milliseconds?: number) {
 if (won) row.won++
 else row.lost++
 if (milliseconds !== undefined) row.readingTimes.push(milliseconds)
}

function recordReading(readings: Map<string, number | undefined>, key: string, milliseconds?: number) {
 if (milliseconds !== undefined) readings.set(key, (readings.get(key) ?? 0) + milliseconds)
 else if (!readings.has(key)) readings.set(key, undefined)
}

function countOffers(rows: Map<string, TakeUp>, offered: Map<string, number | undefined>, chosen: Set<string>, won: boolean) {
 // Pricing IDs are local to an offer. Use them to resolve signed selections,
 // then group and deduplicate across proposals by the recorded names.
 for (const [name, milliseconds] of offered) {
  const row = rows.get(name) ?? { name, won: 0, lost: 0, offered: 0, chosen: 0, readingTimes: [] }
  countAppearance(row, won, milliseconds)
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

function measuredRow<T extends Appearance>({ readingTimes, ...row }: T) {
 return { ...row, measured: readingTimes.length, medianMilliseconds: median(readingTimes) }
}

export async function contentPerformance(db: D1Database, actor: Actor) {
 need(contentPerformanceReaders.includes(actor.role), 'Your role cannot view content and pricing performance', 403)
 const access = scope(actor, actor.role === 'content_editor' ? 'view' : 'report')
 const { results } = await db.prepare(`${rankedDecisions}
 SELECT d.basis, r.snapshot, s.template_id, COALESCE(tv.name,t.name) AS template_name,
  a.option_id, json_extract(a.snapshot,'$.selection.items') AS selected_items,
  (SELECT json_group_array(json_object('itemId',u.item_id,'blockId',u.block_id,'name',u.title))
   FROM p_library_uses u WHERE u.proposal_id=p.id) AS library_uses,
  (WITH measurements AS (
    SELECT v.id, reading.section, reading.milliseconds FROM p_views v
    JOIN p_tracking_reading reading ON reading.view_id=v.id
    WHERE v.proposal_id=p.id AND v.revision=d.revision
     AND (v.viewed_at>=?-86400000*(SELECT retention_days FROM p_tracking_settings WHERE singleton=1)
      OR EXISTS(SELECT 1 FROM p_tracking_holds h WHERE h.proposal_id=p.id))
     AND (reading.section NOT LIKE 'block:%' OR EXISTS(
      SELECT 1 FROM json_each(r.snapshot,'$.document.blocks') block
      WHERE reading.section='block:'||json_extract(block.value,'$.id')))
   ), proposal_times AS (
    SELECT COALESCE(MAX(CASE WHEN section='${proposalReading}' THEN milliseconds END),
      SUM(CASE WHEN section IN ('scope','pricing','terms','attachments') OR section LIKE 'block:%' THEN milliseconds END)) AS milliseconds
    FROM measurements GROUP BY id
   )
   SELECT json_group_object(section,milliseconds) FROM (
    SELECT section,SUM(milliseconds) AS milliseconds FROM measurements
    WHERE section LIKE 'block:%' OR section LIKE 'package:%' OR section LIKE 'add-on:%' GROUP BY section
    UNION ALL SELECT '${proposalReading}',SUM(milliseconds) FROM proposal_times HAVING SUM(milliseconds) IS NOT NULL
   )) AS reading_totals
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
 const library = new Map<string, Appearance>()
 const starterNames = new Map(starterTemplates().map(t => [t.id, t.name]))

 for (const decision of results) {
  const won = decision.basis === 'signed' || decision.basis === 'recorded-won'
  const totals: Record<string, number | undefined> = JSON.parse(decision.reading_totals)
  if (decision.template_id) {
   const name = decision.template_name ?? starterNames.get(decision.template_id) ?? 'Unavailable template'
   const row = templates.get(decision.template_id) ?? { name, won: 0, lost: 0, readingTimes: [] }
   countAppearance(row, won, totals[proposalReading])
   templates.set(decision.template_id, row)
  }

  const snapshot = JSON.parse(decision.snapshot)
  const options: Package[] = snapshot.options
  const selected = options.find(option => option.id === decision.option_id)
  const signedItems: { id: string; quantity: number }[] = JSON.parse(decision.selected_items ?? '[]')
  const selectedIds = new Set(signedItems.filter(item => item.quantity > 0).map(item => item.id))
  const offeredPackages = new Map<string, number | undefined>()
  const offeredAddOns = new Map<string, number | undefined>()
  for (const option of options) {
   recordReading(offeredPackages, option.label, totals[packageReading(option.id)])
   for (const item of option.optionalItems ?? []) {
    recordReading(offeredAddOns, item.label, totals[addOnReading(option.id, item.id)])
   }
  }
  countOffers(packages, offeredPackages, new Set(selected ? [selected.label] : []), won)
  countOffers(addOns, offeredAddOns,
   new Set(selected?.optionalItems?.filter(item => selectedIds.has(item.id)).map(item => item.label)), won)

  const uses: LibraryUse[] = JSON.parse(decision.library_uses)
  if (!uses.length) continue
  const blockIds = new Set(documentOf(snapshot).blocks.map(block => block.id))
  const readings = new Map<string, number | undefined>()
  for (const use of uses) {
   if (!blockIds.has(use.blockId)) continue
   if (!library.has(use.itemId)) library.set(use.itemId, { name: use.name, won: 0, lost: 0, readingTimes: [] })
   recordReading(readings, use.itemId, totals['block:' + use.blockId])
  }
  // Each proposal contributes one reading sample per item, even if the client
  // revisited the decision revision or the item spans several document blocks.
  for (const [itemId, milliseconds] of readings) {
   countAppearance(library.get(itemId)!, won, milliseconds)
  }
 }

 const byName = (a: Appearance, b: Appearance) => a.name.localeCompare(b.name)
 const takeUp = (rows: Map<string, TakeUp>) => [...rows.values()].sort(byName)
  .map(row => ({ ...measuredRow(row), takeUp: row.chosen / row.offered }))
 return {
  decided: results.length,
  templates: [...templates.values()].sort(byName).map(row => ({ ...measuredRow(row), winRate: row.won / (row.won + row.lost) })),
  packages: takeUp(packages),
  addOns: takeUp(addOns),
  libraryItems: [...library.values()].sort(byName).map(measuredRow)
 }
}

type Report = Awaited<ReturnType<typeof contentPerformance>>

export const performancePercent = (rate: number) => (100 * rate).toFixed(1) + '%'
export function readingDuration(milliseconds: number | null) {
 if (milliseconds === null) return 'No recorded reading time'
 const seconds = Math.round(milliseconds / 1000)
 const minutes = Math.floor(seconds / 60)
 return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`
}

export function contentPerformanceCsv(report: Report) {
 const lines = [['Category', 'Name', 'Won', 'Lost', 'Win rate', 'Offered', 'Chosen', 'Take-up', 'Measured proposals', 'Median reading time', 'Decided proposals']]
 const reading = (row: Report['libraryItems'][number]) => [String(row.measured), readingDuration(row.medianMilliseconds)]
 for (const row of report.templates) lines.push(['Template', row.name, String(row.won), String(row.lost), performancePercent(row.winRate), '', '', '', ...reading(row), ''])
 for (const [category, rows] of [['Package', report.packages], ['Add-on', report.addOns]] as const) {
  for (const row of rows) lines.push([category, row.name, String(row.won), String(row.lost), '', String(row.offered), String(row.chosen), performancePercent(row.takeUp), ...reading(row), ''])
 }
 for (const row of report.libraryItems) lines.push(['Library item', row.name, String(row.won), String(row.lost), '', '', '', '', ...reading(row), ''])
 lines.push(['Total', '', '', '', '', '', '', '', '', '', String(report.decided)])
 return lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n'
}
