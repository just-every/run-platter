import assert from 'node:assert/strict'
import test from 'node:test'
import { autonomous, businessLab, once, package_, selling } from './business-lab.mjs'

const day = 86400000, zone = 'America/Los_Angeles'

test('FOLLOW-001 / PAY-007 one month: reminders go only for the offer whose send carried them, and a card terminal deposit is paid once', async t => {
 const lab = await businessLab(t, { worker: 'tests/business-clock-worker.mjs' }), { h, mail, agent, decide, later, renew } = lab
 // The month starts about 10:00 for the buyer: reminders wait out quiet hours, so the hour the test runs must not matter.
 const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(lab.now() * 1000))
 await later((34 - hour) % 24 * 3600000)
 await lab.settings({ display_name: 'Northstar', timezone: 'America/New_York' })
 await lab.policy([autonomous, { id: 'offers', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
 const scopes = [...selling, 'billing.read', 'settlements.read', 'payments.return']
 const s = agent({ scopes: [...scopes, 'reminders.schedule'] }), before = agent({ scopes })
 const prepare = async (name, email) => {
  const { id: clientId } = await s.call('platter.clients.create', { name, email, ...once() })
  const { id } = await s.call('platter.drafts.prepare', { clientId, title: 'Site for ' + name, scope: 'New site', depositPercent: 25, packages: package_, ...once() })
  await h.cmd('proposal.approve', { id, revision: 1, version: 1 })
  const exact = { id, revision: 1, version: 2 }, look = await s.call('platter.deliveries.inspect', exact)
  assert.equal(look.reminders.willSend, false)
  return { ...exact, digest: look.digest }
 }
 // Company policy holds each send, and the owner decides on what it shows.
 const send = async input => {
  const wait = await s.answer('platter.proposals.send', input), { shown } = await decide(wait.pending.id, 'approve')
  return { shown: JSON.stringify(shown.summary), receipt: await s.call('platter.proposals.send', input) }
 }
 const plain = await prepare('Avery Buyer', 'avery@buyer.example'), timed = await prepare('Dana Reed', 'dana@buyer.example')
 const late = await prepare('Quinn Hale', 'quinn@buyer.example'), paid = await prepare('Kit Marlow', 'kit@buyer.example')
 const reminders = { timeZone: zone, afterDays: [2, 5, 9] }

 // A grant from before gains no new sending, and nobody is asked to approve it.
 const { digest } = await before.call('platter.deliveries.inspect', { id: timed.id, revision: 1, version: 2 })
 const old = await before.answer('platter.proposals.send', { ...timed, digest, ...once(), reminders })
 assert.match(old.text, /reminders\.schedule permission/); assert.equal(old.pending, undefined)

 const without = await send({ ...plain, ...once() })
 assert.match(without.shown, /No reminder emails with this send/)
 assert.equal(without.receipt.reminders.willSend, false)
 assert.match(without.receipt.reminders.missing, /time zone and a yes/)
 const input = { ...timed, ...once(), reminders }, carried = await send(input)
 assert.match(carried.shown, /2, 5 and 9 days after sending\. At most 3, outside quiet hours in America\/Los_Angeles/)
 assert.deepEqual([carried.receipt.reminders.willSend, carried.receipt.reminders.dates.length], [true, 3])
 await send({ ...late, ...once() }); await send({ ...paid, ...once() })
 // The company's defaults alone schedule nothing.
 const settings = await h.db.prepare('SELECT proposal_id FROM p_reminder_settings').all()
 assert.deepEqual(settings.results.map(row => row.proposal_id), [timed.id])

 const buyer = async to => {
  const path = mail.findLast(m => m.to.includes(to) && /\/p\/[a-f0-9]{64}/.test(m.text)).text.match(/\/p\/[a-f0-9]{64}/)[0]
  await h.send(path + '/action?name=code.request', {})
  const { cookie } = await h.send(path + '/action?name=code.verify', { code: mail.findLast(m => m.to.includes(to) && /\b\d{6}\b/.test(m.text)).text.match(/\b\d{6}\b/)[0] })
  return async (name, body) => assert.equal((await h.send(path + '/action?name=' + name, body, cookie)).status, 200, name)
 }
 await (await buyer('kit@buyer.example'))('accept', { name: 'Kit Marlow', optionId: 'one', consent: true })

 const run = async () => {
  const from = mail.length
  await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(lab.now() * 1000), cron: '*/15 * * * *' })
  return mail.slice(from).filter(m => /^Reminder/.test(m.subject)).map(m => String(m.to)).sort()
 }
 let at = 0
 const to = async n => { await later((n - at) * day + (at ? 0 : 6 * 3600000)); at = n; await renew(); return run() }
 const open = async id => (await s.call('platter.proposals.overview', {})).open.find(row => row.id === id)
 const dana = 'dana@buyer.example', quinn = 'quinn@buyer.example'

 assert.deepEqual(await to(1), [])
 assert.deepEqual(await to(2), [dana])
 assert.deepEqual(await run(), [], 'one reminder, however often the clock ticks')

 // Day 3: an offer already out, scheduled with its own yes. The day that passed is not made up for.
 const lateDays = { id: late.id, revision: 1, ...reminders, ...once() }, wait = await s.answer('platter.reminders.schedule', lateDays)
 await decide(wait.pending.id, 'approve')
 const added = await s.call('platter.reminders.schedule', lateDays)
 assert.equal(added.reminders.dates.length, 2)
 assert.deepEqual(await to(3), [])

 // The deposit came by a card terminal.
 const today = new Date(lab.now() * 1000 - 8 * 3600000).toISOString().slice(0, 10)
 assert.equal((await open(paid.id)).next.step, 'late_payment')
 const money = { id: paid.id, revision: 1, currency: 'USD', paymentId: 'terminal-77', amountCents: 30000, reference: 'Slip 77', receivedOn: today }
 const unnamed = await s.answer('platter.payments.record', { ...money, method: 'other', ...once() })
 assert.match(unnamed.text, /methodName how it was paid/)
 const recorded = await s.call('platter.payments.record', { ...money, method: 'other', methodName: 'Card terminal', ...once() })
 assert.equal(recorded.appliedCents, 30000)
 const again = await s.call('platter.payments.record', { ...money, method: 'other', methodName: 'Card terminal', ...once() })
 assert.deepEqual([again.receiptId, again.alreadyRecorded], [recorded.receiptId, true])
 // The same money from the bank side is asked about, by an agent and on the owner's screen.
 const twin = await s.answer('platter.payments.record', { ...money, paymentId: 'bank-9', method: 'wire', reference: 'BANK-9', receivedOn: today, ...once() })
 assert.match(twin.text, /Already recorded\? terminal-77 \(Card terminal/)
 const typed = { requestId: 'typed-1', id: paid.id, amount: '300', method: 'check', reference: '1042', receivedOn: today, consent: true }
 const owner = await lab.signIn()
 const asked = await h.cmd('payment.record', typed, owner, 409)
 assert.match(JSON.stringify(asked), /Already recorded\? terminal-77/)
 const bill = await s.call('platter.billing.read', { id: paid.id })
 assert.deepEqual([bill.lateCents, bill.payments.length, bill.payments[0].method, bill.payments[0].methodName], [0, 1, 'other', 'Card terminal'])
 // QuickBooks has no method for it. Platter says so before it asks the provider anything.
 const allocation = await h.db.prepare('SELECT id FROM p_payment_allocations WHERE payment_id=?').bind(recorded.receiptId).first('id')
 const books = await h.cmd('payment.accounting-sync', { id: paid.id, allocationId: allocation, requestId: 'books-1', methodId: '1', consent: true }, owner, 409)
 assert.match(JSON.stringify(books), /no matching QuickBooks method for Card terminal/)

 assert.deepEqual(await to(5), [dana, quinn])
 assert.equal((await open(plain.id)).reminders.willSend, false)
 // The buyer's own no ends them.
 await (await buyer(quinn))('reminder.opt-out', {})
 assert.match((await open(late.id)).reminders.missing, /buyer stopped/)
 assert.deepEqual(await to(6), [])
 // Pause holds what an agent scheduled, and resuming lets it go once.
 await later(3 * day); at = 9; await renew()
 const manager = await lab.signIn()
 assert.equal((await h.send('/agents/api/pause', { paused: true }, manager)).status, 200)
 assert.deepEqual(await run(), [])
 assert.equal((await h.send('/agents/api/pause', { paused: false }, manager)).status, 200)
 assert.deepEqual(await run(), [dana])
 assert.match((await open(timed.id)).reminders.missing, /No scheduled reminder is left/)
 assert.deepEqual([...await to(14), ...await to(30)], [])
 assert.deepEqual((await s.call('platter.billing.read', { show: 'late' })).agreements, [])
 // Money that went back is recorded against it like any other receipt.
 await s.call('platter.payments.return', { id: paid.id, revision: 1, currency: 'USD', returnId: 'refund-77', paymentId: 'terminal-77', amountCents: 30000, reason: 'Paid twice', returnedOn: today, ...once() })
 assert.equal((await s.call('platter.billing.read', { id: paid.id })).payments[0].returns.length, 1)
})
