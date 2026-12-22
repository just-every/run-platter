import assert from 'node:assert/strict'
import test from 'node:test'
import { depositEdge, signedDeposit } from './collection-journey.mjs'
import { endpoint, instant, lab } from './followup-agent-lab.mjs'
import { harness } from './harness.mjs'
import { allocationAgreement } from './payment-allocation-fixture.mjs'
import { pdfPages } from './pdf-document.mjs'

// Where online deposits, price limits, agreed changes and a separate billing tool meet. Synthetic data only.
const day = 86400000, scopes = ['proposals.read', 'settlements.read', 'payments.record', 'agreements.change']
const date = at => new Date(at).toISOString().slice(0, 10)
const floorText = /1873[.,]21|1,873\.21|187321|limit:floor|Lowest price|lastTold/

/** A buyer signs and sends an online bank deposit, which the simulated bank then works on. */
async function sentDeposit(h, edge) {
 const p = await signedDeposit(h, 'required', ['ach'])
 assert.equal((await h.send(p.path + '/payment.json', { method: 'ach', consent: true }, p.cookie)).status, 200)
 assert.equal((await h.send(p.path + '/payment-consent.json', { consent: true, cents: 60000 }, p.cookie)).status, 200)
 const { provider_intent } = await h.db.prepare('SELECT provider_intent FROM p_collection_intents WHERE proposal_id=?').bind(p.id).first()
 const intent = edge.intents.get(provider_intent)
 intent.status = 'processing'
 intent.latest_charge = { id: 'charge-' + p.id, payment_intent: intent.id, amount: 60000, currency: 'usd', status: 'pending', paid: false, created: Math.floor(Date.now() / 1000) }
 assert.equal((await h.send(p.path + '/payment-status.json', {}, p.cookie)).status, 200)
 return { ...p, intent }
}

test('PAY-004 / PAY-007 a deposit that a lower price moved is billed in the billing tool once the old online request fails and is closed', { timeout: 180000 }, async t => {
 const edge = depositEdge()
 const h = await harness({ entry: 'tests/business-clock-worker.mjs', assetsDirectory: 'dist/client', cf: false, outboundService: edge.outboundService })
 t.after(() => h.close())
 await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: 'synthetic-key', publishableKey: 'synthetic-publishable', consent: true })
 const key = await h.cmd('agent.create', { label: 'Bookkeeper', scopes })
 const run = async (name, args) => {
  const { value } = await h.send(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'platter.' + name, arguments: args } }, '',
   { authorization: 'Bearer ' + key.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
  assert.ok(value.result && !value.result.isError, name + ': ' + (value.error?.message ?? value.result.content[0].text))
  return JSON.parse(value.result.content[0].text)
 }
 const p = await sentDeposit(h, edge)
 const lower = { id: p.id, revision: 1, currency: 'USD', changeId: 'less', kind: 'reduced', currentTotalCents: 240000, newTotalCents: 40000, agreedOn: date(Date.now()), agreedBy: 'Both sides', reason: 'Less work' }
 // The money is already with the bank, so the change cannot close the request.
 assert.equal((await run('agreements.change', lower)).paymentRequest.closed, false)
 p.intent.status = 'requires_payment_method'
 Object.assign(p.intent.latest_charge, { status: 'failed', failure_code: 'insufficient_funds' })
 assert.equal((await h.send(p.path + '/payment-status.json', {}, p.cookie)).status, 200)
 assert.equal((await run('agreements.change', lower)).paymentRequest.closed, true)
 const [asking] = (await run('billing.read', { show: 'to_bill' })).agreements
 assert.deepEqual([asking.bills.map(b => b.total), asking.notBilled], [['400.00'], undefined], 'Platter cannot collect this any more, so somebody has to be able to bill it')
 const synced = await run('billing.sync', { billed: [bill(asking.bills[0].reference, 40000, { balance_cents: 0, payments: [paidBy('moved', 40000, date(Date.now()))] })] })
 assert.deepEqual([synced.unresolved, synced.agreements[0].receivedCents, synced.agreements[0].remainingCents], [[], 40000, 0])
})

/** What a billing tool answers about one of its bills: the whole current state of it. */
const bill = (reference, total, changes) => ({ reference, status: 'issued', currency: reference.split('/')[2], total_cents: total, tax_cents: 0, balance_cents: total, as_of: 1,
 invoice: { id: 'inv-' + reference.replaceAll('/', '-'), number: 'N-' + reference.split('/').at(-1), issue_date: null, due_date: null }, payments: [], refunds: [], credits: [], ...changes })
const paidBy = (id, cents, on) => ({ id, payment: 'pay-' + id, method: 'bank_transfer', reference: 'BANK-' + id, received_on: on, amount_cents: cents })

