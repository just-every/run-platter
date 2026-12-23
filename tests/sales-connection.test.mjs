import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { autonomous, businessLab, letsSendsGo, once, selling } from './business-lab.mjs'

const secret = 's'.repeat(64), address = 'https://sales.example.com/api/v1/signals/offers', minute = 60_000, day = 24 * 60 * minute
const taken = () => Response.json({ id: 'x', linked: true }, { status: 201 })

test('CRM-003 a connected deal tool hears of each offer, signature and payment once, in order, also after a day away', { timeout: 240000 }, async t => {
 // The other tool: it checks the signature on the exact body and keeps what it accepted.
 const heard = []
 let answer = taken
 const { h, origin, mail, settings, policy, agent, renew, later, signIn, now } = await businessLab(t, { worker: 'tests/business-clock-worker.mjs', async edge(request) {
  if (new URL(request.url).hostname !== 'sales.example.com') return
  const body = await request.text(), signed = createHmac('sha256', secret).update(request.headers.get('x-orbit-timestamp') + '.' + body).digest('hex')
  if (signed !== request.headers.get('x-orbit-signature') || !request.url.startsWith(address)) return Response.json({ error: 'wrong' }, { status: 401 })
  const event = JSON.parse(body), response = answer(event)
  if (!Object.keys(event).length) return response.status < 300 ? Response.json({ connected: true }) : response
  if (response.status < 300) heard.push(event)
  return response
 } })
 await settings()
 await policy([letsSendsGo, autonomous])
 let owner = h.owner
 const act = (name, input) => h.send('/api/platter/command', { name, input }, owner), cmd = (name, input) => h.cmd(name, input, owner)
 const status = async () => (await h.state(owner)).salesConnection
 const seller = agent({ scopes: [...selling, 'payments.return'] })
 // The scheduled run, and any run a request started, are over.
 const settled = async () => { for (let i = 0; i < 100 && await h.db.prepare('SELECT 1 AS busy FROM p_sales_connection WHERE lease_until IS NOT NULL').first(); i++) await new Promise(done => setTimeout(done, 50)) }
 const run = async () => { await settled(); await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(now() * 1000), cron: '*/15 * * * *' }); await settled() }
 const wait = async milliseconds => { await later(milliseconds); await renew(); owner = await signIn() }
 // The next events, without waiting for a scheduled run: a change is told right after it is made.
 const next = async count => {
  const from = heard.length
  return async () => {
   for (let i = 0; i < 200 && heard.length < from + count; i++) await new Promise(done => setTimeout(done, 50))
   await settled()
   assert.equal(heard.length, from + count, JSON.stringify(heard.slice(from)))
   return heard.slice(from)
  }
 }

 await cmd('workspace.currency', { currency: 'EUR', version: 0, confirm: 'yes' })
 await cmd('tax.company', { version: 0, country: 'IE', registration: 'IE1234567T', standardRate: '23', startsOn: '2020-01-01', pricesIncludeTax: false })
 const client = async name => (await cmd('client.save', { name, email: name.toLowerCase() + '@buyer.example' })).id
 const prepare = async (clientId, title, depositPercent = 50, packages = [{ id: 'one', label: title, price: '2000.00' }], more = {}) => {
  const { id } = await cmd('proposal.prepare', { clientId, title, scope: title, depositPercent, packages, ...more })
  await cmd('proposal.approve', { id, revision: 1, version: 1 })
  return id
 }
 const send = async id => ({ id, path: new URL((await cmd('proposal.send', { id, version: 2 })).shareUrl).pathname })
 const verify = async offer => {
  assert.equal((await h.send(offer.path + '/action?name=code.request', {})).status, 200)
  offer.cookie = (await h.send(offer.path + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })).cookie
  assert.ok(offer.cookie)
 }
 const buyer = (offer, name, input) => h.send(offer.path + '/action?name=' + name, input, offer.cookie)

 const finished = await h.mf.dispatchFetch(origin + '/setup', { method: 'POST', redirect: 'manual', headers: { origin, cookie: owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })
 assert.equal(finished.status, 303)

 // Platter works alone and tells nobody. One pasted text is checked before it is kept.
 const anna = await client('Anna'), early = await prepare(anna, 'Site')
 await run()
 assert.deepEqual([heard, await status()], [[], { connected: false }])
 const refused = async (connection, message) => { const result = await act('sales.connect', { connection }); assert.equal(result.status, 400); assert.match(result.text, message) }
 await refused('https://sales.example.com/x', /one # sign/)
 await refused('https://127.0.0.1/x#' + secret, /one # sign/)
 await refused(address + '#' + 'w'.repeat(64), /did not accept/)
 answer = () => Response.json({ error: 'Invalid event schema.' }, { status: 400 })
 await refused(address + '#' + secret, /too old/)
 answer = () => Response.json({}, { status: 503 })
 await refused(address + '#' + secret, /did not answer/)
 answer = taken
 await cmd('sales.connect', { connection: address + '#' + secret })
 const connected = await status(), page = await h.send('/app/settings', undefined, owner)
 assert.deepEqual([connected.connected, connected.host, connected.problem], [true, 'sales.example.com', null])
 assert.equal(page.status, 200, page.headers.get('location'))
 assert.match(page.text, /Connected to <strong>sales\.example\.com/)
 assert.ok(!page.text.includes(secret) && !JSON.stringify(await h.state(owner)).includes(secret), 'The key is not shown again')

 // Sent, then opened by the buyer. A look without a proven mailbox may be a mail scanner, and a second look is no news.
 let told = await next(1)
 const site = await send(early), [sent] = await told()
 assert.deepEqual([sent.type, sent.email, sent.data], ['proposal.sent', 'anna@buyer.example', { name: 'Anna', offer: { id: early, title: 'Site', revision: 1, amountMinor: 246000, taxMinor: 46000, depositMinor: 123000, currency: 'EUR', url: `${origin}/app/proposal?id=${early}` } }])
 told = await next(1)
 assert.equal((await h.send(site.path)).status, 200)
 await verify(site)
 for (let i = 0; i < 2; i++) assert.equal((await h.send(site.path, undefined, site.cookie)).status, 200)
 assert.equal((await told())[0].type, 'proposal.opened')

 // The other tool is away for a day. Selling goes on, Settings says since when, and then it hears everything in the order in which it happened.
 const tried = []
 answer = event => { tried.push(event); return Response.json({}, { status: 502 }) }
 assert.equal((await buyer(site, 'accept', { optionId: 'one', name: 'Anna Vos', consent: true, revision: 1 })).status, 200)
 await run()
 const down = await status()
 assert.equal(down.problem, 'unreachable')
 await wait(day)
 const today = new Date(now() * 1000).toISOString().slice(0, 10)
 const payment = { id: early, revision: 1, currency: 'EUR', method: 'wire', receivedOn: today }
 await seller.call('platter.payments.record', { ...payment, paymentId: 'bank-1', amountCents: 123000, reference: 'bank-1', ...once() })
 await seller.call('platter.payments.record', { ...payment, paymentId: 'bank-2', amountCents: 50000, reference: 'bank-2', ...once() })
 await seller.call('platter.payments.return', { id: early, revision: 1, currency: 'EUR', returnId: 'back-1', paymentId: 'bank-2', amountCents: 20000, reason: 'Paid too much', returnedOn: today, ...once() })
 await run()
 assert.deepEqual([(await status()).problemSince, heard.length], [down.problemSince, 2], 'Since the first miss')
 answer = taken
 await run()
 const missed = heard.slice(2)
 assert.deepEqual(missed.map(event => event.type), ['proposal.signed', 'payment.received', 'payment.received', 'payment.refunded'])
 assert.deepEqual(missed[0], tried[0], 'Told again word for word')
 assert.deepEqual(missed[0].data.offer.amountMinor + ' ' + missed[0].data.offer.taxMinor + ' ' + missed[0].data.offer.depositMinor, '246000 46000 123000')
 assert.deepEqual(missed.slice(1).map(event => [event.data.payment.kind, event.data.payment.amountMinor, event.data.payment.taxMinor, event.data.payment.currency, event.data.payment.offerId]),
  [['deposit', 123000, 23000, 'EUR', early], ['payment', 50000, undefined, 'EUR', early], ['payment', 20000, undefined, 'EUR', early]])
 assert.equal((await status()).problem, null)

 // What is not known is left out, never told as zero; no money up front is known, and says 0. A fixed deposit is told as it is.
 told = await next(3)
 const bram = await client('Bram')
 await send(await prepare(bram, 'Two prices', 50, [{ id: 'one', label: 'Small', price: '100.00' }, { id: 'two', label: 'Large', price: '200.00' }]))
 await send(await prepare(bram, 'Nothing up front', 0))
 const fixed = await send(await prepare(bram, 'Fixed deposit', 50, undefined, { paymentTerms: { depositFixed: '300.00', netDays: 14, milestones: [] } }))
 assert.deepEqual((await told()).map(event => [event.data.offer.amountMinor, event.data.offer.depositMinor]), [[undefined, undefined], [246000, 0], [246000, 30000]])

 // Withdrawn for a new version, then refused with the buyer's reason. The withdrawal that closes a refused offer is not told as a second fact.
 told = await next(3)
 const version = async () => (await h.state(owner)).proposals.find(p => p.id === fixed.id).version
 await cmd('proposal.withdraw', { id: fixed.id, version: await version(), reason: 'A smaller one comes', notice: 'no' })
 await cmd('proposal.negotiate', { id: fixed.id, version: await version(), clientId: bram, title: 'Fixed deposit', scope: 'Less', depositPercent: 50, packages: [{ id: 'one', label: 'Less', price: '1000.00' }] })
 await cmd('proposal.approve', { id: fixed.id, revision: 2, version: await version() })
 fixed.path = new URL((await cmd('proposal.send', { id: fixed.id, version: await version() })).shareUrl).pathname
 assert.deepEqual((await told()).map(event => [event.type, event.data.offer.revision, event.data.offer.amountMinor, event.data.offer.reason]),
  [['proposal.withdrawn', 1, 246000, 'A smaller one comes'], ['proposal.changed', 2, 123000, undefined], ['proposal.sent', 2, 123000, undefined]])
 await verify(fixed)
 told = await next(1)
 assert.equal((await buyer(fixed, 'decline', { revision: 2, reason: 'Too expensive for us this year.' })).status, 410)
 const [declined] = await told()
 assert.deepEqual([declined.type, declined.data.offer.reason], ['proposal.declined', 'Too expensive for us this year.'])

 // A change the other tool will never accept is counted and does not hold up the next one. A repeat it knows is passed over.
 answer = event => event.data?.offer?.title === 'Odd' ? Response.json({ field: 'x' }, { status: 400 }) : event.data?.offer?.title === 'Known' ? Response.json({}, { status: 409 }) : taken()
 told = await next(1)
 for (const title of ['Odd', 'Known', 'Next']) await send(await prepare(bram, title))
 assert.equal((await told())[0].data.offer.title, 'Next')
 assert.equal((await status()).refusedEvents, 1)

 // An offer that ran out is told with the time it ended, though that was written after newer changes.
 answer = taken
 told = await next(2)
 const old = await send(await prepare(bram, 'Ran out'))
 await cmd('expiry.set', { id: old.id, version: (await h.state(owner)).proposals.find(p => p.id === old.id).version, mode: 'date', date: '2025-01-01' })
 await run()
 const [, ended] = await told()
 assert.deepEqual([ended.type, ended.data.offer.title, ended.occurredAt.slice(0, 7)], ['proposal.expired', 'Ran out', '2025-01'])

 // The other side ends it. A new connection to the same tool goes on where the old one stopped.
 answer = () => Response.json({ error: 'Source is not configured.' }, { status: 403 })
 await send(await prepare(bram, 'Meanwhile'))
 await run()
 assert.equal((await status()).problem, 'refused')
 assert.match((await h.send('/app/settings', undefined, owner)).text, /It has refused this connection since/)
 answer = taken
 told = await next(1)
 await cmd('sales.connect', { connection: address + '-again#' + secret })
 assert.equal((await told())[0].data.offer.title, 'Meanwhile')

 // A disconnected Platter tells nothing.
 const before = heard.length
 await cmd('sales.disconnect', {})
 await send(await prepare(bram, 'Quiet'))
 await run()
 assert.deepEqual([heard.length, await status()], [before, { connected: false }])
 // Connected anew with the last thirty days: everything comes once more under the same ids, which the other side already knows.
 const ids = new Set(heard.map(event => event.eventId))
 await cmd('sales.connect', { connection: address + '#' + secret, recent: 'yes' })
 await run()
 const again = heard.slice(before)
 assert.ok([...ids].every(id => again.some(event => event.eventId === id)))
 assert.equal(again.length, new Set(again.map(event => event.eventId)).size)
})
