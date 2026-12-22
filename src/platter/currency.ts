// The workspace currency. The owner chooses it in Settings before the first proposal exists; every new
// proposal, template, catalog and library price is in it, and each record keeps the currency it was made in.
// An installation that never chose one is USD. Card collection, Xero and US sales-tax rates stay USD-only; a national rate such as VAT or GST works in every currency.
export const currencies = ['USD', 'EUR', 'GBP', 'AUD', 'NZD', 'CAD'] as const
export type Currency = typeof currencies[number]
export const currencyNames: Record<Currency, string> = { USD: 'US dollar', EUR: 'Euro', GBP: 'Pound sterling', AUD: 'Australian dollar', NZD: 'New Zealand dollar', CAD: 'Canadian dollar' }
export const isCurrency = (value: unknown): value is Currency => currencies.includes(value as Currency)

// First-release proposals were AUD and GST-free (PRICE-008); they keep that form in any workspace that does
// not itself price in AUD. Every other record is in the workspace's current form.
export function firstRelease(currency: unknown, workspace: unknown): boolean {
  if (!isCurrency(workspace)) throw new Error('The workspace currency is required to tell a first-release record')
  return (currency ?? 'AUD') === 'AUD' && workspace !== 'AUD'
}

// Amount text: $ for USD alone; the code after a dollar amount in AUD, NZD and CAD; € and £ in EUR and GBP.
const symbols: Record<string, string> = { EUR: '€', GBP: '£' }
export function moneyText(cents: number, currency: string, labelUsd = false): string {
  const amount = (Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const symbol = symbols[currency]
  return symbol ? symbol + amount : `$${amount}${currency !== 'USD' || labelUsd ? ' ' + currency : ''}`
}

// The client page's currency sentence. US sales tax applies to USD offers only. In another currency a
// national rate such as VAT or GST is named beside its amount; without one the page says nothing about tax.
export function pricesSentence(currency: string, taxed: boolean, selection = false): string {
  if (currency !== 'USD') return taxed ? `All prices are in ${currency}. Package prices exclude tax; the selected total includes the tax shown.` : `All prices are in ${currency}.`
  return taxed ? (selection ? 'All prices are in USD. Package prices exclude tax; your selection includes sales tax.' : 'All prices are in USD. Package prices exclude tax; the selected total includes sales tax.') : 'All prices are in USD. Sales tax is not calculated.'
}
const inCurrency = (c: string) => [`Todos los precios están en ${c}.`, `Tous les prix sont en ${c}.`, `Alle Preise sind in ${c} angegeben.`, `Todos os preços estão em ${c}.`]
const taxShown = ['Los precios de los paquetes no incluyen impuestos; el total seleccionado incluye el impuesto indicado.', 'Les prix des forfaits sont hors taxes ; le total sélectionné comprend la taxe indiquée.',
  'Paketpreise verstehen sich ohne Steuern; die gewählte Gesamtsumme enthält die ausgewiesene Steuer.', 'Os preços dos pacotes não incluem impostos; o total selecionado inclui o imposto indicado.']
export const currencyTranslations: Record<string, string[]> = Object.fromEntries(currencies.filter(c => c !== 'USD').flatMap(c => [
  [pricesSentence(c, false), inCurrency(c)],
  [pricesSentence(c, true), inCurrency(c).map((sentence, i) => `${sentence} ${taxShown[i]}`)],
]))
export const currencySign = (currency: string): string => symbols[currency] ?? '$'
