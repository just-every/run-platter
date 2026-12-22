import { currencies, currencyNames, type Currency } from '../currency'
import { escape, form, panel } from './shared'

// Settings › Workspace currency: the owner's choice, open until the first proposal exists.
export function currencyPanel(state: any): string {
  if (state.actor?.role !== 'owner') return ''
  const current: Currency = state.workspaceCurrency ?? 'USD', named = (c: Currency) => `${c} · ${currencyNames[c]}`
  if ((state.proposals ?? []).length) return panel('Workspace currency', `<p>Proposals, templates and catalog prices are in ${escape(named(current))}. The currency is fixed once the first proposal exists, and each proposal keeps the currency it was made in.</p>`)
  return panel('Workspace currency', '<p>Choose the currency your proposals, templates and catalog prices are in. It is fixed once the first proposal exists. Card deposits, Xero invoices and US sales-tax rates work in USD only. A country rate such as VAT or GST works in every currency.</p>'
    + form('workspace.currency', '/app/settings', `<label>Currency<select name="currency">${currencies.map(c => `<option value="${c}"${c === current ? ' selected' : ''}>${escape(named(c))}</option>`).join('')}</select></label><button>Save workspace currency</button>`))
}
