import { Buffer } from 'node:buffer'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index.ts'
import { isCurrency } from '../currency'
import { localHour } from '../reports/zone'
import { readCents } from './amounts'
import { parseBusinessCsv } from './business-csv'
import type { UploadedDocument } from './document-source'
import { ranOut } from './elsewhere'
import { fail } from './errors'
import type { OfferState, RetainedOffer } from './pandadoc-report'

// DocuSign reports envelopes, not offers. Its Envelope Report says what became of each one and when it runs out. Its Envelope
// Recipient Report has a row for each person, so it alone says who of several has signed. Neither holds an amount, and
// people choose the columns, so every column but the two that name the envelope and the person may be missing.
export type EnvelopeRow = { offer: RetainedOffer; fields: Record<string, string>; line: number; source: string }
type Issue = { line: number | null; title: string; code: string; message: string }
type Line = { fields: Record<string, string>; line: number; source: string; people: boolean }

const heading = (file: UploadedDocument) => Buffer.from(file.bytes.subarray(0, 4000)).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0].toLowerCase()
export function isDocusignReport(file: UploadedDocument) {
 return /\.csv$/i.test(file.filename) && ['envelope id', 'recipient name'].every(name => heading(file).includes(name))
}
export const envelopeKey = (text: string) => text.replaceAll('-', '').toLowerCase()

// An envelope only moves forward, so of two reports the later step is the newer one.
const steps: Record<string, [OfferState, number]> = { created: ['draft', 0], draft: ['draft', 0], sent: ['open', 1], delivered: ['open', 2], signed: ['open', 3], completed: ['signed', 4], declined: ['closed', 4], voided: ['closed', 4] }
const subject = (text: string) => text.replace(/^\s*(?:re:\s*)?(?:complete with docusign|please docusign(?: this document| these documents)?|please sign|docusign)\s*:\s*/i, '').replace(/\.(?:docx?|pdf|rtf|odt)$/i, '').trim() || text.trim()

const written = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:,?[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)? ?(am|pm|z)?)?$/i
type DayOrder = 'month' | 'day' | null
/** 3/4 is March or April. Only a file that also holds a day above 12 says which. */
function dayOrder(cells: string[]): DayOrder {
 let month = false, day = false
 for (const cell of cells) {
  const [, a, b] = written.exec(cell)?.map(Number) ?? []
  if (a > 12 && a < 32) day = true
  if (a < 13 && b > 12) month = true
 }
 return month === day ? null : month ? 'month' : 'day'
}
function instant(text: string, order: DayOrder, zone: string) {
 const found = written.exec(text)
 if (!found) return null
 const iso = found[1].length === 4, first = Number(found[1]), second = Number(found[2]), last = Number(found[3])
 if (!iso && (found[3].length !== 4 || !order && first !== second)) return null
 const [year, month, day] = iso ? [first, second, last] : order === 'day' ? [last, second, first] : [last, first, second]
 const half = found[7]?.toLowerCase(), hour = Number(found[4] ?? 0), date = new Date(Date.UTC(year, month - 1, day))
 if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || Number(found[5] ?? 0) > 59 || ['am', 'pm'].includes(half!) && (hour < 1 || hour > 12)) return null
 const clock = half === 'pm' ? hour % 12 + 12 : half === 'am' ? hour % 12 : hour
 const at = (half === 'z' ? Date.UTC(year, month - 1, day, clock) : localHour(year, month, day, clock, zone)) + Number(found[5] ?? 0) * 60_000 + Number(found[6] ?? 0) * 1000
 return new Date(at).toISOString()
}

const dates = { sent: 'sent on', updated: 'last activity', completed: 'completed on', expires: 'expiration date', expired: 'expired on', voided: 'voided on', declined: 'declined on' } as const

