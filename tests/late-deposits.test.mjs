import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { depositEdge, signedDeposit } from './collection-journey.mjs'
import { endpoint } from './followup-agent-lab.mjs'
import { harness } from './harness.mjs'

const hour = 3600000, day = 24 * hour, secret = 'synthetic-webhook-secret'

/** The built Worker, a simulated Stripe at the network edge and a clock the test moves. */
async function studio(t) {
 const edge = depositEdge()
 const h = await harness({ entry: 'tests/business-clock-worker.mjs', assetsDirectory: 'dist/client', cf: false, outboundService: edge.outboundService })
 t.after(() => h.close())
 let ahead = 0
 const now = () => Date.now() + ahead
 await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: 'synthetic-key', publishableKey: 'synthetic-publishable', webhookSecret: secret, consent: true })
 const key = await h.cmd('agent.create', { label: 'Bookkeeper', scopes: ['proposals.read', 'settlements.read', 'payments.record'] })
 const agent = async (name, args) => {
  const { value } = await h.send(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, '',
   { authorization: 'Bearer ' + key.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
  return JSON.parse(value.result.content[0].text)
 }
 return { h, edge,
  /** Days pass, then the schedule runs as it would every fifteen minutes. */
  async wait(time) {
   ahead += time
   await h.send('/__test/clock', { ahead })
   await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(now()), cron: '*/15 * * * *' })
  },
  async notice(type, intent, signedWith = secret) {
   const body = JSON.stringify({ type, data: { object: { id: intent.id } } }), at = Math.floor(now() / 1000)
   const signature = createHmac('sha256', signedWith).update(at + '.' + body).digest('hex')
   return (await h.mf.dispatchFetch(h.origin + '/api/platter/stripe/events', { method: 'POST', body, headers: { 'stripe-signature': `t=${at},v1=${signature}` } })).status
  },
  /** A buyer signs, authorizes a bank debit and closes the browser. */
  async pay() {
   const p = await signedDeposit(h, 'required', ['ach'])
   assert.equal((await h.send(p.path + '/payment.json', { method: 'ach', consent: true }, p.cookie)).status, 200)
   assert.equal((await h.send(p.path + '/payment-consent.json', { consent: true, cents: 60000 }, p.cookie)).status, 200)
   const { provider_intent } = await h.db.prepare('SELECT provider_intent FROM p_collection_intents WHERE proposal_id=?').bind(p.id).first()
   const intent = edge.intents.get(provider_intent)
   intent.status = 'processing'
   intent.latest_charge = { id: 'charge-' + p.id, payment_intent: intent.id, amount: 60000, currency: 'usd', status: 'pending', paid: false, created: Math.floor(now() / 1000) }
   return { ...p, intent }
  },
  bill: p => agent('platter.billing.read', { id: p.id }),
  show: list => agent('platter.billing.read', { show: list }),
  sync: record => agent('platter.billing.sync', { billed: [record] }),
  async read(p) {
   const bill = await agent('platter.billing.read', { id: p.id }),{ open } = await agent('platter.proposals.overview', {})
   const receipts = (await h.db.prepare('SELECT cents,currency FROM p_payment_records WHERE proposal_id=?').bind(p.id).all()).results
   const { copies } = await h.db.prepare("SELECT count(*) copies FROM p_mail WHERE proposal_id=? AND subject LIKE 'Agreement complete%'").bind(p.id).first()
   return { deposit: bill.obligations[0].status, received: bill.receivedCents, late: bill.lateCents, receipts, copies,
    chased: open.some(row => row.id === p.id && row.next.step === 'late_payment') }
  },
 }
}

const clear = ({ intent }) => { intent.status = 'succeeded'; Object.assign(intent.latest_charge, { status: 'succeeded', paid: true }) }
const processing = { deposit: 'processing', received: 0, late: 0, receipts: [], copies: 0, chased: false }
const paid = { deposit: 'paid', received: 60000, late: 0, receipts: [{ cents: 60000, currency: 'USD' }], copies: 2, chased: false }

