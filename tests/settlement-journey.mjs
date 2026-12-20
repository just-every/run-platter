import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'
import { allocationAgreement, receiptInput } from './payment-allocation-fixture.mjs'
import { acceptRevenue } from './revenue-fixture.mjs'

const built = { entry: 'dist/server/index.js', assetsDirectory: 'dist/client' }
const agreement = (h, price) => allocationAgreement(h, { packages: [{ id: 'main', label: 'Delivery', price }], depositPercent: '25', paymentTerms: null })
const advance = async (h, date) => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(date + 'T12:00:00Z'), cron: '*/15 * * * *' })

function agent(h, key) {
 const call = (name, args, credential = key) => h.send('/api/platter/agent/mcp', {
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
 }, '', { authorization: 'Bearer ' + credential.token })
 const tool = async (name, args) => {
  const r = await call(name, args)
  assert.equal(r.status, 200)
  assert.ok(!r.value.error && !r.value.result.isError)
  if (name === 'read_settlements') assert.ok(!/synthetic|@|client|signer|csv|reference|reason|provider_charge|provider_refund|requestId|recorded_by|shareToken|internalPricing/i.test(r.text))
  return JSON.parse(r.value.result.content[0].text)
 }
 return { call, tool, read: id => tool('read_settlements', id ? { id } : {}) }
}

async function report(h, from, to = from) {
 const params = new URLSearchParams({ view: 'recorded-revenue', ...(from ? { bookedTo: '2000-01-01', receivedFrom: from, receivedTo: to } : {}) })
 const r = await h.send('/api/platter/pipeline?' + params, undefined, h.owner)
 assert.equal(r.status, 200)
 return r.value
}

export async function splitSettlement(t) {
 const h = await harness({ ...built, outboundService: () => assert.fail('Unexpected outbound request') })
 t.after(() => h.close())
 await advance(h, '2099-01-10')
 const { id, input } = await agreement(h, '2400'), key = await h.cmd('agent.create', { label: 'Settlement reader' })
 const { read, call, tool } = agent(h, key)
 const invoice = await h.cmd('invoice.export', { id })
 assert.equal((await h.cmd('invoice.export', { id })).id, invoice.id)
 const offer = await tool('read_proposal', { id }), { acceptance } = offer
 assert.deepEqual([offer.status, acceptance.optionId, acceptance.currency, acceptance.totalCents, acceptance.depositCents, offer.invoice.id],
  ['accepted', 'main', 'USD', 240000, 60000, invoice.id])
 const draft = await h.cmd('proposal.prepare', input)
 await h.cmd('followup.schedule', { id: draft.id, action: 'Confirm scope', dueDate: '2099-01-10' })
 const due = await tool('platter.followups.list', { owner: offer.sales_owner_id, period: 'today' })
 assert.deepEqual(due.rows.map(r => [r.id, r.ownerId, r.dueDate, r.period]), [[draft.id, offer.sales_owner_id, '2099-01-10', 'today']])
 assert.equal((await tool('platter.followups.list', { owner: 'unrecorded' })).count, 0)
 assert.equal((await tool('platter.followups.list', { period: 'upcoming' })).count, 0)
 const [empty] = (await read(id)).agreements
 assert.deepEqual(empty.invoice, { id: invoice.id, number: invoice.number, amountCents: 60000, currency: 'USD', exportedAt: invoice.exported_at })
 assert.deepEqual([empty.revision, empty.totalCents, empty.depositCents, empty.netReceivedCents, empty.outstandingCents, empty.receipts], [1,240000,60000,0,240000,[]])
 const [exported] = (await report(h)).totals
 assert.deepEqual([exported.valueCents, exported.exportedDepositCents, exported.netReceivedCents], [240000,60000,0])
 for (const [date, method, amount, net, shortfall] of [
  ['2099-01-15','check','200',20000,40000], ['2099-01-20','ach_credit','400',60000,0], ['2099-02-05','wire','1800',240000,0],
 ]) {
  const input = { ...receiptInput(id, method, amount), receivedOn: date }
  const receipt = await h.cmd('payment.record', input)
  assert.equal((await h.cmd('payment.record', input)).id, receipt.id)
  const [row] = (await read(id)).agreements
  assert.deepEqual([row.netReceivedCents, row.depositShortfallCents, row.outstandingCents], [net, shortfall, 240000 - net])
  const last = row.receipts.find(r => r.id === receipt.id)
  assert.deepEqual([last.amountCents, last.method, last.receivedOn, last.currency], [Number(amount)*100,method,date,'USD'])
  assert.equal((await report(h, '2099-01-01', date)).totals[0].netReceivedCents, net)
 }
 assert.equal((await read()).agreements[0].receipts.length, 3)
 const audit = await h.send('/api/platter/audit?action=mcp.read_settlements&subject=' + id, undefined, h.owner)
 assert.ok(audit.value.rows.some(r => r.actor_role === 'agent' && r.actor_id === 'agent:' + key.id))
 assert.equal((await call('read_settlements', { id, amount: 1 })).value.error.code, -32602)
 const team = await h.cmd('team.create', { name: 'Separate team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Restricted', teams: [team.id], shareConsent: true })
 const proposal = (await h.state()).proposals.find(p => p.id === id)
 await h.cmd('proposal.folder', { id, folderId: folder.id, shareConsent: true, version: proposal.version })
 assert.deepEqual(await read(), { agreements: [], totals: [] })
 for (const name of ['read_settlements', 'read_proposal']) {
  const hidden = (await call(name, { id })).value.result
  assert.equal(hidden.isError, true)
  assert.deepEqual(hidden, (await call(name, { id: crypto.randomUUID() })).value.result)
 }
 assert.deepEqual(await tool('platter.followups.list', { owner: offer.sales_owner_id, period: 'today' }), due)
 await h.cmd('agent.revoke', { id: key.id })
 assert.equal((await call('read_settlements', {})).status, 401)
}

