// Run explicitly with the pre-change dist directory as the only argument.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unstable_splitSqlQuery } from 'wrangler'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'
import { allocationAgreement } from './payment-allocation-fixture.mjs'
import { agent } from './settlement-journey.mjs'

const base = process.argv[2]
assert.ok(base, 'Provide the pre-change dist directory')
const root = await mkdtemp(join(tmpdir(), 'inputs-undo-'))
const open = (dist, session) => harness({ root, cf: false, ...session, entry: join(dist, 'server/index.js'), assetsDirectory: join(dist, 'client'),
 outboundService: () => assert.fail('Unexpected outbound request') })
let h
try {
 // A store the signed release created and used, with nothing from this change in it.
 h = await open(base, { unclaimed: true })
 await applyMigrations(h.db, '0129_agreement_question_basis.sql')
 await h.close()
 h = await open(base)
 const session = { origin: h.origin, auth: h.auth, owner: h.owner }
 const old = await h.cmd('agent.create', { label: 'Existing reader', scopes: ['proposals.read'] })
 const { id, path, cookie } = await allocationAgreement(h, { packages: [{ id: 'main', label: 'Private', price: '500' }], depositPercent: '25' })
 const names = (await h.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'p_*' AND name NOT GLOB 'p_input_*' AND name NOT IN ('p_audit','p_views') ORDER BY name").all()).results.map(row => row.name)
 const existing = async () => (await h.db.batch(names.map(name => h.db.prepare(`SELECT * FROM ${name}`)))).map(({ results }, i) => [names[i], JSON.stringify(results)])
 const same = async before => (await existing()).forEach(([name, rows], i) => assert.ok(before[i][0] === name && before[i][1] === rows, name))
 const read = () => agent(h, old).tool('read_proposal', { id })
 const signed = await read(), retained = await existing()

 // Upgrade the same store.
 const added = unstable_splitSqlQuery(await readFile('migrations/core/0130_requested_inputs.sql', 'utf8'))
 await h.db.batch(added.map(statement => h.db.prepare(statement)))
 await h.close()
 h = await open('dist', session)
 await same(retained)
 const { inputs, ...upgraded } = await read()
 assert.equal(inputs.state, 'nothing_asked')
 assert.deepEqual(upgraded, signed)
 const grant = await h.cmd('agent.create', { label: 'Inputs', scopes: ['proposals.read', 'inputs.manage'] })
 await agent(h, grant).tool('platter.inputs.request', { id, dueOn: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
  items: [{ name: 'Hours', kind: 'fact', required: true }, { name: 'Logo', kind: 'file', required: true }] })
 const items = async () => (await agent(h, grant).tool('platter.inputs.read', { id })).items
 const [hours, logo] = await items(), action = path + '/action?name=input.answer'
 assert.equal((await h.send(action, { itemId: hours.itemId, reply: 'send', text: '9 to 5' }, cookie)).status, 200)
 const form = new FormData()
 for (const [name, value] of [['itemId', logo.itemId], ['reply', 'send'], ['rights', 'yes'], ['file', new File(['Logo notes'], 'logo.txt')]]) form.set(name, value)
 const encoded = new Response(form)
 assert.equal((await h.mf.dispatchFetch(h.origin + action, { method: 'POST', body: await encoded.arrayBuffer(),
  headers: { origin: h.origin, cookie, 'content-type': encoded.headers.get('content-type') } })).status, 200)
 const answered = await items(), before = await existing()
 assert.deepEqual(answered.map(item => item.status), ['received', 'received'])

 // Return to the signed release, then reapply. Neither direction loses or rewrites a record.
 for (const dist of [base, 'dist', base, 'dist']) {
  await h.close()
  h = await open(dist, session)
  assert.equal((await h.send(path, undefined, cookie)).status, 200)
  if (dist === base) {
   assert.deepEqual(await read(), signed)
   assert.equal((await agent(h, grant).call('platter.inputs.read', { id })).value.error.code, -32602)
   assert.equal((await h.send(action, { itemId: hours.itemId, reply: 'send', text: 'x' }, cookie)).status, 404)
  } else assert.deepEqual(await items(), answered)
  await same(before)
 }
 console.log('Upgrade from the signed release, undo and reapplication passed on one store')
} finally {
 try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) }
}
