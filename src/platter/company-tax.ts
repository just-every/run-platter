import { allocateNet, percentBps } from './discounts'
import { calendarDate } from './expiry-time'
import { need, text } from './model'

// A company's own VAT or GST. The owner states the rates and who is charged; nothing here reads an address.
export const taxCountries = {
 GB: { name: 'United Kingdom', tax: 'VAT', registration: 'VAT registration number' },
 IE: { name: 'Ireland', tax: 'VAT', registration: 'VAT number' },
 AU: { name: 'Australia', tax: 'GST', registration: 'ABN' },
 NZ: { name: 'New Zealand', tax: 'GST', registration: 'GST number' },
} as const
export type TaxCountry = keyof typeof taxCountries
export const treatments = ['standard', 'reduced', 'zero', 'exempt'] as const
export type Treatment = typeof treatments[number]
/** One dated entry beside the US rates in the same settings record. The newest that has started applies. */
export type CompanyTaxEntry = { level: 'company'; region: TaxCountry; jurisdiction: string; startsOn: string; bps: number; reducedBps: number | null; registration: string; pricesIncludeTax: boolean; reasons: string[]; ended?: boolean }
export type CompanyTax = {
 method: 'company'; country: TaxCountry; name: string; registration: string; pricesIncludeTax: boolean; calculatedOn: string; settingsVersion: number
 rates: { standard: number; reduced?: number }; charge: 'lines' | 'none'; reason?: string
}
export type TaxPart = { treatment: Treatment | 'none'; bps: number; netCents: number; taxCents: number }
export type TaxSplit = { name: string; netCents: number; taxCents: number; rates: TaxPart[] }

/** Templates keep only how their prices were entered, so a full snapshot is told by its rates. */
export const isCompanyTax = (tax: any): tax is CompanyTax => tax?.method === 'company' && Boolean(tax.rates)
const isTreatment = (value: unknown): value is Treatment => treatments.includes(value as Treatment)
const yes = (value: unknown) => value === true || value === 'yes'
const listed = (values: readonly string[]) => values.map(value => `"${value}"`).join(', ')

export function companyTaxEntry(p: Record<string, any>): CompanyTaxEntry {
 need(Object.hasOwn(taxCountries, String(p.country)), 'Choose the United Kingdom, Ireland, Australia or New Zealand')
 const country = p.country as TaxCountry, words = taxCountries[country], ended = yes(p.ended)
 const written = Array.isArray(p.reasons) ? p.reasons : String(p.reasons ?? '').split(/\r?\n/)
 const reasons: string[] = written.map((reason: unknown) => String(reason).trim()).filter(Boolean).map((reason: string) => text(reason, 'a reason for charging no tax', 300))
 need(reasons.length <= 20 && new Set(reasons).size === reasons.length, 'Enter up to 20 different reasons for charging no tax')
 return {
  level: 'company', region: country, jurisdiction: p.name ? text(p.name, 'the name of the tax', 20) : words.tax, startsOn: calendarDate(p.startsOn),
  bps: ended ? 0 : percentBps(text(String(p.standardRate ?? ''), 'the standard rate', 10), 'the standard rate'),
  reducedBps: ended || p.reducedRate === undefined || p.reducedRate === null || p.reducedRate === '' ? null : percentBps(p.reducedRate, 'the reduced rate'),
  registration: ended && !p.registration ? '' : text(p.registration, 'the ' + words.registration, 60),
  pricesIncludeTax: yes(p.pricesIncludeTax), reasons, ...(ended ? { ended: true } : {}),
 }
}
export const companyEntries = (rates: any[]): CompanyTaxEntry[] => rates.filter(rate => rate.level === 'company').sort((a, b) => a.startsOn.localeCompare(b.startsOn))
export function companyEntryOn(rates: any[], date: string): CompanyTaxEntry | undefined {
 const entry = companyEntries(rates).filter(rate => rate.startsOn <= date).at(-1)
 return entry?.ended ? undefined : entry
}

