import { need, text } from './model'
import { pricedOptions, pricingInput } from './pricing'

type Line = { name: string; quantity: string; unit: string; unitPrice: string; recurrence?: { interval: string; term: number; startsOn: string } }

/** The saved form of price lines, so the same lines always compare equal. */
export const savedLines = (options: any[], tables: unknown = pricingInput(options)) => pricingInput(pricedOptions(options, tables))
export const sameLines = (options: any[], tables: unknown) => JSON.stringify(savedLines(options)) === JSON.stringify(savedLines(options, tables))

const words = (line: Line, currency: string) => `${line.name}: ${line.quantity} ${line.unit} at ${currency} ${line.unitPrice}` +
 (line.recurrence ? `, ${line.recurrence.interval}, ${line.recurrence.term} payments from ${line.recurrence.startsOn}` : ', once')

/** The offer's own words an agent may change together with its price lines, so that both keep saying the same. */
const wording = ['scope', 'terms'] as const
export const suggestedWording = (input: Record<string, unknown>) => Object.fromEntries(wording.filter(name => input[name] !== undefined).map(name => [name, text(input[name], 'the ' + name, 10000)]))
export const sameWording = (offer: Record<string, any>, input: Record<string, unknown>) => Object.entries(suggestedWording(input)).every(([name, value]) => (offer[name] ?? '') === value)
export function wordingChanges(offer: Record<string, any>, input: Record<string, unknown>) {
 const parts = (value: string) => value.split(/\n+|(?<=[.!?])\s+/).map(part => part.trim()).filter(Boolean)
 return Object.entries(suggestedWording(input)).flatMap(([name, value]) => {
  const before = parts(offer[name] ?? ''), after = parts(value)
  return [...before.filter(part => !after.includes(part)).map(part => `Now in the ${name}: ${part}`), ...after.filter(part => !before.includes(part)).map(part => `Suggested in the ${name}: ${part}`)]
 })
}

/** What an agent's suggested price lines change, for the person who decides. */
export function lineChanges(options: any[], tables: unknown, currency: string) {
 const listed = (value: any[]) => value.flatMap(table => table.lines.map((line: Line) => (options.length > 1 ? options.find(o => o.id === table.optionId).label + ', ' : '') + words(line, currency)))
 const before = listed(savedLines(options)), after = listed(savedLines(options, tables))
 const gone = before.filter(line => !after.includes(line)), added = after.filter(line => !before.includes(line))
 return [...gone.map(line => 'Now: ' + line), ...added.map(line => 'Suggested: ' + line), ...(gone.length || added.length ? [] : ['Details of the price lines change. Compare both revisions.'])].join('\n')
}

/** An agent changes lines on the packages that already have them. Packages, options, discounts on a package and tax stay with people. */
export function suggestedLines(options: any[], tables: unknown) {
 const kept = (rows: any[]) => [...new Set(rows.map(table => table.optionId))].sort().join()
 need(Array.isArray(tables) && kept(tables) === kept(pricingInput(options)), 'Give every price line of the offer, for the packages that have price lines now. Leaving a package out would drop its prices.')
 need(!sameLines(options, tables), 'These are the price lines the client already has. Enter a change.')
 return tables as any[]
}
