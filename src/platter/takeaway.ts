import { Buffer } from 'node:buffer'
import { zipSync, strToU8, type Zippable } from 'fflate'
import type { Bindings } from '../auth.server'
import { agreementArtifact } from './documents/agreement'
import { addDays, localDate } from './expiry-time'
import { cell } from './invoices'
import { need, type Actor } from './model'
import { currentOffers } from './movein/elsewhere'
import { documentImportCommand } from './movein/document-import'
import { workspaceCurrency } from './currency-setting'
import { packageTotal } from './taxes'
import { installationZone } from './reports/report-state'
import { salesReport } from './state'
import { readStops } from './stops'
import { agreementsPerPart } from './takeaway-limits'

const decimal = (cents: unknown) => cents === null || cents === undefined ? '' : (Number(cents) / 100).toFixed(2)
// A phone number starts with a plus and is not a formula.
const written = (value: unknown) => { const text = String(value ?? ''); return /^\+[\d ().-]{5,}$/.test(text) && /^\+[\d]/.test(text) && !/[.-]{2}/.test(text) ? text : cell(text) }
const csv = (rows: unknown[][]) => strToU8('\ufeff' + rows.map(row => row.map(written).join(',')).join('\r\n') + '\r\n')
const safe = (title: string) => title.normalize('NFKC').replace(/[^\p{L}\p{N} ._&-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled'

async function owner(db: D1Database, actor: Actor) {
 need(actor.role === 'owner' && await db.prepare("SELECT 1 FROM oa_operators WHERE id=? AND role='owner' AND status='active'").bind(actor.id).first(), 'Only the owner downloads the company’s records', 403)
}
const download = (files: Zippable, name: string) => new Response(new Uint8Array(zipSync(files, { level: 6 })), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } })

async function clients(db: D1Database) {
 const [records, contacts, stops] = await Promise.all([
  db.prepare('SELECT name,email,variable_fields FROM p_clients ORDER BY name COLLATE NOCASE,email').all<any>(),
  db.prepare("SELECT data_json FROM p_contacts WHERE id NOT LIKE 'stop:%' ORDER BY id").all<{ data_json: string }>(), readStops(db)])
 const people = new Map<string, any>()
 for (const { data_json } of contacts.results) {
  const c = JSON.parse(data_json), key = String(c.email ?? '').trim().toLowerCase()
  people.set(key || c.id, { company: c.company_name, name: [c.first_name, c.last_name].filter(Boolean).join(' '), email: c.email, phone: c.phone, notes: c.source_fields?.Notes })
 }
 for (const c of records.results) {
  const key = c.email.toLowerCase(), known = people.get(key), fields = JSON.parse(c.variable_fields || '{}')
  people.set(key, { ...known, company: c.name, name: fields.contactName || known?.name, email: c.email, phone: fields.phone || known?.phone })
 }
 for (const stop of stops) people.set(stop.email, { ...people.get(stop.email), email: stop.email, stop: stop.reason })
 return [['Company', 'Contact', 'Email', 'Phone', 'Do not email', 'Why not', 'Notes'], ...[...people.values()].map(p => [p.company, p.name, p.email, p.phone, p.stop === undefined ? '' : 'yes', p.stop, p.notes])]
}

async function prices(db: D1Database, currency: string) {
 const [priced, imported] = await Promise.all([db.prepare('SELECT * FROM p_priced_catalog ORDER BY name COLLATE NOCASE').all<any>(), db.prepare('SELECT data_json FROM p_catalog_items ORDER BY id').all<{ data_json: string }>()])
 const used = new Set(priced.results.map(item => item.source_id)), waiting = imported.results.map(row => JSON.parse(row.data_json)).filter(item => !used.has(item.id))
 return [['Name', 'SKU', 'Description', 'Unit', 'Price', 'Currency', 'Billed', 'Taxable', 'Status'],
  ...priced.results.map(i => [i.name, i.sku, i.description, i.unit, decimal(i.unit_cents), currency, i.default_recurrence, i.taxable ? 'yes' : 'no', 'in the price list']),
  ...waiting.map(i => [i.name, i.sku, i.description, '', i.price, '', '', '', 'imported, never priced here'])]
}

