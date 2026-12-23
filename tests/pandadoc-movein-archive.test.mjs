import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { studio } from '../fixtures/business/pandadoc-studio.mjs'
import { archiveCommand, archiveTemplate } from './archive-template.mjs'
import { businessLab } from './business-lab.mjs'
import { agreement, contents, exportDatabase, loadable, loadDatabase, query, signedWithPhoto } from './database-export.mjs'
import { hash, mover, moverScopes, once } from './pandadoc-mover.mjs'

const template = archiveTemplate()
before(() => template.prepare(), { timeout: 180_000 })
after(() => template.close())

test('MIG-001 PORT-001 a moved agency survives an archive and a database export: records, files, large signed agreements, offers open elsewhere, the stop list and undo of exactly one move-in', { timeout: 420_000 }, async t => {
 const folder = await mkdtemp(join(tmpdir(), 'platter-moved-')), source = join(folder, 'source'), restored = join(folder, 'restored'), archive = join(folder, 'moved.rer'), s = await studio()
 t.after(() => rm(folder, { recursive: true, force: true }))
 for (const root of [source, restored]) await template.checkout(root)
 const open = async store => {
  const lab = await businessLab(t, { store })
  await lab.settings({ display_name: s.company, timezone: s.timeZone })
  await lab.policy([{ id: 'all', class: '*', do: 'autonomous' }])
  return { ...lab, ...lab.agent({ scopes: moverScopes }) }
 }

 const old = await open({ root: source }), move = mover(old.call), [stop, lifted] = s.stopped
 await old.h.cmd('workspace.currency', { currency: s.currency })
 await old.call('platter.clients.stop', { emails: s.stopped, ...once() })
 await old.h.cmd('client.unstop', { email: lifted, confirm: 'yes' })
 const people = await move.upload('contacts', [['contacts.csv', s.files.contacts]])
 const review = { leaveOut: (await old.call('platter.movein.preview', { id: people })).suggestedLeaveOut.map(entry => entry.line) }
 await move.apply(people, (await old.call('platter.movein.preview', { id: people, ...review })).fingerprint, review)
 await move.bring('catalog', [['catalog.csv', s.files.catalog]], { units: { HOURLY: 'hour', 'CARE-01': 'month' }, leaveUnpriced: ['OLD-LOGO'] })
 await move.bring('templates', s.templates.map(entry => [entry.filename, entry.bytes]))
 await move.bring('documents', [['documents.csv', s.files.documents], ['completed.zip', s.files.signedZip], ['open.zip', s.files.openZip]])
 // Two agreements signed in Platter: one whose record a database export writes too long for wrangler, one near the most D1 keeps in a record.
 const { value: buyer } = await old.h.send('/api/platter/command', { name: 'client.save', input: { name: 'Zoë Reed', email: 'zoe@buyer.example' } }, old.h.owner), agreements = []
 for (const photo of [47_000, 1_900_000]) agreements.push(await signedWithPhoto(old, buyer.id, photo))
 assert.deepEqual(agreements.map(({ pdf }) => Math.floor(pdf.length / 10_000)), [6, 191])
 const first = await old.call('platter.movein.status', {})
 // One offer is signed there later. The next report brings that change in as a move-in of its own.
 const half = s.halfSigned[0].title, dates = { completed: Date.now() }, pdf = await s.pdf({ ...s.open.find(document => document.title === half), status: 'Completed', dates }, true)
 const report = ['documents.csv', s.reportAfter({ [half]: { status: 'Completed', dates } })], later = await move.bring('documents', [report, [half + '.pdf', pdf]])
 // The same report again, only to change what is noted. The rows then differ in nothing but the order they came in.
 const noted = first.openElsewhere.filter(offer => offer.title !== half).slice(0, 5).map(offer => offer.documentId), note = async text => move.bring('documents', [report], { notes: Object.fromEntries(noted.map(id => [id, text])) })
 const called = await note('Called on Monday'), decided = await note('Wants a smaller first step')
 const read = async call => {
  const { moveIns, ...status } = await call('platter.movein.status', {})
  // Uploads are working files. The archive keeps the reviewed originals in the journal instead.
  return { ...status, moveIns: Object.fromEntries(moveIns.map(({ files, id, ...entry }) => [id, entry])), records: (await call('platter.movein.records', { limit: 200 })).records }
 }
 const kept = await read(old.call), signed = kept.records.find(record => record.title === half).files.find(file => file.certificate)
 assert.equal(kept.openElsewhere.length, first.openElsewhere.length - 1)
 assert.equal(kept.here.askedNotToBeEmailed, s.stopped.length - 1)
 await old.h.close()

 await archiveCommand(source, ['export', '--output', archive, '--no-queue'])
 await archiveCommand(restored, ['import', '--input', archive, '--yes', '--no-queue'])

 const now = await open({ root: restored, unclaimed: true, auth: { OWNER_EMAIL: old.h.auth.OWNER_EMAIL, SESSION_SECRET: old.h.auth.SESSION_SECRET } })
 assert.deepEqual(await read(now.call), kept)
 const file = await now.call('platter.movein.file', { fileId: signed.fileId })
 assert.equal(hash(Buffer.from(file.base64, 'base64')), hash(pdf))

 // The stop list came with it, and the person who asked for email again is not back on it.
 assert.equal((await now.h.send('/auth/magic-link', { email: now.h.auth.OWNER_EMAIL })).status, 202)
 const token = new URL(now.mail.pop().text.match(/https:\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
 const owner = (await now.h.send('/auth/confirm', { token })).cookie, act = (name, input) => now.h.send('/api/platter/command', { name, input }, owner)
 const send = async email => {
  const clientId = await now.h.db.prepare('SELECT id FROM p_clients WHERE lower(email)=?').bind(email.toLowerCase()).first('id')
  const { value } = await act('proposal.prepare', { clientId, title: 'New site', scope: 'New site', depositPercent: 25, packages: [{ id: 'one', label: 'Site', price: '1200.00' }] })
  assert.equal((await act('proposal.approve', { id: value.id, revision: 1, version: 1 })).status, 200)
  return act('proposal.send', { id: value.id, version: 2 })
 }
 const states = (await now.h.db.prepare("SELECT id,json_extract(data_json,'$.do_not_contact') AS active FROM p_contacts WHERE id LIKE 'stop:%'").all()).results
 assert.deepEqual([stop, lifted].map(email => states.find(row => row.id === 'stop:' + email.toLowerCase()).active), [1, 0])
 const refused = await send(stop)
 assert.equal(refused.status, 409); assert.match(refused.text, /asked not to be emailed/)
 assert.equal((await send(lifted)).status, 200)
 assert.deepEqual(now.mail.splice(0).map(message => message.to), [[lifted]])

 // Each undo takes back one move-in and nothing else: the newest note, the one before it, then the later report.
 const { undo } = mover(now.call), notes = async () => (await now.call('platter.movein.status', {})).openElsewhere.filter(offer => noted.includes(offer.documentId)).map(offer => offer.note)
 assert.deepEqual(await notes(), noted.map(() => 'Wants a smaller first step'))
 await undo(decided.id)
 assert.deepEqual(await notes(), noted.map(() => 'Called on Monday'))
 await undo(called.id); await undo(later.id)
 const after = await now.call('platter.movein.status', {})
 assert.deepEqual(after.openElsewhere, first.openElsewhere)
 assert.deepEqual(after.here, { ...first.here, templates: after.here.templates })
 assert.deepEqual(after.moveIns.filter(entry => entry.state !== 'complete').map(entry => entry.id).sort(), [later, called, decided].map(entry => entry.id).sort())
 assert.equal(after.moveIns.length, 7)
 assert.equal(now.mail.length, 0)
 await now.h.close()

 // The database export of the same company, made loadable: into an empty database, and into the one a deployment
 // has just made. A database in use, or of a newer version, refuses the whole file and stays as it was.
 const exported = join(folder, 'platter.sql'), file2 = join(folder, 'platter-loadable.sql')
 const [empty, deployed, newer] = ['empty', 'deployed', 'newer'].map(name => join(folder, name))
 await template.checkout(empty, { migrated: false })
 for (const root of [deployed, newer]) await template.checkout(root)
 await (await open({ root: deployed })).h.close()
 await query(newer, "INSERT INTO d1_migrations(name) VALUES('9999_later.sql')")
 await exportDatabase(source, exported)
 assert.match(await loadable(exported, file2), /too long for one statement: [1-9]\d+\./)
 const [whole, used, later2] = await Promise.all([source, restored, newer].map(contents))
 assert.deepEqual(whole.broken, [])
 const answers = await Promise.all([empty, deployed, restored, newer].map(root => loadDatabase(root, file2)))
 assert.deepEqual(answers.slice(0, 2), ['loaded', 'loaded'])
 assert.match(answers[2], /this database already holds clients or offers/)
 assert.match(answers[3], /this database belongs to a newer version than the backup/)
 assert.deepEqual(await Promise.all([empty, deployed, restored, newer].map(contents)), [whole, whole, used, later2])
 const back = await businessLab(t, { store: { root: deployed, unclaimed: true, auth: { OWNER_EMAIL: old.h.auth.OWNER_EMAIL, SESSION_SECRET: old.h.auth.SESSION_SECRET } } }), cookie = await back.signIn()
 for (const { id, pdf } of agreements) assert.equal(hash(await agreement(back.h, id, cookie)), hash(pdf))
})
