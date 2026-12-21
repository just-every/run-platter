// Run explicitly with the pre-change dist directory as the only argument.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'
import { allocationAgreement, allocationInput, receiptInput } from './payment-allocation-fixture.mjs'
import { agent } from './settlement-journey.mjs'

const base = process.argv[2]
assert.ok(base, 'Provide the pre-change dist directory')
const root = await mkdtemp(join(tmpdir(), 'deposit-undo-'))
let outbound = 0
const open = (dist, session) => harness({ root, cf: false, ...session,
 entry: join(dist, 'server/index.js'), assetsDirectory: join(dist, 'client'),
 outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
const tool = 'platter.followups.list', args = { view: 'depositGaps' }
let h
try {
 h = await open(base, { unclaimed: true })
 await applyMigrations(h.db)
 await h.close()
 h = await open(base)
 const session = { origin: h.origin, auth: h.auth, owner: h.owner }
 const grant = await h.cmd('agent.create', { label: 'Synthetic manager', scopes: ['proposals.read','settlements.read'] })
 const { id } = await allocationAgreement(h, { packages: [{ id: 'main', label: 'Private', price: '500' }], depositPercent: '25' })
 const receipt = await h.cmd('payment.record', { ...receiptInput(id, 'wire', '50'), receivedOn: '2020-01-01' })
 await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
 const original = agent(h, grant)
 const accepted = await original.tool('search_proposals', { status: 'accepted' })
 const exact = await original.read(id), due = await original.tool(tool, { period: 'due' })
 const records = async () => Promise.all(['p_proposals','p_acceptances','p_payment_records','p_payment_allocations',
  'p_refunds','p_followups','p_mail'].map(async table => (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
 const before = await records()
 let projected
 for (const dist of ['dist', base, 'dist']) {
  await h.close()
  h = await open(dist, session)
  const api = agent(h, grant)
  assert.deepEqual(await api.read(id), exact)
  assert.deepEqual(await api.tool('search_proposals', { status: 'accepted' }), accepted)
  assert.deepEqual(await api.tool(tool, { period: 'due' }), due)
  if (dist === base) {
   assert.equal((await api.call(tool, args)).value.error.code, -32602)
  } else {
   const { rows } = await api.tool(tool, args)
   assert.deepEqual(rows.map(r => [r.id,r.remainingDepositCents,r.depositShortfallCents,r.outstandingCents]), [[id,12500,7500,45000]])
   if (projected) assert.deepEqual(rows, projected)
   projected = rows
  }
  assert.deepEqual(await records(), before)
 }
 assert.equal(outbound, 0)
 console.log('Same-store upgrade, undo and reapplication passed')
} finally {
 try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) }
}