test('PAY-004 / PAY-008 a slow online deposit beside a billing tool is neither billed again nor counted twice, and the floor stays inside', { timeout: 180000 }, async t => {
 const edge = depositEdge()
 const h = await harness({ entry: 'tests/business-clock-worker.mjs', assetsDirectory: 'dist/client', cf: false, outboundService: edge.outboundService })
 t.after(() => h.close())
 let ahead = 0
 const today = () => date(Date.now() + ahead)
 await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: 'synthetic-key', publishableKey: 'synthetic-publishable', consent: true })
 const key = await h.cmd('agent.create', { label: 'Bookkeeper', scopes })
 const answers = []
 const ask = async (name, args) => {
  const { value } = await h.send(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, '',
   { authorization: 'Bearer ' + key.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
  assert.ok(value.result, name + ': ' + value.error?.message)
  answers.push(value.result.content[0].text)
  return value.result
 }
 const run = async (name, args) => { const result = await ask('platter.' + name, args); assert.ok(!result.isError, result.content[0].text); return JSON.parse(result.content[0].text) }
 const p = await signedDeposit(h, 'required', ['ach'], async (made, completion, methods) => {
  await h.cmd('payment.collection', { id: made.id, version: 1, completion, paymentMethods: methods })
  await h.cmd('offer.floor', { id: made.id, optionId: 'one', price: '1873.21' })
 })
 assert.equal((await h.send(p.path + '/payment.json', { method: 'ach', consent: true }, p.cookie)).status, 200)
 assert.equal((await h.send(p.path + '/payment-consent.json', { consent: true, cents: 60000 }, p.cookie)).status, 200)
 const { provider_intent } = await h.db.prepare('SELECT provider_intent FROM p_collection_intents WHERE proposal_id=?').bind(p.id).first()
 const intent = edge.intents.get(provider_intent)
 intent.status = 'processing'
 intent.latest_charge = { id: 'charge-1', payment_intent: intent.id, amount: 60000, currency: 'usd', status: 'pending', paid: false, created: Math.floor(Date.now() / 1000) }
 assert.equal((await h.send(p.path + '/payment-status.json', {}, p.cookie)).status, 200)

 // The bank works on the deposit. Only the balance goes to the billing tool.
 let read = await run('billing.read', { id: p.id })
 const [deposit, balance] = read.obligations.map(o => o.obligationRef)
 assert.deepEqual(read.obligations.map(o => [o.amountCents, o.status, Boolean(o.bill)]), [[60000, 'processing', false], [180000, 'no_agreed_date', true]])
 const ready = (await run('billing.read', { show: 'to_bill' })).agreements.flatMap(a => a.bills)
 assert.deepEqual(ready.map(b => [b.reference, b.total]), [[balance, '1800.00']])
 await run('billing.sync', { billed: [bill(balance, 180000)] })
 assert.deepEqual((await run('billing.read', { show: 'to_bill' })).agreements, [])

 // A bill for the deposit that the tool already shows as paid, and a hand entry, both wait for the bank.
 const reported = (on, more) => ({ billed: [bill(deposit, 60000, { balance_cents: 0, payments: [paidBy('dep', 60000, on)], ...more })] })
 const early = await run('billing.sync', reported(today()))
 assert.match(early.unresolved[0].why, /bank has not confirmed it\..*sync again after it clears/)
 const typed = { id: p.id, revision: 1, currency: 'USD', paymentId: 'typed-1', amountCents: 60000, method: 'wire', reference: 'BANK-dep', receivedOn: today() }
 let refused = await ask('platter.payments.record', typed)
 assert.ok(refused.isError)
 assert.match(refused.content[0].text, /Platter records it by itself when it clears/)
 const received = async () => (await h.db.prepare('SELECT cents FROM p_payment_records WHERE proposal_id=?').bind(p.id).all()).results.map(r => r.cents)
 assert.deepEqual(await received(), [])

 // It clears days later and nobody opens a page. The billing tool dates the same money by the day its bank saw it.
 intent.status = 'succeeded'
 Object.assign(intent.latest_charge, { status: 'succeeded', paid: true })
 ahead = 4 * day
 await h.send('/__test/clock', { ahead })
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(Date.now() + ahead), cron: '*/15 * * * *' })
 assert.deepEqual(await received(), [60000])
 const late = await run('billing.sync', reported(today(), { as_of: 2 }))
 assert.match(late.unresolved[0].why, /Already recorded\? Platter recorded the online deposit/)
 refused = await ask('platter.payments.record', { ...typed, receivedOn: today() })
 assert.ok(refused.isError)
 assert.match(refused.content[0].text, /Already recorded\?/)
 const recordedAs = late.unresolved[0].why.match(/"recordedAs":"([^"]+)"/)[1]
 const tied = await run('billing.sync', { ...reported(today(), { as_of: 3 }), decisions: [{ payment: 'dep', recordedAs }] })
 assert.deepEqual([tied.unresolved, tied.recorded.payments, tied.agreements[0].receivedCents, tied.agreements[0].remainingCents], [[], 0, 60000, 180000])
 assert.deepEqual(await received(), [60000])
 read = await run('billing.read', { id: p.id })
 assert.deepEqual([read.receivedCents, read.remainingCents, read.overpaidCents, read.obligations.map(o => o.status)], [60000, 180000, 0, ['paid', 'no_agreed_date']])
 const [settled] = (await run('billing.read', {})).agreements
 assert.equal(settled.remainingCents, 180000)

 // The floor went into no read, bill, page, download, PDF or email after signing.
 await run('proposals.overview', {})
 await ask('read_settlements', {})
 const seen = [...answers, JSON.stringify(ready), JSON.stringify(edge.mail), JSON.stringify((await h.db.prepare('SELECT subject,body FROM p_mail').all()).results)]
 // Days have passed, so the buyer verifies again.
 await h.send(p.path + '/action?name=code.request', {})
 const code = (await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND subject LIKE '%verification code' ORDER BY created_at DESC,rowid DESC LIMIT 1").bind(p.id).first()).body.match(/\b\d{6}\b/)[0]
 const { cookie } = await h.send(p.path + '/action?name=code.verify', { code })
 for (const path of [p.path, p.path + '/data.json']) {
  const page = await h.send(path, undefined, cookie)
  assert.equal(page.status, 200, path)
  seen.push(page.text)
 }
 for (const path of ['/agreement.pdf', '/certificate.pdf']) {
  const pdf = await h.mf.dispatchFetch(h.origin + p.path + path, { headers: { cookie } })
  assert.equal(pdf.status, 200, path)
  seen.push((await pdfPages(new Uint8Array(await pdf.arrayBuffer()))).join(' '))
 }
 for (const text of seen) assert.doesNotMatch(text, floorText)
 assert.equal((await h.db.prepare("SELECT count(*) n FROM p_internal_threads WHERE block_id GLOB 'limit:floor:187321:*'").first()).n, 1, 'The floor was really set')
})

