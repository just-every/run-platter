import { readCents } from './amounts'
import type { OfferState, RetainedOffer } from './pandadoc-report'

// What one row of Qwilr's Pages CSV says about an offer. Views and other reading counts change with every export and are no reason for a new record.
const said = ['title', 'status', 'currency', 'pageValue', 'manualPageValue', 'acceptanceStatus', 'acceptedTotal'] as const
type Page = Record<typeof said[number], string> & { pageId: string; date: string; sourceFields: Record<string, string> }
export type EarlierPage = Record<typeof said[number], string> & { later: number }

const states: Record<string, OfferState> = { Live: 'open', Accepted: 'signed', Draft: 'draft', Configure: 'draft', Declined: 'closed', Disabled: 'closed' }
const field = (page: Page, name: string) => Object.entries(page.sourceFields).find(([header]) => header.trim().toLowerCase() === name)?.[1].trim() ?? ''

export const qwilrChanged = (before: EarlierPage, page: Page) => said.some(name => before[name] !== page[name])

/** The offer on a page, so that whoever sends from here is told what is still with a buyer there. A Qwilr template is not an offer. */
export function qwilrOffer(page: Page, rowId: string, later: number): { offer?: RetainedOffer } {
 if (/^(true|yes)$/i.test(field(page, 'is template'))) return {}
 const state = states[page.status], manual = /^manually/i.test(page.acceptanceStatus)
 // A page accepted by hand records an accepted total of 0. Its page value is what was offered.
 const accepted = state === 'signed' ? readCents(page.acceptedTotal) : null, sent = field(page, 'published date')
 const recipients = [...field(page, 'accepter name/email').matchAll(/([^(),]*)\(([^()\s]+@[^()\s]+)\)/g)].map(([, name, email]) => ({ name: name.trim(), email: email.toLowerCase() }))
 return { offer: { documentId: page.pageId, rowId, state, status: manual ? page.acceptanceStatus : page.status, title: page.title, cents: accepted || readCents(page.pageValue), currency: page.currency.toUpperCase(),
  recipients, manual, certificate: false, created: page.date, ...(sent ? { sent } : {}), ...(later ? { later } : {}) } }
}

/** The newest row this owner already holds for each page, outside the move-in being read. */
export async function earlierPages(db: D1Database, ownerId: string, moveinId: string, pageIds: string[]): Promise<Map<string, EarlierPage>> {
 const { results } = await db.prepare(`SELECT json_extract(d.data_json,'$.pageId') AS pageId,COALESCE(json_extract(d.data_json,'$.offer.later'),json_extract(d.data_json,'$.later'),0) AS later,${said.map(name => `json_extract(d.data_json,'$.${name}') AS ${name}`).join(',')}
  FROM p_imported_documents d JOIN p_document_moveins m ON m.id=json_extract(d.data_json,'$.moveinId')
  WHERE m.owner_id=? AND m.id<>? AND json_extract(d.data_json,'$.provider')='qwilr' AND json_extract(d.data_json,'$.pageId') IN (SELECT value FROM json_each(?)) ORDER BY later`)
  .bind(ownerId, moveinId, JSON.stringify(pageIds)).all<EarlierPage & { pageId: string }>()
 return new Map(results.map(({ pageId, ...page }) => [pageId, page]))
}

/** One record for each page: its last reported state. */
export function newestPages<T extends { pageId: string; offer?: { later?: number }; later?: number }>(pages: T[]): T[] {
 const newest = new Map<string, T>(), order = (page: T) => page.offer?.later ?? page.later ?? 0
 for (const page of pages) if (!newest.has(page.pageId) || order(page) > order(newest.get(page.pageId)!)) newest.set(page.pageId, page)
 return [...newest.values()]
}
