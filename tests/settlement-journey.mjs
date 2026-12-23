import { unstable_splitSqlQuery } from 'wrangler'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'
import { allocationAgreement, receiptInput } from './payment-allocation-fixture.mjs'
import { acceptRevenue } from './revenue-fixture.mjs'

const built = { entry: 'dist/server/index.js', assetsDirectory: 'dist/client' }
const agreement = (h, price) => allocationAgreement(h, { packages: [{ id: 'main', label: 'Delivery', price }], depositPercent: '25', paymentTerms: null })
const advance = async (h, date) => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(date + 'T12:00:00Z'), cron: '*/15 * * * *' })

export function agent(h, key) {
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
 const { id, input } = await agreement(h, '2400'), key = await h.cmd('agent.create', { label: 'Settlement reader', scopes: ['proposals.read', 'settlements.read'] })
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

export async function persistentWorker(t, outboundService, settings = {}) {
 const root = await mkdtemp(join(tmpdir(), 'platter-settlement-'))
 const options = { ...built, root, outboundService, ...settings }
 let h
 t.after(async () => { try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) } })
 h = await harness({ ...options, unclaimed: true })
 await applyMigrations(h.db)
 return async () => {
  const session = h.owner ? { origin: h.origin, auth: h.auth, owner: h.owner } : {}
  await h.close()
  h = await harness({ ...options, ...session })
  return h
 }
}

export async function linkedSettlement(t) {
 let id, posts = 0, created = null, captured = false, atStripe = {}
 const confirmed = { id: 'synthetic-refund', currency: 'usd', status: 'succeeded', created: Date.parse('2099-03-01T00:00:00Z') / 1000 }
 let evidence = confirmed
 const restart = await persistentWorker(t, async request => {
  const url = new URL(request.url)
  assert.equal(url.hostname, 'api.stripe.com')
  if (url.pathname === '/v1/account') return Response.json({ id: 'synthetic-account' })
  if (url.pathname === '/v1/charges/synthetic-deposit') return Response.json({
   id: 'synthetic-deposit', amount: 60000, currency: 'usd', paid: true, status: 'succeeded', captured, amount_refunded: posts ? 10000 : 0, created, ...atStripe,
   metadata: { platter_proposal_id: id, platter_revision: '1' },
  })
  assert.equal(url.pathname, '/v1/refunds')
  assert.equal(request.method, 'POST')
  const form = new URLSearchParams(await request.text())
  assert.equal(form.get('charge'), 'synthetic-deposit')
  posts++
  return Response.json({ ...evidence, charge: form.get('charge'), amount: Number(form.get('amount')) })
 })
 let h = await restart()
 await advance(h, '2099-01-10')
 id = (await agreement(h, '2400')).id
 const control = await agreement(h, '800')
 await h.cmd('invoice.export', { id })
 const key = await h.cmd('agent.create', { label: 'Settlement reader', scopes: ['proposals.read', 'settlements.read'] })
 const { read, call } = agent(h, key)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Payment reader', scopes: ['payments.read'] }, h.owner)
 assert.equal((await call('read_settlements', { id }, rest.value)).status, 403)
 await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: crypto.randomUUID(), consent: true })
 await advance(h, '2099-02-10')
 const link = { id, chargeId: 'synthetic-deposit', consent: true }
 await h.cmd('payment.bind', link, h.owner, 409)
 assert.equal((await read(id)).agreements[0].receivedCents, 0)
 captured = true
 // Money that went back, or that the client's bank contests, is not a deposit the firm holds.
 for (atStripe of [{ amount_refunded: 30000 }, { disputed: true }]) await h.cmd('payment.bind', link, h.owner, 409)
 assert.equal((await read(id)).agreements[0].receivedCents, 0)
 // A person may still link a contested one, to answer the bank with the signed agreement.
 const payment = await h.cmd('payment.bind', { ...link, contested: true })
 atStripe = {}
 assert.equal((await read(id)).agreements[0].receipts[0].receivedOn, null)
 assert.equal((await report(h, '2000-01-01', '2100-01-01')).count, 0)
 created = Date.parse('2099-01-31T23:59:59Z') / 1000
 assert.equal((await h.cmd('payment.bind', link)).id, payment.id)
 await h.cmd('payment.reverse', { id, revision: 1, currency: 'USD', paymentId: payment.id, requestId: crypto.randomUUID(),
  amount: '100', reversedOn: '2099-02-10', reason: 'Synthetic return', consent: true }, h.owner, 409)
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
 h = await restart()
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
 const deposit = held.application.obligations[0]
 assert.deepEqual([deposit.kind, deposit.appliedCents, deposit.reversedCents, deposit.netCents, held.application.remainingDepositCents],
  ['deposit',60000,10000,50000,10000])
 assert.equal(held.application.receipts.find(r => r.receiptId === payment.id).linkedDeposit, deposit.obligationRef)
 assert.deepEqual(held.application.allocations, [])
 assert.equal(held.application.unappliedCents, 180000)
 assert.deepEqual(held.application.limits, ['no_frozen_schedule', 'uncertain_refund'])
 for (const response of [confirmed, { ...confirmed, id: 'synthetic-mismatch', currency: 'aud' }]) {
  evidence = response
  const result = await h.cmd('payment.refund', { ...refund, requestId: crypto.randomUUID() })
  assert.equal(result.status, 'needs_review')
 }
 const [review] = (await agent(h, key).read(id)).agreements
 assert.deepEqual([review.refundedCents, review.netReceivedCents, review.uncertainRefundCents], [10000,230000,25000])
 assert.deepEqual(review.application, held.application)
 assert.deepEqual(review.receipts.find(r => r.id === payment.id).refunds.map(r => r.refundedOn), ['2099-03-01', null, null, null])
 assert.equal((await report(h, '2099-03-01')).totals[0].netReceivedCents, -10000)

 const aud = await acceptRevenue(h, { clientId: control.clientId, currency: 'AUD' })
 await h.cmd('payment.record', { ...receiptInput(aud.id, 'wire', '700'), currency: 'AUD' })
 for (const { totals } of [await report(h), await agent(h, key).read()]) {
  assert.deepEqual(totals.map(t => [t.currency, t.count, t.netReceivedCents]), [['AUD',1,70000], ['USD',2,230000]])
 }
}

