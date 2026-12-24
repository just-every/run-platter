import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { depositEdge, signedDeposit, signSentDeposit } from './collection-journey.mjs'
import { endpoint } from './followup-agent-lab.mjs'
import { harness } from './harness.mjs'
import { addressBook } from './people-csv.mjs'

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
  /** What each reader names of another sum at Stripe: the list of gaps, the offer an agent reads, its bill and the owner's page. */
  async mismatch(p) {
   const { rows } = await agent('platter.followups.list', { view: 'depositGaps' }), found = [rows.find(row => row.id === p.id), await agent('read_proposal', { id: p.id }), await agent('platter.billing.read', { id: p.id })].map(x => x?.depositMismatch)
   const page = (await h.send('/app/proposal?id=' + p.id, undefined, h.owner)).text.match(/Stripe reports ([\d.]+ \w+) for this deposit, and ([\d.]+ \w+) was accepted and asked/)
   const sums = found.map(x => x && [x.reportedCents, x.reportedCurrency, x.askedCents, x.askedCurrency].join(' '))
   assert.equal(new Set(sums).size, 1, 'Every reader names the same')
   return sums[0] ? [sums[0], ...page.slice(1)] : page
  },
  told: async () => (await h.db.prepare("SELECT action FROM p_audit WHERE action LIKE 'payment.m%' ORDER BY occurred_at").all()).results.map(row => row.action),
  record: (p, amount) => agent('platter.payments.record', { id: p.id, revision: 1, currency: 'USD', paymentId: 'hand-' + p.id, amountCents: amount, method: 'other', methodName: 'Stripe', reference: p.intent.id, receivedOn: new Date(now()).toISOString().slice(0, 10) }),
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
 const { h, wait, pay, read, bill, show, sync, edge, mismatch, told, record } = await studio(t)
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 const cleared = await pay(), failed = await pay(), wrong = await pay(), foreign = await pay()
 // The saved address is put right while the bank works. The copy still goes to the person who signed.
 const { client_id: who, email: from } = await h.db.prepare('SELECT p.client_id,a.email FROM p_proposals p JOIN p_acceptances a ON a.proposal_id=p.id WHERE p.id=?').bind(cleared.id).first()
 await h.cmd('client.correct', { id: who, from, email: 'corrected@marsh.example' })
 for (const time of [2 * hour, 2 * day]) {
  await wait(time)
  assert.deepEqual(await read(cleared), processing, 'A payment the bank still works on is neither paid nor late')
 }
 clear(cleared)
 clear(wrong)
 wrong.intent.latest_charge.amount = 59000
 clear(foreign)
 foreign.intent.currency = foreign.intent.latest_charge.currency = 'eur'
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
 // Both sums are named wherever the deposit is read, once however often Stripe says it. The buyer is not chased for money that may be there.
 for (const p of [wrong, foreign]) assert.deepEqual(await read(p), processing)
 assert.deepEqual([await mismatch(wrong), await mismatch(foreign), await mismatch(cleared), await mismatch(failed)],
  [['59000 USD 60000 USD', '590.00 USD', '600.00 USD'], ['60000 EUR 60000 USD', '600.00 EUR', '600.00 USD'], null, null])
 assert.deepEqual((await told()).sort(), ['payment.mismatch.59000.usd', 'payment.mismatch.60000.eur'])
 // The sum named is what the firm still holds: without what went back, and nothing while the bank contests it.
 foreign.intent.latest_charge.amount_refunded = 15000
 await wait(2 * day)
 assert.deepEqual(await mismatch(foreign), ['45000 EUR 60000 USD', '450.00 EUR', '600.00 USD'])
 foreign.intent.latest_charge.disputed = true
 await wait(2 * day)
 assert.deepEqual(await mismatch(foreign), ['0 EUR 60000 USD', '0.00 EUR', '600.00 USD'])
 assert.match((await bill(foreign)).depositMismatch.next, /Do not record it/)
 assert.deepEqual(await read(foreign), processing)
 // Either way out that the notice names ends it:the money recorded by hand under Stripe's id, or all of it sent back.
 assert.equal((await record(wrong, 59000)).recorded, true)
 foreign.intent.latest_charge.refunded = true
 await wait(2 * day)
 assert.deepEqual([await mismatch(wrong), await mismatch(foreign)], [null, null])
 assert.deepEqual(await read(wrong), { ...processing, deposit: 'late', received: 59000, late: 1000, receipts: [{ cents: 59000, currency: 'USD' }], chased: true })
 assert.deepEqual(await read(foreign), { ...processing, deposit: 'late', late: 60000, chased: true })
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
 const { h, wait, pay, read, notice, told } = await studio(t)
 const p = await pay()
 // Another sum is told once by looks that race, and no longer once Stripe states the accepted one again.
 p.intent.amount = 61000
 assert.deepEqual(await Promise.all([1, 2, 3].map(() => notice('payment_intent.processing', p.intent))), [409, 409, 409])
 assert.deepEqual(await told(), ['payment.mismatch.61000.usd'])
 p.intent.amount = 60000
 assert.equal(await notice('payment_intent.processing', p.intent), 200)
 assert.deepEqual(await told(), ['payment.mismatch.61000.usd', 'payment.matched'])
 assert.equal((await h.state()).proposals.find(x => x.id === p.id).depositMismatch, undefined)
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
 p.intent.latest_charge.amount_refunded = 60000
 assert.equal(await notice('payment_intent.succeeded', p.intent), 200)
 assert.deepEqual(await read(p), paid, 'A later return has its own record, and the receipt stays')
 const returned = await pay()
 clear(returned)
 returned.intent.latest_charge.amount_refunded = 60000
 assert.equal(await notice('payment_intent.succeeded', returned.intent), 409)
 assert.deepEqual((await read(returned)).receipts, [], 'Money that already went back is no deposit')
 await collectionChoice(t)
})

