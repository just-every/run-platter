import { isCurrency } from '../currency'

/** Money as people and other products write it: `1,200.00`, `1.200,00 €`, `€180`, `USD 45.5`. The mark before the
 * last one or two digits is the decimal mark. Text that can be read two ways is null, never a guess. */
export function readAmount(text: string): { amount: string; sign: string } | null {
 const value = text.normalize('NFKC').trim(), found = /^(-?)\s*([$€£]|[A-Z]{3})?\s*(\d[\d.,'’\s]*?)\s*([$€£]|[A-Z]{3})?$/i.exec(value)
 if (!found || found[2] && found[4]) return null
 const digits = found[3].replace(/['’\s]/g, ''), decimal = /[.,](\d{1,2})$/.exec(digits)
 const mark = decimal?.[0][0], whole = decimal ? digits.slice(0, -decimal[0].length) : digits
 const groups = whole.split(/[.,]/), used = whole.replace(/\d/g, '')
 // Every separator in the whole part has to be one kind, unlike the decimal mark, and followed by three digits.
 if (used && (new Set(used).size > 1 || used[0] === mark || groups[0].length > 3 || groups.slice(1).some(group => group.length !== 3))) return null
 // 1.200 is one thousand two hundred to some people and one point two to others.
 if (!decimal && used === '.') return null
 return { amount: found[1] + groups.join('') + (decimal ? '.' + decimal[1] : ''), sign: (found[2] ?? found[4] ?? '').toUpperCase() }
}
const signs: Record<string, string[]> = { $: ['USD', 'AUD', 'NZD', 'CAD'], '€': ['EUR'], '£': ['GBP'] }
export const signFits = (sign: string, currency: string) => !sign || (signs[sign] ?? [sign]).includes(currency)
/** The currency the amount itself names, where its sign belongs to one alone. A dollar sign can be several. */
export const namedCurrency = (text: string) => { const sign = readAmount(text)?.sign ?? '', known = signs[sign] ?? (isCurrency(sign) ? [sign] : []); return known.length === 1 ? known[0] : '' }
export function readCents(text: string): number | null {
 const read = readAmount(text)
 if (!read) return null
 const [whole, fraction = ''] = read.amount.split('.'), cents = Math.abs(Number(whole)) * 100 + Number(fraction.padEnd(2, '0'))
 return Number.isSafeInteger(cents) ? (read.amount.startsWith('-') ? -cents : cents) : null
}