export function docusignEnvelopes(files: UploadedDocument[], zone: string, noteFor: (documentId: string, state: OfferState, status: string, issue: (code: string, message: string) => void) => string | undefined, laterThan: (documentId: string) => number | undefined, known: (documentId: string) => RetainedOffer | undefined) {
 const issues: Issue[] = [], envelopes = new Map<string, Line[]>()
 let sourceRows = 0
 const read = new Map<Line, (name: keyof typeof dates) => string | undefined>()
 for (const file of files) {
  const parsed = parseBusinessCsv(Buffer.from(file.bytes).toString('utf8'), ','), names = parsed.headers.map(header => header.trim().toLowerCase())
  const cellOf = (cells: string[], name: string) => cells[names.indexOf(name)]?.trim() ?? ''
  const order = dayOrder(parsed.rows.flatMap(row => Object.values(dates).map(name => cellOf(row.cells, name)))), people = names.includes('routing order') || names.includes('action')
  let unread = 0
  for (const row of parsed.rows) {
   sourceRows++
   const line: Line = { fields: Object.fromEntries(parsed.headers.map((header, i) => [header, row.cells[i]])), line: row.line, source: file.filename, people }
   const id = cellOf(row.cells, 'envelope id'), key = envelopeKey(id)
   if (!/^[0-9a-f]{32}$/.test(key)) fail('invalid_docusign_report', 400, `Line ${row.line} of ${file.filename} has no whole Envelope ID. Export the report again with that column.`)
   read.set(line, name => {
    const text = cellOf(row.cells, dates[name]), at = text ? instant(text, order, zone) : null
    if (text && !at) unread++
    return at ?? undefined
   })
   envelopes.set(key, [...envelopes.get(key) ?? [], line])
  }
  // Every date is read once here, so the count is whole.
  for (const lines of envelopes.values()) for (const line of lines) if (line.source === file.filename) { const values = Object.fromEntries((Object.keys(dates) as (keyof typeof dates)[]).map(name => [name, read.get(line)!(name)])); read.set(line, name => values[name]) }
  if (unread) issues.push({ line: null, title: file.filename, code: 'date_unreadable', message: `${unread} dates cannot be read${order ? '' : ', because nothing in the file says whether the day or the month comes first'}. They are kept as written and not used as dates.` })
 }

 const offers = new Map<string, EnvelopeRow>()
 for (const lines of envelopes.values()) {
  const cell = (line: Line, name: string) => Object.entries(line.fields).find(([header]) => header.trim().toLowerCase() === name)?.[1].trim() ?? ''
  const any = (name: string, from = lines) => from.map(line => cell(line, name)).find(Boolean) ?? '', envelope = lines.filter(line => !line.people)
  const at = (name: keyof typeof dates, from = envelope) => from.map(line => read.get(line)!(name)).filter(value => value !== undefined).sort().at(-1)
  const statuses = lines.map(line => cell(line, 'status')).filter(Boolean), rank = (status: string) => steps[status.toLowerCase()]?.[1] ?? 5
  // Status is an optional column. Without it only a completion date says anything.
  const status = [...statuses].sort((a, b) => rank(b) - rank(a))[0] ?? (at('completed') ? 'Completed' : ''), state = steps[status.toLowerCase()]?.[0] ?? 'unknown'
  const documentId = any('envelope id'), title = subject(any('subject') || any('envelope subject')) || documentId, issue = (code: string, message: string) => issues.push({ line: lines[0].line, title, code, message })
  const recipients = new Map<string, { name: string; email: string; signed?: boolean }>()
  for (const line of [...lines].sort((a, b) => Number(b.people) - Number(a.people))) {
   const name = cell(line, 'recipient name'), email = cell(line, 'recipient email').toLowerCase()
   const known = [...recipients].find(([, person]) => person.name.toLowerCase() === name.toLowerCase() && (!email || !person.email || person.email === email))
   if (known) { known[1].email ||= email; continue }
   if (!name && !email) continue
   const action = cell(line, 'action')
   recipients.set(name + '\n' + email, { name, email, ...(line.people ? { signed: /^(?:signed|completed)$/i.test(action) || Boolean(cell(line, 'completed on')) } : {}) })
  }
  // The Envelope Report alone does not say who has signed. Whoever had signed by an earlier report still has.
  const before = known(documentId), did = new Set(before?.recipients.flatMap(person => person.signed ? person.name + '\n' + person.email : []))
  const people = [...recipients.values()].map(person => person.signed === undefined && did.has(person.name + '\n' + person.email) ? { ...person, signed: true } : person), signed = people.filter(person => person.signed), waiting = people.filter(person => person.signed === false)
  // What an envelope is worth does not change with its status, so an amount added to an earlier report stays.
  const total = any('total'), cents = total ? readCents(total) : before?.cents ?? null, currency = total ? any('total currency').toUpperCase() : before?.currency ?? '', reason = any('voided reason') || any('envelope voided reason') || any('reason for declining') || any('declined reason')
  const last = laterThan(documentId), note = noteFor(documentId, state, status, issue)
  const when = Object.fromEntries((Object.keys(dates) as (keyof typeof dates)[]).flatMap(name => { const value = at(name) ?? (name === 'completed' && state === 'signed' ? at(name, lines) : undefined); return value ? [[name, value]] : [] })) as Partial<Record<keyof typeof dates, string>>
  const { voided, ...kept } = when
  // DocuSign voids an envelope that ran out and says so in the reason. The day it did is the day it ran out.
  if (voided && ranOut({ status, reason })) kept.expired ??= voided
  const own = kept.updated ?? voided ?? kept.completed ?? kept.sent ?? ''
  // A report with no readable day still says the later step. It must not lose to an earlier report that had one.
  const updated = before?.updated && state !== 'unknown' && rank(status) >= rank(before.status) && own < before.updated ? before.updated : own
  // Nor do the day it was sent and the day it runs out change because this report cannot say them.
  for (const name of ['sent', 'expires'] as const) if (!kept[name] && before?.[name]) kept[name] = before[name]
  // A draft went to nobody, whatever day stands beside it, and voiding it later did not send it.
  if (state === 'draft' || before?.state === 'draft' && state === 'closed' && (kept.sent ?? '') <= (before.updated ?? '')) delete kept.sent
  const facts = { documentId, state, status, title, cents, currency, recipients: people, ...(reason ? { reason } : {}), ...kept, ...(updated ? { updated } : {}), ...(note ? { note } : {}) }
  if (!statuses.length && state !== 'signed') issue('unknown_status', 'The report has no Status column, so this envelope may still be with the buyer. Add the Status column in DocuSign and export again.')
  else if (state === 'unknown') issue('unknown_status', `DocuSign status “${status}” is not one Platter knows. Treat it as still with the buyer until you have looked.`)
  if (new Set(statuses.map(value => value.toLowerCase())).size > 1) issue('status_disagrees', `The files say ${[...new Set(statuses)].join(' and ')}. ${status} is the later step, so it is used. Check it in DocuSign.`)
  if (total && cents === null) issue('amount_unreadable', `The total “${total}” cannot be read as money. It is kept as written and left out of the sums.`)
  if (total && cents !== null && !isCurrency(currency)) issue('currency_unknown', `The total is in “${currency}”, which is not a currency Platter prices in. Write its code, such as GBP, in the column Total currency.`)
  if (state === 'open' && signed.length && waiting.length) issue('partly_signed', `Signed: ${signed.map(person => person.name).join(', ')}. Not yet: ${waiting.map(person => person.name).join(', ')}. It is not agreed until all have signed, and that happens in DocuSign.`)
  if (state === 'open' && people.length > 1 && people.some(person => person.signed === undefined)) issue('who_signed_unknown', (signed.length ? `Signed by an earlier report: ${signed.map(person => person.name).join(', ')}. This report does not say who has signed since. Upload` : 'Several people are on this envelope and this report does not say who has signed. Upload') + ' the Envelope Recipient Report to the same move-in too.')
  if (state === 'open' && !people.some(person => person.email)) issue('no_recipient_email', 'The report names no email for this open offer, so Platter cannot warn about a second offer by email. Add the Recipient Email column, or a note with the address.')
  const fields: Record<string, string> = {}
  for (const line of lines) for (const [header, value] of Object.entries(line.fields)) { const known = (fields[header] ?? '').split(' | ').filter(Boolean); fields[header] = value && !known.includes(value) ? [...known, value].join(' | ') : known.join(' | ') }
  offers.set(documentId, { offer: { ...facts, rowId: sha256(canonicalJson({ docusign: facts })), manual: false, certificate: false, ...(last === undefined ? {} : { later: last + 1 }) }, fields, line: lines[0].line, source: lines[0].source })
 }
 const unknown = [...offers.values()].filter(({ offer }) => offer.cents === null).length
 if (unknown) issues.push({ line: null, title: '', code: 'no_amounts', message: `${unknown} of ${offers.size} envelopes have no amount, because DocuSign’s reports hold none. These are unknown and not zero. If the company keeps them elsewhere, add the columns Total and Total currency to the report, or put them in notes.` })
 return { offers, issues, sourceRows, repeated: sourceRows - envelopes.size }
}