/** Everything another service needs to go on, as files it can read. Nothing here changes a record. */
export async function businessFiles(env: Bindings, actor: Actor, query: URLSearchParams) {
 const db = env.DB
 await owner(db, actor)
 if (query.has('movein')) return earlierFiles(db, actor, query.get('movein')!)
 const part = Number(query.get('part') ?? 1)
 need(Number.isSafeInteger(part) && part >= 1, 'Choose a part from 1')
 const signed = (await db.prepare('SELECT a.*,p.title FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id ORDER BY a.accepted_at,a.proposal_id').all<any>()).results
 const parts = Math.max(1, Math.ceil(signed.length / agreementsPerPart)), files: Zippable = {}, missing: string[] = []
 need(part <= parts, `There are ${parts} parts`, 404)
 const names = new Set<string>()
 for (const a of signed.slice((part - 1) * agreementsPerPart, part * agreementsPerPart)) {
  let name = `${new Date(a.accepted_at).toISOString().slice(0, 10)} ${safe(a.title)}`
  if (names.has(name.toLowerCase())) name += ' ' + a.proposal_id.slice(0, 8)
  names.add(name.toLowerCase())
  try {
   for (const kind of ['agreement.pdf', 'certificate.pdf']) files[`signed/${name} - ${kind}`] = [new Uint8Array(await (await agreementArtifact(env, a.proposal_id, kind, { actor })).arrayBuffer()), { level: 0 }]
  } catch (error) {
   if (!((error as any)?.status < 500)) throw error
   missing.push(`${a.title}: ${(error as Error).message}`)
  }
 }
 if (part === 1) {
  const zone = await installationZone(db), day = (at: unknown) => typeof at === 'number' ? localDate(at, zone) : ''
  const report = await salesReport(env, actor, 'pipeline'), currency = await workspaceCurrency(db)
  const [people, money, earlier, expiry, asked] = await Promise.all([db.prepare('SELECT id,email FROM p_clients').all<any>(),
   db.prepare(`SELECT r.*,p.title,c.name AS client,c.email,i.method AS online,i.fee_cents,(SELECT SUM(f.cents) FROM p_refunds f WHERE f.payment_id=r.id AND f.status='succeeded') AS refunded,
    (SELECT COUNT(*) FROM p_refunds f WHERE f.payment_id=r.id AND f.status<>'succeeded') AS uncertain
    FROM p_payment_records r JOIN p_proposals p ON p.id=r.proposal_id JOIN p_clients c ON c.id=p.client_id LEFT JOIN p_collection_intents i ON i.id=r.id ORDER BY r.received_on,r.recorded_at`).all<any>(),
   currentOffers(db), db.prepare('SELECT proposal_id,sent_at,expires_on FROM p_expiry').all<any>(),
   db.prepare('SELECT id,deposit_bps FROM p_proposals').all<any>()])
  const percent = new Map(asked.results.map(r => [r.id, r.deposit_bps / 100]))
  const address = new Map(people.results.map(c => [c.id, c.email])), dates = new Map(expiry.results.map(e => [e.proposal_id, e]))
  files['clients.csv'] = csv(await clients(db))
  files['prices.csv'] = csv(await prices(db, currency))
  files['proposals.csv'] = csv([['Made in', 'Reference', 'Title', 'Client', 'Email', 'Status', 'Currency', 'Value', 'Deposit percent', 'Deposit', 'Sent', 'Last day open', 'Signed', 'Signed by', 'Scope', 'Terms', 'Note'],
   ...report.proposals.map((p: any) => {
    const a = signed.find(row => row.proposal_id === p.id), at = dates.get(p.id), value = a ? a.total_cents : p.options.length ? Math.max(...p.options.map(packageTotal)) : null
    return ['Platter', p.id, p.title, p.clientName, address.get(p.client_id), a ? 'signed' : p.pipelineStatus, p.currency, decimal(value), value === null ? '' : percent.get(p.id), a ? decimal(a.deposit_cents) : '', ['sent', 'accepted'].includes(p.status) || a ? day(at?.sent_at) : '', a || !at?.expires_on ? '' : addDays(at.expires_on, -1), day(a?.accepted_at), a?.name, p.scope, p.terms, '']
   }),
   ...earlier.map(({ title, offer }) => ['earlier service', offer.documentId, title, offer.client ?? '', offer.recipients.map(r => r.email).filter(Boolean).join('; '), offer.status, offer.currency, decimal(offer.cents), '', '', offer.sent?.slice(0, 10), offer.due?.slice(0, 10), offer.state === 'signed' ? offer.completed?.slice(0, 10) : '', '', '', '', offer.note])])
  files['proposal-lines.csv'] = csv([['Reference', 'Title', 'Package', 'Item', 'Description', 'Quantity', 'Unit', 'Unit price', 'Line total', 'Currency', 'Billed'],
   ...report.proposals.flatMap((p: any) => p.options.flatMap((o: any) => {
    const lines = (o.tables ?? []).flatMap((t: any) => t.lines)
    return [...lines.length ? lines.map((l: any) => [p.id, p.title, o.label, l.name, l.description, l.quantity, l.unit, l.unitPrice, decimal(l.lineTotalCents), p.currency, l.recurrence ? 'recurring' : 'once']) : [[p.id, p.title, o.label, o.label, '', '1', '', decimal(o.cents), decimal(o.cents), p.currency, 'once']],
     ...(o.optionalItems ?? []).map((i: any) => [p.id, p.title, o.label, i.label, 'Optional for the client', i.quantity, 'each', decimal(i.unitCents), decimal(i.unitCents * i.quantity), p.currency, i.recurrence ? 'recurring' : 'once'])]
   }))])
  files['payments.csv'] = csv([['Received', 'Client', 'Email', 'Proposal', 'Proposal reference', 'Currency', 'Amount', 'Card fee within amount', 'Refunded', 'How', 'Provider or bank reference', 'Note'],
   ...money.results.map(r => [r.received_on ?? 'not recorded', r.client, r.email, r.title, r.proposal_id, r.currency, decimal(r.cents), decimal(r.fee_cents ?? 0), decimal(r.refunded ?? 0), r.method_name ?? r.online ?? r.method, r.provider_charge ?? r.reference, r.uncertain ? 'A refund was asked for and is not confirmed' : ''])])
 }
 files['READ-ME.txt'] = strToU8([
  `Company records, part ${part} of ${parts}.`, '',
  ...part === 1 ? ['clients.csv: every client and contact, with the people who asked not to be emailed. Carry that column over first.', 'prices.csv: the price list.',
   'proposals.csv: every proposal made here, then every one brought in from an earlier service.', 'proposal-lines.csv: what each proposal made here is priced from.', 'payments.csv: money recorded here. A payment taken in an earlier service is not in it.'] : [],
  `signed/: the agreement and the certificate of each proposal signed here, ${agreementsPerPart} to a part. Keep these as they are.`,
  'Files brought in from an earlier service are separate downloads on the Import page.', '',
  'Not in these files: templates and saved sections, page views, questions and answers, approvals, reminders, accounting exports and settings. Client links stay on this installation and stop working when it is switched off.',
  ...missing.length ? ['', 'No signed copy in this part for:', ...missing] : []].join('\r\n') + '\r\n')
 return download(files, parts > 1 ? `company-records-part-${part}-of-${parts}.zip` : 'company-records.zip')
}

/** The files one move-in kept from the earlier service, as they were uploaded. */
async function earlierFiles(db: D1Database, actor: Actor, id: string) {
 const journal = await documentImportCommand(db, actor, 'document-import.journal', { id }) as any, files: Zippable = {}
 const titles = new Map((await db.prepare("SELECT json_extract(data_json,'$.sha256') AS sha256,json_extract(data_json,'$.filename') AS filename FROM p_imported_documents WHERE json_extract(data_json,'$.moveinId')=? AND json_extract(data_json,'$.sha256')<>'' ORDER BY rowid DESC").bind(id).all<any>()).results.map(row => [`documents/${row.sha256}.pdf`, row.filename]))
 for (const { name, original } of journal.originals) {
  if (original.status !== 'retained') continue
  const path = safe(String(titles.get(name) ?? name).split('/').at(-1)!.replace(/\.pdf$/i, '')) + (/\.pdf$/i.test(name) ? '.pdf' : '')
  files[files[path] ? name : path] = [new Uint8Array(Buffer.from(original.base64, 'base64')), { level: 0 }]
 }
 need(Object.keys(files).length, 'This move-in kept no files', 404)
 return download(files, 'earlier-service-files.zip')
}
