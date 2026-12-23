import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type Json, type SourceBundle } from '../../modules/import-kit/src/d1/index.ts'
import { isCurrency } from '../currency'
import { namedCurrency, readAmount, readCents, signFits } from './amounts'
import { parseBusinessCsv } from './business-csv'
import { docusignEnvelopes, envelopeKey, isDocusignReport } from './docusign-report'
import { documentNamespace, documentSource, type UploadedDocument } from './document-source'
import { fail } from './errors'
import { proposifyStates, readingOf, writtenDay } from './old-product'
import { reviewReading, type DocumentReview } from './proposify-export'

// PandaDoc's documents report is one row per document, the only export that says what became of each one.
// The bulk PDF download shows a document but not its status, and holds nothing about drafts.
const columns = { title: 'Document name', status: 'Document status', url: 'Document URL', recipients: 'Document recipients', total: 'Total', currency: 'Total currency', manual: 'Status changed manually' } as const
const dates = ['created', 'updated', 'sent', 'viewed', 'completed', 'paid', 'expired', 'declined', 'removed'] as const
const dateColumn = (name: string) => name[0].toUpperCase() + name.slice(1) + ' date (UTC+0)'

/** Who still has something to do in PandaDoc. An offer that is `open` there is with a buyer. */
export type OfferState = 'open' | 'signed' | 'draft' | 'closed' | 'unknown'
const states: Record<string, OfferState> = { sent: 'open', viewed: 'open', 'external review': 'open', completed: 'signed', paid: 'signed', 'waiting for payment': 'signed', 'waiting payment': 'signed',
 draft: 'draft', 'waiting for approval': 'draft', 'waiting approval': 'draft', approved: 'draft', rejected: 'draft', scheduled: 'draft',
 expired: 'closed', voided: 'closed', declined: 'closed', removed: 'closed', deleted: 'closed' }
export type RetainedOffer = { documentId: string; rowId: string; state: OfferState; status: string; title: string; cents: number | null; currency: string; recipients: { name: string; email: string; signed?: boolean }[]
 /** DocuSign's reports also say when an open envelope runs out there and why a closed one ended. */
 expires?: string; reason?: string
 /** Which import of this document it is, after the first. Rows with the same updated date are told apart by it, also after a restore. */
 later?: number
 /** Other keys this document had in later reports, because it was renamed there. */
 alias?: string[]
 /** The company, where the report names it apart from the person. */
 client?: string
 /** The last day the old product lets the buyer sign, as its report says. */
 due?: string
 manual: boolean; certificate: boolean; note?: string } & Partial<Record<typeof dates[number], string>>
type Issue = { line: number | null; title: string; code: string; message: string }

export function isPandadocReport(file: UploadedDocument) {
 if (!/\.csv$/i.test(file.filename)) return false
 const heading = Buffer.from(file.bytes.subarray(0, 4000)).toString('utf8').split(/\r?\n/)[0]
 return [columns.title, columns.status, columns.url, dateColumn('created')].every(name => heading.includes(name))
}
const csvFile = (file: UploadedDocument) => /\.csv$/i.test(file.filename)
const instant = (text: string) => {
 const found = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?(?:\.\d+)?(?:Z|\+00:00)?$/.exec(text), at = found && new Date(found[1] + 'T' + found[2] + (found[3] ?? ':00') + 'Z')
 return at && Number.isFinite(at.getTime()) && at.toISOString().startsWith(found[1]) ? at.toISOString() : null
}
function people(text: string) {
 return text.split(/[,;\n](?![^(<]*[)>])/).map(part => part.trim()).filter(Boolean).map(part => {
  const email = /[^\s()<>,;]+@[^\s()<>,;]+\.[^\s()<>,;]+/.exec(part)?.[0] ?? ''
  return { name: part.replace(email, '').replace(/[()<>]/g, '').trim(), email: email.toLowerCase() }
 })
}
const buyer = (name: string, email: string) => name || email ? [{ name, email: people(email).find(person => person.email)?.email ?? '' }] : []
// The download writes a title as a file name: some characters become _, and a repeated name gets a number.
const named = (text: string) => text.normalize('NFC').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().toLowerCase()