export async function offlineReversal(t) {
 const mail = []
 let outbound = 0
 const restart = await persistentWorker(t, async request => {
  outbound++
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  mail.push(await request.json())
  return Response.json({ id: 'synthetic-mail-' + mail.length })
 }, { origin: 'https://platter.example', auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID() } })
 let h = await restart()
 await advance(h, '2099-01-10')
 const { id, clientId } = await agreement(h, '2400')
 const invoice = await h.cmd('invoice.export', { id }), key = await h.cmd('agent.create', { label: 'Settlement reader', scopes: ['proposals.read', 'settlements.read'] })
 const { read, call, tool } = agent(h, key), accepted = await tool('read_proposal', { id })
 const email = 'synthetic-operator@example.test'
 assert.equal((await h.send('/auth/invite', { email, displayName: 'Operator', role: 'member' }, h.owner)).status, 202)
 assert.equal((await h.send('/auth/magic-link', { email })).status, 202)
 const link = mail.findLast(m => m.to.includes(email)).text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
 const confirmed = await h.send('/auth/confirm', { token: new URL(link).searchParams.get('token') })
 assert.equal(confirmed.status, 303)
 const operator = confirmed.cookie, operatorId = (await h.state(operator)).actor.id
 const wires = []
 for (const [amount, receivedOn] of [['200','2099-01-15'], ['400','2099-01-20'], ['1800','2099-02-05']]) {
  wires.push(await h.cmd('payment.record', { ...receiptInput(id, 'wire', amount), receivedOn, reference: 'Synthetic wire ' + amount }))
 }
 const [before] = (await read(id)).agreements
 assert.deepEqual([before.netReceivedCents, before.outstandingCents, before.exportedDepositCents], [240000,0,60000])
 await advance(h, '2099-04-01')
 const sent = outbound
 const name = 'payment.reverse', input = { id, paymentId: wires[2].id, currency: 'USD', revision: 1, requestId: crypto.randomUUID(),
  amount: '100', reversedOn: '2099-03-01', reason: 'Synthetic wire return', consent: true }
 await h.cmd('payment.refund', input, h.owner, 404)
 await h.cmd(name, input, '', 401)
 await h.cmd(name, input, operator, 403)
 assert.equal((await call(name, input)).value.error.code, -32602)
 assert.equal((await h.send('/api/platter/agent/command', { name, input }, '', { authorization: 'Bearer ' + key.token })).status, 403)
 await h.cmd('member.set', { operatorId, role: 'billing', version: 0, teams: [] })
 for (const change of [{ consent: false }, { amount: '0' }, { reversedOn: '2099-02-30' }, { reason: '' }])
  await h.cmd(name, { ...input, ...change }, operator, 400)
 for (const change of [{ revision: 2 }, { currency: 'AUD' }, { reversedOn: '2099-01-01' }, { reversedOn: '2099-04-02' }, { amount: '1800.01' }])
  await h.cmd(name, { ...input, ...change }, operator, 409)
 const page = await h.send('/app/proposal?id=' + id, undefined, operator)
 assert.ok(page.text.includes('name=payment.reverse') && !page.text.includes('name=payment.refund'))
 const form = page.text.match(/<form [^>]*name=payment\.reverse[^>]*>.*?<\/form>/gs).find(f => f.includes(input.paymentId))
 const action = form.match(/action="([^"]+)"/)[1].replaceAll('&amp;', '&')
 const fields = Object.fromEntries([...form.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(([, k, v]) => [k, v]))
 input.requestId = fields.requestId
 const saved = await h.mf.dispatchFetch(h.origin + action, {
  method: 'POST', headers: { origin: h.origin, cookie: operator, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ ...fields, amount: input.amount, reversedOn: input.reversedOn, reason: input.reason, consent: 'yes' }),
 })
 assert.equal(saved.status, 200)
 assert.ok((await saved.text()).includes('Returned on 2099-03-01 · Synthetic wire return'))
 for (const change of [{ amount: '101' }, { paymentId: wires[1].id }, { reason: 'Different' }, { requestId: crypto.randomUUID() }])
  await h.cmd(name, { ...input, ...change }, operator, 409)
 const [after] = (await read(id)).agreements
 assert.deepEqual([after.receivedCents, after.refundedCents, after.netReceivedCents, after.outstandingCents, after.uncertainRefundCents], [240000,10000,230000,10000,0])
 assert.deepEqual(after.receipts.find(r => r.id === input.paymentId).refunds, [{ status: 'succeeded', amountCents: 10000, refundedOn: input.reversedOn }])
 assert.deepEqual(after.invoice, before.invoice)
 assert.deepEqual((await tool('read_proposal', { id })).acceptance, accepted.acceptance)
 assert.deepEqual(await h.cmd('invoice.export', { id }), invoice)
 for (const [from, to, received, returned] of [['2099-01-01','2099-01-31',60000,0], ['2099-02-05','2099-02-05',180000,0], ['2099-03-01','2099-03-01',0,10000]]) {
  const [period] = (await report(h, from, to)).totals
  assert.deepEqual([period.exportedDepositCents, period.receivedCents, period.refundedCents, period.netReceivedCents], [0,received,returned,received-returned])
 }
 assert.equal((await report(h, '2099-04-01')).count, 0)
 h = await restart()
 assert.equal((await h.cmd(name, input, operator)).id, input.requestId)
 assert.deepEqual((await agent(h, key).read(id)).agreements, [after])
 const receipt = (await h.state(operator)).paymentRecords.find(r => r.id === input.paymentId)
 assert.deepEqual([receipt.unallocatedCents, receipt.refunds[0].requested_by, receipt.refunds[0].provider_refund], [170000,operatorId,null])
 const audit = await h.send('/api/platter/audit?action=payment.reverse', undefined, h.owner)
 assert.deepEqual(audit.value.rows.map(r => [r.subject, r.actor_role, r.actor_id]), [[input.requestId,'billing',operatorId]])
 assert.equal(outbound, sent)
 const aud = await acceptRevenue(h, { clientId, currency: 'AUD' })
 const other = await h.cmd('payment.record', { ...receiptInput(aud.id,'wire','700'), currency: 'AUD' })
 await h.cmd(name, { ...input, paymentId: other.id, requestId: crypto.randomUUID() }, operator, 409)
 for (const { totals } of [await report(h), await agent(h, key).read()])
  assert.deepEqual(totals.map(r => [r.currency, r.netReceivedCents]), [['AUD',70000],['USD',230000]])
 await h.cmd(name, { ...input, amount: '1700.01', requestId: crypto.randomUUID() }, operator, 409)
 const race = await Promise.all(['A','B'].map(reason => h.send('/api/platter/command', { name, input: {
  ...input, paymentId: wires[0].id, requestId: crypto.randomUUID(), reason, amount: '200',
 } }, operator)))
 assert.deepEqual(race.map(r => r.status).sort(), [200,409])
 assert.equal((await agent(h, key).read(id)).agreements[0].outstandingCents, 30000)
 const team = await h.cmd('team.create', { name: 'Separate team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Restricted', teams: [team.id], shareConsent: true })
 const proposal = (await h.state()).proposals.find(p => p.id === id)
 await h.cmd('proposal.folder', { id, folderId: folder.id, shareConsent: true, version: proposal.version })
 await h.cmd(name, input, operator, 403)
 await h.cmd(name, { ...input, requestId: crypto.randomUUID(), amount: '20' }, operator, 403)
 assert.ok(!(await h.state(operator)).paymentRecords.some(r => r.proposal_id === id))
 assert.deepEqual((await agent(h, key).read()).totals.map(t => t.currency), ['AUD'])
 assert.equal((await agent(h, key).call('read_settlements', { id })).value.result.isError, true)
}

