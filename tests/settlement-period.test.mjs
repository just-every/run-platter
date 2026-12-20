import assert from 'node:assert/strict'
import test from 'node:test'
import { applicationJourney, splitReturns } from './settlement-application.mjs'
import { harness } from './harness.mjs'

test('REPORT-004 exact receipt applications follow the native ledger, access changes and restart', { timeout: 120000 }, applicationJourney)
test('REPORT-004 split receipts, partial applications and ambiguous returns retain their limits', { timeout: 120000 }, splitReturns)

const january = { receivedFrom: '2024-01-01', receivedTo: '2024-01-31' }
const march = { receivedFrom: '2024-03-01', receivedTo: '2024-03-31' }
const name = 'read_settlements'

// Seed retained records, including duplicate confirmations from older versions.
// No invitation, payment command, export or provider connection is needed.
async function history(h) {
 const db = h.db, owner = (await h.state()).actor.id
 const { id: client } = await h.cmd('client.save', { name: 'Synthetic buyer', email: 'buyer@example.test' })
 const accepted = Date.parse('2023-12-10T12:00Z'), logged = Date.parse('2024-03-31T18:00Z')
 const agreement = async currency => {
  const id = crypto.randomUUID(), options = [{ id: 'one', label: 'Delivery', cents: 10000 }]
  const snapshot = JSON.stringify({ id, revision: 1, currency, options, deposit_bps: 2500, title: 'Synthetic work', scope: 'Private scope' })
  await db.batch([
   db.prepare(`INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency)
    VALUES(?,?,'Synthetic work','Private scope',1,1,'accepted',2500,?,'Synthetic',?,?)`).bind(id, client, JSON.stringify(options), accepted, currency),
   db.prepare(`INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency)
    VALUES(?,1,?,'Synthetic',?,?)`).bind(id, snapshot, accepted, currency),
   db.prepare(`INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
    VALUES(?,1,?,'Synthetic signer','buyer@example.test','one',10000,2500,?,'fixture',?)`).bind(id, snapshot, accepted, currency),
  ])
  return id
 }
 const paid = await agreement('USD'), part = await agreement('USD'), unpaid = await agreement('USD'), aud = await agreement('AUD')
 const receipt = (id, proposal, cents, date, charge = null) => db.prepare(`
  INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,provider_charge,reference,received_on,recorded_by,recorded_at)
  SELECT ?,proposal_id,revision,currency,?,?,?,'Synthetic reference',?,?,? FROM p_acceptances WHERE proposal_id=?`)
  .bind(id, cents, charge ? 'stripe' : 'wire', charge, date, owner, logged, proposal)
 const refund = (index, payment, cents, status, providerId, date) => db.prepare(`
  INSERT INTO p_refunds(id,payment_id,cents,reason,status,provider_refund,requested_by,requested_at,completed_at,refunded_on)
  VALUES(?,?,?,'Synthetic reason',?,?,?,?,?,?)`)
  .bind(crypto.randomUUID(), payment, cents, status, providerId, owner, logged + index, status === 'reserved' ? null : logged + 100, date)
 await db.batch([
  db.prepare(`INSERT INTO p_invoices(id,proposal_id,number,csv,exported_at,exported_by,currency)
   VALUES(?,?,'INV-1','Synthetic CSV',?,?,'USD')`).bind(crypto.randomUUID(), unpaid, logged, owner),
  receipt('first', paid, 3000, january.receivedFrom),
  receipt('last', paid, 12000, january.receivedTo, 'synthetic-charge'),
  receipt('unknown', paid, 2500, null, 'synthetic-unknown'),
  receipt('partial', part, 500, january.receivedTo),
  receipt('other', aud, 7000, january.receivedTo),
  receipt('leap', aud, 1000, '2024-02-29'),
  refund(1, 'last', 1200, 'succeeded', 'synthetic-repeat', march.receivedFrom),
  refund(2, 'last', 1200, 'succeeded', 'synthetic-repeat', '2024-03-15'),
  refund(3, 'last', 300, 'succeeded', 'synthetic-undated', null),
  refund(4, 'last', 400, 'pending_provider', 'synthetic-pending', null),
  refund(5, 'last', 200, 'needs_review', null, null),
  refund(6, 'last', 100, 'reserved', null, null),
  refund(7, 'unknown', 500, 'succeeded', 'synthetic-later', march.receivedTo),
 ])
 return { paid, part, unpaid, aud }
}