test('PAY-004 a slow deposit nobody returns to is recorded once when it clears, and is owed again when it fails', { timeout: 180000 }, async t => {
 const { wait, pay, read, bill, show, sync, edge } = await studio(t)
 const cleared = await pay(), failed = await pay(), wrong = await pay()
 for (const time of [2 * hour, 2 * day]) {
  await wait(time)
  assert.deepEqual(await read(cleared), processing, 'A payment the bank still works on is neither paid nor late')
 }
 clear(cleared)
 clear(wrong)
 wrong.intent.latest_charge.amount = 59000
 failed.intent.status = 'requires_payment_method'
 Object.assign(failed.intent.latest_charge, { status: 'failed', failure_code: 'insufficient_funds' })
 await wait(2 * day)
 assert.deepEqual(await read(cleared), paid)
 const [{ stripePaymentId, stripeChargeId, amountCents }] = (await bill(cleared)).payments
 assert.deepEqual([stripePaymentId, stripeChargeId, amountCents], [cleared.intent.id, cleared.intent.latest_charge.id, 60000], 'The books find this money inside Stripe’s payout by Stripe’s own ids')
 assert.deepEqual(await read(failed), { ...processing, deposit: 'late', late: 60000, chased: true })
 assert.deepEqual((await read(wrong)).receipts, [], 'Another amount than the accepted deposit is never recorded')
 const reads = edge.calls.length
 await wait(2 * hour)
 await wait(2 * day)
 assert.deepEqual(await read(cleared), paid, 'Later runs add nothing')
 assert.ok(!edge.calls.slice(reads).some(call => call.path.endsWith(cleared.intent.id)), 'A settled deposit is not looked up again')
 // No bill for it was ever ready, so the books get the whole sale and its payment here until they say they hold it.
 assert.equal((await show('to_bill')).collectedOnline.count, 1)
 const { agreements: [{ id, sales: [sale] }], ...rest } = await show('collected')
 assert.deepEqual([id, rest.nextAfter, sale.reference, sale.total, sale.lines[0].taxable], [cleared.id, null, `${cleared.id}/${cleared.revision ?? 1}/USD/deposit`, '600.00', false])
 assert.deepEqual([sale.payment.reference, sale.payment.amount_cents, sale.payment.received_on], [cleared.intent.id, 60000, (await bill(cleared)).payments[0].receivedOn])
 const kept = await sync({ reference: sale.reference, status: 'issued', currency: 'USD', total_cents: 60000, tax_cents: 0, balance_cents: 0, as_of: 1, invoice: { id: 'sale-1', number: '1' },
  payments: [{ id: 'books-1', payment: 'books-payment-1', method: 'card_external', reference: sale.payment.reference, received_on: sale.payment.received_on, amount_cents: 60000 }] })
 assert.deepEqual([kept.unresolved, kept.recorded.payments], [[], 0], 'The books’ record of this payment is the one Platter took')
 assert.deepEqual([(await show('collected')).agreements, (await show('to_bill')).collectedOnline, await read(cleared)], [[], undefined, paid])
})

test('PAY-004 Stripe notices that repeat, race, arrive early or are forged leave one receipt', { timeout: 180000 }, async t => {
 const { h, wait, pay, read, notice } = await studio(t)
 const p = await pay()
 assert.equal(await notice('payment_intent.processing', p.intent), 200)
 assert.deepEqual(await read(p), processing)
 assert.equal(await notice('payment_intent.succeeded', p.intent), 200)
 assert.deepEqual(await read(p), processing, 'A notice is not proof: Stripe still says processing')
 clear(p)
 assert.equal(await notice('payment_intent.succeeded', p.intent, 'synthetic-other-secret'), 401)
 assert.deepEqual(await read(p), processing, 'A forged notice changes nothing')
 assert.deepEqual(await Promise.all([notice('payment_intent.succeeded', p.intent), notice('payment_intent.succeeded', p.intent)]), [200, 200])
 assert.equal(await notice('payment_intent.processing', p.intent), 200)
 assert.deepEqual(await read(p), paid)
 assert.equal((await h.send(p.path + '/payment-status.json', {}, p.cookie)).value.complete, true)
 await wait(2 * hour)
 assert.deepEqual(await read(p), paid)
 assert.equal(await notice('payment_intent.succeeded', { id: 'synthetic-other-payment' }), 200, 'Other payments on the account are none of ours')
})
