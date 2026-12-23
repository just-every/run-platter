import type { TaxRate } from './taxes'
import { taxSettings } from './taxes'
import { offerSelection } from './selection'

const cities = (rates: TaxRate[]) => [...new Set(rates.map(rate => rate.level === 'state' ? rate.region : `${rate.jurisdiction}, ${rate.region}`))]

/**
 * US sales tax on an offer, in the cents the client sees. Only the owner puts it on an offer, by address, so an offer
 * without it says so before it goes out instead of leaving it to be missed.
 */
export async function offerSalesTax(db: D1Database, row: any, options: any[], tax: any, frozen: boolean) {
 if (tax) {
  const address = tax.addressKind === 'service' ? tax.serviceAddress : tax.billingAddress
  return {
   charged: true, name: tax.country ? tax.components[0].jurisdiction : 'Sales tax', pricesIncludeTax: false, ...(address ? { address: { city: address.city, region: address.region, postalCode: address.postalCode } } : {}),
   rates: tax.components.map((rate: TaxRate) => ({ jurisdiction: rate.jurisdiction, percent: rate.bps / 100 })),
   packages: options.map(option => {
    const { tax: amounts, option: total, deposit } = offerSelection(options, row.deposit_bps, option.id, [], row)
    return { optionId: option.id, label: option.label, netCents: amounts.subtotalCents, taxCents: amounts.taxCents, totalCents: total.cents, depositCents: deposit }
   }),
   note: 'The client sees and pays totalCents. A package with taxCents 0 is not marked taxable: check that with the firm.',
  }
 }
 const saved = (await taxSettings(db)).rates.filter(rate => ['state', 'county', 'city', 'district'].includes(rate.level))
 return { charged: false as const, ratesSavedFor: cities(saved), note: 'No sales tax is on this offer. ' + (frozen ? 'It stays as it was sent.'
  : (saved.length ? `The owner saved rates for ${cities(saved).join('; ')}. ` : 'The owner has saved no sales tax rate. ')
   + 'Nobody has said here whether this client is charged any. If they are, only the owner adds it, on the proposal under Sales tax and addresses, before the offer is approved and sent. Ask for that now and do not add tax to the price.') }
}