export async function bookingOrigin(t) {
 const mail = []
 const restart = await persistentWorker(t, async request => {
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  mail.push(await request.json())
  return Response.json({ id: 'synthetic-mail-' + mail.length })
 }, { origin: 'https://platter.example', auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID() } })
 let h = await restart()
 await advance(h, '2099-01-10')
 const email = 'synthetic-billing@example.test'
 assert.equal((await h.send('/auth/invite', { email, displayName: 'Billing', role: 'member' }, h.owner)).status, 202)
 assert.equal((await h.send('/auth/magic-link', { email })).status, 202)
 const link = mail.findLast(m => m.to.includes(email)).text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
 const billing = (await h.send('/auth/confirm', { token: new URL(link).searchParams.get('token') })).cookie
 await h.cmd('member.set', { operatorId: (await h.state(billing)).actor.id, role: 'billing', version: 0, teams: [] })

 const client = await h.cmd('client.save', { name: 'Synthetic studio', email: 'synthetic-studio@example.test' })
 const draft = { clientId: client.id, title: 'Studio work', scope: 'Studio shoot', depositPercent: 25,
  packages: [{ id: 'main', label: 'Delivery', price: '2400' }] }
 const { id } = await h.cmd('proposal.prepare', draft)
 const key = await h.cmd('agent.create', { label: 'Settlement reader', scopes: ['proposals.read', 'settlements.read'] })
 const proposal = () => agent(h, key).tool('read_proposal', { id })
 const settlement = async () => (await agent(h, key).read(id)).agreements[0]
 const issue = async (scopes, bookingInstallationId) => {
  const r = await h.send('/api/platter/v1/keys', { label: 'Synthetic connector', scopes, bookingInstallationId }, h.owner)
  assert.equal(r.status, 200)
  return r.value
 }
 const installationId = 'desk_A716', endpoint = '/api/platter/v1/proposals/' + id + '/origin'
 const writer = await issue(['proposals.write'], installationId), reader = await issue(['proposals.read'])
 const rest = (credential, body) => h.send(endpoint, body, '', { authorization: 'Bearer ' + credential.token })
 const input = { installationId, bookingId: 'bk_A401', revision: 1, version: 1, originVersion: 0, action: 'link' }
 const command = { name: 'proposal.origin', input: { id, ...input } }
 assert.equal((await h.send(endpoint, input)).status, 401)
 assert.equal((await h.send(endpoint)).status, 401)
 assert.equal((await h.send('/api/platter/command', command)).status, 401)
 assert.equal((await h.send('/api/platter/agent/command', command, '', { authorization: 'Bearer ' + key.token })).status, 403)
 assert.equal((await rest(key, input)).status, 401)
 assert.equal((await rest(reader, input)).status, 403)
 assert.equal((await rest(await issue(['payments.read']), input)).status, 403)
 assert.equal((await rest(await issue(['proposals.write']), input)).status, 403)
 assert.equal((await rest(writer)).status, 403)
 assert.equal((await rest(writer, { ...input, installationId: 'desk_B716' })).status, 403)
 await h.cmd(command.name, command.input, billing, 403)
 for (const bad of [{ source: 'integration' }, { role: 'owner' }, { recordedAt: 1 }, { bookingId: 'https://example.test/' },
  { installationId: 'person@example.test' }, { bookingId: 'x'.repeat(129) }, { action: 'held' }]) {
  await h.cmd(command.name, { ...command.input, ...bad }, h.owner, 400)
  assert.equal((await rest(writer, { ...input, ...bad })).status, 400)
 }
 assert.equal((await proposal()).origin, undefined)
 const pasted = await h.cmd('proposal.prepare', { ...draft, scope: 'Booking bk_Pasted001', origin: input })
 const unlinked = await agent(h, key).tool('read_proposal', { id: pasted.id })
 assert.equal(unlinked.scope, 'Booking bk_Pasted001')
 assert.equal(unlinked.origin, undefined)

 const setup = await h.mf.dispatchFetch(h.origin + '/setup', {
  method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
 })
 assert.equal(setup.status, 303)
 // Submit the actual private seller form, then correct its testimony from a bound writer.
 const page = await h.send('/app/proposal?id=' + id, undefined, h.owner)
 assert.equal(page.status, 200)
 const form = page.text.match(/<form [^>]*name=proposal\.origin[^>]*>.*?<\/form>/s)[0]
 const fields = Object.fromEntries([...form.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(([, k, v]) => [k, v]))
 const saved = await h.mf.dispatchFetch(h.origin + form.match(/action="([^"]+)"/)[1].replaceAll('&amp;', '&'), {
  method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ ...fields, installationId, bookingId: 'bk_H711' }),
 })
 assert.equal(saved.status, 200)
 assert.ok((await saved.text()).includes('Human testimony'))
 const human = (await proposal()).origin.current
 assert.deepEqual([human.source, human.actorId, human.bookingId, human.revision, human.originVersion, human.afterAcceptance],
  ['human', (await h.state()).actor.id, 'bk_H711', 1, 1, false])
 assert.equal((await rest(writer, input)).status, 409)
 const write = { ...input, originVersion: 1 }
 const result = await rest(writer, write)
 assert.equal(result.status, 200)
 assert.deepEqual((await rest(writer, write)).value, result.value)
 const origin = (await proposal()).origin
 assert.deepEqual(origin.history, [human, origin.current])
 assert.deepEqual([origin.current.actorId, origin.current.source, origin.current.installationId, origin.current.bookingId],
  ['agent:' + writer.id, 'integration', installationId, input.bookingId])
 assert.ok(origin.current.recordedAt >= human.recordedAt)
 assert.deepEqual((await rest(reader)).value.origin, origin)
 assert.equal((await agent(h, key).tool('search_proposals', { query: input.bookingId })).proposalCount, 0)
 const pair = { installationId, bookingId: input.bookingId }
 const listed = await h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, '',
  { authorization: 'Bearer ' + key.token })
 const search = listed.value.result.tools.find(t => t.name === 'search_proposals')
 for (const field of ['installationId', 'bookingId', 'afterId']) assert.equal(search.inputSchema.properties[field].type, 'string')
 assert.ok(!(await agent(h, key).tool('search_proposals', {})).proposals.some(p => 'origin' in p || 'originVersion' in p))
 const discover = (options = {}) => agent(h, key).tool('search_proposals', { ...pair, ...options })
 const empty = { proposals: [], nextAfterId: null }
 const single = (id, originVersion) => ({ proposals: [{ id, originVersion }], nextAfterId: null })
 assert.deepEqual(await discover(), single(id, 2))
 for (const args of [{ installationId }, { bookingId: input.bookingId }, { afterId: id }, { ...pair, query: '' },
  { ...pair, status: 'draft' }, { ...pair, bookingId: 'bk_*' }, { ...pair, limit: 101 }]) {
  assert.equal((await agent(h, key).call('search_proposals', args)).value.error.code, -32602)
 }
 assert.deepEqual(await discover({ bookingId: input.bookingId.toLowerCase() }), empty)
 assert.deepEqual(await discover({ bookingId: 'bk_Pasted001' }), empty)
 const foreignWriter = await issue(['proposals.write'], 'desk_B716')
 assert.equal((await rest(foreignWriter, { ...write, originVersion: 2, installationId: 'desk_B716' })).status, 403)
 // Invoke the built Worker directly so the loopback upstream cannot normalize Host.
 const worker = await h.mf.getWorker()
 for (const url of [h.origin, 'https://other.example']) {
  const refused = await worker.fetch(url + endpoint, {
   method: 'POST', headers: { authorization: 'Bearer ' + writer.token, host: 'other.example', 'content-type': 'application/json' },
   body: JSON.stringify(write),
  })
  assert.equal(refused.status, 403)
  assert.equal((await refused.json()).error, 'Wrong application origin')
 }
 const copy = await h.cmd('proposal.duplicate', { id, version: 1 })
 assert.equal((await agent(h, key).tool('read_proposal', { id: copy.id })).origin, undefined)
 const otherClient = await h.cmd('client.save', { name: 'Synthetic substitute', email: 'synthetic-substitute@example.test' })
 const writeLink = (proposalId, credential, body = input) => h.send('/api/platter/v1/proposals/' + proposalId + '/origin',
  body, '', { authorization: 'Bearer ' + credential.token })
 await h.cmd('proposal.origin', { ...input, id: copy.id })
 assert.deepEqual(await discover(), single(id, 2))
 await h.cmd('proposal.revise', { ...draft, id: copy.id, version: 1, clientId: otherClient.id })
 const reassigned = await agent(h, key).tool('read_proposal', { id: copy.id })
 assert.equal(reassigned.origin.current, null)
 assert.equal(reassigned.origin.history[0].bookingId, input.bookingId)
 const switched = await h.cmd('proposal.prepare', draft)
 assert.equal((await writeLink(switched.id, writer)).status, 200)
 await h.cmd('proposal.revise', { ...draft, id: switched.id, version: 1, clientId: otherClient.id })
 await h.cmd('proposal.revise', { ...draft, id: switched.id, version: 2 })
 assert.equal((await agent(h, key).tool('read_proposal', { id: switched.id })).origin.current, null)
 assert.deepEqual(await discover(), single(id, 2))
 await h.cmd('proposal.revise', { ...draft, id, version: 1, title: 'Two studio sessions' })
 assert.equal((await rest(writer, { ...write, originVersion: 2 })).status, 409)
 assert.deepEqual((await proposal()).origin, origin)
 await h.cmd('proposal.approve', { id, version: 2, revision: 2 })
 const path = new URL((await h.cmd('proposal.send', { id, version: 3 })).shareUrl).pathname
 const privateData = /desk_A716|bk_H711|bk_A401|bk_C909|proposal\.origin|originVersion/
 const clean = r => { assert.equal(r.status, 200); assert.ok(!privateData.test(r.text)) }
 clean(await h.send(path))
 clean(await h.send('/api/platter/agent/context', undefined, '', { authorization: 'Bearer ' + key.token }))
 assert.equal((await h.send('/app/proposal?id=' + id, undefined, billing)).text.includes('desk_A716'), false)
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const code = (await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %'").bind(id).first()).body.match(/\b\d{6}\b/)[0]
 const verified = await h.send(path + '/action?name=code.verify', { code })
 clean(verified)
 clean(await h.send(path + '/data.json', undefined, verified.cookie))
 const pdf = await h.mf.dispatchFetch(h.origin + path + '/download.pdf?optionId=main', { headers: { host: new URL(h.origin).host, cookie: verified.cookie } })
 assert.equal(pdf.status, 200)
 const pages = await (await import('./pdf-document.mjs')).pdfPages(await pdf.arrayBuffer())
 assert.ok(pages.join(' ').includes('Two studio sessions') && !privateData.test(pages.join(' ')))
 clean(await h.send(path + '/action?name=accept', { name: 'Synthetic signer', optionId: 'main', consent: true }, verified.cookie))
 const accepted = await proposal()
 assert.deepEqual([accepted.status, accepted.revision, accepted.acceptance.totalCents, accepted.acceptance.depositCents, accepted.origin],
  ['accepted', 2, 240000, 60000, origin])
 assert.equal((await settlement()).netReceivedCents, 0)
 const invoice = await h.cmd('invoice.export', { id })
 const wire = { ...receiptInput(id, 'wire', '600'), revision: 2, receivedOn: '2099-01-10' }
 await h.cmd('payment.record', { ...wire, consent: false }, h.owner, 400)
 const unpaid = await settlement()
 assert.deepEqual([unpaid.id, unpaid.revision, unpaid.acceptedAt, unpaid.totalCents, unpaid.depositCents],
  [accepted.id, accepted.acceptance.revision, accepted.acceptance.acceptedAt, accepted.acceptance.totalCents, accepted.acceptance.depositCents])
 assert.deepEqual([unpaid.currency, unpaid.revision, unpaid.invoice.id, unpaid.exportedDepositCents, unpaid.netReceivedCents, unpaid.outstandingCents, unpaid.receipts, unpaid.origin],
  ['USD', 2, invoice.id, 60000, 0, 240000, [], origin])
 const receipt = await h.cmd('payment.record', wire, billing)
 assert.equal((await h.cmd('payment.record', wire, billing)).id, receipt.id)
 const paid = await settlement()
 assert.deepEqual([paid.receipts.map(r => r.id), paid.netReceivedCents, paid.outstandingCents, paid.origin], [[receipt.id],60000,180000,origin])
 assert.deepEqual(await discover(), single(id, 2))
 const correction = { ...write, bookingId: 'bk_C909', revision: 2, version: accepted.version, originVersion: 2 }
 const frozen = async () => Promise.all(['p_proposals','p_acceptances','p_invoices','p_payment_records','p_revisions'].map(async table =>
  (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
 const before = await frozen(), sent = mail.length
 assert.equal((await rest(writer, correction)).status, 200)
 assert.equal((await rest(writer, { ...correction, bookingId: 'bk_D001' })).status, 409)
 h = await restart()
 assert.deepEqual((await rest(writer, write)).value, result.value)
 assert.equal((await rest(writer, correction)).status, 200)
 assert.deepEqual(await discover(), empty)
 const correctedPair = { installationId, bookingId: correction.bookingId }
 const match = await discover(correctedPair)
 assert.deepEqual(match, single(id, 3))
 const [candidate] = match.proposals
 const reread = await agent(h, key).tool('read_proposal', { id: candidate.id })
 assert.equal(reread.origin.current.actorId, 'agent:' + writer.id)
 assert.equal(reread.origin.version, candidate.originVersion)
 const [corrected] = (await agent(h, key).read(candidate.id)).agreements
 assert.deepEqual(reread.acceptance, accepted.acceptance)
 assert.deepEqual(corrected, { ...paid, origin: reread.origin })
 assert.deepEqual(corrected.origin.history.slice(0, 2), origin.history)
 assert.deepEqual([corrected.origin.version, corrected.origin.current.bookingId, corrected.origin.current.afterAcceptance, corrected.origin.current.revision], [3,'bk_C909',true,2])
 assert.deepEqual(await frozen(), before)
 assert.deepEqual(await h.cmd('invoice.export', { id }), invoice)
 clean(await h.send(path + '/data.json', undefined, verified.cookie))
 clean(await h.send(path, undefined, verified.cookie))
 assert.ok(!privateData.test(JSON.stringify(mail)))
 assert.equal(mail.length, sent)
 assert.ok(!JSON.stringify(await agent(h, key).read()).includes(installationId))
 clean(await h.send('/api/platter/invoices/' + invoice.id + '.csv', undefined, h.owner))
 const audit = await h.send('/api/platter/audit?action=proposal.origin&subject=' + id, undefined, h.owner)
 assert.deepEqual(audit.value.rows.map(r => [r.actor_id,r.occurred_at]).sort(), corrected.origin.history.map(e => [e.actorId,e.recordedAt]).sort())
 console.log('Booking proof', id, 'revision', corrected.revision, 'USD cents', corrected.totalCents, 'export', unpaid.exportedDepositCents,
  'net', unpaid.netReceivedCents, '->', corrected.netReceivedCents, 'outstanding', corrected.outstandingCents, 'history', corrected.origin.version)

 // Identical booking IDs can belong to unrelated installations. Human
 // testimony supersedes the integration even if it repeats the same pair.
 const prepare = async () => (await h.cmd('proposal.prepare', draft)).id
 const other = await prepare(), repeated = await prepare(), second = await prepare()
 const otherPair = { ...correctedPair, installationId: 'desk_B716' }
 assert.equal((await writeLink(other, foreignWriter, { ...input, ...otherPair })).status, 200)
 assert.deepEqual(await discover(otherPair), single(other, 1))
 for (const proposalId of [repeated, second])
  assert.equal((await writeLink(proposalId, writer, { ...input, ...correctedPair })).status, 200)
 await h.cmd('proposal.origin', { ...input, ...correctedPair, id: repeated, originVersion: 1 })
 assert.equal((await agent(h, key).tool('read_proposal', { id: repeated })).origin.current.source, 'human')
 const expected = [{ id, originVersion: 3 }, { id: second, originVersion: 1 }].sort((a, b) => a.id < b.id ? -1 : 1)
 const pageOne = await discover({ ...correctedPair, limit: 1 })
 assert.deepEqual(pageOne, { proposals: [expected[0]], nextAfterId: expected[0].id })
 const pageTwo = await discover({ ...correctedPair, limit: 1, afterId: pageOne.nextAfterId })
 assert.deepEqual(pageTwo, { proposals: [expected[1]], nextAfterId: null })
 assert.deepEqual(await discover(correctedPair), { proposals: expected, nextAfterId: null })
 console.log('Exact booking search', correctedPair.installationId, correctedPair.bookingId, 'pages', pageOne.proposals.length, pageTwo.proposals.length,
  'matches', expected, 'old pair', (await discover()).proposals.length)

 const team = await h.cmd('team.create', { name: 'Separate team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Restricted', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { id, folderId: folder.id, shareConsent: true, version: accepted.version })
 assert.deepEqual(await discover({ ...correctedPair, limit: 1 }), single(second, 1))
 assert.equal((await rest(reader)).status, 403)
 assert.equal((await rest(writer, correction)).status, 403)
 for (const name of ['read_settlements', 'read_proposal']) {
  const hidden = (await agent(h, key).call(name, { id })).value.result
  assert.equal(hidden.isError, true)
  assert.deepEqual(hidden, (await agent(h, key).call(name, { id: crypto.randomUUID() })).value.result)
 }
 assert.equal((await h.send('/api/platter/v1/keys/' + writer.id + '/revoke', {}, h.owner)).status, 200)
 assert.equal((await rest(writer, correction)).status, 401)
 // Revoking a writer prevents further writes and preserves its recorded evidence.
 assert.deepEqual(await discover(correctedPair), single(second, 1))
 await h.cmd('proposal.origin', { id: second, installationId, action: 'retire', revision: 1, version: 1, originVersion: 1 })
 assert.deepEqual(await discover(correctedPair), empty)
 const retired = (await agent(h, key).tool('read_proposal', { id: second })).origin
 assert.equal(retired.current, null)
 assert.deepEqual(retired.history.map(e => e.action), ['link', 'retire'])
 await h.cmd('agent.revoke', { id: key.id })
 assert.equal((await agent(h, key).call('search_proposals', otherPair)).status, 401)
 assert.equal((await agent(h, key).call('read_proposal', { id })).status, 401)
}

export async function originUpgrade(t) {
 const outboundService = () => assert.fail('Unexpected outbound request')
 const h = await harness({ ...built, migrateThrough: '0124_refund_dates.sql', outboundService })
 t.after(() => h.close())
 // Isolate 0125 on the 0124 origin schema. The current Worker also needs
 // the independent follow-up, delivery and question tables to render the
 // staff and signed buyer pages while creating the pre-origin agreement.
 const originMigration = '0125_proposal_origins.sql'
 const apply = async file => {
  const sql = await readFile('migrations/core/' + file, 'utf8')
  await h.db.batch(unstable_splitSqlQuery(sql).map(statement => h.db.prepare(statement)))
 }
 for (const file of (await readdir('migrations/core')).filter(f => f.endsWith('.sql') && f > originMigration).sort())
  await apply(file)
 assert.equal(await h.db.prepare("SELECT name FROM sqlite_master WHERE name='p_proposal_origins'").first(), null)
 const { id, path, cookie } = await allocationAgreement(h, { scope: 'Booking bk_Pasted001' })
 const invoice = await h.cmd('invoice.export', { id })
 const key = await h.cmd('agent.create', { label: 'Existing reader', scopes: ['proposals.read', 'settlements.read'] })
 const old = await agent(h, key).read()
 await apply(originMigration)
 // Compare every prior field and the exact-only, still unallocated schedule.
 const [schedule] = (await h.state()).paymentSchedules
 const obligations = [schedule.deposit, ...schedule.rows].map(({ kind, amountCents, index, obligationRef }) =>
  ({ kind, amountCents, rowIndex: index, obligationRef, appliedCents: 0, reversedCents: 0, netCents: 0, remainingCents: amountCents }))
 const application = { currency: 'USD', remainingDepositCents: 30000, unappliedCents: 0, obligations, receipts: [], allocations: [], limits: [] }
 assert.ok(!('application' in old.agreements[0]))
 const expected = { ...old.agreements[0], application }
 assert.deepEqual(await agent(h, key).read(id), { ...old, agreements: [expected] })
 const p = await agent(h, key).tool('read_proposal', { id })
 assert.equal(p.origin, undefined)
 assert.equal(p.scope, 'Booking bk_Pasted001')
 assert.ok((await h.send(path, undefined, cookie)).text.includes('bk_Pasted001'))
 assert.deepEqual(await h.cmd('invoice.export', { id }), invoice)

 const other = await harness({ ...built, outboundService })
 t.after(() => other.close())
 assert.equal((await agent(other, key).call('read_proposal', { id })).status, 401)
 const foreign = await other.cmd('agent.create', { label: 'Other workspace', scopes: ['proposals.read', 'settlements.read'] })
 const pair = { installationId: 'desk_A716', bookingId: 'bk_Pasted001' }
 assert.equal((await agent(other, key).call('search_proposals', pair)).status, 401)
 assert.deepEqual(await agent(h, key).tool('search_proposals', pair), { proposals: [], nextAfterId: null })
 assert.equal((await agent(other, foreign).call('read_settlements', { id })).value.result.isError, true)
 const change = { id, revision: p.revision, version: p.version, originVersion: 0, installationId: 'desk_A716', action: 'link' }
 await other.cmd('proposal.origin', { ...change, bookingId: 'bk_Other' }, other.owner, 404)
 const race = await Promise.all(['bk_First', 'bk_Second'].map(bookingId => h.send('/api/platter/command',
  { name: 'proposal.origin', input: { ...change, bookingId } }, h.owner)))
 assert.deepEqual(race.map(r => r.status).sort(), [200,409])
 assert.equal((await h.send('/api/platter/audit?action=proposal.origin', undefined, h.owner)).value.rows.length, 1)
 await h.cmd('proposal.origin', { ...change, action: 'retire', originVersion: 1 })
 const { origin, ...money } = (await agent(h, key).read(id)).agreements[0]
 assert.equal(origin.current, null)
 assert.equal(origin.history.length, 2)
 assert.deepEqual(money, expected)
}
