import { Buffer } from 'node:buffer'
import { pricedRecord, promoteCatalog, recordSku } from '../catalog-import'
import { workspaceCurrency } from '../currency-setting'
import { localDate } from '../expiry-time'
import { need, type Actor } from '../model'
import { installationZone } from '../reports/report-state'
import { countStops, noStops } from '../stops'
import { canonicalJson, sha256, type D1ImportContext } from '../../modules/import-kit/src/d1/index.ts'
import { limitStatements, requestDatabase } from '../../modules/import-kit/src/d1/budget.ts'
import { businessImportCommand } from './business-import'
import { businessSource } from './business-source'
import { chunkBytes, documentImportCommand, importedOriginal, maxFileBytes, uploaded } from './document-import'
import { awaitingPayment, currentOffers, offerLine, offerLines } from './elsewhere'
import { importCommand } from './index'
import { offerTotals } from './offer-totals'
import { parseBusinessCsv } from './business-csv'
import { products, readingChoices, reportColumns, type DateOrder, type Product, type ReportColumn } from './old-product'
import { guides } from './steps'
import type { Bindings } from '../../auth.server'
import { mailOff } from '../../mail.server.mjs'
import { workspaceDefaults } from '../workspace'

// One path for an agent moving a company in. Each part runs the same reviewed imports the owner has on Import, for the
// owner this agent works for: preview, exact fingerprint, apply, journal, undo. Nothing here sends, charges or invites.
const kinds: Record<string, string> = { contacts: 'pandadoc-contacts', catalog: 'pandadoc-catalog', templates: 'pandadoc-template', documents: 'pandadoc-documents' }
// Qwilr's Pages CSV is told apart by its provider: its rows are kept beside plain exported documents.
const kindOf = (move: Move) => move.provider === 'qwilr' ? 'qwilr' : Object.keys(kinds).find(kind => kinds[kind] === move.kind)
type Move = { id: string; provider: string; kind: string; label: string; fingerprint: string | null; choices_json: string; report_json: string; job_id: string | null }
export type Review = { leaveOut?: number[]; units?: Record<string, string>; leaveUnpriced?: string[]; choices?: Record<string, string>; notes?: Record<string, string>
 sameAs?: Record<string, string>; columns?: Record<string, string>; dateOrder?: DateOrder; currency?: string }
/** The label an upload was given names its product. A report that was read names it better. */
const productOf = (move: Move): Product => {
 const read = move.kind === kinds.documents && JSON.parse(move.report_json || '{}').provider
 return products.find(product => product.toLowerCase() === read) ?? products.find(product => move.label.startsWith(product + ' ')) ?? 'PandaDoc'
}
const all = Number.MAX_SAFE_INTEGER

const reading = /^\s*SELECT\b/i
/** The import kit commits through its own database. Its writes have to pass the agent's live access check like any other. */
function guarded(db: D1Database, actor: Actor): D1Database {
 const known = new WeakMap<object, { statement: D1PreparedStatement; sql: string }>()
 const track = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
  const single = <T>(run: () => T) => { if (!reading.test(sql) && !/^\s*PRAGMA\b/i.test(sql)) throw new TypeError('A move-in writes in batches'); return run() }
  const tracked = { bind: (...values: unknown[]) => track(statement.bind(...values), sql), first: (...args: []) => single(() => statement.first(...args)), all: () => single(() => statement.all()) } as unknown as D1PreparedStatement
  known.set(tracked, { statement, sql })
  return tracked
 }
 const wrapped = { prepare: (sql: string) => track(db.prepare(sql), sql), batch(statements: D1PreparedStatement[]) {
  const members = statements.map(statement => known.get(statement)!)
  return members.every(member => reading.test(member.sql)) ? db.batch(members.map(member => member.statement)) : actor.batch!(members.map(member => member.statement))
 } } as unknown as D1Database
 // One request may run 1,000 statements. Stop an import between batches with room left for the checks around it.
 const counted = requestDatabase(wrapped as never)
 limitStatements({ storage: { database: counted } } as unknown as D1ImportContext, 900)
 return counted as unknown as D1Database
}
const ownerOf = (actor: Actor): Actor => ({ id: actor.id, email: actor.email, role: 'owner' })
async function moveOf(db: D1Database, actor: Actor, id: string) {
 const move = await db.prepare('SELECT * FROM p_document_moveins WHERE id=? AND owner_id=?').bind(id, actor.id).first<Move>()
 need(move && kindOf(move), 'Move-in not found. platter.movein.status lists them.', 404)
 return move
}
const allowed: Record<string, (keyof Review)[]> = { contacts: ['leaveOut', 'columns'], catalog: ['leaveOut', 'units', 'leaveUnpriced', 'columns'], templates: [], documents: ['choices', 'notes', 'sameAs', 'columns', 'dateOrder', 'currency'], qwilr: [] }
function reviewOf(move: Move, given: Review): Review {
 const kind = kindOf(move)!, from = productOf(move)
 const used = (Object.keys(given) as (keyof Review)[]).filter(key => given[key] !== undefined), wrong = used.filter(key => !allowed[kind].includes(key))
 need(!wrong.length, `${wrong.join(', ')} does not apply to ${kind}`)
 const extra = used.filter(key => ['columns', 'dateOrder', 'currency'].includes(key))
 need(!given.sameAs || from === 'Proposify', 'sameAs is for a documents table from Proposify, which has no ids. ' + from + '’s documents are known by theirs')
 need(!extra.length || from === 'Proposify' || kind !== 'documents' && from !== 'PandaDoc', `${extra.join(', ')} is for files whose layout is not known, such as a documents table from Proposify or a company’s own address book. ${from}’s own columns are read as they are`)
 if (kind === 'documents') for (const field of Object.keys(given.columns ?? {})) need((reportColumns as readonly string[]).includes(field), `${field} is not something a documents report is read for. Choose from: ${reportColumns.join(', ')}`)
 return Object.fromEntries(used.map(key => [key, given[key]]))
}

