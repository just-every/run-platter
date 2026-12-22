import assert from 'node:assert/strict'
import test from 'node:test'
import { depositEdge, signedDeposit } from './collection-journey.mjs'
import { endpoint, lab, today } from './followup-agent-lab.mjs'
import { harness } from './harness.mjs'
import { connectOfflineAccounting, invoiceLinkInput, offlineAccountingFake } from './offline-accounting-fixture.mjs'
import { allocationAgreement } from './payment-allocation-fixture.mjs'

const grants = ['proposals.read', 'settlements.read', 'payments.record', 'agreements.change']
const agreed = { revision: 1, currency: 'USD', agreedBy: 'Avery Buyer and the studio owner' }

test('PAY-007 / PAY-008 a lower price or cancelled job sets what is owed everywhere and leaves the signed terms alone', async t => {
 const { h, issue, call, read } = await lab(t), key = await issue(grants)
 const run = (name, args) => read(args, name.startsWith('read_') ? name : 'platter.' + name, key)
 const refused = async (args, message, grant = key) => {
  const { value } = await call(args, 'platter.agreements.change', grant)
  assert.match(value.error?.message ?? value.result.content[0].text, message)
  assert.ok(value.error || value.result.isError)
 }
 const job = async (price, paid = []) => {
  const { id, path, cookie } = await allocationAgreement(h, { packages: [{ id: 'main', label: 'Work', price }], depositPercent: '50', paymentTerms: undefined })
  for (const [i, amountCents] of paid.entries()) await run('payments.record', { id, revision: 1, currency: 'USD', paymentId: id + i, amountCents, method: 'wire', reference: 'W' + i + id, receivedOn: today })
  return { id, page: async () => (await h.send(path, undefined, cookie)).text }
 }
 const change = (id, currentTotalCents, newTotalCents, kind, more) => ({ id, ...agreed, changeId: 'cn-' + id, kind, currentTotalCents, newTotalCents, agreedOn: today, reason: 'Private reason', ...more })
 const [credited, returned, unpaid, owedBack, part, control] = [await job('2880', [144000, 126000]), await job('1800', [90000]), await job('1200'), await job('1200', [60000]), await job('1600'), await job('1000', [50000])]
 const signed = async () => (await h.db.prepare('SELECT * FROM p_acceptances ORDER BY proposal_id').all()).results
 const before = await signed()

 // A return alone leads to the step that settles it.
 const back = await run('payments.return', { id: returned.id, revision: 1, currency: 'USD', returnId: 'rf-1', paymentId: returned.id + 0, amountCents: 45000, reason: 'Half back', returnedOn: today })
 assert.equal(back.remainingCents, 135000)
 assert.match(back.next, /platter\.agreements\.change if this grant lists it, or a person does under Payments and refunds/)

 await refused(change(credited.id, 288000, 300000, 'reduced'), /change order/)
 await refused(change(credited.id, 280000, 270000, 'reduced'), /owes USD 2880\.00 in all today/)
 await refused(change(credited.id, 288000, 270000, 'reduced'), /Unknown tool|403/, await issue(['proposals.read', 'settlements.read', 'payments.record']))
 const first = await run('agreements.change', change(credited.id, 288000, 270000, 'reduced'))
 assert.deepEqual([first.remainingCents, first.owedBackCents, first.alreadyRecorded], [0, 0, false])
 assert.equal((await run('agreements.change', change(credited.id, 288000, 270000, 'reduced'))).alreadyRecorded, true)
 await run('agreements.change', change(returned.id, 180000, 45000, 'cancelled'))
 await run('agreements.change', change(unpaid.id, 120000, 0, 'cancelled'))
 assert.equal((await run('agreements.change', change(owedBack.id, 120000, 20000, 'cancelled'))).owedBackCents, 40000)
 await run('agreements.change', change(part.id, 160000, 60000, 'reduced'))

 // The hand-kept ledger: what each client owes, and what the firm owes back.
 const ledger = [[credited, 0, 0], [returned, 0, 0], [unpaid, 0, 0], [owedBack, 0, 40000], [part, 60000, 0], [control, 50000, 0]]
 const settlements = await run('read_settlements', {})
 for (const [{ id }, owed, over] of ledger) {
  const bill = await run('billing.read', { id }), row = settlements.agreements.find(a => (a.proposalId ?? a.id) === id)
  assert.deepEqual([bill.obligations.reduce((sum, o) => sum + o.remainingCents, 0), bill.overpaidCents ?? 0], [owed, over])
  assert.deepEqual([row.outstandingCents, row.overpaidCents], [owed, over])
 }
 assert.deepEqual([settlements.totals[0].outstandingCents, settlements.totals[0].overpaidCents], [110000, 40000])
 assert.deepEqual((await run('billing.read', {})).agreements.map(a => a.id).sort(), [owedBack.id, part.id, control.id].sort())
 const steps = JSON.stringify(await run('proposals.overview', {}))
 assert.match(steps, /owed_back/)
 assert.doesNotMatch(steps, /returned_money/)
 // The report on what was signed keeps the signed price and says what a changed job costs now.
 const { decided } = await run('proposals.overview', { decidedFrom: today, decidedTo: today })
 assert.deepEqual(Object.fromEntries(decided.signed.map(row => [row.id, [row.totalCents, row.currentTotalCents]])), {
  [credited.id]: [288000, 270000], [returned.id]: [180000, 45000], [unpaid.id]: [120000, 0], [owedBack.id]: [120000, 20000], [part.id]: [160000, 60000], [control.id]: [100000, undefined] })

 // The client sees the change and the sum, never the firm's reason. The untouched job shows neither.
 const page = await owedBack.page()
 assert.match(page, /Change to this agreement/)
 assert.match(page, /Owed back to you<\/dt><dd>\$400\.00/)
 assert.doesNotMatch(page, /Private reason/)
 assert.doesNotMatch(await control.page(), /Change to this agreement/)

 // Only a person can put a wrong record right, and never above the signed price.
 const form = { id: part.id, requestId: crypto.randomUUID(), ...agreed, kind: 'corrected', currentTotalCents: 60000, newTotal: '1600.01', agreedOn: today, reason: 'Typed wrongly', consent: 'yes' }
 await h.cmd('payment.change', form, h.owner, 409)
 assert.equal((await h.cmd('payment.change', { ...form, newTotal: '800' })).remainingCents, 80000)
 assert.deepEqual(await signed(), before)
})

