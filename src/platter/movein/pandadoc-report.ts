import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type Json, type SourceBundle } from '../../modules/import-kit/src/d1/index.ts'
import { isCurrency } from '../currency'
import { readCents } from './amounts'
import { parseBusinessCsv } from './business-csv'
import { docusignEnvelopes, envelopeKey, isDocusignReport } from './docusign-report'
import { documentNamespace, documentSource, type UploadedDocument } from './document-source'
import { fail } from './errors'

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
 /** Set for DocuSign, whose reports also say when an open envelope runs out there and why a closed one ended. */
 provider?: 'DocuSign'; expires?: string; reason?: string
 /** Which import of this document it is, after the first. Rows with the same updated date are told apart by it, also after a restore. */
 later?: number
 manual: boolean; certificate: boolean; note?: string } & Partial<Record<typeof dates[number], string>>
type Issue = { line: number | null; title: string; code: string; message: string }

export function isPandadocReport(file: UploadedDocument) {
 if (!/\.csv$/i.test(file.filename)) return false
 const heading = Buffer.from(file.bytes.subarray(0, 4000)).toString('utf8').split(/\r?\n/)[0]
 return [columns.title, columns.status, columns.url, dateColumn('created')].every(name => heading.includes(name))
}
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
// The download writes a title as a file name: some characters become _, and a repeated name gets a number.
const named = (text: string) => text.normalize('NFC').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().toLowerCase()