export async function moveinUpload(db: D1Database, actor: Actor, input: { id?: string; kind?: string; from?: Product; filename: string; size: number; sha256: string; position: number; base64: string }) {
 const guard = guarded(db, actor), owner = ownerOf(actor), bytes = Buffer.from(input.base64, 'base64')
 need(bytes.length > 0 && bytes.length <= maxFileBytes && bytes.toString('base64') === input.base64, 'Send 1 to 5,242,880 bytes of the file as base64')
 need(input.id || input.position === 0, 'Start a file at position 0')
 let id = input.id, kind = input.kind, from: Product = input.from ?? (kind === 'qwilr' ? 'Qwilr' : 'PandaDoc')
 // Qwilr's Pages CSV is the only report of its documents.
 if (from === 'Qwilr' && kind === 'documents') kind = 'qwilr'
 if (id) {
  const move = await moveOf(db, actor, id)
  need(!input.from || input.from === productOf(move), 'This move-in is from ' + productOf(move) + '. Start another for files from ' + input.from + '.', 409)
  kind = kindOf(move)!; from = productOf(move)
 }
 else {
  need(kind && (kinds[kind] || kind === 'qwilr'), 'Name the kind of file: ' + Object.keys(kinds).join(', '))
  need(kind !== 'qwilr' || from === 'Qwilr', 'Kind qwilr is the Pages CSV from Qwilr. For files from ' + from + ' choose ' + Object.keys(kinds).join(', '))
  id = (await documentImportCommand(guard, owner, 'document-import.create', kind === 'qwilr' ? { provider: 'qwilr', label: 'Qwilr pages' } : { kind: kinds[kind!], label: from + ' ' + kind }) as { id: string }).id
 }
 need(kind === 'documents' || kind === 'templates' || /\.csv$/i.test(input.filename), kind + ' is one CSV file')
 const file = { id, sha256: input.sha256 }, started = await documentImportCommand(guard, owner, 'document-import.upload-start', { ...file, filename: input.filename, size: input.size }) as { received: number; complete: boolean }
 let { received, complete } = started
 // A call that stopped partway left whole pieces. Sent again, it checks those bytes and goes on from where they end.
 for (let position = input.position, end = position + bytes.length; position < end && !complete;) {
  const next = Math.min(position + chunkBytes, end, position < received ? received : end)
  ;({ received } = await documentImportCommand(guard, owner, 'document-import.upload-chunk', { ...file, position, base64: bytes.subarray(position - input.position, next - input.position).toString('base64') }) as { received: number })
  position = next
 }
 if (received === input.size && !complete) complete = Boolean((await documentImportCommand(guard, owner, 'document-import.upload-finish', file) as { complete: boolean }).complete)
 return { id, kind, from, filename: input.filename, received, size: input.size, complete, next: complete ? 'Add the other files of this move-in with its id, or preview it.' : 'Send the bytes from ' + received + ' on, with this id.' }
}

