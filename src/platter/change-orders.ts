import { catalogLine } from './catalog'
import { workspaceCurrency } from './currency-setting'
import { exact, hash, isUnpriced, need, text, type Actor } from './model'
import { editors, permitted } from './permissions'
import type { CostPatch } from './internal-pricing'

export const changeOrderEditors: readonly string[] = editors.filter(role => role !== 'agent')
export const changeRequestLimit = 4000
export const scopeExcerptLimit = 5000

export function signedScope(acceptance: { snapshot: string }): string {
 const { scope } = JSON.parse(acceptance.snapshot)
 return typeof scope === 'string' ? scope.replace(/\r\n/g, '\n') : ''
}

export async function isChangeOrder(db: D1Database, id: string) {
 return Boolean(await db.prepare('SELECT 1 FROM p_change_orders WHERE proposal_id=?').bind(id).first())
}

export async function changeOrderRecipient(db: D1Database, id: string) {
 return (await db.prepare(`SELECT COALESCE(s.recipient,a.email) AS email
 FROM p_change_orders o JOIN p_acceptances a ON a.proposal_id=o.agreement_id
 LEFT JOIN p_shares s ON s.proposal_id=o.proposal_id AND s.slot_id='client'
 WHERE o.proposal_id=?`).bind(id).first<{email:string}>())?.email ?? null
}

export async function changeOrderDraft(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 need(changeOrderEditors.includes(actor.role), 'A proposal editor drafts change orders', 403)
 const source = await permitted(db, actor, input.id, 'edit')
 exact(source, input)
 need(!isUnpriced(source), 'Choose a signed agreement with pricing', 409)
 const accepted = await db.prepare('SELECT revision,snapshot FROM p_acceptances WHERE proposal_id=?')
  .bind(source.id).first<{ revision: number, snapshot: string }>()
 need(accepted && source.status === 'accepted' && accepted.revision === source.revision, 'Choose a signed agreement', 409)
 const currency = await workspaceCurrency(db)
 need(source.currency === currency, `This agreement is in ${source.currency} and the price list is in ${currency}, so its prices cannot be used here`, 409)

 const request = text(input.request, 'the change request', changeRequestLimit)
 const scope = signedScope(accepted)
 const excerpt = text(
  typeof input.scopeExcerpt === 'string' && input.scopeExcerpt.trim() ? input.scopeExcerpt.replace(/\r\n/g, '\n') : scope,
  'a signed scope excerpt',
  scopeExcerptLimit,
 )
 need(scope.includes(excerpt), 'Quote the relevant text exactly as it appears in the signed scope')

 const [catalogId, catalogVersion] = text(input.catalogItem, 'a catalog item').split(':')
 const item = await db.prepare('SELECT * FROM p_priced_catalog WHERE id=?').bind(catalogId).first<any>()
 need(item, 'Catalog item not found', 404)
 need(item.version === Number(catalogVersion), 'Catalog item changed. Reload before choosing its price.', 409)
 need(item.default_recurrence === 'one-off', 'Choose a one-off catalog item')

 const optionId = 'one', tableName = 'Change order'
 const line = catalogLine(item, input.quantity)
 const costs: CostPatch[] = item.unit_cost_cents === null ? [] : [{
  key: await hash(JSON.stringify([optionId, 0, 0, tableName, line.name, line.description, line.unit])),
  cents: item.unit_cost_cents,
 }]
 return {
  agreementId: source.id,
  costs,
  fields: {
   clientId: source.client_id,
   title: ('Change order · ' + source.title).slice(0, 200),
   scope: `Requested change\n${request}\n\nSigned scope from ${source.title} (revision ${accepted.revision})\n“${excerpt}”`,
   depositPercent: '100',
   packages: [{ id: optionId, label: item.name }],
   pricingTables: [{ optionId, name: tableName, lines: [line] }],
  },
  guard: {
   sql: "EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND status='accepted') AND EXISTS(SELECT 1 FROM p_priced_catalog WHERE id=? AND version=?)",
   values: [source.id, source.version, item.id, item.version],
  },
 }
}