async function lab(t) {
 let outbound = 0
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 t.after(async () => { await h.close(); assert.equal(outbound, 0) })
 const issue = (scope = 'settlements.read') => h.cmd('agent.create', { label: 'Synthetic reader', scopes: [scope] })
 const finance = await issue()
 const rpc = (method, params, grant = finance) => h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method, params },
  '', { authorization: 'Bearer ' + grant.token, 'mcp-protocol-version': '2025-06-18' })
 const call = (args, grant) => rpc('tools/call', { name, arguments: args }, grant)
 const read = async args => {
  const r = await call(args)
  assert.equal(r.status, 200)
  assert.equal(r.value.error, undefined)
  assert.ok(r.value.result && !r.value.result.isError)
  assert.ok(!/synthetic|@|client|signer|csv|reference|reason|provider_charge|provider_refund|requestId|recorded_by|shareToken|internalPricing|private scope/i.test(r.text))
  return JSON.parse(r.value.result.content[0].text)
 }
 const report = async dates => {
  const r = await h.send('/api/platter/pipeline?' + new URLSearchParams({ view: 'recorded-revenue', ...dates }), undefined, h.owner)
  assert.equal(r.status, 200)
  return r.value
 }
 return { h, issue, finance, rpc, call, read, report, ...await history(h) }
}

const cash = ({ currency, receivedCents, refundedCents, netReceivedCents, uncertainRefundCents }) =>
 [currency, receivedCents, refundedCents, netReceivedCents, uncertainRefundCents]

