import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { PDFDocument } from 'pdf-lib'
import { extractText, getDocumentProxy } from 'unpdf'
import { loadPandaDocFiles, moveInPandaDoc, pandaDocDoor } from '../scripts/move-in-pandadoc.mjs'

const fixtureFile = name => fileURLToPath(new URL('../fixtures/pandadoc/' + name, import.meta.url))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const expected = (input, carried) => ({ in: input, carried, reportedNotCarried: input - carried })
const counts = {
 pdfs: expected(71, 70), folders: expected(5, 5), activityRows: expected(72, 68),
 zipFiles: expected(0, 0), links: expected(72, 0), recipientAccess: expected(72, 0),
 contacts: expected(96, 94), members: expected(27, 25), catalog: expected(28, 28), catalogImages: expected(1, 0)
}
const endpoint = '/api/platter/pandadoc-movein'
const fingerprintCommand = { operation: 'people.preview', input: {} }

export async function rehearsePandaDoc(origin, cookie, { db, log = () => {} } = {}) {
 const files = await loadPandaDocFiles({
  documents: ['documents-01.zip','documents-02.zip'].map(fixtureFile),
  report: fixtureFile('document-activity.csv'), contacts: fixtureFile('contacts.json'),
  members: fixtureFile('members.json'), catalog: fixtureFile('catalog.csv'), omitUrlImages: true
 })
 const request = async (path, init = {}, authorized = true) => fetch(new URL(path, origin), {
  redirect: 'manual', ...init, headers: { ...(authorized ? {cookie} : {}), ...init.headers }
 })
 const post = { method: 'POST', headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify(fingerprintCommand) }
 assert.equal((await request(endpoint, post, false)).status, 401)
 assert.equal((await request(endpoint, { ...post, headers: { ...post.headers, origin: 'https://example.com' } })).status, 403)
 const call = pandaDocDoor(origin, cookie)
 const state = async () => {
  const response = await request('/api/platter/state')
  assert.equal(response.status, 200)
  return response.json()
 }
 const setup = await request('/setup', { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })
 assert.ok([303, 405].includes(setup.status), 'installation setup completes or is already complete')
 const before = await state()
 const dry = await moveInPandaDoc(call, files, { log: (s, ms) => log('dryRun.' + s, ms) })
 assert.equal(dry.mode, 'preview')
 assert.equal(dry.canApply, true)
 assert.deepEqual(dry.counts, counts)
 assert.deepEqual((await state()).importedDocuments, before.importedDocuments)
 assert.deepEqual((await state()).teamPeople, before.teamPeople)
 assert.deepEqual((await state()).businessRecords, before.businessRecords)
 const started = performance.now()
 const applied = await moveInPandaDoc(call, files, { apply: true, log: (s, ms) => log('apply.' + s, ms) })
 assert.equal(applied.mode, 'applied')
 assert.deepEqual(applied.counts, counts)
 assert.equal(applied.id, dry.id)
 assert.deepEqual(applied.findings, dry.findings)
 assert.equal(applied.findings.filter(row => row.reason === 'removed_without_pdf').length, 2)
 assert.equal(applied.findings.filter(row => row.reason === 'pdf_match_ambiguous_or_held').length, 2)
 assert.equal(applied.findings.filter(row => row.reason === 'duplicate_contact_email').length, 2)
 assert.equal(applied.findings.filter(row => row.reason === 'duplicate_pdf_bytes').length, 1)
 assert.equal(applied.findings.filter(row => row.reason === 'unsupported_workspace_role').length, 1)
 assert.equal(applied.findings.filter(row => row.reason === 'unverified_active_member').length, 1)
 for (const [entity, values] of Object.entries(counts)) {
  assert.equal(applied.findings.filter(row => row.entity === entity).length, values.reportedNotCarried, entity)
 }
 const finished = Math.round(performance.now() - started)

 const imported = await state(), people = JSON.parse(files.people.members).results
 assert.equal(imported.importedDocuments.length, counts.pdfs.carried)
 assert.equal(imported.resourceFolders.length, counts.folders.carried)
 assert.deepEqual(imported.proposals, before.proposals, 'history does not create active proposals or payments')
 assert.equal(imported.businessRecords.contacts.length, counts.contacts.carried)
 assert.equal(imported.businessRecords.catalog.length, counts.catalog.carried)
 assert.equal(imported.teamPeople.length, 24, 'one of 25 retained roster records is inactive')
 const peopleReceipt = await call('people.preview', files.people)
 for (const mapping of peopleReceipt.outputs.filter(row => row.entity === 'members' && row.status === 'active')) {
  const source = people.find(row => row.membership_id === mapping.id)
  const operator = imported.teamPeople.find(row => row.id === mapping.targetId)
  assert.equal(operator.email, source.email)
  assert.equal(operator.display_name, source.first_name + ' ' + source.last_name)
  assert.equal(operator.role, { Admin:'admin', Manager:'manager', Member:'sales' }[source.role])
 }
 const unicodeContact = imported.businessRecords.contacts.find(row => row.source_fields.id === 'MarigoldContact0002')
 assert.deepEqual(unicodeContact.source_fields, JSON.parse(files.people.contacts).results[1])
 assert.deepEqual(unicodeContact.billing_address, { street_address:'千代田区丸の内一丁目', city:'東京', postal_code:'100-0005', country:'Japan', state:'東京都' })
 const longCatalog = imported.businessRecords.catalog.find(row => row.sku === 'MG-1')
 assert.equal(longCatalog.price, '725.12345')
 assert.equal(longCatalog.cost, '125.99999')
 assert.equal(longCatalog.currency, 'CAD')
 assert.ok(longCatalog.description.length > 4_000)
 assert.equal(longCatalog.source_fields['Studio note'], 'Révision finale, priorité')
 assert.equal(imported.businessRecords.catalog.find(row => row.sku === 'MG-4').images[0].status, 'not-fetched')
 const zipped = new Map()
 for (const zip of files.files.filter(file => file.filename.endsWith('.zip'))) {
  for (const [path, bytes] of Object.entries(unzipSync(zip.bytes))) zipped.set(hash(bytes), {path, bytes})
 }
 assert.equal(zipped.size, 70)
 for (const doc of imported.importedDocuments) assert.ok(zipped.has(doc.sha256))
 const report = await call('documents.status', { id: applied.id })
 const ownerPage = await request('/app/import')
 assert.equal(ownerPage.status, 200)
 const ownerHtml = await ownerPage.text()
 const samples = [
  ['Marigold Studio — Implementation 01','Completed','575.25','USD','client-001@example.com','2025-01-01 23:45:00'],
  ['Lancement Montréal — édition été','Completed','1506.75','CAD','client-004@example.com, purchasing@example.com','2025-04-04 23:45:00'],
  ['Atelier & Co., “Phase two”','Viewed','1817.25','USD','client-005@example.com','2025-05-05 23:45:00'],
  ['Marigold Studio — Discovery 08','Expired','2748.75','USD','client-008@example.com','2025-08-08 23:45:00'],
  ['Archived studio retainer','Completed','21999.75','USD','client-070@example.com','2025-10-16 23:45:00']
 ]
 for (const [title, status, amount, currency, recipients, created] of samples) {
  const doc = imported.importedDocuments.find(row => row.title === title)
  const original = zipped.get(doc.sha256)
  const sourceReport = report.report.rows.find(row => row.title === title)
  assert.equal(doc.sha256, hash(original.bytes))
  assert.equal(doc.filename, original.path)
  assert.deepEqual(doc.sourceEvidence, sourceReport.fields)
  assert.equal(doc.sourceEvidence['Document name'], title)
  assert.equal(doc.sourceEvidence['Document status'], status)
  assert.equal(doc.sourceEvidence['Created date (UTC+0)'], created)
  assert.equal(doc.sourceEvidence['Document recipients'], recipients)
  assert.equal(doc.sourceEvidence.Total, amount)
  assert.equal(doc.sourceEvidence['Total currency'], currency)
  assert.equal(doc.disposition, status === 'Completed' ? 'retained-agreement' : 'held-open-document')
  assert.ok(ownerHtml.includes(doc.sha256), 'owner import page lists the original')
  const path = '/api/platter/imported-original?document=' + doc.id
  const file = await request(path)
  assert.equal(file.status, 200)
  const bytes = new Uint8Array(await file.arrayBuffer())
  assert.deepEqual(bytes, original.bytes)
  const pdf = await PDFDocument.load(bytes)
  assert.equal(pdf.getTitle(), title)
  assert.equal(pdf.getPageCount(), doc.pages)
  const proxy = await getDocumentProxy(bytes)
  try {
   const {text} = await extractText(proxy, { mergePages: true })
   assert.ok(text.includes(recipients))
   assert.ok(text.includes(amount + ' ' + currency))
   if (title.startsWith('Atelier')) assert.ok(text.includes('Scope clause 36'))
  } finally { await proxy.destroy() }
  assert.equal((await request(path, {}, false)).status, 401, 'legacy links cannot open private Platter originals')
 }
 if (db) {
  const inactivity = peopleReceipt.outputs.find(row => row.status === 'inactive')
  const stored = await db.prepare('SELECT status,created_at FROM oa_operators WHERE id=?').bind(inactivity.targetId).first()
  assert.equal(stored.status, 'inactive')
  assert.equal(stored.created_at, Date.parse(people.find(row => row.membership_id === inactivity.id).date_created))
  const original = await db.prepare('SELECT contacts_json,members_json FROM p_pandadoc_people_moves').first()
  assert.equal(original.contacts_json, files.people.contacts)
  assert.equal(original.members_json, files.people.members)
 }

 const replayStart = performance.now()
 const replay = await moveInPandaDoc(call, files, { apply: true, log: (s, ms) => log('replay.' + s, ms) })
 assert.equal(replay.id, dry.id)
 assert.deepEqual(replay.counts, applied.counts)
 assert.deepEqual(replay.findings, applied.findings)
 assert.deepEqual(await state(), imported, 'replay leaves the complete visible state unchanged')
 if (db) {
  for (const table of ['p_member_invitations','oa_tokens','p_mail','rer_mail_development_outbox','p_shares','p_acceptances','p_invoices']) {
   assert.equal((await db.prepare('SELECT count(*) AS n FROM ' + table).first()).n, 0, table)
  }
  assert.equal((await db.prepare('SELECT count(*) AS n FROM p_pandadoc_people_moves').first()).n, 1)
  assert.equal((await db.prepare('SELECT count(*) AS n FROM p_document_moveins').first()).n, 1)
 }
 return { id: applied.id, counts: applied.counts, timeline: { dry: dry.timeline, apply: applied.timeline, replay: replay.timeline,
  applyMs: finished, replayMs: Math.round(performance.now() - replayStart) } }
}