/** PandaDoc's report, or DocuSign's, with the PDFs that belong to it. The time zone reads DocuSign's dates, which name none. */
export async function reportedDocuments(files: UploadedDocument[], given: Record<string, string>, moveinId: string, folderOwner: string | undefined,
 earlier: { id: string; hasFile: number; offer: RetainedOffer | null }[], zone: string) {
 const oldestFirst = earlier.flatMap(row => row.offer ?? []).sort((a, b) => (a.updated ?? '').localeCompare(b.updated ?? '') || (a.later ?? 0) - (b.later ?? 0))
 const here = { rows: new Set(earlier.map(row => row.offer?.rowId)), pdfs: new Set(earlier.map(row => row.id)), last: new Map(oldestFirst.map(offer => [offer.documentId, offer])),
  files: new Set(earlier.flatMap(row => row.hasFile && row.offer ? [row.offer.documentId] : [])), certified: new Set(earlier.flatMap(row => row.offer?.certificate ? [row.offer.documentId] : [])) }
 const reports = files.filter(isPandadocReport), envelopes = files.filter(isDocusignReport), texts = new Map<string, string>(), product = envelopes.length ? 'DocuSign' : 'PandaDoc'
 if (reports.length && envelopes.length) fail('two_products', 409, 'These files hold a PandaDoc report and a DocuSign report. Use one move-in for each.')
 const prepared = await documentSource(files.filter(file => !reports.includes(file) && !envelopes.includes(file)), {}, moveinId, undefined, folderOwner, texts)
 const issues: Issue[] = [], offers = new Map<string, { offer: RetainedOffer; fields: Record<string, string>; line: number; source: string }>()
 const notes = Object.fromEntries(Object.entries(given).filter(([key]) => key.startsWith('note:')).map(([key, note]) => [key.slice(5), note]))
 const choices = Object.fromEntries(Object.entries(given).filter(([key]) => !key.startsWith('note:')))
 let sourceRows = 0, repeated = 0
 // A note stays with its document until the document moves on.
 const waits = (text: string) => /^waiting/i.test(text), paid = (text: string) => /^paid$/i.test(text)
 const noteFor = (documentId: string, state: OfferState, status: string) => {
  const last = here.last.get(documentId)
  return notes[documentId] ?? (last && last.state === state && waits(last.status) === waits(status) && paid(last.status) === paid(status) ? last.note : undefined)
 }
 const latest = (documentId: string) => here.last.has(documentId) ? Math.max(...oldestFirst.map(offer => offer.documentId === documentId ? offer.later ?? 0 : 0)) : undefined
 if (envelopes.length) {
  const read = docusignEnvelopes(envelopes, zone, noteFor, latest, documentId => here.last.get(documentId))
  for (const [id, entry] of read.offers) offers.set(id, entry)
  issues.push(...read.issues); sourceRows = read.sourceRows; repeated = read.repeated
 }
 for (const file of reports) {
  const parsed = parseBusinessCsv(Buffer.from(file.bytes).toString('utf8'), ',')
  for (const name of [...Object.values(columns), ...dates.map(dateColumn)]) if (!parsed.headers.includes(name)) fail('invalid_pandadoc_report', 400, `${file.filename} has no “${name}” column. Export the full documents report as CSV.`)
  for (const row of parsed.rows) {
   sourceRows++
   const fields = Object.fromEntries(parsed.headers.map((header, i) => [header, row.cells[i]])), cell = (name: string) => fields[name].trim()
   const title = cell(columns.title), status = cell(columns.status), state = states[status.toLowerCase()] ?? 'unknown', total = cell(columns.total)
   const issue = (code: string, message: string) => issues.push({ line: row.line, title, code, message })
   const documentId = /([A-Za-z0-9_-]+)\/?(?:\?.*)?$/.exec(cell(columns.url))?.[1] || 'row-' + sha256(title + cell(dateColumn('created'))).slice(0, 22)
   const note = noteFor(documentId, state, status), last = latest(documentId)
   const offer: RetainedOffer = { documentId, rowId: sha256(canonicalJson({ pandadoc: documentId, fields, ...(note ? { note } : {}) })), state, status, title, cents: total ? readCents(total) : null,
    currency: cell(columns.currency).toUpperCase(), recipients: people(cell(columns.recipients)), manual: /^(yes|true)$/i.test(cell(columns.manual)), certificate: false,
    ...(note ? { note } : {}), ...(last === undefined ? {} : { later: last + 1 }) }
   const before = offers.get(documentId)
   if (before) {
    if (before.fields[dateColumn('created')] !== fields[dateColumn('created')]) fail('invalid_pandadoc_report', 400, `Lines ${before.line} and ${row.line} of ${file.filename} are different documents with the same Document URL. Export the report again.`)
    repeated++
    if (before.offer.rowId === offer.rowId) continue
   }
   for (const name of dates) {
    const text = cell(dateColumn(name)), at = text ? instant(text) : null
    if (at) offer[name] = at
    else if (text) issue('date_unreadable', `${dateColumn(name)} is “${text}”. It is kept as written and not used as a date.`)
   }
   if (before && (before.offer.updated ?? '') >= (offer.updated ?? '')) continue
   if (total && offer.cents === null) issue('amount_unreadable', `The total “${total}” cannot be read as money. It is kept as written and left out of the sums.`)
   if (offer.cents !== null && !isCurrency(offer.currency)) issue('currency_unknown', `The total is in “${offer.currency}”, which Platter does not price in. It is kept as history.`)
   if (state === 'unknown') issue('unknown_status', `PandaDoc status “${status}” is not one Platter knows. Treat it as still with the buyer until you have looked.`)
   if (/^scheduled$/i.test(status)) issue('sends_itself', 'PandaDoc will send this on its own date. Cancel it there, or leave it there and do not send it from Platter.')
   if (state === 'open' && !offer.recipients.some(person => person.email)) issue('no_recipient_email', 'The report names no email for this open offer, so Platter cannot warn about a second offer by email. Add a note with the address.')
   offers.set(documentId, { offer, fields, line: row.line, source: file.filename })
  }
 }
 for (const id of Object.keys(notes)) if (!offers.has(id)) fail('invalid_report_choice', 409, 'note: names a document that is not in this report: ' + id)

 // Match each PDF to its row by name, then by what is written in it.
 const certificate = (pdf: { signatureEvidence: { kind: string }[] }) => pdf.signatureEvidence.some(evidence => evidence.kind === 'certificate')
 // DocuSign writes the envelope's ID into the PDF, which is surer than a name.
 const inside = new Map(envelopes.length ? [...texts].map(([id, text]) => [id, envelopeKey(text)]) : []), holds = (id: string, documentId: string) => Boolean(inside.get(id)?.includes(envelopeKey(documentId))), claimed = new Set([...offers.keys()].flatMap(documentId => [...inside.keys()].filter(id => holds(id, documentId))))
 const rows = [...offers.values()].map(entry => ({ ...entry, id: entry.offer.rowId, pdf: null as string | null,
  candidates: envelopes.length && prepared.documents.some(pdf => holds(pdf.id, entry.offer.documentId)) ? prepared.documents.filter(pdf => holds(pdf.id, entry.offer.documentId)).map(pdf => pdf.id) : prepared.documents.filter(pdf => !claimed.has(pdf.id)).filter(pdf => { const stem = named(pdf.filename.split('/').at(-1)!.replace(/\.pdf$/i, '')); return [named(pdf.title), stem, stem.replace(/ \(\d+\)$/, '')].includes(named(entry.offer.title)) }).map(pdf => pdf.id) }))
 for (const [rowId, pdf] of Object.entries(choices)) {
  const row = rows.find(row => row.id === rowId)
  if (!row || pdf !== 'unmapped' && !row.candidates.includes(pdf)) fail('invalid_report_choice', 409, 'Choose a PDF offered for a row of this report')
  if (pdf !== 'unmapped' && rows.some(other => other.pdf === pdf)) fail('duplicate_report_choice', 409, 'Each PDF belongs to one row. Mark the other row unmapped.')
  row.pdf = pdf === 'unmapped' ? null : pdf
 }
 const score = (row: typeof rows[number], id: string) => {
  const text = texts.get(id) ?? '', pdf = prepared.documents.find(pdf => pdf.id === id)!
  return (text.includes(row.offer.documentId) ? 8 : 0) + (row.offer.recipients.some(person => person.email && text.toLowerCase().includes(person.email)) ? 4 : 0) + (certificate(pdf) === (row.offer.state === 'signed' && !row.offer.manual) ? 2 : 0)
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
 const values = rows.filter(row => !unchanged.includes(row)).map(row => {
  const pdf = prepared.documents.find(pdf => pdf.id === row.pdf), { offer } = row, flag = (code: string, message: string) => issues.push({ line: row.line, title: offer.title, code, message })
  offer.certificate = Boolean(pdf && certificate(pdf))
  if (['open', 'signed'].includes(offer.state) && !pdf && !ambiguous.includes(row) && !here.files.has(offer.documentId)) flag(offer.state + '_without_pdf', 'No PDF for this document is in the uploads. Its row is kept. Download the PDF from ' + product + ' while the account is open.')
  if (offer.state === 'signed' && (pdf || here.files.has(offer.documentId)) && !offer.certificate && !here.certified.has(offer.documentId)) flag('signed_without_certificate', offer.manual ? 'Closed by hand in PandaDoc, which makes no certificate then. Keep the paper or email that shows the agreement.' : 'The PDF has no signature certificate. It may have been downloaded before the last signature. Download it again.')
  if (offer.state === 'open' && offer.certificate) flag('pdf_disagrees', 'The report says this is open but its PDF has a signature certificate. Export the report again.')
  const stored = pdf && !here.pdfs.has(pdf.id) ? { ...pdf, signatureEvidence: pdf.signatureEvidence.filter(evidence => evidence.kind === 'certificate') }
   : { id: row.id, sha256: '', filename: '', pages: 0, signatureEvidence: [], sources: [row.source] }
  return { ...stored, title: offer.title, client: offer.recipients[0]?.name ?? '', date: (offer.completed ?? offer.sent ?? offer.created ?? '').slice(0, 10),
   disposition: offer.state === 'signed' ? 'retained-agreement' : offer.state === 'closed' ? 'closed-document' : 'held-open-document', offer, report: row.fields }
 })
 const loose = prepared.documents.filter(pdf => !here.pdfs.has(pdf.id) && !rows.some(row => row.pdf === pdf.id) && !ambiguous.some(row => row.candidates.includes(pdf.id)))
  .map(pdf => ({ ...pdf, signatureEvidence: pdf.signatureEvidence.filter(evidence => evidence.kind === 'certificate'), disposition: certificate(pdf) ? 'retained-agreement' : 'held-open-document', report: null }))
 for (const pdf of loose) issues.push({ line: null, title: pdf.title, code: 'pdf_without_row', message: 'No report row fits this PDF, so its status is unknown. It is kept with what the PDF shows.' })

 const totals: Record<string, { documents: number; withoutTotal: number; amounts: Record<string, { documents: number; cents: number }> }> = {}
 for (const { offer } of rows) {
  const total = totals[offer.state] ??= { documents: 0, withoutTotal: 0, amounts: {} }
  total.documents++
  if (offer.cents === null) { total.withoutTotal++; continue }
  const amount = total.amounts[offer.currency] ??= { documents: 0, cents: 0 }
  amount.documents++; amount.cents += offer.cents
 }
 const documents = [...values, ...loose], arrived = documents.filter(document => document.disposition === 'retained-agreement').length
 const report = { ...prepared.report, provider: product.toLowerCase(), reportColumns: [...new Set(rows.flatMap(row => Object.keys(row.fields)))], arrived, held: documents.length - arrived + ambiguous.length, unmapped: prepared.report.unmappedItems.length,
  sourceRows, repeatedRows: repeated, unchangedRows: unchanged.length, totals, issues,
  rows: rows.map(row => ({ id: row.id, source: row.source, line: row.line, title: row.offer.title, client: row.offer.recipients[0]?.name ?? '', date: row.offer.created?.slice(0, 10) ?? '', fields: row.fields, candidates: row.candidates, selected: row.pdf, requiresChoice: ambiguous.includes(row) })),
  notes: ['The report says what is signed, open, closed or still a draft. A certificate page in a PDF is source evidence, not a validated signature.', `Every row is kept, with or without a PDF. Offers that are open in ${product} stay there: their links, reminders and payments are ${product}’s.`,
   envelopes.length ? 'The report names no time zone, so its dates are read in the workspace’s own. It leaves out amounts, deposits and due dates, comments, attachments and reminder settings. DocuSign records nothing about what was signed on paper or sent by email.'
    : 'The export leaves out who has already signed a half-signed document, deposits and due dates, comments, attachments, collected files and reminder settings.'] }
 const artifacts = [...prepared.source.artifacts.filter(artifact => artifact.name !== 'reviewed-report-choices.json')], put = (name: string, bytes: Uint8Array) => { artifacts.push({ name, sha256: sha256(bytes), size: bytes.length, original: { status: 'available', base64: Buffer.from(bytes).toString('base64') } }) }
 for (const file of reports) put('uploads/' + file.sha256 + '/' + file.filename, file.bytes)
 const reviewed = Buffer.from(canonicalJson({ choices: given, report }))
 put('reviewed-report-choices.json', reviewed)
 const source: SourceBundle = { artifacts, diagnostics: ambiguous.map(row => ({ severity: 'error', code: 'ambiguous_report', message: `Choose a PDF for “${row.offer.title}”`, location: { artifact: 'uploads/' + files.find(file => file.filename === row.source)!.sha256 + '/' + row.source, row: row.line } })),
  records: [...prepared.source.records.filter(record => record.kind === 'folders'), ...documents.map(document => {
   const paths = document.sources.map(name => name.includes(': ') ? name.slice(name.indexOf(': ') + 2).split('/').slice(0, -1).join('/') : '').filter(Boolean)
   const payload = { value: { ...document, moveinId, provider: product.toLowerCase(), ...(folderOwner ? { folderIds: [...new Set(paths.map(path => 'pd_folder_' + sha256(moveinId + ':' + path).slice(0, 40)))] } : {}) } } as unknown as Json
   return { namespace: documentNamespace, kind: 'documents', sourceId: document.id, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: document.sha256 || sha256(reviewed),
    location: { artifact: document.sha256 ? 'documents/' + document.sha256 + '.pdf' : 'reviewed-report-choices.json' } }
  })] }
 return { source, documents, report, canApply: documents.length > 0 && !ambiguous.length }
}