/** What one offer asks for, on top of the company's setting. Only the owner writes a new reason. */
export function companyTaxFor(entry: CompanyTaxEntry, version: number, date: string, request: any, prior: Partial<CompanyTax> | undefined, owner: boolean): CompanyTax {
 const name = entry.jurisdiction, asked = request ?? {}
 const charge = asked.charge ?? prior?.charge ?? 'lines'
 need(charge === 'lines' || charge === 'none', `Choose tax charge "lines" (each line's ${name} treatment) or "none" with a reason`)
 const includes = asked.pricesIncludeTax ?? prior?.pricesIncludeTax ?? entry.pricesIncludeTax
 need([true, false, 'yes', 'no'].includes(includes), `Say whether the prices already include ${name}: true or false`)
 let reason: string | undefined
 if (charge === 'none') {
  reason = String(asked.reason ?? prior?.reason ?? '').trim()
  const saved = entry.reasons.length ? 'The saved reasons are ' + listed(entry.reasons) + '.' : 'None is saved yet: the owner adds them in Settings.'
  need(reason, `Give the reason no ${name} is charged. It is printed on the offer. ` + saved)
  need(owner || entry.reasons.includes(reason) || reason === prior?.reason, `Only the owner writes a new reason for charging no ${name}. ` + saved, 403)
  reason = text(reason, 'a reason for charging no tax', 300)
 }
 return {
  method: 'company', country: entry.region, name, registration: entry.registration, pricesIncludeTax: yes(includes), calculatedOn: date, settingsVersion: version,
  rates: { standard: entry.bps, ...(entry.reducedBps === null ? {} : { reduced: entry.reducedBps }) }, charge, ...(reason ? { reason } : {}),
 }
}

/** Every priced line carries its treatment in the offer itself. A line that names none is standard-rated. */
export function treatedOptions(options: any[], tax: CompanyTax): any[] {
 const flags = (line: any, label: string) => {
  const treatment = line.taxCode || 'standard'
  need(isTreatment(treatment), `${label} has the tax code "${treatment}". Choose standard, reduced, zero or exempt for it.`)
  need(treatment !== 'reduced' || tax.rates.reduced !== undefined, `${label} asks for a reduced rate, but the company has set none. Choose standard, zero or exempt, or ask the owner to add it in Settings.`)
  return { taxable: treatment !== 'exempt', taxCode: treatment }
 }
 return options.map(({ taxable, taxCode, ...option }) => ({
  ...option, ...(option.tables?.length ? {} : flags({ taxCode }, option.label)),
  ...(option.tables ? { tables: option.tables.map((table: any) => ({ ...table, lines: table.lines.map((line: any) => ({ ...line, ...flags(line, line.name) })) })) } : {}),
  ...(option.optionalItems ? { optionalItems: option.optionalItems.map((item: any) => ({ ...item, ...flags(item, item.label) })) } : {}),
  tax,
 }))
}
/** Company tax ended: its treatments go with it, so the prices stand alone. */
export function untreatedOptions(options: any[]): any[] {
 const bare = ({ tax, taxable, taxCode, ...line }: any) => isTreatment(taxCode) ? line : { ...line, ...(taxable === undefined ? {} : { taxable, taxCode }) }
 return options.map(option => ({ ...bare(option),
  ...(option.tables ? { tables: option.tables.map((table: any) => ({ ...table, lines: table.lines.map(bare) })) } : {}),
  ...(option.optionalItems ? { optionalItems: option.optionalItems.map(bare) } : {}) }))
}

