import { isCompanyTax, type CompanyTaxEntry } from './company-tax'
import { workspaceCurrency } from './currency-setting'
import { currentTime } from './expiry-time'
import { isUnpriced, proposal, snapshot } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { offerSalesTax } from './sales-tax-summary'
import { offerSelection } from './selection'
import { companyTax, hasTaxable, optionTax, taxSettings } from './taxes'

/** What a line can be charged here, in the owner's own settings. */
export const taxChoices = (entry: CompanyTaxEntry) => ({
 name: entry.jurisdiction, registrationNumber: entry.registration, pricesIncludeTax: entry.pricesIncludeTax,
 percent: { standard: entry.bps / 100, ...(entry.reducedBps === null ? {} : { reduced: entry.reducedBps / 100 }), zero: 0, exempt: 0 }, noTaxReasons: entry.reasons,
})

/** The offer's tax in the same cents the client sees, so an agent can check it before anyone approves. US sales tax is said only where it is asked for. */
export async function offerTax(db: D1Database, id: string, usSales = false) {
 const offer = await proposal(db, id), row = negotiatedView(offer, await pendingNegotiation(db, offer.id))
 if (isUnpriced(row)) return undefined
 const { options } = snapshot(row), tax = optionTax(options), { current } = await companyTax(db, await currentTime(db))
 if (!isCompanyTax(tax)) {
  const frozen = !['draft', 'approved'].includes(row.status)
  if (tax || !current && (row.currency === 'USD' || await workspaceCurrency(db) === 'USD')) return usSales ? offerSalesTax(db, row, options, tax, frozen) : undefined
  const national = current ? [] : [...new Set((await taxSettings(db)).rates.filter(rate => rate.level === 'country').map(rate => rate.region))]
  return { charged: false, note: current ? `No ${current.jurisdiction} is on this offer: it was made before ${current.jurisdiction} was set up. ` + (frozen ? 'It stays as it was sent.' : 'To add it, revise the draft with tax { "charge": "lines" }.')
   : (national.length ? `No tax is on this offer. The owner saved a national rate for ${national.join(', ')}. ` + (frozen ? 'The offer stays as it was sent.' : 'If it should charge it, revise the draft with tax { "method": "owner", "country": "' + national[0] + '" }.')
    : 'No VAT or GST is on this offer, because the company has set none up. If it should charge any, the owner sets it under Settings, VAT or GST, before the offer goes out.') + (hasTaxable(options) ? ' Lines are marked taxable, so the offer cannot be sent as it is.' : ''),
   ...(current ? { choices: taxChoices(current) } : {}) }
 }
 return {
  charged: tax.charge === 'lines', name: tax.name, registrationNumber: tax.registration, pricesIncludeTax: tax.pricesIncludeTax, ...(tax.reason ? { reason: tax.reason } : {}),
  packages: options.map((option: any) => {
   const { tax: amounts, option: total, deposit } = offerSelection(options, row.deposit_bps, option.id, [], row)
   return { optionId: option.id, label: option.label, netCents: amounts.subtotalCents, taxCents: amounts.taxCents, totalCents: total.cents, depositCents: deposit, depositTaxCents: amounts.deposit.taxCents,
    lines: amounts.lines.map((line: any) => ({ label: line.label, treatment: line.treatment, percent: line.bps / 100, netCents: line.netCents, taxCents: line.taxCents })),
    ...(option.optionalItems ? { optionalItems: option.optionalItems.map((item: any) => ({ label: item.label, treatment: tax.charge === 'none' ? 'none' : item.taxCode })) } : {}) }
  }),
  ...(current ? { choices: taxChoices(current) } : {}),
  note: 'The client sees and pays totalCents. Check every treatment with the firm: a line that names none is standard.',
 }
}
