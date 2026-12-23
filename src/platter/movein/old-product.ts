import type { OfferState } from './pandadoc-report'

/** The products an agent can move a company in from. Each file names its product when its upload starts. */
export const products = ['PandaDoc', 'Proposify', 'Qwilr', 'DocuSign'] as const
export type Product = typeof products[number]
export const productNames = products.slice(0, -1).join(', ') + ' or ' + products.at(-1)

// Proposify documents its stages, but not the column names of the documents table it exports. So nothing is guessed from
// a heading: the reader is told which column holds what, how the dates are written and which currency the amounts are in.
export const reportColumns = ['title', 'status', 'id', 'client', 'contact', 'email', 'total', 'currency', 'created', 'updated', 'sent', 'viewed', 'closed', 'due'] as const
export type ReportColumn = typeof reportColumns[number]
export const dateOrders = ['month-day-year', 'day-month-year', 'year-month-day'] as const
export type DateOrder = typeof dateOrders[number]
export type Reading = { product: 'Proposify'; columns: Partial<Record<ReportColumn, string>>; dateOrder?: DateOrder; currency?: string }

export const proposifyStates: Record<string, OfferState> = { draft: 'draft', approval: 'draft', approved: 'draft', sent: 'open', viewed: 'open', 'awaiting signature': 'open',
 won: 'signed', signed: 'signed', 'awaiting payment': 'signed', lost: 'closed' }

const prefix = 'read:'
/** How to read a report is part of what was reviewed, so it is kept with the choices and frozen with them. */
export const readingChoices = (reading: Reading): Record<string, string> => ({ [prefix + 'product']: reading.product, ...(reading.dateOrder ? { [prefix + 'dateOrder']: reading.dateOrder } : {}), ...(reading.currency ? { [prefix + 'currency']: reading.currency.toUpperCase() } : {}),
 ...Object.fromEntries(Object.entries(reading.columns).map(([field, header]) => [prefix + 'column:' + field, header])) })
export function readingOf(choices: Record<string, string>): { reading?: Reading; rest: Record<string, string> } {
 const rest = Object.fromEntries(Object.entries(choices).filter(([key]) => !key.startsWith(prefix)))
 if (choices[prefix + 'product'] !== 'Proposify') return { rest }
 const columns = Object.fromEntries(reportColumns.flatMap(field => choices[prefix + 'column:' + field] ? [[field, choices[prefix + 'column:' + field]]] : []))
 return { rest, reading: { product: 'Proposify', columns, dateOrder: choices[prefix + 'dateOrder'] as DateOrder | undefined, currency: choices[prefix + 'currency'] } }
}

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** A calendar day as written, without a time zone. A numeric day and month need the stated order. */
export function writtenDay(text: string, order: DateOrder | undefined): string | null {
 const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(text), numeric = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?!\d)/.exec(text), named = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})(?!\d)/i.exec(text)
 let parts: (string | number)[] | null = null
 if (iso) parts = [iso[1], iso[2], iso[3]]
 else if (named) parts = [named[3], months.indexOf(named[1].toLowerCase()) + 1, named[2]]
 else if (numeric && order) parts = order === 'month-day-year' ? [numeric[3], numeric[1], numeric[2]] : order === 'day-month-year' ? [numeric[3], numeric[2], numeric[1]] : [numeric[1], numeric[2], numeric[3]]
 if (!parts || String(parts[0]).length !== 4) return null
 const day = parts.map((part, i) => String(part).padStart(i ? 2 : 4, '0')).join('-'), at = new Date(day + 'T00:00:00Z')
 return Number.isFinite(at.getTime()) && at.toISOString().startsWith(day) ? day : null
}