/** PAY-001: the owner turns deposit collection on once, and each new offer with a deposit can be paid where it is signed. */
async function collectionChoice(t) {
 const { h } = await studio(t)
 const client = await h.cmd('client.save', { name: 'Marsh Tiles', email: 'ada@marsh.example' })
 const draft = async title => (await h.cmd('proposal.prepare', { clientId: client.id, title, scope: 'One studio shoot.', optionOne: 'Shoot', priceOne: '1500', optionTwo: 'Campaign', priceTwo: '3000', depositPercent: '40' })).id
 const policy = async id => (await h.state()).proposals.find(p => p.id === id).collectionPolicy
 const before = await draft('Before')
 await h.cmd('workspace.defaults', { version: 0, paymentMethods: ['card'], depositCollection: 'due' })
 // Changing something else keeps the choice.
 await h.cmd('workspace.defaults', { version: 1, expiryDays: 30 })
 const id = await draft('After'), chosen = await policy(id)
 assert.equal((await policy(before)).completion, 'off')
 assert.deepEqual([chosen.enabled, chosen.completion, chosen.methods], [true, 'due', ['card']])
 const template = await h.cmd('template.save', { id: before, version: 1, name: 'Shoot' }), started = await h.cmd('template.start', { id: template.id, version: template.version, clientId: client.id })
 assert.equal((await policy(started.id)).completion, 'due')
 // A person can still turn it off for one offer.
 await h.cmd('payment.collection', { id: started.id, version: 1, completion: 'off' })
 assert.equal((await policy(started.id)).completion, 'off')
 await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
 const share = await h.cmd('proposal.send', { id, version: 2 }), buyer = await signSentDeposit(h, id, new URL(share.shareUrl).pathname, 'due')
 // The client sends the money to the bank instead. Part of a deposit is not a deposit.
 const record = (amount, reference) => h.cmd('payment.record', { id, revision: 1, currency: 'USD', amount, method: 'ach_credit', reference, receivedOn: new Date().toISOString().slice(0, 10), requestId: 'transfer-' + reference, consent: true })
 const page = async () => (await h.send(buyer.path, undefined, buyer.cookie)).text
 const { deposit_cents } = await h.db.prepare('SELECT deposit_cents FROM p_acceptances WHERE proposal_id=?').bind(id).first()
 await record('100.00', 'first')
 assert.match(await page(), /Deposit payment under review/)
 await record((deposit_cents / 100 - 100).toFixed(2), 'second')
 assert.match(await page(), /Deposit paid.*The firm recorded your payment/s)
 assert.doesNotMatch(await page(), /under review/)
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.match((await h.send('/app/proposal?id=' + id, undefined, h.owner)).text, /Deposit paid, recorded under Payments/)
 assert.equal((await h.send(buyer.path + '/payment.json', { method: 'card', consent: true }, buyer.cookie)).status, 409, 'The same deposit is not taken again')
}

