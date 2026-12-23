import { isCompanyTax } from './company-tax'
import { dollars, isUnpriced, need, text } from './model'
import { packageInputs, pricedOptions, pricingInput } from './pricing'
import { taxFlags } from './taxes'
import { editableVariableFields } from './variables'

// What an agent may suggest on a sent offer, in one call: new words, a new package price, more work at a higher price, or
// changed price lines. A person decides on it. Packages, options and tax stay with people.
type Fields = ReturnType<typeof editableVariableFields>
type Line = { name: string; quantity: string; unit: string; unitPrice: string; recurrence?: { interval: string; term: number; startsOn: string } }
const wording = ['title', 'scope', 'terms'] as const
const optionsOf = (offer: any): any[] => typeof offer.options === 'string' ? JSON.parse(offer.options) : offer.options

export function oneSuggestion(input: Record<string, any>) {
 const has = (...names: string[]) => names.some(name => input[name] !== undefined), priced = has('optionId') && has('price')
 need(has('reply') ? has('questionId') && !has(...wording, 'optionId', 'price', 'pricingTables', 'addition', 'note')
  : (has('pricingTables') ? !has('optionId', 'price') : priced || !has('optionId', 'price') && has('title', 'scope')) && !has('limitPrice', 'limitOptionId'),
 'Pass reply with questionId and any limitPrice, or a changed offer in one call: title, scope, and either optionId with price or pricingTables. A note or addition goes only with a price or new words')
 need(!has('addition') || priced, 'addition says what a higher price adds. Give it with optionId and price')
 need(!has('terms') || priced || has('pricingTables'), 'Suggest new terms only together with the price they belong to')
}
export const suggestedKind = (input: Record<string, any>) => input.price === undefined && input.pricingTables === undefined ? 'words' : 'price'
/** What the person using the agent reads before the suggestion is saved. */
export const suggestedParts = (input: Record<string, any>) => [...(input.title === undefined ? [] : [`New title: ${input.title}`]),
 ...(input.price === undefined ? [] : [`${input.optionId}: ${input.price}${input.addition === undefined ? '' : ` for ${input.addition}`}`]),
 ...(input.pricingTables === undefined ? [] : ['New price lines'])]

/** The tax of a suggested line: the one the client's offer has for it. An agent never chooses it, and where lines differ a person does. */
function suggestedTax(sent: any[], line: any) {
 const key = (value: any) => JSON.stringify(taxFlags(value)), named = sent.filter(item => item.name === String(line.name ?? '').trim())
 const known = [...new Set((named.length ? named : sent).map(key))], stated = ['tax', 'taxable', 'taxCode'].some(name => line[name] !== undefined) ? key(line) : null
 need(known.length === 1 || named.length && stated !== null && known.includes(stated), 'The lines of this package are taxed in different ways. Ask the owner to add the work on the proposal, with its tax.')
 need(stated === null || known.includes(stated), 'The tax of a line stays as the client has it. Leave tax out, and ask the owner if it should change.')
 return JSON.parse(stated ?? known[0])
}

const savedLines = (options: any[], tables: unknown = pricingInput(options)) => pricingInput(pricedOptions(options, tables))
/** Every price line of the offer with its change, for the packages that have lines now. */
function suggestedLines(options: any[], input: any) {
 let tables = input
 if (typeof tables === 'string') try { tables = JSON.parse(tables) } catch { need(false, 'Invalid pricing tables') }
 const sent = pricingInput(options), kept = (rows: any[]) => [...new Set(rows.map(table => table?.optionId))].sort().join()
 need(Array.isArray(tables) && kept(tables) === kept(sent), 'Give every price line of the offer, for the packages that have price lines now. Leaving a package out would drop its prices.')
 const lines = tables.map((table: any) => {
  const before = sent.filter(row => row.optionId === table.optionId).flatMap(row => row.lines)
  return { ...table, lines: Array.isArray(table.lines) ? table.lines.map((line: any) => {
   if (!line || typeof line !== 'object') return line
   const { tax: _tax, taxable: _taxable, taxCode: _taxCode, ...rest } = line
   return { ...rest, ...suggestedTax(before, line) }
  }) : table.lines }
 })
 need(JSON.stringify(savedLines(options)) !== JSON.stringify(savedLines(options, lines)), 'These are the price lines the client already has. Enter a change.')
 return lines
}