const shareOf = (amount: bigint, bps: number, base: bigint) => (2n * amount * BigInt(bps) + base) / (2n * base)
const roundedTax = (amount: number, bps: number, included: boolean) => Number(shareOf(BigInt(amount), bps, BigInt(included ? 10000 + bps : 10000)))
/** The tax on top of everything at one rate, as an offer rounds it. */
export const addedTax = (amount: bigint, bps: number) => shareOf(amount, bps, 10000n)
export const revenueBeforeTax = (tax: CompanyTax, line: any, cents: number) => cents - roundedTax(cents, line?.taxCode === 'reduced' ? tax.rates.reduced ?? 0 : line?.taxCode === 'zero' || line?.taxCode === 'exempt' ? 0 : tax.rates.standard, true)
/** One rounding per rate across the offer;each line then shows its exact share of that tax. */
export function companySelectionTax(tax: CompanyTax, parts: { label: string; taxCode: string }[], entered: number[]) {
 const treated = parts.map(part => tax.charge === 'none' ? 'none' as const : isTreatment(part.taxCode) ? part.taxCode : 'standard' as const)
 const lines = parts.map((part, i) => ({ label: part.label, treatment: treated[i], bps: 0, netCents: entered[i], taxCents: 0 })), components: TaxPart[] = []
 for (const treatment of [...treatments, 'none' as const]) {
  const members = lines.filter(line => line.treatment === treatment)
  if (!members.length) continue
  const bps = treatment === 'standard' ? tax.rates.standard : treatment === 'reduced' ? tax.rates.reduced! : 0
  const amounts = members.map(line => line.netCents), amount = amounts.reduce((sum, cents) => sum + cents, 0)
  const taxCents = roundedTax(amount, bps, tax.pricesIncludeTax), shares = allocateNet(amounts, taxCents)
  members.forEach((line, i) => { line.bps = bps; line.taxCents = shares[i]; if (tax.pricesIncludeTax) line.netCents -= shares[i] })
  components.push({ treatment, bps, netCents: tax.pricesIncludeTax ? amount - taxCents : amount, taxCents })
 }
 const subtotalCents = components.reduce((sum, part) => sum + part.netCents, 0), taxCents = components.reduce((sum, part) => sum + part.taxCents, 0)
 return { ...tax, subtotalCents, taxCents, totalCents: subtotalCents + taxCents, components, lines }
}

/** Take a payment out of what is still owed. The last payment takes what is left, so nothing is lost to rounding. */
export function drawTax(pool: TaxPart[], amount: number): TaxPart[] {
 const shares = allocateNet(pool.flatMap(part => [part.netCents, part.taxCents]), amount)
 return pool.map((part, i) => {
  const [netCents, taxCents] = shares.slice(i * 2, i * 2 + 2)
  part.netCents -= netCents; part.taxCents -= taxCents
  return { ...part, netCents, taxCents }
 }).filter(part => part.netCents || part.taxCents)
}
export function taxSplit(name: string, drawn: TaxPart[]): TaxSplit {
 const rates: TaxPart[] = []
 for (const part of drawn) {
  const same = rates.find(rate => rate.treatment === part.treatment)
  if (same) { same.netCents += part.netCents; same.taxCents += part.taxCents } else rates.push({ treatment: part.treatment, bps: part.bps, netCents: part.netCents, taxCents: part.taxCents })
 }
 return { name, netCents: rates.reduce((sum, rate) => sum + rate.netCents, 0), taxCents: rates.reduce((sum, rate) => sum + rate.taxCents, 0), rates }
}

/** The split of one amount after its price changed. One rate still says exactly how much of the new amount is tax. With two, nobody agreed which of them the change came off. */
export function changedSplit(split: TaxSplit, signed: number, now: number): TaxSplit | undefined {
 if (signed === now) return split
 if (!now) return { ...split, netCents: 0, taxCents: 0, rates: [] }
 if (split.rates.length !== 1) return undefined
 const taxCents = roundedTax(now, split.rates[0].bps, true), netCents = now - taxCents
 return { ...split, netCents, taxCents, rates: [{ ...split.rates[0], netCents, taxCents }] }
}