test('PAY-004 / MIG-006 a company that leaves takes its people, prices, offers, payments and signed copies in files another service reads', { timeout: 180000 }, async t => {
 const { h, pay, notice } = await studio(t)
 const { unzipSync, strFromU8 } = await import('fflate')
 const p = await pay()
 clear(p)
 assert.equal(await notice('payment_intent.succeeded', p.intent), 200)
 const open = await h.cmd('client.save', { name: 'Marsh, "Tiles"', email: 'ada@marsh.example' })
 await h.cmd('proposal.prepare', { clientId: open.id, title: '=Tiles', scope: 'Two walls,\nboth white.', optionOne: 'Shoot', priceOne: '1500', optionTwo: 'Campaign', priceTwo: '3000', depositPercent: '40' })
 // One offer without a deposit, taken back after it went out, and one whose deposit is an amount.
 const flat = { clientId: open.id, scope: 'One wall.', packages: [{ id: 'wall', label: 'Wall', price: '500.00' }] }
 const back = await h.cmd('proposal.prepare', { ...flat, title: 'Taken back', depositPercent: '0' })
 await h.cmd('proposal.approve', { id: back.id, version: 1, revision: 1 })
 await h.cmd('proposal.send', { id: back.id, version: 2 })
 await h.cmd('proposal.withdraw', { id: back.id, version: 3, reason: 'No longer needed', notice: 'no' })
 await h.cmd('proposal.prepare', { ...flat, title: 'Fixed deposit', paymentTerms: { depositFixed: '200', netDays: 14, milestones: [{ label: 'Rest', percent: '100', event: 'Work finished' }] } })
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 // One more is signed on paper: the copy the owner uploads is all there is of it.
 const scan = new TextEncoder().encode('%PDF-1.7 signed at the kitchen table\n'), wall = await h.cmd('proposal.prepare', { clientId: open.id, title: 'Garden wall', scope: 'One wall.', optionOne: 'Wall', priceOne: '900', optionTwo: 'Wall and gate', priceTwo: '1200', depositPercent: '40' })
 await h.cmd('proposal.approve', { id: wall.id, revision: 1, version: 1 })
 await h.cmd('proposal.send', { id: wall.id, version: 2 })
 const form = new FormData()
 for (const [key, value] of Object.entries({ id: wall.id, version: 3, optionId: 'one', signer: 'Ada Marsh', signedOn: '2026-10-15', attest: 'yes' })) form.set(key, String(value))
 form.set('file', new File([scan], 'scan 0042.pdf', { type: 'application/pdf' }))
 const request = new Request(h.origin + '/app/paper-acceptance', { method: 'POST', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner }, body: form })
 assert.match(await (await h.mf.dispatchFetch(request.url, { method: 'POST', headers: request.headers, body: await request.arrayBuffer() })).text(), /Accepted by upload/)
 await h.cmd('client.stop', { email: 'gone@marsh.example', reason: 'Asked in May' })
 const download = (query = '', cookie = h.owner) => h.mf.dispatchFetch(h.origin + '/api/platter/company-records.zip' + query, { headers: { cookie } })
 assert.equal((await download('', '')).status, 401)
 assert.equal((await download('?part=2')).status, 404)
 const response = await download()
 assert.equal(response.status, 200)
 const files = unzipSync(new Uint8Array(await response.arrayBuffer())), read = name => strFromU8(files[name]).replace(/^\ufeff/, '')
 const names = Object.keys(files), signed = names.filter(name => name.startsWith('signed/'))
 assert.deepEqual(names.filter(name => !name.startsWith('signed/')).sort(), ['READ-ME.txt', 'clients.csv', 'payments.csv', 'prices.csv', 'proposal-lines.csv', 'proposals.csv'])
 assert.deepEqual(signed.map(name => name.split(' - ')[1]).sort(), ['agreement.pdf', 'certificate.pdf', 'signed on paper.pdf'])
 assert.deepEqual(files[signed.find(name => name.includes('Garden wall'))], scan)
 assert.doesNotMatch(read('READ-ME.txt'), /No signed copy/)
 assert.equal(strFromU8(files[signed[0]].subarray(0, 5)), '%PDF-')
 assert.match(read('clients.csv'), /"Marsh, ""Tiles""",,,ada@marsh\.example/)
 assert.match(read('clients.csv'), /gone@marsh\.example,,,yes,Asked in May/)
 // The deposit is in payments once, beside the agreement it belongs to. A formula in a title stays text.
 assert.equal(read('payments.csv').match(/Brand photography deposit/g).length, 1)
 assert.match(read('payments.csv'), new RegExp(`${p.id},USD,600\\.00,0\\.00,0\\.00,ach`))
 assert.match(read('proposals.csv'), new RegExp(`Platter,${p.id},Brand photography deposit,Northstar Coffee,avery@northstar\\.example,signed,USD,2400\\.00,25,600\\.00`))
 assert.match(read('proposals.csv'), /'=Tiles,.*,awaiting-approval,USD,3000\.00,40,,/)
 assert.match(read('proposals.csv'), /Taken back,.*,withdrawn,USD,500\.00,0,,\d{4}-\d{2}-\d{2},/)
 assert.match(read('proposals.csv'), /Fixed deposit,.*,awaiting-approval,USD,500\.00,,,/)
 assert.match((await h.send('/app/import', undefined, h.owner)).text, /company-records\.zip" download>All records/)
 await addressBook(t)
})