test('REPORT-004 built MCP separates period cash and undated evidence from lifetime balances', async t => {
 const { h, read, report, paid, unpaid, finance } = await lab(t)
 const records = async () => Promise.all(['p_proposals', 'p_acceptances', 'p_invoices', 'p_payment_records', 'p_refunds', 'p_mail']
  .map(async table => (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
 const before = await records(), lifetime = await read({})
 assert.deepEqual(Object.keys(lifetime).sort(), ['agreements', 'totals'])
 assert.deepEqual(lifetime.totals.map(cash), [['AUD',8000,0,8000,0], ['USD',18000,2000,16000,1900]])
 assert.deepEqual(lifetime.totals.map(cash), (await report({})).totals.map(cash))
 const [a] = (await read({ id: paid })).agreements
 assert.deepEqual([a.overpaidCents, a.outstandingCents, a.depositShortfallCents], [5500,0,0])
 assert.deepEqual(a.application.limits, ['no_frozen_schedule', 'unknown_history', 'uncertain_refund'])
 assert.equal(a.application.remainingDepositCents, null)
 assert.equal(a.application.unappliedCents, null)
 assert.ok(a.application.obligations.every(row => row.netCents === null))
 assert.deepEqual(a.receipts.find(r => r.id === 'last').refunds.map(r => r.status),
  ['succeeded','needs_review','succeeded','pending_provider','needs_review','reserved'])
 const usd = lifetime.totals.find(r => r.currency === 'USD')
 assert.deepEqual([usd.outstandingCents, usd.depositShortfallCents, usd.overpaidCents], [19500,4500,5500])
 for (const [dates, audReceived, usdReceived, usdRefunded] of [
  [january,7000,15500,0], [march,0,0,1700], [{ receivedFrom: '2024-02-29' },1000,0,1700],
  [{ receivedFrom: january.receivedTo, receivedTo: march.receivedFrom },8000,12500,1200],
  [{ receivedFrom: '2024-03-15', receivedTo: '2024-03-15' },0,0,0],
  [{ receivedTo: january.receivedTo },7000,15500,0], [{ ...march, receivedFrom: march.receivedTo },0,0,500],
  [{ receivedFrom: '2024-04-01' },0,0,0],
 ]) {
  const { period, ...all } = await read(dates)
  assert.deepEqual(all, lifetime)
  assert.deepEqual([period.receivedFrom, period.receivedTo], [dates.receivedFrom ?? null, dates.receivedTo ?? null])
  assert.deepEqual(period.totals.map(cash), [['AUD',audReceived,0,audReceived,0], ['USD',usdReceived,usdRefunded,usdReceived-usdRefunded,0]])
  assert.deepEqual(period.totals.map(cash), (await report(dates)).totals.map(cash))
  assert.deepEqual(period.totals.map(r => r.undated), [
   { receivedCents: 0, refundedCents: 0, uncertainRefundCents: 0 },
   { receivedCents: 2500, refundedCents: 300, uncertainRefundCents: 1900 },
  ])
 }
 const single = await read({ id: paid, ...march })
 assert.deepEqual(single.agreements, [a])
 assert.deepEqual(single.period.totals.map(cash), [['USD',0,1700,-1700,0]])
 const native = await report({ ...march, bookedTo: '2000-01-01' })
 assert.deepEqual(native.rows.map(row => row.id), [paid])
 assert.deepEqual(native.totals.map(cash), single.period.totals.map(cash))
 const invoice = await read({ id: unpaid, ...march }), [open] = invoice.agreements
 assert.deepEqual([open.exportedDepositCents, open.depositShortfallCents, open.outstandingCents, open.receipts], [2500,2500,10000,[]])
 assert.deepEqual(invoice.period.totals.map(cash), [['USD',0,0,0,0]])
 assert.deepEqual(await read({ id: paid, ...march }), single)
 assert.deepEqual(await records(), before)
 const audit = await h.send('/api/platter/audit?action=mcp.read_settlements&subject=' + paid, undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(r => r.actor_id), Array(3).fill('agent:' + finance.id))
})

test('REPORT-004 built MCP validates receipt dates and rechecks settlement rights and folder scope', async t => {
 const { h, finance, issue, rpc, call, read, paid, part, unpaid, aud } = await lab(t)
 const tools = (await rpc('tools/list', {})).value.result.tools
 assert.deepEqual(tools.map(tool => tool.name), [name])
 assert.equal(tools[0].annotations.readOnlyHint, true)
 for (const bound of Object.keys(march)) assert.equal(tools[0].inputSchema.properties[bound]?.format, 'date')
 for (const args of [{ receivedFrom: '2023-02-29' }, { receivedTo: '2024-02-30' }, { receivedFrom: '2024-1-01' },
  { receivedTo: '2024-01-01T00:00Z' }, { receivedTo: null }, { receivedFrom: 1 }, { receivedTo: '' },
  { receivedFrom: march.receivedFrom, receivedTo: january.receivedTo }, { ...march, bookedTo: march.receivedTo }, { ...march, amount: 1 }]) {
  assert.equal((await call(args)).value.error.code, -32602)
 }
 const reader = await issue('proposals.read')
 assert.deepEqual((await rpc('tools/list', {}, reader)).value.result.tools.filter(t => t.name === name), [])
 assert.match((await call(march, reader)).value.result.content[0].text, /403/)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Synthetic REST reader', scopes: ['payments.read'] }, h.owner)
 assert.equal(rest.status, 200)
 assert.equal((await call(march, rest.value)).status, 403)
 assert.deepEqual((await read(january)).period.totals.map(cash), [['AUD',7000,0,7000,0], ['USD',15500,0,15500,0]])
 const team = await h.cmd('team.create', { name: 'Private' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Restricted', teams: [team.id], shareConsent: true })
 const hide = id => h.cmd('proposal.folder', { id, folderId: folder.id, version: 1, shareConsent: true })
 for (const id of [paid, aud]) {
  await hide(id)
  const hidden = (await call({ ...march, id })).value.result
  assert.equal(hidden.isError, true)
  assert.match(hidden.content[0].text, /404/)
  assert.deepEqual(hidden, (await call({ ...march, id: crypto.randomUUID() })).value.result)
 }
 const visible = await read(january)
 assert.ok(visible.agreements.every(a => a.id !== paid && a.id !== aud))
 assert.deepEqual(visible.period.totals, [{ currency: 'USD', receivedCents: 500, refundedCents: 0, netReceivedCents: 500,
  uncertainRefundCents: 0, undated: { receivedCents: 0, refundedCents: 0, uncertainRefundCents: 0 } }])
 assert.deepEqual((await read(march)).period.totals.map(cash), [['USD',0,0,0,0]])
 await hide(part)
 await hide(unpaid)
 assert.deepEqual(await read(march), { agreements: [], totals: [], period: { ...march, totals: [] } })
 await h.cmd('agent.revoke', { id: finance.id })
 assert.equal((await call(march)).status, 401)
 const replacement = await issue()
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await call(january, replacement)).status, 401)
})