/** One reader for the reports of PandaDoc, Proposify and DocuSign, so an offer brought over means the same from each. */
export async function reportedDocuments(files: UploadedDocument[], given: Record<string, string>, moveinId: string, folderOwner: string | undefined,
 earlier: { id: string; hasFile: number; provider: string | null; offer: RetainedOffer | null }[], zone: string, review?: DocumentReview) {
 // On the Import page the owner names the columns, fits PDFs to rows by hand and may set one PDF aside as a template.
 const { reading, rest } = review ? { reading: reviewReading(review), rest: {} } : readingOf(given), envelopes = reading ? [] : files.filter(isDocusignReport), product = reading?.product ?? (envelopes.length ? 'DocuSign' : 'PandaDoc'), namespace = product.toLowerCase()
 // Another product may use the same document id for another offer. The same PDF is the same file wherever it came from.
 const same = earlier.filter(row => row.provider === namespace), oldestFirst = same.flatMap(row => row.offer ?? []).sort((a, b) => (a.updated ?? '').localeCompare(b.updated ?? '') || (a.later ?? 0) - (b.later ?? 0))
 const here = { rows: new Set(same.map(row => row.offer?.rowId)), pdfs: new Set(earlier.map(row => row.id)), last: new Map(oldestFirst.map(offer => [offer.documentId, offer])),
  files: new Set(same.flatMap(row => row.hasFile && row.offer ? [row.offer.documentId] : [])), certified: new Set(same.flatMap(row => row.offer?.certificate ? [row.offer.documentId] : [])) }
 const reports = files.filter(reading ? csvFile : isPandadocReport), texts = new Map<string, string>()
 if (reports.length && envelopes.length) fail('two_products', 409, 'These files hold a PandaDoc report and a DocuSign report. Use one move-in for each.')
 const prepared = review ? await documentSource(files, given, moveinId, review, folderOwner, texts) : await documentSource(files.filter(file => !reports.includes(file) && !envelopes.includes(file)), {}, moveinId, undefined, folderOwner, texts)
 // Which column holds what, and which PDF fits which row, are settled first.
 if (review && !prepared.canApply) return { ...prepared, files: prepared.documents }
 const issues: Issue[] = [], offers = new Map<string, { offer: RetainedOffer; fields: Record<string, string>; line: number; source: string }>()
 const notes = Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith('note:')).map(([key, note]) => [key.slice(5), note]))
 const sameAs = Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith('same:')).map(([key, id]) => [key.slice(5), id]))
 const choices = Object.fromEntries(Object.entries(rest).filter(([key]) => !/^(note|same):/.test(key)))
 // Without an id in the report a document is known by its title, so one renamed there is only the same if somebody says so. That answer holds for later reports.
 const renamed = new Map([...oldestFirst.flatMap(offer => (offer.alias ?? []).map(key => [key, offer.documentId] as const)), ...Object.entries(sameAs)]), keys = new Set<string>()
 for (const id of Object.values(sameAs)) if (!here.last.has(id)) fail('invalid_report_choice', 409, 'sameAs: no document here has the id ' + id)
 let sourceRows = 0, repeated = 0
 // A note stays with its document until the document moves on.
 const waits = (text: string) => /^(a)?waiting/i.test(text), paid = (text: string) => /^paid$/i.test(text)
 const noteFor = (documentId: string, state: OfferState, status: string, issue: (code: string, message: string) => void) => {
  const last = here.last.get(documentId), note = notes[documentId] ?? (last && last.state === state && waits(last.status) === waits(status) && paid(last.status) === paid(status) ? last.note : undefined)
  if (last?.note && !note) issue('note_ended', `The status went from ${last.status} to ${status}, so the note kept with this document ends here: “${last.note}” If part of it still holds, pass it again in notes under ${documentId}.`)
  return note
 }
 const latest = (documentId: string) => here.last.has(documentId) ? Math.max(...oldestFirst.map(offer => offer.documentId === documentId ? offer.later ?? 0 : 0)) : undefined
 if (envelopes.length) {
  const read = docusignEnvelopes(envelopes, zone, noteFor, latest, documentId => here.last.get(documentId))
  for (const [id, entry] of read.offers) offers.set(id, entry)
  issues.push(...read.issues); sourceRows = read.sourceRows; repeated = read.repeated
 }
 const tables = review ? [prepared.report.rows] : reports.map(file => {
  const parsed = parseBusinessCsv(Buffer.from(file.bytes).toString('utf8'), ',')
  for (const name of reading ? Object.values(reading.columns) : [...Object.values(columns), ...dates.map(dateColumn)]) if (!parsed.headers.includes(name)) fail(reading ? 'invalid_report_columns' : 'invalid_pandadoc_report', 400, `${file.filename} has no “${name}” column. ${reading ? 'Its columns are: ' + parsed.headers.join(', ') : 'Export the full documents report as CSV.'}`)
  if (reading) for (const field of ['title', 'status'] as const) if (!reading.columns[field]) fail('invalid_report_columns', 400, `Say in columns which one holds the ${field}. The columns are: ${parsed.headers.join(', ')}`)
  return parsed.rows.map(row => ({ source: file.filename, line: row.line, fields: Object.fromEntries(parsed.headers.map((header, i) => [header, row.cells[i]])) as Record<string, string> }))
 })
 for (const table of tables) {
  for (const row of table) {
   sourceRows++
   const fields = row.fields, cell =(name: string) => fields[name].trim()
   const from = (field: keyof NonNullable<typeof reading>['columns']) => reading?.columns[field] ? cell(reading.columns[field]!) : ''
   const title = reading ? from('title') : cell(columns.title), status = reading ? from('status') : cell(columns.status), state = (reading ? proposifyStates : states)[status.toLowerCase()] ?? 'unknown', total = reading ? from('total') : cell(columns.total)
   const issue = (code: string, message: string) => issues.push({ line: row.line, title, code, message })
   const own = reading ? from('id') || 'row-' + sha256([title, from('client'), from('contact'), from('created')].join('\n')).slice(0, 22) : /([A-Za-z0-9_-]+)\/?(?:\?.*)?$/.exec(cell(columns.url))?.[1] || 'row-' + sha256(title + cell(dateColumn('created'))).slice(0, 22)
   // Without an id in the report, two different rows with one title, client and creation day are two documents.
   let documentId = reading ? renamed.get(own) ?? own : own
   keys.add(own)
   if (reading && !reading.columns.id && documentId === own) for (let copy = 2; offers.has(documentId) && canonicalJson(offers.get(documentId)!.fields) !== canonicalJson(fields); copy++) documentId = own + '-' + copy
   const alias = renamed.has(own) ? [...new Set([...here.last.get(documentId)?.alias ?? [], own])] : here.last.get(documentId)?.alias
   if (documentId.startsWith(own + '-')) issue('same_name_twice', 'Another row has the same title, client and creation day. Both are kept. Compare them with the old product.')
   const note = noteFor(documentId, state, status, issue), last = latest(documentId)
   // With no currency column, one offer to a client abroad can still name its own beside the amount.
   const stated = reading ? from('currency') || total && (namedCurrency(total) || reading.currency) || '' : cell(columns.currency), currency = stated.toUpperCase()
   const offer: RetainedOffer = { documentId, rowId: sha256(canonicalJson({ [namespace]: documentId, fields, ...(note ? { note } : {}) })), state, status, title, cents: total ? readCents(total) : null,
    ...(reading ? { currency, recipients: buyer(from('contact') || from('client'), from('email')), manual: false, ...(from('client') ? { client: from('client') } : {}) }
     : { currency, recipients: people(cell(columns.recipients)), manual: /^(yes|true)$/i.test(cell(columns.manual)) }), certificate: false,
    ...(note ? { note } : {}), ...(alias ? { alias } : {}), ...(last === undefined ? {} : { later: last + 1 }) }
   const before = offers.get(documentId)
   if (before) {
    if (!reading && before.fields[dateColumn('created')] !== fields[dateColumn('created')] || reading && from('created') !== before.fields[reading.columns.created ?? '']?.trim() && reading.columns.created) fail('invalid_pandadoc_report', 400, `Lines ${before.line} and ${row.line} of ${row.source} are different documents with the same ${reading ? 'id' : 'Document URL'}. Export the report again.`)
    repeated++
    if (before.offer.rowId === offer.rowId) continue
   }
   if (reading) for (const field of ['created', 'updated', 'sent', 'viewed', 'closed', 'due'] as const) {
    const text = from(field), day = text ? writtenDay(text, reading.dateOrder) : null
    if (day && field !== 'closed') offer[field] = day
    else if (day && state === 'signed') offer.completed = day
    else if (day && state === 'closed') offer.declined = day
    else if (text && !day) issue('date_unreadable', `${reading.columns[field]} is “${text}”. It is kept as written and not used as a date.${reading.dateOrder ? '' : review ? ' Choose how the days are written.' : ' Say in dateOrder how the days are written.'}`)
   }
   else for (const name of dates) {
    const text = cell(dateColumn(name)), at = text ? instant(text) : null
    if (at) offer[name] = at
    else if (text) issue('date_unreadable', `${dateColumn(name)} is “${text}”. It is kept as written and not used as a date.`)
   }
   if (before && (before.offer.updated ?? '') >= (offer.updated ?? '')) continue
   if (total && offer.cents === null) issue('amount_unreadable', `The total “${total}” cannot be read as money. It is kept as written and left out of the sums.`)
   if (offer.cents !== null && !isCurrency(offer.currency)) issue('currency_unknown', `The total is in “${offer.currency}”, which Platter does not price in. It is kept as history.`)
   if (state === 'unknown') issue('unknown_status', `${product} status “${status}” is not one Platter knows. Treat it as still with the buyer until you have looked.`)
   if (reading?.currency && !from('currency') && offer.cents !== null && currency !== reading.currency.toUpperCase()) issue('own_currency', `The total “${total}” names ${currency} itself, so it counts as ${currency}, apart from the ${reading.currency.toUpperCase()} sums.`)
   if (reading && /[$€£]/.test(total) && offer.cents !== null && !signFits(readAmount(total)!.sign, offer.currency)) issue('currency_disagrees', `The total “${total}” does not look like ${offer.currency}. Check the currency before relying on the sums.`)
   if (/^scheduled$/i.test(status)) issue('sends_itself', 'PandaDoc will send this on its own date. Cancel it there, or leave it there and do not send it from Platter.')
   if (state === 'open' && !offer.recipients.some(person => person.email)) issue('no_recipient_email', 'The report names no email for this open offer, so Platter cannot warn about a second offer by email. ' + (review ? 'It looks for the same client name instead.' : 'Add a note with the address.'))
   offers.set(documentId, { offer, fields, line: row.line, source: row.source })
  }
 }
 for (const id of Object.keys(sameAs)) if (!keys.has(id)) fail('invalid_report_choice', 409, 'sameAs: names a document that is not in this report: ' + id)
 // A later copy of the documents table lists everything again, so an open offer that is missing from it was renamed or deleted there.
 if (reading && [...offers.keys()].some(id => here.last.has(id))) for (const gone of here.last.values()) if (['open', 'unknown'].includes(gone.state) && !offers.has(gone.documentId)) {
  const like = [...offers.values()].map(entry => entry.offer).filter(offer => !here.last.has(offer.documentId) && offer.client === gone.client && offer.created === gone.created)
  issues.push({ line: null, title: gone.title, code: 'not_in_this_report', message: `It was open at the last report (${gone.documentId}) and is not in this one, so it still counts as open here. ${like.length ? 'New for the same client and creation day: ' + like.map(offer => `“${offer.title}” (${offer.documentId})`).join(', ') + '. If it was renamed, both count until you say so' + (review ? '. An agent can say it with sameAs.' : ` in sameAs, such as {"${like[0].documentId}":"${gone.documentId}"}.`) : 'Look in ' + product + ' whether it was renamed or deleted.'}` })
 }
 for (const id of Object.keys(notes)) if (!offers.has(id)) fail('invalid_report_choice', 409, 'note: names a document that is not in this report: ' + id)

 // Match each PDF to its row by name, then by what is written in it.
 const certificate = (pdf: { signatureEvidence: { kind: string }[] }) => pdf.signatureEvidence.some(evidence => evidence.kind === 'certificate')
 // DocuSign writes the envelope's ID into the PDF, which is surer than a name.
 const inside = new Map(envelopes.length ? [...texts].map(([id, text]) => [id, envelopeKey(text)]) : []), holds = (id: string, documentId: string) => Boolean(inside.get(id)?.includes(envelopeKey(documentId))), claimed = new Set([...offers.keys()].flatMap(documentId => [...inside.keys()].filter(id => holds(id, documentId))))
 const fitted = new Map(review ? prepared.report.rows.filter(row => row.selected).map(row => [canonicalJson(row.fields), row.selected]) : [])
 const rows = [...offers.values()].map(entry => ({ ...entry, id: entry.offer.rowId, pdf: fitted.get(canonicalJson(entry.fields)) ?? null,
  candidates: review ? [] : envelopes.length && prepared.documents.some(pdf => holds(pdf.id, entry.offer.documentId)) ? prepared.documents.filter(pdf => holds(pdf.id, entry.offer.documentId)).map(pdf => pdf.id) : prepared.documents.filter(pdf => !claimed.has(pdf.id)).filter(pdf => { const stem = named(pdf.filename.split('/').at(-1)!.replace(/\.pdf$/i, '')); return [named(pdf.title), stem, stem.replace(/ \(\d+\)$/, '')].includes(named(entry.offer.title)) }).map(pdf => pdf.id) }))
 for (const [rowId, pdf] of Object.entries(choices)) {
  const row = rows.find(row => row.id === rowId)
  if (!row || pdf !== 'unmapped' && !row.candidates.includes(pdf)) fail('invalid_report_choice', 409, 'Choose a PDF offered for a row of this report')
  if (pdf !== 'unmapped' && rows.some(other => other.pdf === pdf)) fail('duplicate_report_choice', 409, 'Each PDF belongs to one row. Mark the other row unmapped.')
  row.pdf = pdf === 'unmapped' ? null : pdf
 }
 // Proposify puts the signature on the document itself and names no certificate. Read as what the PDF shows, not as proof.
 const signature = (pdf: { id: string; signatureEvidence: { kind: string }[] }) => reading ? /\bsigned\b|\bsignature\b/i.test(texts.get(pdf.id) ?? '') : certificate(pdf)
 const score = (row: typeof rows[number], id: string) => {
  const text = texts.get(id) ?? '', pdf = prepared.documents.find(pdf => pdf.id === id)!
  return (text.includes(row.offer.documentId) ? 8 : 0) + (row.offer.recipients.some(person => person.email && text.toLowerCase().includes(person.email)) ? 4 : 0) + (signature(pdf) === (row.offer.state === 'signed' && !row.offer.manual) ? 2 : 0) + (reading && [row.offer.client, row.offer.recipients[0]?.name].some(name => name && text.replace(/\s+/g, ' ').includes(name.replace(/\s+/g, ' '))) ? 4 : 0) + (reading?.columns.total && row.fields[reading.columns.total].trim() && text.includes(row.fields[reading.columns.total].trim()) ? 1 : 0)
 }
 const free = (row: typeof rows[number]) => row.pdf || Object.hasOwn(choices, row.id) ? [] : row.candidates.filter(id => !rows.some(other => other.pdf === id))
 for (let changed = true; changed;) {
  changed = false
  for (const row of rows) for (const id of free(row)) {
   const mine = score(row, id)
   if (free(row).some(other => other !== id && score(row, other) >= mine) || rows.some(other => other !== row && free(other).includes(id) && score(other, id) >= mine)) continue
   row.pdf = id; changed = true
   break
  }
 }
 const ambiguous = rows.filter(row => ['open', 'signed', 'unknown'].includes(row.offer.state) && free(row).length)
 const unchanged = rows.filter(row => here.rows.has(row.id) && (!row.pdf || here.pdfs.has(row.pdf)))
 const shown = (pdf: typeof prepared.documents[number]) => review ? pdf.signatureEvidence : pdf.signatureEvidence.filter(evidence => evidence.kind === 'certificate')
 const evidenceOf = new Map(prepared.report.rows.map(row => [canonicalJson(row.fields), row.evidence]))
 const values = rows.filter(row => !unchanged.includes(row)).map(row => {
  const pdf = prepared.documents.find(pdf => pdf.id === row.pdf), { offer } = row, flag = (code: string, message: string) => issues.push({ line: row.line, title: offer.title, code, message })
  offer.certificate = Boolean(pdf && certificate(pdf))
  if (['open', 'signed'].includes(offer.state) && !pdf && !ambiguous.includes(row) && !here.files.has(offer.documentId)) flag(offer.state + '_without_pdf', 'No PDF for this document is in the uploads. Its row is kept. Download the PDF from ' + product + ' while the account is open.')
  if (reading && offer.state === 'signed' && pdf && !signature(pdf)) flag('signed_without_signature', 'Proposify says this is won, but its PDF shows no signature. It may have been marked won by hand, or downloaded before it was signed. Download it again, or keep the paper or email that shows the agreement.')
  if (!reading && offer.state === 'signed' && (pdf || here.files.has(offer.documentId)) && !offer.certificate && !here.certified.has(offer.documentId)) flag('signed_without_certificate', offer.manual ? 'Closed by hand in PandaDoc, which makes no certificate then. Keep the paper or email that shows the agreement.' : 'The PDF has no signature certificate. It may have been downloaded before the last signature. Download it again.')
  if (offer.state === 'open' && offer.certificate) flag('pdf_disagrees', 'The report says this is open but its PDF has a signature certificate. Export the report again.')
  const stored = pdf && !here.pdfs.has(pdf.id) ? { ...pdf, signatureEvidence: shown(pdf) }
   : { id: row.id, sha256: '', filename: '', pages: 0, signatureEvidence: [], sources: [row.source] }
  return { ...stored, title: offer.title, client: offer.client ?? offer.recipients[0]?.name ?? '', date: (offer.completed ?? offer.sent ?? offer.created ?? '').slice(0, 10),
   disposition: offer.state === 'signed' ? 'retained-agreement' : offer.state === 'closed' ? 'closed-document' : 'held-open-document', offer, report: row.fields, ...(review ? { sourceEvidence: evidenceOf.get(canonicalJson(row.fields)) } : {}) }
 })
 const template = prepared.documents.filter(pdf => pdf.id === review?.templateDocument).map(pdf => ({ ...pdf, disposition: 'held-template', report: null }))
 const loose = prepared.documents.filter(pdf => !here.pdfs.has(pdf.id) && !template.some(({ id }) => id === pdf.id) && !rows.some(row => row.pdf === pdf.id) && !ambiguous.some(row => row.candidates.includes(pdf.id)))
  .map(pdf => ({ ...pdf, signatureEvidence: shown(pdf), disposition: shown(pdf).length ? 'retained-agreement' : 'held-open-document', report: null }))
 for (const pdf of loose) issues.push({ line: null, title: pdf.title, code: 'pdf_without_row', message: 'No report row fits this PDF, so its status is unknown. It is kept with what the PDF shows.' })

 const totals: Record<string, { documents: number; withoutTotal: number; amounts: Record<string, { documents: number; cents: number }> }> = {}
 for (const { offer } of rows) {
  const total = totals[offer.state] ??= { documents: 0, withoutTotal: 0, amounts: {} }
  total.documents++
  if (offer.cents === null) { total.withoutTotal++; continue }
  const amount = total.amounts[offer.currency] ??= { documents: 0, cents: 0 }
  amount.documents++; amount.cents += offer.cents
 }
 const documents = [...values, ...loose, ...template], arrived = documents.filter(document => document.disposition === 'retained-agreement').length
 const report = { ...prepared.report, provider: namespace, reportColumns: [...new Set(rows.flatMap(row => Object.keys(row.fields)))], arrived, held: documents.length - arrived + ambiguous.length, unmapped: prepared.report.unmappedItems.length,
  sourceRows, repeatedRows: repeated, unchangedRows: unchanged.length, totals, issues,
  rows: review ? prepared.report.rows : rows.map(row => ({ id: row.id, source: row.source, line: row.line, title: row.offer.title, client: row.offer.client ?? row.offer.recipients[0]?.name ?? '', date: row.offer.created?.slice(0, 10) ?? '', fields: row.fields, candidates: row.candidates, selected: row.pdf, requiresChoice: ambiguous.includes(row) })),
  notes: ['The report says what is signed, open, closed or still a draft. A certificate page in a PDF is source evidence, not a validated signature.', 'Every row is kept, with or without a PDF. Offers that are open in ' + product + ' stay there: their links, reminders and payments are ' + product + '’s.',
   envelopes.length ? 'The report names no time zone, so its dates are read in the workspace’s own. It leaves out amounts, deposits and due dates, comments, attachments and reminder settings. DocuSign records nothing about what was signed on paper or sent by email.'
    : 'The export leaves out who has already signed a half-signed document, ' + (reading?.columns.due ? 'deposits' : 'deposits and due dates') + ', comments, attachments, collected files and reminder settings.'] }
 const artifacts = [...prepared.source.artifacts.filter(artifact => artifact.name !== 'reviewed-report-choices.json')], put = (name: string, bytes: Uint8Array) => { artifacts.push({ name, sha256: sha256(bytes), size: bytes.length, original: { status: 'available', base64: Buffer.from(bytes).toString('base64') } }) }
 if (!review) for (const file of [...reports, ...envelopes]) put('uploads/' + file.sha256 + '/' + file.filename, file.bytes)
 const reviewed = Buffer.from(canonicalJson({ choices: given, report }))
 put('reviewed-report-choices.json', reviewed)
 const source: SourceBundle = { artifacts, diagnostics: ambiguous.map(row => ({ severity: 'error', code: 'ambiguous_report', message: `Choose a PDF for “${row.offer.title}”`, location: { artifact: 'uploads/' + files.find(file => file.filename === row.source)!.sha256 + '/' + row.source, row: row.line } })),
  records: [...prepared.source.records.filter(record => record.kind === 'folders'), ...documents.map(document => {
   const paths = document.sources.map(name => name.includes(': ') ? name.slice(name.indexOf(': ') + 2).split('/').slice(0, -1).join('/') : '').filter(Boolean)
   const payload = { value: { ...document, moveinId, provider: namespace, ...(folderOwner ? { folderIds: [...new Set(paths.map(path => 'pd_folder_' + sha256(moveinId + ':' + path).slice(0, 40)))] } : {}) } } as unknown as Json
   return { namespace: documentNamespace, kind: 'documents', sourceId: document.id, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: document.sha256 || sha256(reviewed),
    location: { artifact: document.sha256 ? 'documents/' + document.sha256 + '.pdf' : 'reviewed-report-choices.json' } }
  })] }
 return { source, documents, report, ...(review ? { files: prepared.documents } : {}), canApply: documents.length > 0 && !ambiguous.length }
}