export type Words = (value: string) => string
const plain: Words = value => value
/** A whole sentence is translated before its amounts go in. */
export const say =(tr: Words, sentence: string, values: Record<string, string>) => tr(sentence).replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '')
const amountText = (currency: string) => (cents: number) => currency + ' ' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function companyTaxLines(tax: any, currency: string, tr: Words = plain): string[] {
 const money = amountText(currency), name = tax.name, australian = tax.country === 'AU'
 const registration = say(tr, taxCountries[tax.country as TaxCountry].registration, {}) + ': ' + tax.registration
 if (tax.charge === 'none') return [say(tr, 'No {name} charged: {reason}', { name, reason: tax.reason }), registration]
 return [
  say(tr, 'Total before {name}: {amount}', { name, amount: money(tax.subtotalCents) }),
  ...tax.components.map((part: TaxPart) => part.treatment === 'zero' || part.treatment === 'exempt'
   ? say(tr, part.treatment === 'zero' ? australian ? '{name}-free: {net}' : 'Zero-rated, {name} 0%: {net}' : australian ? 'Input-taxed, no {name}: {net}' : 'Exempt from {name}: {net}', { name, net: money(part.netCents) })
   : say(tr, '{name} {rate}% on {net}: {amount}', { name, rate: String(part.bps / 100), net: money(part.netCents), amount: money(part.taxCents) })),
  say(tr, 'Total {name}: {amount}', { name, amount: money(tax.taxCents) }),
  say(tr, 'Total including {name}: {amount}', { name, amount: money(tax.totalCents) }),
  ...(tax.deposit && (tax.deposit.netCents || tax.deposit.taxCents) && tax.deposit.netCents + tax.deposit.taxCents !== tax.totalCents ? [say(tr, 'The deposit includes {name}: {amount}', { name, amount: money(tax.deposit.taxCents) })] : []),
  registration,
 ]
}
/** The treatment printed beside one priced line. */
export function lineTaxNote(tax: any, line: any, tr: Words = plain): string {
 if (!isCompanyTax(tax) || tax.charge === 'none') return ''
 const treatment = isTreatment(line.taxCode) ? line.taxCode : 'standard', name = tax.name, australian = tax.country === 'AU'
 if (treatment === 'zero') return say(tr, australian ? '{name}-free' : 'zero-rated', { name })
 if (treatment === 'exempt') return say(tr, australian ? 'input-taxed, no {name}' : 'exempt from {name}', { name })
 return `${name} ${(treatment === 'reduced' ? tax.rates.reduced! : tax.rates.standard) / 100}%`
}
/** Follows an amount that already contains its tax, such as one payment. */
export const includedTaxNote = (split: any, amount: (cents: number) => string, tr: Words = plain) => split?.taxCents ? say(tr, 'includes {name} {amount}', { name: split.name, amount: amount(split.taxCents) }) : ''
export function companyPricesSentence(tax: CompanyTax, currency: string, tr: Words = plain): string {
 return tr(`All prices are in ${currency}.`) + ' ' + say(tr, tax.charge === 'none' ? 'No {name} is charged: {reason}'
  : tax.pricesIncludeTax ? 'They include {name} where it applies.' : 'Line and item prices are before {name}. Package totals and your selection include it.', { name: tax.name, reason: tax.reason ?? '' })
}