test('PAY-007 / FOLLOW-012 a cancelled job no longer asks its buyer for requested items', async t => {
 const { h, issue, read, tick } = await lab(t), key = await issue([...grants, 'inputs.manage'])
 const run = (name, args) => read(args, 'platter.' + name, key)
 const { id } = await allocationAgreement(h)
 await run('payments.record', { id, revision: 1, currency: 'USD', paymentId: 'paid-deposit', amountCents: 30000, method: 'wire', reference: 'W1', receivedOn: today })
 await run('inputs.request', { id, items: [{ name: 'Logo', kind: 'file', required: true }], dueOn: today })
 await tick(Date.parse('2096-03-21T00:00Z'))
 const next = async () => (await run('proposals.overview', {})).open.map(row => [row.id, row.next.step])
 assert.deepEqual(await next(), [[id, 'chase_items']])

 // A lower price leaves the job going, so the item is still wanted. A cancellation does not.
 const change = (changeId, kind, currentTotalCents, newTotalCents) => run('agreements.change', { id, ...agreed, changeId, kind, currentTotalCents, newTotalCents, agreedOn: today, reason: 'Synthetic' })
 await change('less', 'reduced', 100000, 80000)
 assert.deepEqual(await next(), [[id, 'chase_items']])
 await change('stop', 'cancelled', 80000, 30000)
 assert.deepEqual(await next(), [])
})