/** One package at a new full price. The sent lines and discounts stay: a lower price is a discount, and more work is a line of its own. */
function suggestedPrice(fields: Fields, option: any, cents: number, added: unknown) {
 const difference = cents - option.cents, addition = added === undefined ? undefined : text(added, 'what the higher price adds'), money = (value: number) => (value / 100).toFixed(2)
 need(addition === undefined || difference > 0, 'addition says what a higher price adds. Leave it out for a lower price.')
 const change = (patch: (item: any) => object) => { fields.packages = fields.packages.map((item: any) => item.id === option.id ? { ...item, ...patch(item) } : item) }
 if (option.discount && difference < 0 || option.tables?.length) {
  if (difference < 0) return change(item => ({ discountAmount: money(Math.round(Number(item.discountAmount) * 100) - difference) }))
  need(addition, 'This package is priced by its lines. Say in addition what the higher price adds, in words the buyer will read. It becomes a line of its own.')
  need(!option.discount?.bps, 'This package has a percentage discount, which would also cut the added line. Ask the owner to add the work on the proposal.')
  const tables: any[] = fields.pricingTables, line = { name: addition, description: '', quantity: '1', unit: 'item', unitPrice: money(difference), group: '' }
  const tax = suggestedTax(tables.filter(table => table.optionId === option.id).flatMap(table => table.lines), line), index = tables.map(table => table.optionId).lastIndexOf(option.id)
  fields.pricingTables = tables.map((table, i) => i === index ? { ...table, lines: [...table.lines, { ...line, ...tax }] } : table)
  return
 }
 need(!option.discount, 'This package has a discount. Ask the owner to raise its price on the proposal.')
 change(() => ({ price: money(cents) }))
 if (addition && !fields.scope.includes(addition)) fields.scope = fields.scope + '\n\n' + addition
}

/** The sent offer with the suggestion in it, ready for the ordinary checks of a revision. */
export function suggestedChange(offer: any, input: Record<string, any>): Fields {
 const fields = editableVariableFields(offer), options = optionsOf(offer)
 for (const field of wording) {
  if (input[field] === undefined) continue
  const revised = text(input[field], field === 'title' ? 'a title' : 'the ' + field, field === 'title' ? undefined : 10000)
  need(revised !== (offer[field] ?? ''), `Enter a change to the ${field}`)
  fields[field] = revised
 }
 if (input.pricingTables !== undefined) fields.pricingTables = suggestedLines(options, input.pricingTables)
 else if (input.price !== undefined) {
  const option = options.find(item => item.id === input.optionId), cents = dollars(input.price)
  need(option, 'Choose the id of a package on this offer')
  need(cents !== option.cents, 'Enter a change to the package price')
  suggestedPrice(fields, option, cents, input.addition)
 }
 return fields
}

/** Whether a waiting revision is exactly this suggestion, so a call repeated after a lost answer finds it. */
export function sameSuggestion(offer: any, waiting: any, input: Record<string, any>) {
 const shape = (fields: Fields, unpriced: boolean) => JSON.stringify([fields.title, fields.scope, fields.terms, unpriced ? null
  : pricedOptions(packageInputs(fields.packages, fields.pricingTables), fields.pricingTables).map((option: any) => [option.id, option.cents, option.discount ?? null, pricingInput([option])])])
 return shape(suggestedChange(offer, input), isUnpriced(offer)) === shape(editableVariableFields(waiting), isUnpriced(waiting))
}

const parts = (value: string) => value.split(/\n+|(?<=[.!?])\s+/).map(part => part.trim()).filter(Boolean)
const changed = (before: string[], after: string[], where = '') =>
 [...before.filter(part => !after.includes(part)).map(part => `Now${where}: ${part}`), ...after.filter(part => !before.includes(part)).map(part => `Suggested${where}: ${part}`)]
function lineChanges(options: any[], tables: unknown, currency: string) {
 const listed = (value: any[]) => value.flatMap(table => table.lines.map((line: Line) => (options.length > 1 ? options.find(o => o.id === table.optionId).label + ', ' : '') + `${line.name}: ${line.quantity} ${line.unit} at ${currency} ${line.unitPrice}` +
  (line.recurrence ? `, ${line.recurrence.interval}, ${line.recurrence.term} payments from ${line.recurrence.startsOn}` : ', once')))
 const found = changed(listed(savedLines(options)), listed(savedLines(options, tables)))
 return found.length ? found : ['Details of the price lines change. Compare both revisions.']
}
/** What the suggestion changes, beside what the client has now, for the person who decides. */
export function changeNote(offer: any, fields: Record<string, any>, input: Record<string, any>): string {
 const options = optionsOf(offer), lines: string[] = [], amount = (cents: number) => `${offer.currency} ${(cents / 100).toFixed(2)}`
 if (input.price !== undefined) {
  const option = options.find(item => item.id === input.optionId)
  lines.push(`${option.label}: ${amount(dollars(input.price))} instead of ${amount(option.cents)}${isCompanyTax(option.tax) && option.tax.charge === 'lines' ? `, ${option.tax.pricesIncludeTax ? 'including' : 'before'} ${option.tax.name}` : ''}.`
   + (input.addition === undefined && option.tables?.length ? ' The lines stay and a discount makes the difference.' : ''))
  if (input.addition !== undefined) lines.push('Adds: ' + String(input.addition).trim())
 }
 if (input.pricingTables !== undefined) lines.push(...lineChanges(options, fields.pricingTables, offer.currency))
 if (input.title !== undefined) lines.push(`New title: “${fields.title}” instead of “${offer.title}”.`)
 for (const field of ['scope', 'terms'] as const) if (input[field] !== undefined) {
  const found = changed(parts(offer[field] ?? ''), parts(fields[field]), ` in the ${field}`)
  lines.push(...(found.length ? found : [`The ${field} has the same sentences in another order or layout. Compare both revisions.`]))
 }
 return lines.join('\n')
}