export const companyTaxTranslations: Record<string, string[]> = {
 'VAT registration number': ['Número de registro del IVA (VAT)', 'Numéro d’enregistrement à la TVA (VAT)', 'Umsatzsteuer-Registrierungsnummer (VAT)', 'Número de registro do IVA (VAT)'],
 'VAT number': ['Número de IVA (VAT)', 'Numéro de TVA (VAT)', 'Umsatzsteuernummer (VAT)', 'Número de IVA (VAT)'],
 'GST number': ['Número de GST', 'Numéro de GST', 'GST-Nummer', 'Número de GST'],
 'No {name} charged: {reason}': ['No se cobra {name}: {reason}', 'Aucune {name} facturée : {reason}', 'Keine {name} berechnet: {reason}', 'Sem cobrança de {name}: {reason}'],
 'No {name} is charged: {reason}': ['No se cobra {name}: {reason}', 'Aucune {name} n’est facturée : {reason}', 'Es wird keine {name} berechnet: {reason}', 'Não há cobrança de {name}: {reason}'],
 'Total before {name}: {amount}': ['Total antes de {name}: {amount}', 'Total hors {name} : {amount}', 'Gesamtbetrag ohne {name}: {amount}', 'Total antes de {name}: {amount}'],
 '{name} {rate}% on {net}: {amount}': ['{name} {rate}% sobre {net}: {amount}', '{name} {rate} % sur {net} : {amount}', '{name} {rate} % auf {net}: {amount}', '{name} {rate}% sobre {net}: {amount}'],
 'Zero-rated, {name} 0%: {net}': ['Tipo cero, {name} 0%: {net}', 'Taux zéro, {name} 0 % : {net}', 'Nullsatz, {name} 0 %: {net}', 'Taxa zero, {name} 0%: {net}'],
 '{name}-free: {net}': ['Sin {name}: {net}', 'Sans {name} : {net}', 'Ohne {name}: {net}', 'Sem {name}: {net}'],
 'Exempt from {name}: {net}': ['Exento de {name}: {net}', 'Exonéré de {name} : {net}', 'Von der {name} befreit: {net}', 'Isento de {name}: {net}'],
 'Input-taxed, no {name}: {net}': ['Exento con impuesto soportado, sin {name}: {net}', 'Taxé en amont, sans {name} : {net}', 'Vorsteuerbelastet, keine {name}: {net}', 'Tributado na aquisição, sem {name}: {net}'],
 'Total {name}: {amount}': ['Total de {name}: {amount}', 'Total {name} : {amount}', '{name} gesamt: {amount}', 'Total de {name}: {amount}'],
 'Total including {name}: {amount}': ['Total con {name} incluido: {amount}', 'Total {name} comprise : {amount}', 'Gesamtbetrag einschließlich {name}: {amount}', 'Total com {name}: {amount}'],
 'The deposit includes {name}: {amount}': ['El depósito incluye {name}: {amount}', 'L’acompte comprend {name} : {amount}', 'Die Anzahlung enthält {name}: {amount}', 'O depósito inclui {name}: {amount}'],
 'includes {name} {amount}': ['incluye {name} {amount}', 'comprend {name} {amount}', 'enthält {name} {amount}', 'inclui {name} {amount}'],
 'zero-rated': ['tipo cero', 'taux zéro', 'Nullsatz', 'taxa zero'],
 '{name}-free': ['sin {name}', 'sans {name}', 'ohne {name}', 'sem {name}'],
 'exempt from {name}': ['exento de {name}', 'exonéré de {name}', 'von der {name} befreit', 'isento de {name}'],
 'input-taxed, no {name}': ['exento con impuesto soportado, sin {name}', 'taxé en amont, sans {name}', 'vorsteuerbelastet, keine {name}', 'tributado na aquisição, sem {name}'],
 'They include {name} where it applies.': ['Incluyen {name} cuando corresponde.', 'Ils comprennent {name} lorsqu’elle s’applique.', 'Sie enthalten {name}, soweit sie anfällt.', 'Eles incluem {name} quando aplicável.'],
 'Line and item prices are before {name}. Package totals and your selection include it.': ['Los precios de las líneas y artículos son antes de {name}. Los totales de los paquetes y su selección lo incluyen.', 'Les prix des lignes et articles sont hors {name}. Les totaux des offres et votre sélection la comprennent.', 'Preise für Positionen und Artikel sind ohne {name}. Paketsummen und Ihre Auswahl enthalten sie.', 'Os preços das linhas e itens são antes de {name}. Os totais dos pacotes e sua seleção o incluem.'],
}
