import { commit, need, type Actor } from './model'
import { currencies, isCurrency, type Currency } from './currency'

// The installation's saved choice (p_installation_settings.currency); unset reads as USD.
export async function workspaceCurrency(db: D1Database): Promise<Currency> {
  const saved = (await db.prepare('SELECT currency FROM p_installation_settings WHERE singleton=1').first<{ currency: string | null }>())?.currency
  return isCurrency(saved) ? saved : 'USD'
}

export async function saveWorkspaceCurrency(db: D1Database, a: Actor, p: Record<string, unknown>) {
  need(a.role === 'owner', 'Only the owner chooses the workspace currency', 403)
  const currency = String(p.currency ?? '').trim().toUpperCase()
  need(isCurrency(currency), 'Choose one of ' + currencies.join(', '))
  const unused = 'NOT EXISTS(SELECT 1 FROM p_proposals) AND NOT EXISTS(SELECT 1 FROM p_priced_catalog) AND NOT EXISTS(SELECT 1 FROM p_personal_templates)'
  need((await db.prepare(`SELECT (${unused}) AS ok`).first<{ ok: number }>())?.ok, 'The workspace currency is fixed once the first proposal, priced catalog item or template exists', 409)
  const rules = `NOT EXISTS(SELECT 1 FROM p_approval_rules WHERE json_extract(condition,'$.kind')='totalOver' AND json_extract(condition,'$.currency')<>?)`
  need((await db.prepare(`SELECT (${rules}) AS ok`).bind(currency).first<{ ok: number }>())?.ok, 'Change or remove the approval rules with an amount in another currency first', 409)
  await commit(db, a, [db.prepare("INSERT INTO p_installation_settings(singleton,time_zone,currency) VALUES(1,'UTC',?) ON CONFLICT(singleton) DO UPDATE SET currency=excluded.currency").bind(currency)], true, { sql: unused + ' AND ' + rules, values: [currency] })
  return { currency }
}

// A write that creates a record in the workspace currency also proves the currency has not changed since it was
// read, so a proposal can never be created in one currency while the owner saves another.
export const currencyGuard = (currency: string) => ({ sql: "COALESCE((SELECT currency FROM p_installation_settings WHERE singleton=1),'USD')=?", values: [currency] as unknown[] })
export const withCurrency = (guard: { sql: string; values: unknown[] }, currency: string) => ({ sql: guard.sql + ' AND ' + currencyGuard(currency).sql, values: [...guard.values, currency] })