test('PAY-007 / PAY-008 a lower price or cancelled job changes what is ready to bill, and a bill handed over is flagged instead of made again', { timeout: 180000 }, async t => {
 const { h, issue, call, read, tick } = await lab(t), key = await issue(scopes)
 const run = (name, args) => read(args, name.startsWith('read_') ? name : 'platter.' + name, key)
 await h.cmd('workspace.currency', { currency: 'GBP' })
 await h.cmd('tax.rate', { level: 'country', region: 'GB', jurisdiction: 'VAT', percent: '20', startsOn: '2026-01-01', version: 0 })
 const terms = { packages: [{ id: 'main', label: 'Sign', price: '1000' }], depositPercent: '30', paymentTerms: { netDays: 15,
  milestones: [{ label: 'Concept', date: '2096-03-11', percent: 50 }, { label: 'Finish', date: '2096-03-11', percent: 50 }] } }
 const billed = await allocationAgreement(h, terms), unbilled = await allocationAgreement(h, terms)
 const taxed = await allocationAgreement(h, { ...terms, packages: [{ id: 'main', label: 'Sign', price: '1000', taxable: true, taxCode: 'standard' }], tax: { method: 'owner', country: 'GB' } })
 await tick(instant + day)
 const ready = async id => (await run('billing.read', { show: 'to_bill' })).agreements.find(a => a.id === id)
 const lower = (id, currentTotalCents, newTotalCents, changeId, more) => run('agreements.change', { id, revision: 1, currency: 'GBP', changeId, kind: 'reduced', currentTotalCents, newTotalCents,
  agreedOn: '2096-03-11', agreedBy: 'Both sides', reason: 'Less work', ...more })
 const [deposit, concept, finish] = (await ready(billed.id)).bills
 assert.deepEqual([deposit, concept, finish].map(b => b.total), ['300.00', '350.00', '350.00'])

 // The bank and the billing tool rarely put the same day on the same money. Either order, a person is asked, not the total doubled.
 const byHand = id => ({ id, revision: 1, currency: 'GBP', paymentId: 'hand-' + id, amountCents: 30000, method: 'wire', reference: 'BANK', receivedOn: '2096-03-10' })
 const fromTool = async id => {
  const [first] = (await ready(id)).bills
  return run('billing.sync', { billed: [bill(first.reference, 30000, { balance_cents: 0, payments: [paidBy('tool-' + id, 30000, '2096-03-11')] })] })
 }
 const hand = await allocationAgreement(h, terms), tool = await allocationAgreement(h, terms)
 await run('payments.record', byHand(hand.id))
 const asked = await run('billing.sync', { billed: [bill(hand.id + '/1/GBP/0', 30000, { balance_cents: 0, payments: [paidBy('tool-' + hand.id, 30000, '2096-03-11')] })] })
 assert.match(asked.unresolved[0]?.why ?? '', /Already recorded\? hand-.*decisions/)
 assert.equal((await run('billing.read', { id: hand.id })).receivedCents, 30000)
 assert.equal((await fromTool(tool.id)).recorded.payments, 1)
 const second = (await call(byHand(tool.id), 'platter.payments.record', key)).value.result
 assert.match(second.content[0].text, /Already recorded\?.*separate: true/)
 assert.equal((await run('billing.read', { id: tool.id })).receivedCents, 30000)
 await run('billing.sync', { billed: [bill(deposit.reference, 30000), bill(concept.reference, 35000)] })

 // What is not billed yet follows the change. A taxed bill keeps the tax inside its new amount.
 await lower(unbilled.id, 100000, 60000, 'less-unbilled')
 assert.deepEqual((await ready(unbilled.id)).bills.map(b => b.total), ['300.00', '300.00'])
 await lower(taxed.id, 120000, 90000, 'less-taxed')
 const shares = (await ready(taxed.id)).bills
 assert.deepEqual([shares.map(b => b.total), shares.map(b => b.tax.amount)], [['360.00', '420.00', '120.00'], ['60.00', '70.00', '20.00']])

 // Two bills were handed over. The one the change touches is shown as not fitting, and nothing is billed again.
 await lower(billed.id, 100000, 60000, 'less-billed')
 const figures = async () => {
  const b = await run('billing.read', { id: billed.id }), row = (await run('read_settlements', {})).agreements.find(a => (a.proposalId ?? a.id) === billed.id)
  assert.equal(row.outstandingCents, b.remainingCents, 'The billing read and the settlement read agree on what is still to come')
  return { remaining: b.remainingCents, credited: b.creditedCents, received: b.receivedCents, rows: b.obligations.map(o => [o.amountCents, o.remainingCents, Boolean(o.billed?.differs)]) }
 }
 assert.deepEqual(await figures(), { remaining: 60000, credited: 0, received: 0, rows: [[30000, 30000, false], [30000, 30000, true], [0, 0, false]] })
 let asking = await ready(billed.id)
 assert.deepEqual([asking.bills, asking.notBilled.map(n => n.obligationRef)], [[], [concept.reference]])
 assert.match(asking.notBilled[0].why, /The bill is 350\.00 and 300\.00 is agreed now.*Do not bill it again/)
 // The billing tool credits the same 50.00. It comes off once.
 const credit = (cents, as_of) => bill(concept.reference, 35000, { as_of, balance_cents: 35000 - cents, credits: [{ id: 'cn-' + as_of, number: 'CN', on: '2096-03-11', reason: 'Price cut', amount_cents: cents, tax_cents: 0 }] })
 await run('billing.sync', { billed: [credit(5000, 2)] })
 assert.deepEqual(await figures(), { remaining: 60000, credited: 0, received: 0, rows: [[30000, 30000, false], [30000, 30000, false], [0, 0, false]] })
 assert.equal(await ready(billed.id), undefined)

 // The job is cancelled and only the deposit is kept. The second bill no longer asks for anything that is agreed.
 await lower(billed.id, 60000, 30000, 'stop-billed', { kind: 'cancelled' })
 assert.deepEqual(await figures(), { remaining: 30000, credited: 0, received: 0, rows: [[30000, 30000, false], [0, 0, true], [0, 0, false]] })
 asking = await ready(billed.id)
 assert.deepEqual([asking.bills, asking.notBilled.map(n => n.obligationRef)], [[], [concept.reference]])
 await tick(instant + 40 * day)
 const late = (await run('billing.read', { show: 'late' })).agreements.find(a => a.id === billed.id)
 assert.equal(late.lateCents, 30000, 'Only the kept deposit is ever chased')
 await run('billing.sync', { billed: [credit(35000, 3)] })
 assert.deepEqual(await figures(), { remaining: 30000, credited: 0, received: 0, rows: [[30000, 30000, false], [0, 0, false], [0, 0, false]] })
 const page = (await h.send(billed.path, undefined, billed.cookie)).text
 assert.doesNotMatch(page, /Received by the firm<\/dt><dd>\$[1-9]/, 'A credit is not shown to the buyer as money received')
})