const csvOf = async (db: D1Database, move: Move) => {
 const files = await uploaded(db, move.id)
 need(files.length === 1, 'This move-in reads one CSV file. Start another for a second file.', 409)
 return Buffer.from(files[0].bytes).toString('utf8')
}
const headings = (csv: string) => {
 const first = csv.replace(/^\uFEFF/, '').split(/\r?\n/)[0], delimiter = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0]
 return { delimiter, columns: parseBusinessCsv(csv, delimiter).headers }
}
async function people(db: D1Database, actor: Actor, move: Move, review: Review) {
 const csv = await csvOf(db, move), input = { kind: 'contacts', format: review.columns ? 'mapping' : 'pandadoc', csv, mapping: { delimiter: headings(csv).delimiter, ...(review.columns ? { columns: review.columns } : {}), companiesByName: true, ...(review.leaveOut?.length ? { leaveOut: review.leaveOut } : {}) } }
 const preview = await businessImportCommand(db, ownerOf(actor), 'business-import.preview', input) as any, source = businessSource(input).source
 const lines = new Map(source.records.map(record => [record.sourceId, record.location.row])), emails = JSON.stringify(preview.contacts.flatMap((c: any) => c.email ? [c.email.toLowerCase()] : []))
 const prior = Boolean(preview.existingJobId)
 const here = prior ? new Set() : new Set((await db.prepare(`SELECT lower(json_extract(data_json,'$.email')) AS email FROM p_contacts WHERE ${noStops} AND lower(json_extract(data_json,'$.email')) IN (SELECT value FROM json_each(?))`).bind(emails).all<{ email: string }>()).results.map(row => row.email))
 const suggested = new Map<number, string>()
 for (const problem of preview.diagnostics) if (problem.severity === 'error' && problem.location?.row) suggested.set(problem.location.row, problem.message)
 for (const contact of preview.contacts) if (contact.email && here.has(contact.email.toLowerCase())) suggested.set(lines.get(contact.id)!, 'A contact with this email is already here')
 const clientId = (email: string) => 'client_' + sha256(email).slice(0, 32)
 const reachable = preview.contacts.filter((c: any) => c.email).map((c: any) => ({ id: clientId(c.email.toLowerCase()), email: c.email.toLowerCase(), first: String(c.first_name ?? '').trim(), last: String(c.last_name ?? '').trim(), company: String(c.company_name ?? '').trim(), title: String(c.title ?? '').trim(),
  address: Object.values(c.billing_address && typeof c.billing_address === 'object' ? c.billing_address : {}).filter(Boolean).join(', ') }))
 // A client whose address was corrected here since keeps it, so the old address of the file makes no second client.
 const corrected = new Set((await db.prepare('SELECT id,lower(email) AS email FROM p_clients WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(reachable.map((person: any) => person.id))).all<{ id: string; email: string }>()).results.filter(row => row.id !== clientId(row.email)).map(row => row.id))
 const taken = new Set((await db.prepare('SELECT id,lower(email) AS email FROM p_clients WHERE lower(email) IN (SELECT value FROM json_each(?))').bind(emails).all<{ id: string; email: string }>()).results.filter(row => row.id !== clientId(row.email)).map(row => row.email))
 const clients = reachable.filter((person: any) => !taken.has(person.email) && !corrected.has(person.id)), cell = (text: string) => '"' + text.replaceAll('"', '""') + '"'
 const parts: string[] = []
 for (let start = 0; start < clients.length; start += 100) parts.push('client_id,name,email\n' + clients.slice(start, start + 100).map((person: any) => [person.id, person.company || [person.first, person.last].filter(Boolean).join(' ') || person.email, person.email].map(cell).join(',')).join('\n') + '\n')
 const fields = clients.map((person: any) => ({ id: person.id, fields: JSON.stringify({ contactName: [person.first, person.last].filter(Boolean).join(' '), firstName: person.first, lastName: person.last, ...(person.title ? { title: person.title } : {}), ...(person.address ? { address: person.address } : {}), custom: {} }) }))
 return { input, preview, parts, fields, clients, alreadyClients: reachable.length - clients.length, suggested: [...suggested].sort((a, b) => a[0] - b[0]).map(([line, reason]) => ({ line, reason })), fingerprint: sha256(canonicalJson({ contacts: preview.fingerprint, parts, fields })) }
}
async function prices(db: D1Database, actor: Actor, move: Move, review: Review) {
 const csv = await csvOf(db, move), mapping = { delimiter: headings(csv).delimiter, ...(review.columns ? { columns: review.columns } : {}),...(review.leaveOut?.length ? { leaveOut: review.leaveOut } : {}) }
 const input = { kind: 'catalog', format: productOf(move) !== 'DocuSign' ? productOf(move).toLowerCase() : review.columns ? 'mapping' : 'pandadoc', csv, mapping }
 const preview = await businessImportCommand(db, ownerOf(actor), 'business-import.preview', input, { allowUnfetched: true }) as any
 const currency = await workspaceCurrency(db), byId = new Map<string, any>(preview.catalog.map((record: any) => [record.id, record])), leave = new Set(review.leaveUnpriced ?? [])
 const existing = new Map((await db.prepare('SELECT lower(sku) AS sku,source_id FROM p_priced_catalog').all<{ sku: string; source_id: string | null }>()).results.map(row => [row.sku, row.source_id]))
 const priced: any[] = [], unpriced: { sku: string; name: string; price: string; reason: string }[] = [], seen = new Set<string>()
 for (const sku of [...leave, ...Object.keys(review.units ?? {})]) need(preview.catalog.some((record: any) => recordSku(record) === sku), 'No row of this file has the SKU ' + sku)
 for (const record of preview.catalog) {
  const sku = recordSku(record), key = sku.toLowerCase(), skip = (reason: string) => unpriced.push({ sku, name: record.name, price: [record.price, record.currency].filter(Boolean).join(' '), reason })
  if (leave.has(sku)) { skip('You left it out of the price list'); continue }
  if (seen.has(key)) { skip('Another row of this file has the same SKU'); continue }
  if (existing.has(key) && existing.get(key) !== record.id) { skip('A priced item with this SKU is already here'); continue }
  try {
   const { item, imagesLeft } = pricedRecord(record, byId, currency, 'each', '', review.units?.[sku])
   seen.add(key); priced.push({ sourceId: record.id, sku: item.sku, name: item.name, unitCents: item.unitCents, unit: item.unit, every: item.defaultRecurrence, ...(imagesLeft ? { imagesNotCarried: imagesLeft } : {}), ...(record.package ? { package: true } : {}) })
  } catch (error) { if (!(error as { status?: number }).status) throw error; skip((error as Error).message) }
 }
 return { input, preview, currency, priced, unpriced, fingerprint: sha256(canonicalJson({ catalog: preview.fingerprint, currency, priced })) }
}
const choicesOf = (move: Move, review: Review) => ({ ...(productOf(move) === 'Proposify' ? readingChoices({ product: 'Proposify', columns: (review.columns ?? {}) as Partial<Record<ReportColumn, string>>, dateOrder: review.dateOrder, currency: review.currency }) : {}), ...review.choices, ...Object.fromEntries(Object.entries(review.notes ?? {}).map(([id, note]) => ['note:' + id, note])), ...Object.fromEntries(Object.entries(review.sameAs ?? {}).map(([id, known]) => ['same:' + id, known])) })
const messages = (diagnostics: any[], severity: string) => {
 const found = new Map<string, { message: string; lines: number[]; count: number }>()
 for (const entry of diagnostics) if (entry.severity === severity) {
  const group = found.get(entry.code) ?? { message: entry.message, lines: [] as number[], count: 0 }
  group.count++
  if (entry.location?.row && group.lines.length < 50) group.lines.push(entry.location.row)
  found.set(entry.code, group)
 }
 return [...found].map(([code, group]) => ({ code, ...group }))
}

export async function moveinPreview(db: D1Database, actor: Actor, id: string, given: Review) {
 const move = await moveOf(db, actor, id), kind = kindOf(move)!, from = productOf(move), review = reviewOf(move, given), base = { id, kind, from }
 need(!move.fingerprint, 'This move-in was applied, or is part way. platter.movein.status shows it.', 409)
 // What a column holds is for whoever knows the file to say, so the headings come back first.
 if (!review.columns && (kind === 'contacts' && !['PandaDoc', 'DocuSign'].includes(from) || kind === 'documents' && from === 'Proposify')) {
  const reports = (await uploaded(db, id)).filter(file => /\.csv$/i.test(file.filename))
  if (reports.length) return { ...base, canApply: false, files: reports.map(file => ({ filename: file.filename, columns: headings(Buffer.from(file.bytes).toString('utf8')).columns })),
   next: 'Look at the file, then preview again with columns: for each of ' + (kind === 'contacts' ? 'first_name, last_name, email, company_name, phone and title' : reportColumns.join(', ')) + ' that the file has, the exact heading of its column.' + (kind === 'documents' ? ' Give dateOrder for days written in numbers and currency when no column says it.' : '') }
 }
 if (kind === 'contacts') {
  const { preview, clients, alreadyClients, suggested, fingerprint } = await people(db, actor, move, review)
  return { ...base, canApply: preview.canApply, ...(preview.canApply ? { fingerprint } : {}), rows: preview.report.sourceRows, contacts: preview.contacts.length, companies: preview.companies.length,
   clients: { new: clients.length, alreadyHere: alreadyClients, withoutEmail: preview.contacts.filter((c: any) => !c.email).length }, problems: messages(preview.diagnostics, 'error'), warnings: messages(preview.diagnostics, 'warning'),
   ...(suggested.length ? { suggestedLeaveOut: suggested, next: 'Look at these lines. Preview again with leaveOut naming the lines that are not people to keep. The file itself is kept whole.' } : {}) }
 }
 if (kind === 'catalog') {
  const { preview, currency, priced, unpriced, fingerprint } = await prices(db, actor, move, review)
  return { ...base, canApply: preview.canApply, ...(preview.canApply ? { fingerprint } : {}), rows: preview.report.sourceRows, currency, priced, unpriced, pricedTotalCents: priced.reduce((sum, item) => sum + item.unitCents, 0),
   problems: messages(preview.diagnostics, 'error'), warnings: messages(preview.diagnostics, 'warning'), note: 'Every row is kept as a record. Only priced rows can go on a new proposal. No image is fetched.' + (preview.catalog.some((record: any) => !String(record.sku ?? '').trim()) ? ' A row without a SKU gets one from its name.' : '') + (from === 'Proposify' ? ' Whether a fee is optional or its quantity can be changed is kept in the record. Say it again on each proposal.' : '') }
 }
 const preview = await documentImportCommand(db, ownerOf(actor), 'document-import.preview', { id, choices: choicesOf(move, review) }) as any, { report } = preview
 if (kind === 'templates') return { ...base, canApply: preview.canApply, ...(preview.canApply ? { fingerprint: preview.fingerprint } : {}), currency: await workspaceCurrency(db), alreadyImported: report.skipped,
  templates: report.outputs.map((output: any) => ({ id: output.id, title: output.title, needsPrice: output.needsPrice, totalCents: output.options[0]?.cents ?? null,
   lines: (output.options[0]?.tables ?? []).flatMap((table: any) => table.lines).map((line: any) => ({ name: line.name, quantity: line.quantity, unitPrice: line.unitPrice, inPriceList: Boolean(line.catalogId) })) })), notCarried: report.unmappedItems, notes: report.notes }
 if (kind === 'qwilr') return { ...base, canApply: preview.canApply, ...(preview.canApply ? { fingerprint: preview.fingerprint } : {}), rows: report.totalRows, records: preview.documents.length, changed: report.changedPages, totals: offerTotals(offersOf(preview.documents)),
  pages: preview.documents.map((page: any) => ({ documentId: page.pageId, title: page.title, status: page.status, ...(page.previousStatus ? { before: page.previousStatus } : {}), totalCents: page.offer?.cents ?? null, currency: page.currency, template: !page.offer })),
  problems: report.issues.slice(0, 200).map((issue: any) => ({ line: issue.location.row, code: issue.code, message: issue.message })), problemCount: report.issues.length, leftOut: report.omittedColumns, notes: qwilrNotes,
  ...(preview.documents.length ? {} : { next: 'Nothing here is new. Every page was brought over before and no offer changed.' }) }
 const files = new Map(preview.documents.map((document: any) => [document.id, document]))
 // A note is given by document id, and not every report prints one. These are the offers a note is most often about.
 const unfinished = preview.documents.filter((document: any) => document.offer && (['open', 'unknown'].includes(document.offer.state) || awaitingPayment(document)))
  .map(({ title, offer }: any) => ({ documentId: offer.documentId, title, status: offer.status, ...(offer.client ? { client: offer.client } : {}), ...(offer.note ? { note: offer.note } : {}) }))
 return { ...base, from: products.find(product => product.toLowerCase() === report.provider) ?? from, canApply: preview.canApply, ...(preview.canApply ? { fingerprint: preview.fingerprint } : {}), rows: report.sourceRows ?? 0, repeatedRows: report.repeatedRows ?? 0, unchangedRows: report.unchangedRows ?? 0, totals: report.totals ?? null, records: preview.documents.length,
  pdfs: { repeated: report.duplicateDocuments, notRead: report.unmappedItems }, ...(unfinished.length ? { unfinishedThere: unfinished } : {}), problems: (report.issues ?? []).slice(0, 200), problemCount: report.issues?.length ?? 0,
  chooseFor: report.rows.filter((row: any) => row.requiresChoice).map((row: any) => ({ rowId: row.id, title: row.title, client: row.client, pdfs: row.candidates.map((pdf: string) => ({ id: pdf, filename: (files.get(pdf) as any)?.filename ?? null })) })), notes: report.notes,
  ...(report.sourceRows === undefined ? { next: 'Upload ' + from + '’s ' + (from === 'DocuSign' ? 'Envelope Report' : 'documents report') + ' (CSV) to this move-in too. Without it nothing says which PDFs are signed, open or closed.' } : !preview.documents.length ? { next: 'Nothing here is new. Every row and PDF was brought over before.' } : {}) }
}

type Saved = { review: Review; expected: Record<string, unknown>; jobs: string[] }
const waiting = (error: unknown) => (error as { code?: string }).code === 'import_request_limit' || (error as Error).message === 'IMPORT_D1_REQUEST_LIMIT'
export async function moveinApply(db: D1Database, actor: Actor, id: string, fingerprint: string, given: Review) {
 const move = await moveOf(db, actor, id), kind = kindOf(move)!, guard = guarded(db, actor), owner = ownerOf(actor)
 need(!move.fingerprint || move.fingerprint === fingerprint, 'This move-in was applied from another preview. platter.movein.status shows it.', 409)
 need(!move.fingerprint || !await undone(db, move, 'undoing'), 'This move-in was taken back. Upload the files again to start a new one.', 409)
 let done = false, saved: Saved = move.fingerprint && move.report_json !== '{}' ? JSON.parse(move.report_json) : undefined
 const freeze = (review: Review, expected: Record<string, unknown>) => {
  saved = { review, expected, jobs: [] }
  return guard.batch([guard.prepare('INSERT INTO ik_d1_assertions(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM p_document_moveins WHERE id=? AND owner_id=? AND fingerprint IS NULL) THEN 1 ELSE 0 END').bind(id, actor.id),
   guard.prepare('UPDATE p_document_moveins SET fingerprint=?,report_json=? WHERE id=?').bind(fingerprint, JSON.stringify(saved), id)])
 }
 const job = async (work: Promise<unknown>) => {
  const { job } = await work as { job: { id: string; state: string } }
  if (!saved.jobs.includes(job.id)) {
   saved.jobs.push(job.id)
   await guard.batch([guard.prepare('UPDATE p_document_moveins SET report_json=?,job_id=COALESCE(job_id,?) WHERE id=?').bind(JSON.stringify(saved), job.id, id)])
  }
  return job.state === 'completed'
 }
 const stale = 'The file, your choices or the records here changed since the preview. Preview again and look before applying.'
 try {
  if (kind === 'contacts') {
   const review = saved?.review ?? reviewOf(move, given), plan = await people(guard, actor, move, review)
   if (!move.fingerprint) {
    need(plan.fingerprint === fingerprint, stale, 409); need(plan.preview.canApply, 'Resolve the problems in the preview first', 409)
    await freeze(review, { contacts: plan.preview.contacts.length, companies: plan.preview.companies.length, clients: plan.clients.length })
   }
   done = await job(businessImportCommand(guard, owner, 'business-import.apply', { ...plan.input, fingerprint: plan.preview.fingerprint }, {}, all))
   for (const csv of plan.parts) {
    if (!done) break
    const { fingerprint } = await importCommand(guard, owner, 'import.preview', { csv }) as { fingerprint: string }
    done = await job(importCommand(guard, owner, 'import.apply', { csv, fingerprint }, all))
   }
   // Templates greet a person by first name. The three-column client import has no place for it.
   if (done && plan.fields.length) await guard.batch([guard.prepare("UPDATE p_clients SET variable_fields=(SELECT json_extract(value,'$.fields') FROM json_each(?1) WHERE json_extract(value,'$.id')=p_clients.id) WHERE version=1 AND COALESCE(variable_fields,'{}')='{}' AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?1))").bind(JSON.stringify(plan.fields))])
  } else if (kind === 'catalog') {
   const review = saved?.review ?? reviewOf(move, given), plan = await prices(guard, actor, move, review)
   if (!move.fingerprint) {
    need(plan.fingerprint === fingerprint, stale, 409); need(plan.preview.canApply, 'Resolve the problems in the preview first', 409)
    await freeze(review, { items: plan.preview.catalog.length, priced: plan.priced.length, pricedTotalCents: plan.priced.reduce((sum, item) => sum + item.unitCents, 0), currency: plan.currency })
   }
   done = await job(businessImportCommand(guard, owner, 'business-import.apply', { ...plan.input, fingerprint: plan.preview.fingerprint }, { allowUnfetched: true }, all))
   if (done) {
    const priced = new Set((await guard.prepare('SELECT source_id FROM p_priced_catalog WHERE source_id IS NOT NULL').all<{ source_id: string }>()).results.map(row => row.source_id)), left = plan.priced.map(item => item.sourceId).filter(source => !priced.has(source))
    for (let start = 0; start < left.length; start += 50) {
     const request = { itemIds: left.slice(start, start + 50), fallbackUnit: 'each', units: review.units ?? {} }, { fingerprint } = await promoteCatalog(guard, owner, request, false) as { fingerprint: string }
     await promoteCatalog(guard, owner, { ...request, fingerprint }, true)
    }
   }
  } else {
   const choices = move.fingerprint ? JSON.parse(move.choices_json) : choicesOf(move, reviewOf(move, given))
   const { job } = await documentImportCommand(guard, owner, 'document-import.apply', { id, fingerprint, choices }, all) as { job: { state: string } }
   done = job.state === 'completed'
  }
 } catch (error) { if (!waiting(error)) throw error; done = false }
 return { id, kind, done, ...(done ? { proof: await proof(db, await moveOf(db, actor, id)) } : { next: 'Part of it is in. Call platter.movein.apply again with the same id and fingerprint and a new idempotency_key until done is true.' }) }
}

const jobsOf = (move: Move): string[] => ['contacts', 'catalog'].includes(kindOf(move)!) ? JSON.parse(move.report_json).jobs ?? [] : move.job_id ? [move.job_id] : []
/** Taken back in full, or, with `undoing`, at least begun to be. */
async function undone(db: D1Database, move: Move, begun?: 'undoing') {
 if (await db.prepare('SELECT 1 FROM p_pandadoc_moves WHERE id=? AND undone=1').bind(move.id).first()) return true
 const states = (await db.prepare('SELECT state FROM ik_jobs WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(jobsOf(move))).all<{ state: string }>()).results.map(row => row.state)
 return begun ? states.some(state => ['undoing', 'undone'].includes(state)) : states.length > 0 && states.every(state => state === 'undone')
}

export async function moveinUndo(db: D1Database, actor: Actor, id: string) {
 const move = await moveOf(db, actor, id), kind = kindOf(move)!, guard = guarded(db, actor), owner = ownerOf(actor)
 need(move.fingerprint, 'Nothing was applied, so there is nothing to undo', 409)
 let done = true
 try {
  if (kind === 'contacts' || kind === 'catalog') {
   const { jobs } = JSON.parse(move.report_json) as Saved
   if (kind === 'catalog') {
    const mine = "source_id IN (SELECT target_id FROM ik_provenance WHERE job_id IN (SELECT value FROM json_each(?)) AND target_kind='catalog')", used = (table: string, column: string) => `NOT EXISTS(SELECT 1 FROM ${table},json_tree(${table}.${column}) j WHERE j.key='catalogId' AND j.value IN (SELECT id FROM p_priced_catalog WHERE ${mine}))`
    const list = JSON.stringify(jobs), free = await guard.prepare(`SELECT NOT EXISTS(SELECT 1 FROM p_priced_catalog WHERE version<>1 AND ${mine}) AND ${used('p_revisions', 'snapshot')} AND ${used('p_personal_templates', 'snapshot')} AS ok`).bind(list, list, list).first<{ ok: number }>()
    need(free?.ok, 'A proposal, template or later price change uses this price list, so it stays. Nothing was undone.', 409)
    await guard.batch([guard.prepare(`DELETE FROM p_priced_catalog WHERE version=1 AND ${mine}`).bind(list)])
   }
   if (kind === 'contacts') {
    const made = "SELECT target_id FROM ik_provenance WHERE job_id IN (SELECT value FROM json_each(?)) AND target_kind='clients' AND reversed=0", list = JSON.stringify(jobs)
    const free = await guard.prepare(`SELECT NOT EXISTS(SELECT 1 FROM p_proposals WHERE client_id IN (${made})) AND NOT EXISTS(SELECT 1 FROM p_clients WHERE version<>1 AND id IN (${made})) AS ok`).bind(list, list).first<{ ok: number }>()
    need(free?.ok, 'A proposal or later edit uses these clients, so they stay. Nothing was undone.', 409)
   }
   for (const [index, job] of [...jobs].reverse().entries()) {
    const command = kind === 'contacts' && index < jobs.length - 1 ? importCommand(guard, owner, 'import.undo', { id: job }, all) : businessImportCommand(guard, owner, 'business-import.undo', { id: job }, {}, all)
    if ((await command as { job: { state: string } }).job.state !== 'undone') { done = false; break }
   }
  } else done = (await documentImportCommand(guard, owner, 'document-import.undo', { id }, all) as { job: { state: string } }).job.state === 'undone'
 } catch (error) { if (!waiting(error)) throw error; done = false }
 return { id, kind, done, next: done ? 'The records this move-in added are gone. The uploaded originals and the journal stay.' : 'Call platter.movein.undo again with a new idempotency_key until done is true.' }
}

/** What is really here now, read from the records themselves, beside what the reviewed file held. */
async function proof(db: D1Database, move: Move) {
 const kind = kindOf(move)!, equal = (expected: Record<string, unknown>, here: Record<string, unknown>) => ({ expected, here, equal: canonicalJson(expected as never) === canonicalJson(here as never) })
 if (kind === 'contacts' || kind === 'catalog') {
  const { expected, jobs } = JSON.parse(move.report_json) as Saved, count = async (target: string, table: string) => Number(await db.prepare(`SELECT COUNT(*) AS n FROM ik_provenance p JOIN ${table} t ON t.id=p.target_id WHERE p.job_id IN (SELECT value FROM json_each(?)) AND p.target_kind=? AND p.reversed=0`).bind(JSON.stringify(jobs), target).first('n'))
  if (kind === 'contacts') return equal(expected, { contacts: await count('contacts', 'p_contacts'), companies: await count('companies', 'p_companies'), clients: await count('clients', 'p_clients') })
  const priced = await db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(unit_cents),0) AS cents FROM p_priced_catalog WHERE source_id IN (SELECT target_id FROM ik_provenance WHERE job_id IN (SELECT value FROM json_each(?)) AND target_kind='catalog' AND reversed=0)").bind(JSON.stringify(jobs)).first<{ n: number; cents: number }>()
  return equal(expected, { items: await count('catalog', 'p_catalog_items'), priced: priced!.n, pricedTotalCents: priced!.cents, currency: await workspaceCurrency(db) })
 }
 const report = JSON.parse(move.report_json)
 if (kind === 'qwilr') {
  const stored = (await db.prepare("SELECT data_json FROM p_imported_documents WHERE json_extract(data_json,'$.moveinId')=?").bind(move.id).all<{ data_json: string }>()).results.map(row => JSON.parse(row.data_json))
  return equal({ pages: report.retainedPages, totals: report.totals ?? {} }, { pages: stored.length, totals: offerTotals(offersOf(stored)) })
 }
 if (kind === 'templates') {
  const outputs = report.outputs.filter((output: any) => output.kind === 'template'), rows = (await db.prepare('SELECT snapshot FROM p_personal_templates WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(outputs.map((output: any) => output.id))).all<{ snapshot: string }>()).results.map(row => JSON.parse(row.snapshot))
  const cents = (list: any[]) => list.reduce((sum, entry) => sum + (entry.options[0]?.cents ?? 0), 0)
  return equal({ templates: outputs.length, totalCents: cents(outputs) }, { templates: rows.length, totalCents: cents(rows) })
 }
 // Counted again from the stored records, whichever move-in brought each row.
 const stored = (await db.prepare("SELECT json_extract(data_json,'$.offer') AS offer FROM p_imported_documents WHERE json_extract(data_json,'$.offer.rowId') IN (SELECT value FROM json_each(?)) GROUP BY json_extract(data_json,'$.offer.rowId')").bind(JSON.stringify(report.rows.map((row: any) => row.id))).all<{ offer: string }>()).results.map(row => JSON.parse(row.offer))
 return equal(report.totals ?? {}, offerTotals(stored))
}
const offersOf = (documents: any[]) => documents.flatMap(document => document.offer ?? [])

const qwilrNotes = ['A total is what Qwilr calls the page value, or the accepted total. The accepted total includes tax, and a page value may not. The CSV does not split it into one-time and repeating parts, so a sum of totals is neither work sold nor monthly income. It gives no acceptance date either: read these in the page’s PDF or ask the owner.',
 'The CSV names a buyer only on accepted pages. Compare every open page with the client list yourself before you prepare an offer.', 'No client, price, template or PDF comes with this file.']
export async function moveinStatus(db: D1Database, actor: Actor, input: { from?: Product } = {}) {
 const count = (sql: string) => db.prepare('SELECT COUNT(*) AS n FROM ' + sql).first<number>('n')
 const moves = (await db.prepare("SELECT * FROM p_document_moveins WHERE owner_id=? AND (kind IN (SELECT value FROM json_each(?)) OR provider='qwilr') ORDER BY rowid").bind(actor.id, JSON.stringify(Object.values(kinds))).all<Move>()).results
 const files = (await db.prepare('SELECT movein_id,filename,size,received,complete,sha256 FROM p_document_uploads').all<any>()).results
 const listed = []
 for (const move of moves) {
  const kind = kindOf(move)!, gone = Boolean(move.fingerprint) && await undone(db, move)
  const shown = move.fingerprint && !gone ? await proof(db, move) : undefined
  listed.push({ id: move.id, kind, from: productOf(move), state: !move.fingerprint ? 'collecting files' : gone ? 'undone' : shown!.equal ? 'complete' : 'not equal yet', files: files.filter(file => file.movein_id === move.id).map(({ filename, size, received, complete, sha256 }) => ({ filename, size, received, complete: Boolean(complete), sha256 })), ...(move.fingerprint ? { fingerprint: move.fingerprint } : {}), ...(shown ? { proof: shown } : {}) })
 }
 const from = input.from ?? (moves.length ? productOf(moves.at(-1)!) : 'PandaDoc')
 const offers = await currentOffers(db), open = offers.filter(entry => ['open', 'unknown'].includes(entry.offer.state)), drafts = offers.filter(entry => entry.offer.state === 'draft')
 return { workspaceCurrency: await workspaceCurrency(db), timeZone: await installationZone(db),
  here: { clients: await count('p_clients'), contacts: await count('p_contacts WHERE ' + noStops), askedNotToBeEmailed: await countStops(db), catalogRecords: await count('p_catalog_items'), pricedItems: await count('p_priced_catalog'), templates: await count('p_personal_templates'), retainedDocuments: offerTotals(offers.map(entry => entry.offer)) },
  moveIns: listed, openElsewhere: await offerLines(db, open), paymentDueThere: offers.filter(awaitingPayment).map(offerLine), notSentThere: drafts.map(offerLine), from, ...guides[from], otherProducts: products.filter(product => product !== from) }
}
/** What an offer made here does by itself, known before the first one goes out. */
export async function newOffers(env: Bindings) {
 const { expiryDays } = await workspaceDefaults(env.DB), off = mailOff(env)
 return { closeAfterDays: expiryDays, closingDays: 'The owner or an admin sets this for new offers in Platter: Settings, Workspace defaults, Default expiry days after sending. Empty means that offers never close by themselves. A person can set another day on one offer. It closes at the start of that day in the workspace time zone, so to keep it open through Wednesday set Thursday.',
  email: off ? 'off' : 'on', ...(off ? { withoutEmail: 'No code, reminder or signed copy is emailed for this company. platter.buyers.options lists how each client can still accept.' } : {}) }
}

const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
export async function moveinRecords(db: D1Database, actor: Actor, input: { query?: string; state?: string; limit?: number; offset?: number }) {
 const zone = await installationZone(db), { offset = 0, limit = 50 } = input, words = plain(input.query ?? '').split(/\s+/).filter(Boolean)
 const files = (await db.prepare(`SELECT id,json_extract(data_json,'$.provider') AS provider,json_extract(data_json,'$.offer.documentId') AS documentId,json_extract(data_json,'$.title') AS title,json_extract(data_json,'$.client') AS client,json_extract(data_json,'$.filename') AS filename,json_array_length(json_extract(data_json,'$.signatureEvidence')) AS certificate,json_extract(data_json,'$.disposition') AS disposition
  FROM p_imported_documents WHERE json_extract(data_json,'$.provider') IS NOT 'qwilr' AND json_extract(data_json,'$.sha256')<>'' ORDER BY certificate>0 DESC,COALESCE(json_extract(data_json,'$.offer.later'),0) DESC,rowid DESC`).all<any>()).results
 const file = (row: any) => ({ fileId: row.id, filename: row.filename.split('/').at(-1), certificate: row.certificate > 0 })
 // A report that writes only a day already says the day.
 const day = (at?: string) => !at ? null : at.length === 10 ? { at, on: at } : { at, on: localDate(Date.parse(at), zone) }
 const rows = [...(await currentOffers(db)).map(({ product, title, offer }) => ({ documentId: offer.documentId as string | null, product, title, state: offer.state as string, status: offer.status, totalCents: offer.cents, currency: offer.currency, recipients: offer.recipients, ...(offer.client ? { client: offer.client } : {}), ...(offer.due && offer.state !== 'signed' ? { openUntil: offer.due } : {}), ...(offer.expires && offer.state === 'open' ? { runsOut: day(offer.expires) } : {}), ...(offer.reason ? { reason: offer.reason } : {}),
   sent: day(offer.sent), completed: day(offer.completed), paid: day(offer.paid), closedByHand: offer.manual, note: offer.note ?? null, files: files.filter(row => row.documentId === offer.documentId && row.provider === product.toLowerCase()).map(file) })),
  ...files.filter(row => !row.documentId).map(row => ({ documentId: null, title: row.title, state: row.disposition === 'retained-agreement' ? 'signed' : 'unknown', status: null, recipients: row.client ? [{ name: row.client, email: '' }] : [], files: [file(row)] }))]
  .filter(row => (!input.state || row.state === input.state) && words.every(word => plain([row.title, row.documentId, 'client' in row ? row.client : '', ...row.recipients.flatMap(person => [person.name, person.email])].join('\n')).includes(word)))
 return { timeZone: zone, count: rows.length, records: rows.slice(offset, offset + limit), nextOffset: offset + limit < rows.length ? offset + limit : null }
}
export async function moveinFile(db: D1Database, actor: Actor, input: { fileId: string; offset?: number }) {
 const file = await importedOriginal(db, ownerOf(actor), new URLSearchParams({ document: input.fileId })), bytes = Buffer.from(await file.arrayBuffer()), start = input.offset ?? 0, end = Math.min(start + 300_000, bytes.length)
 need(start < bytes.length, 'offset is past the end of the file')
 return { fileId: input.fileId, mediaType: 'application/pdf', size: bytes.length, sha256: sha256(bytes), base64: bytes.subarray(start, end).toString('base64'), nextOffset: end < bytes.length ? end : null }
}