export async function linkedSettlement(t) {
 let id, posts = 0, created = null, captured = false
 const confirmed = { id: 'synthetic-refund', currency: 'usd', status: 'succeeded', created: Date.parse('2099-03-01T00:00:00Z') / 1000 }
 let evidence = confirmed
 const root = await mkdtemp(join(tmpdir(), 'platter-settlement-'))
 const options = { ...built, root, outboundService: async request => {
  const url = new URL(request.url)
  assert.equal(url.hostname, 'api.stripe.com')
  if (url.pathname === '/v1/account') return Response.json({ id: 'synthetic-account' })
  if (url.pathname === '/v1/charges/synthetic-deposit') return Response.json({
   id: 'synthetic-deposit', amount: 60000, currency: 'usd', paid: true, status: 'succeeded', captured, amount_refunded: posts ? 10000 : 0, created,
   metadata: { platter_proposal_id: id, platter_revision: '1' },
  })
  assert.equal(url.pathname, '/v1/refunds')
  assert.equal(request.method, 'POST')
  const form = new URLSearchParams(await request.text())
  assert.equal(form.get('charge'), 'synthetic-deposit')
  posts++
  return Response.json({ ...evidence, charge: form.get('charge'), amount: Number(form.get('amount')) })
 } }
 let h
 t.after(async () => { try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) } })
 h = await harness({ ...options, unclaimed: true })
 await applyMigrations(h.db)
 await h.close()
 h = await harness(options)
 await advance(h, '2099-01-10')
 id = (await agreement(h, '2400')).id
 const control = await agreement(h, '800')
 await h.cmd('invoice.export', { id })
 const key = await h.cmd('agent.create', { label: 'Settlement reader' })
 const { read, call } = agent(h, key)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Payment reader', scopes: ['payments.read'] }, h.owner)
 assert.equal((await call('read_settlements', { id }, rest.value)).status, 403)
 await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: crypto.randomUUID(), consent: true })
 await advance(h, '2099-02-10')
 const link = { id, chargeId: 'synthetic-deposit', consent: true }
 await h.cmd('payment.bind', link, h.owner, 409)
 assert.equal((await read(id)).agreements[0].receivedCents, 0)
 captured = true
 const payment = await h.cmd('payment.bind', link)
 assert.equal((await read(id)).agreements[0].receipts[0].receivedOn, null)
 assert.equal((await report(h, '2000-01-01', '2100-01-01')).count, 0)
 created = Date.parse('2099-01-31T23:59:59Z') / 1000
 assert.equal((await h.cmd('payment.bind', link)).id, payment.id)
 const payments = await h.send('/api/platter/v1/payments', undefined, '', { authorization: 'Bearer ' + rest.value.token })
 assert.equal(payments.value[0].receivedOn, '2099-01-31')
 await h.cmd('payment.record', { ...receiptInput(id, 'wire', '1800'), receivedOn: '2099-02-05' })
 assert.equal((await read(id)).agreements[0].outstandingCents, 0)
 await advance(h, '2099-04-01')
 const refund = { paymentId: payment.id, requestId: crypto.randomUUID(), amount: '100', reason: 'Synthetic return', consent: true }
 assert.equal((await h.cmd('payment.refund', refund)).status, 'succeeded')
 const saved = await read(), row = saved.agreements.find(a => a.id === id), unpaid = saved.agreements.find(a => a.id === control.id)
 assert.deepEqual([row.receivedCents, row.refundedCents, row.netReceivedCents, row.outstandingCents], [240000,10000,230000,10000])
 assert.deepEqual(row.receipts.find(r => r.id === payment.id).refunds, [{ status: 'succeeded', amountCents: 10000, refundedOn: '2099-03-01' }])
 assert.deepEqual([unpaid.invoice, unpaid.receipts, unpaid.outstandingCents], [null,[],80000])
 assert.deepEqual([saved.totals[0].currency, saved.totals[0].totalCents, saved.totals[0].outstandingCents], ['USD',320000,90000])
 await h.close()
 h = await harness({ ...options, origin: h.origin, auth: h.auth, owner: h.owner })
 assert.equal((await h.cmd('payment.refund', refund)).status, 'succeeded')
 assert.equal(posts, 1)
 assert.deepEqual(await agent(h, key).read(), saved)
 const [all] = (await report(h)).totals
 assert.deepEqual([all.count, all.valueCents, all.exportedDepositCents, all.receivedCents, all.refundedCents, all.netReceivedCents], [2,320000,60000,240000,10000,230000])
 for (const [date, received, refunded] of [['2099-01-31',60000,0], ['2099-02-05',180000,0], ['2099-03-01',0,10000]]) {
  const period = await report(h, date), [total] = period.totals
  assert.deepEqual(period.rows.map(r => r.id), [id])
  assert.deepEqual([total.valueCents, total.exportedDepositCents, total.receivedCents, total.refundedCents, total.netReceivedCents], [0,0,received,refunded,received-refunded])
 }
 assert.equal((await report(h, '2099-01-01', '2099-03-31')).totals[0].netReceivedCents, 230000)
 const csv = await h.send('/api/platter/pipeline.csv?view=recorded-revenue&bookedTo=2000-01-01&receivedFrom=2099-03-01&receivedTo=2099-03-01', undefined, h.owner)
 assert.equal(csv.status, 200)
 assert.match(csv.text, /Total \(1 proposals\),,,,,USD,0\.00,,,,0\.00,0\.00,0\.00,100\.00,-100\.00,0\.00,0\.00/)
 assert.equal((await report(h, '2099-04-01')).count, 0)
 evidence = { ...confirmed, id: 'synthetic-pending', status: 'pending' }
 const pending = await h.cmd('payment.refund', { ...refund, requestId: crypto.randomUUID(), amount: '50' })
 assert.equal(pending.status, 'pending_provider')
 const [held] = (await agent(h, key).read(id)).agreements
 assert.deepEqual([held.receivedCents, held.netReceivedCents, held.uncertainRefundCents, held.outstandingCents], [240000,230000,5000,10000])
 for (const response of [confirmed, { ...confirmed, id: 'synthetic-mismatch', currency: 'aud' }]) {
  evidence = response
  const result = await h.cmd('payment.refund', { ...refund, requestId: crypto.randomUUID() })
  assert.equal(result.status, 'needs_review')
 }
 const [review] = (await agent(h, key).read(id)).agreements
 assert.deepEqual([review.refundedCents, review.netReceivedCents, review.uncertainRefundCents], [10000,230000,25000])
 assert.deepEqual(review.receipts.find(r => r.id === payment.id).refunds.map(r => r.refundedOn), ['2099-03-01', null, null, null])
 assert.equal((await report(h, '2099-03-01')).totals[0].netReceivedCents, -10000)

 const aud = await acceptRevenue(h, { clientId: control.clientId, currency: 'AUD' })
 await h.cmd('payment.record', { ...receiptInput(aud.id, 'wire', '700'), currency: 'AUD' })
 for (const { totals } of [await report(h), await agent(h, key).read()]) {
  assert.deepEqual(totals.map(t => [t.currency, t.count, t.netReceivedCents]), [['AUD',1,70000], ['USD',2,230000]])
 }
}