test('PAY-001 / PAY-007 an open deposit request cannot take an amount that is no longer owed', async () => {
 const edge = depositEdge(), h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false, outboundService: edge.outboundService })
 try {
  await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: 'synthetic-platter-1', publishableKey: 'synthetic-platter-2', consent: true })
  const key = await h.cmd('agent.create', { label: 'Synthetic bookkeeper', scopes: grants }), date = new Date().toISOString().slice(0, 10)
  const run = async (name, args) => {
   const { value } = await h.send(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'platter.' + name, arguments: args } }, '',
    { authorization: 'Bearer ' + key.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
   assert.ok(value.result && !value.result.isError, JSON.stringify(value))
   return JSON.parse(value.result.content[0].text)
  }
  const open = async () => {
   const deposit = await signedDeposit(h, 'due')
   assert.equal((await h.send(deposit.path + '/payment.json', { method: 'card', consent: true }, deposit.cookie)).status, 200)
   const { provider_intent } = await h.db.prepare('SELECT provider_intent FROM p_collection_intents WHERE proposal_id=?').bind(deposit.id).first()
   return { ...deposit, intent: edge.intents.get(provider_intent) }
  }
  const cancel = ({ id }, from = 240000) => ({ id, ...agreed, changeId: 'cancel-' + id, kind: 'cancelled', currentTotalCents: from, newTotalCents: 0, agreedOn: date, reason: 'Client cancelled' })
  const dropped = await open()

  // Less off the balance leaves the signed deposit owed, so its request stays open.
  const less = await run('agreements.change', { ...cancel(dropped), changeId: 'less', kind: 'reduced', newTotalCents: 200000 })
  assert.equal(less.paymentRequest, undefined)
  assert.equal(dropped.intent.status, 'requires_payment_method')

  // Stripe cannot confirm at first: the answer says so, Platter offers it no more, and the same call finishes it.
  edge.ambiguous = true
  const held = await run('agreements.change', cancel(dropped, 200000))
  assert.equal(held.paymentRequest.closed, false)
  assert.match(held.paymentRequest.why, /may still take the money/)
  assert.match(JSON.stringify(await run('proposals.overview', {})), /close_payment_request/)
  edge.ambiguous = false
  const page = await h.send(dropped.path, undefined, dropped.cookie)
  assert.match(page.text, /Nothing can be paid here/)
  const again = await h.send(dropped.path + '/payment.json', { method: 'card', consent: true }, dropped.cookie)
  assert.equal(again.status, 409)
  assert.match(again.text, /price changed after signing/)
  assert.equal((await run('agreements.change', cancel(dropped, 200000))).paymentRequest.closed, true)
  assert.equal(dropped.intent.status, 'canceled')
  assert.doesNotMatch(JSON.stringify(await run('proposals.overview', {})), /close_payment_request/)

  // Money that got there first is kept in the record and shown as owed back.
  const paid = await open()
  Object.assign(paid.intent, { status: 'succeeded', latest_charge: { id: 'synthetic-platter-charge', paid: true, status: 'succeeded', amount: 60000, currency: 'usd', created: Math.floor(Date.now() / 1000) } })
  assert.match((await run('agreements.change', cancel(paid))).paymentRequest.why, /already paid/)
  assert.equal((await h.send(paid.path + '/payment-status.json', {}, paid.cookie)).status, 200)
  assert.equal((await run('billing.read', { id: paid.id })).overpaidCents, 60000)
 } finally { await h.close() }
})

test('PAY-007 open bills and the REST agreement list do not ask for more than is still agreed', async () => {
 const fake = offlineAccountingFake(), h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false, outboundService: request => fake.receive(request) })
 try {
  await connectOfflineAccounting(h)
  const key = await h.cmd('agent.create', { label: 'Synthetic bookkeeper', scopes: grants }), date = new Date().toISOString().slice(0, 10)
  const run = async (name, args) => JSON.parse((await h.send(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'platter.' + name, arguments: args } }, '',
   { authorization: 'Bearer ' + key.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })).value.result.content[0].text)
  // Deposit 300 paid and the 700 installment billed. The change takes off the paid deposit, not the billed row.
  const job = await allocationAgreement(h)
  fake.invoice()
  const { id: invoiceId } = await h.cmd('payment.invoice-link', await invoiceLinkInput(h, job.id))
  await h.cmd('payment.invoice-share', { id: job.id, invoiceId, enabled: 'yes', consent: true })
  await run('payments.record', { id: job.id, revision: 1, currency: 'USD', paymentId: 'paid-deposit', amountCents: 30000, method: 'wire', reference: 'W1', receivedOn: date })
  const bill = async () => (await h.send(job.path + '/invoices.json', undefined, job.cookie)).value.invoices[0].status
  assert.equal(await bill(), 'overdue')
  await h.db.prepare("INSERT OR IGNORE INTO oa_first_run (singleton,completed_by,completed_at) SELECT 1,id,0 FROM oa_operators WHERE role='owner' LIMIT 1").run()
  const staffBill = async () => (await h.send('/app/proposal?id=' + job.id, undefined, h.owner)).text.match(/<h4>QuickBooks invoice [^<]*· ([^<]*)<\/h4>/)?.[1]
  assert.equal(await staffBill(), 'overdue')
  const changed = await run('agreements.change', { id: job.id, ...agreed, changeId: 'cn-bill', kind: 'reduced', currentTotalCents: 100000, newTotalCents: 70000, agreedOn: date, reason: 'Synthetic', obligationRef: job.id + '/1/USD/0' })
  assert.equal(changed.remainingCents, 40000)
  assert.equal(await bill(), 'price changed')
  assert.equal(await staffBill(), 'price changed')
  assert.match((await h.send(job.path, undefined, job.cookie)).text, /Do not pay it as it stands/)

  const rest = await h.send('/api/platter/v1/keys', { label: 'Synthetic books', scopes: ['agreements.read'] }, h.owner)
  const listed = (await h.send('/api/platter/v1/agreements', undefined, '', { authorization: 'Bearer ' + rest.value.token })).value
  assert.deepEqual([listed[0].totalCents, listed[0].currentTotalCents], [100000, 70000])
 } finally { await h.close() }
})
