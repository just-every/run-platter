import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { businessLab, autonomous, letsSendsGo, once, package_ } from './business-lab.mjs'

// A person who tells one tool of a company to stop is written to by none. The Worker is the real built one. Only the
// network edge answers for the mail service, and for the company's mail relay with what each of its paths promises.
const scopes = ['proposals.read', 'clients.write', 'proposals.write', 'proposals.deliver', 'stops:read', 'stops:write']
const day = back => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10), endOf = date => date + 'T23:59:59.999Z'
const relayUrl = 'https://mail.example.test/api/managed-mail/send'

function relayEdge() {
 const relay = { up: true, stops: new Map(), told: [], asked: [], sent: [], other: async () => undefined }
 relay.edge = async request => {
  const url = new URL(request.url)
  if (url.origin !== new URL(relayUrl).origin) return relay.other(request, url)
  const body = await request.json(), step = url.pathname.replace('/api/managed-mail/', '')
  if (step === 'send') {
   const to = [body.to].flat()[0]
   if (relay.stops.has(to) && !body.kind) return Response.json({ error: { code: 'business_mail_recipient_opted_out' } }, { status: 403 })
   relay.sent.push({ ...body, to, key: request.headers.get('authorization') })
   return Response.json({ messageId: `<${relay.sent.length}@relay.example>` }, { status: 202 })
  }
  if (!relay.up) return new Response('down', { status: 503 })
  if (step === 'outside/opt-outs') {
   relay.told.push(body.opt_outs)
   for (const { email, at } of body.opt_outs) if (!relay.stops.has(email)) relay.stops.set(email, at)
   return Response.json({ invalid: [] })
  }
  assert.equal(step, 'outside/status')
  relay.asked.push(body.emails)
  await relay.meanwhile?.()
  const stopped = body.emails.filter(email => relay.stops.has(email))
  return Response.json({ outside: 'on', opted_out: stopped, opt_outs: stopped.map(email => ({ email, at: relay.stops.get(email) })), sends: [] })
 }
 return relay
}

async function lab(t, options) {
 const s = await businessLab(t, options)
 await s.settings()
 await s.policy([autonomous])
 const { h } = s, setup = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(setup.status, 303, await setup.text())
 const seller = s.agent({ scopes })
 const take = (stops, more = {}) => seller.call('platter.stops.take', { stops, ...more, ...once() })
 const read = since => seller.call('platter.stops.read', since === undefined ? {} : { since })
 const cron = async () => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(), cron: '*/15 * * * *' })
 const client = async (email, name = 'Dana Reed') => (await h.cmd('client.save', { name, email })).id
 const prepare = async (clientId, title = 'Site') => {
  const { id } = await h.cmd('proposal.prepare', { clientId, title, scope: 'New site', depositPercent: 25, packages: package_ })
  await h.cmd('proposal.approve', { id, revision: 1, version: 1 })
  return { id, version: 2 }
 }
 const act = (name, input) => h.send('/api/platter/command', { name, input }, h.owner)
 const heldWords = async id => (await seller.call('platter.proposals.overview', { limit: 100 })).open.find(row => row.id === id).next
 return { ...s, seller, take, read, cron, client, prepare, act, heldWords }
}

test('FOLLOW-012 stops travel between tools with their day and place, and only a newer yes outlasts them', { timeout: 120000 }, async t => {
 const { h, seller, take, read, act } = await lab(t)
 const nothing = await read()
 assert.deepEqual([nothing.stops, nothing.more, nothing.address_unknown], [[], false, 0])
 assert.deepEqual(await take([]), { taken: 0, already: 0, newer_yes: [], unreadable: [] })

 // Heard here, by an agent and by the owner.
 await seller.call('platter.clients.stop', { emails: ['Ana@Example.test'], reason: 'Said so on the phone', ...once() })
 await h.cmd('client.stop', { email: 'ben@example.test' })
 const heard = await read(nothing.mark), today = new Date().toISOString().slice(0, 10)
 assert.deepEqual(heard.stops.map(({ email, at, said_to }) => [email, at.slice(0, 10), said_to]),
  [['ana@example.test', today, 'Platter, recorded by an agent: Said so on the phone'], ['ben@example.test', today, 'Platter, recorded on Clients: Asked not to be emailed']])

 // Taken from elsewhere: another spelling is the same person, and the same or an earlier time changes nothing.
 const first = await take([{ email: ' Cara Lee <CARA@Example.test> ', at: day(20), said_to: 'Another tool, the stop link in a message' }, { email: 'ana@example.test', at: day(3), said_to: 'Another tool' },
  { email: 'nobody', at: day(3), said_to: 'x' }, { email: 'dan@example.test', at: '31.12.2025', said_to: 'x' }], { since: heard.mark })
 assert.deepEqual([first.taken, first.already, first.newer_yes, first.unreadable], [1, 1, [], [{ row: 2, why: 'address' }, { row: 3, why: 'day' }]])
 assert.deepEqual([first.stops, first.more], [[], false], 'what was just given does not come back')
 assert.deepEqual((await read(heard.mark)).stops, [{ email: 'cara@example.test', at: endOf(day(20)), said_to: 'Another tool, the stop link in a message' }])
 assert.deepEqual((await read(first.mark)).stops, [], 'the mark covers what the same call gave')
 // Cara said yes to another tool in between and says stop again. Whoever holds an old mark hears it once, however often it is given.
 const repeat = { email: 'cara@example.test', at: day(3), said_to: 'The company, by letter' }, cara = [{ ...repeat, at: endOf(day(3)) }]
 assert.equal((await take([repeat])).taken, 1)
 const second = await read(first.mark)
 assert.deepEqual(second.stops, cara)
 await Promise.all([take([repeat]), take([{ ...repeat, at: day(20) }])])
 assert.deepEqual([(await take([repeat])).already, (await read(second.mark)).stops], [1, []])
 assert.deepEqual((await take([{ ...repeat, at: day(20) }], { since: first.mark })).stops, cara, 'a carrier with the earlier stop learns the later one')
 assert.equal((await h.state()).stops.find(stop => stop.email === 'cara@example.test').at, endOf(day(3)))
 // Who carried it is kept, and the audit names the agent.
 const carried = await h.db.prepare("SELECT json_extract(data_json,'$.by') AS agent FROM p_contacts WHERE id='stop:cara@example.test'").first('agent')
 assert.ok(await h.db.prepare("SELECT 1 FROM p_audit WHERE action='mcp.platter.stops.take' AND actor_id=?").bind(carried).first())

 // The owner records that Cara wants mail again. An older stop does not undo that. One she gives later does.
 await h.cmd('client.unstop', { email: 'cara@example.test', confirm: 'yes' })
 const late = await take([{ email: 'cara@example.test', at: day(2), said_to: 'An old list' }])
 assert.deepEqual([late.taken, late.newer_yes.map(yes => [yes.email, yes.yes_at.slice(0, 10)])], [0, [['cara@example.test', today]]])
 assert.equal((await read()).stops.some(stop => stop.email === 'cara@example.test'), false)
 assert.equal((await take([{ email: 'cara@example.test', at: new Date().toISOString(), said_to: 'The company, by phone' }])).taken, 1)
 assert.deepEqual((await read(first.mark)).stops.map(stop => [stop.email, stop.said_to]), [['cara@example.test', 'The company, by phone']], 'a new stop has a new place in the order')
 assert.equal((await take([{ email: 'cara@example.test', at: today, said_to: 'The company, by phone' }])).already, 1, 'today given as a day is the same stop')

 // An erased client leaves a one-way mark, which no later stop turns back into an address.
 const gone = 'erin@example.test', { id } = await h.cmd('client.save', { name: 'Erin Fox', email: gone })
 await take([{ email: gone, at: day(5), said_to: 'Another tool' }])
 await h.cmd('client.erase', { id, confirmName: 'Erin Fox' })
 assert.equal((await take([{ email: 'Erin@example.test', at: day(1), said_to: 'Another tool' }])).taken, 1)
 const kept = JSON.stringify((await h.db.prepare("SELECT * FROM p_contacts WHERE id LIKE 'stop:%'").all()).results)
 assert.ok(!kept.includes('erin'), kept)
 const all = await read()
 assert.deepEqual([all.stops.map(stop => stop.email), all.address_unknown], [['ana@example.test', 'ben@example.test', 'cara@example.test'], 1])
 // The owner can still lift it, by typing the address. The mark then keeps the yes.
 assert.match((await h.send('/app/clients', undefined, h.owner)).text, /1 person was erased, so no address is left here/)
 const again = await h.cmd('client.save', { name: 'Erin Fox', email: gone }), next = await h.cmd('proposal.prepare', { clientId: again.id, title: 'Next', scope: 'New site', depositPercent: 25, packages: package_ })
 await h.cmd('proposal.approve', { id: next.id, revision: 1, version: 1 })
 const refused = await act('proposal.send', { id: next.id, version: 2 })
 assert.equal(refused.status, 409); assert.match(refused.text, new RegExp(`asked not to be emailed on ${day(1)} .*Nothing was sent`))
 await h.cmd('client.unstop', { email: gone, confirm: 'yes' })
 assert.equal((await take([{ email: gone, at: day(4), said_to: 'An old list' }])).newer_yes.length, 1)
 assert.equal((await act('proposal.send', { id: next.id, version: 2 })).status, 200)

 // The rights are two of their own, and a mark that is not one is refused in words.
 const reader = await keyed(h, ['stops:read'])
 assert.equal((await reader('platter.stops.read', {})).stops.length, 3)
 assert.match(await reader('platter.stops.take', { stops: [] }), /No grant/)
 assert.match(await reader('platter.stops.read', { since: 'yesterday' }), /returned it in mark/)

 // A list of a thousand people goes in with one call and comes out in pages that skip nobody.
 // What an earlier release kept has no place yet and gets the next ones, also where two records share one moment.
 const carrier = await keyed(h, ['stops:read', 'stops:write'])
 for (const name of ['old-b', 'old-a']) await h.db.prepare("INSERT INTO p_contacts(id,data_json,version) VALUES(?1,?2,1)")
  .bind(`stop:${name}@example.test`, JSON.stringify({ id: `stop:${name}@example.test`, company_id: null, version: 1, email: `${name}@example.test`, do_not_contact: true, reason: 'Asked not to be emailed', recorded_at: 1750000000000 })).run()
 const people = Array.from({ length: 1000 }, (_, n) => ({ email: `person-${String(n).padStart(4, '0')}@example.test`, at: day(400), said_to: 'An old list the company kept in a sheet for many years before it used any of its present tools, row ' + (n + 1) }))
 assert.equal((await carrier('platter.stops.take', { stops: people })).taken, 1000)
 assert.equal((await carrier('platter.stops.take', { stops: people })).already, 1000)
 assert.match(await carrier('platter.stops.take', { stops: [...people, people[0]] }), /at most 1000/)
 const one = await read(), two = await read(one.mark), end = await read(two.mark)
 assert.deepEqual([one.stops.length, one.more, two.stops.length, two.more, end.stops.length, end.mark], [1000, true, 5, false, 0, two.mark])
 assert.deepEqual([...one.stops, ...two.stops].map(stop => stop.email), ['ana@example.test', 'ben@example.test', 'cara@example.test', 'old-a@example.test', 'old-b@example.test', ...people.map(person => person.email)])
 assert.deepEqual(one.stops[3], { email: 'old-a@example.test', at: new Date(1750000000000).toISOString(), said_to: 'Platter: Asked not to be emailed' })
 // The page the owner reads stays short and still finds anybody.
 const page = (await h.send('/app/clients', undefined, h.owner)).text
 assert.match(page, /805 more people are on this list and not shown/)
 await h.cmd('client.unstop', { email: 'person-0900@example.test', confirm: 'yes' })
 assert.equal((await h.state()).stops.length, 1004)
})

/** The same calls with a key the owner issued, where no Business is connected. */
async function keyed(h, scopes) {
 const key = await h.cmd('agent.create', { label: 'Carrier', scopes })
 return async (name, args) => {
  const { value } = await h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, '', { authorization: 'Bearer ' + key.token, 'mcp-protocol-version': '2025-06-18' })
  assert.ok(value.result, JSON.stringify(value))
  return value.result.isError ? value.result.content[0].text : JSON.parse(value.result.content[0].text)
 }
}

test('FOLLOW-012 a stop said elsewhere holds back a letter that is already approved or queued, and never the person’s own code', { timeout: 120000 }, async t => {
 const { h, mail, take, cron, client, prepare, act, seller } = await lab(t), dana = 'dana@buyer.example', where = 'Another tool, the stop link in a message'
 const clientId = await client(dana), approved = await prepare(clientId, 'Approved'), out = await prepare(clientId, 'Out')
 const { shareUrl } = await h.cmd('proposal.send', out), path = new URL(shareUrl).pathname
 // Reminders are on for them and for somebody who said nothing.
 const remind = async id => h.cmd('reminder.configure', { id, version: (await seller.call('platter.proposals.read', { id })).version, enabled: true, consent: true, timeZone: 'Etc/UTC', afterDays: [1], beforeDays: [], cap: 1 })
 const kim = await prepare(await client('kim@buyer.example', 'Kim Vale'), 'Kim')
 await h.cmd('proposal.send', kim)
 await remind(out.id); await remind(kim.id)
 // This one was queued when its Worker ended, before the mail service was asked.
 const waiting = await prepare(clientId, 'Queued'), sent = await h.cmd('proposal.send', waiting)
 await h.db.prepare("UPDATE p_mail SET status='pending',provider_message_id=NULL WHERE proposal_id=?").bind(waiting.id).run()
 const before = mail.length, words = new RegExp(`asked not to be emailed on ${day(1)} \\(${where}\\)`)
 await take([{ email: 'Dana@Buyer.example', at: day(1), said_to: where }])

 const person = await act('proposal.send', approved)
 assert.equal(person.status, 409); assert.match(person.text, words); assert.match(person.text, /Nothing was sent/)
 assert.match((await seller.answer('platter.deliveries.inspect', { ...approved, revision: 1 })).text, words)
 // Whatever takes the queue up next meets the same check at the moment of sending.
 await h.cmd('proposal.withdraw', { id: waiting.id, version: (await seller.call('platter.proposals.read', { id: waiting.id })).version, reason: 'No longer offered' })
 const rows = (await h.db.prepare('SELECT status,held_reason FROM p_mail WHERE proposal_id=?').bind(waiting.id).all()).results
 assert.ok(sent.shareUrl && rows.length === 2 && rows.every(row => row.held_reason === `refused:recipient_stopped:${endOf(day(1))}:${where}`), JSON.stringify(rows))
 await cron(); await cron()
 assert.deepEqual(mail.slice(before), [])

 // An address with an apostrophe is a person like any other.
 const pat = "pat.o'brien@buyer.example", hers = await prepare(await client(pat, "Pat O'Brien"), 'Pat')
 assert.equal((await take([{ email: "Pat.O'Brien@Buyer.example", at: day(1), said_to: where }])).taken, 1)
 const toPat = await act('proposal.send', hers)
 assert.equal(toPat.status, 409); assert.match(toPat.text, words)
 assert.deepEqual(mail.slice(before), [])

 // Nobody asked to be invited to the team either.
 const invited = await act('member.invite', { email: dana, displayName: 'Dana Reed', role: 'sales' }), direct = await h.send('/auth/invite', { email: dana, displayName: 'Dana Reed', role: 'member' }, h.owner)
 assert.deepEqual([invited.status, direct.status], [409, 409]); assert.match(invited.text, words); assert.match(direct.text, words)
 assert.deepEqual(mail.slice(before), [])

 // The reminder of the third day goes to the one who said nothing.
 const noon = new Date(Date.parse(day(-2) + 'T12:00:00Z'))
 await (await h.mf.getWorker()).scheduled({ scheduledTime: noon, cron: '*/15 * * * *' })
 assert.deepEqual(mail.splice(before).map(message => message.to), [['kim@buyer.example']])

 // Their own code arrives, and they sign.
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 assert.deepEqual(mail.slice(before).map(message => [message.to, message.text.slice(0, 25)]), [[[dana], 'Your verification code is']])
 assert.match(mail.at(-1).subject, /^Your (\S.* )?verification code$/)
 const { cookie } = await h.send(path + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })
 assert.equal((await h.send(path + '/action?name=accept', { optionId: 'one', name: 'Dana Reed', consent: true, revision: 1 }, cookie)).status, 200)
 // Their own signed copy is no letter: a stop said to another tool does not keep it from them.
 await cron()
 const copy = (await seller.call('platter.proposals.engagement', { id: out.id })).signedCopies.find(entry => entry.to === 'buyer')
 assert.equal(copy.status, 'accepted'); assert.equal(mail.slice(before).filter(message => message.to.includes(dana)).length, 2)
})

test('FOLLOW-012 the company’s mail relay hears each stop once with its own day, and is asked before every letter', { timeout: 120000 }, async t => {
 const relay = relayEdge(), gmail = [], mailbox = 'seller@studio.example'
 relay.other = async (request, url) => {
  if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: randomUUID(), refresh_token: 'renew', scope: 'openid email https://www.googleapis.com/auth/gmail.send', expires_in: 3600 })
  if (url.hostname === 'openidconnect.googleapis.com') return Response.json({ sub: 'seller', email: mailbox, email_verified: true })
  if (url.pathname.endsWith('/settings/sendAs')) return Response.json({ sendAs: [{ sendAsEmail: mailbox, verificationStatus: 'accepted' }] })
  if (url.pathname.endsWith('/messages/send')) { gmail.push(Buffer.from((await request.json()).raw, 'base64url').toString('utf8')); return Response.json({ id: 'gmail-' + gmail.length }) }
 }
 const { h, take, read, cron, client, prepare, act, heldWords, agent, policy, pause } = await lab(t, { provider: 'rer', edge: relay.edge, store: { auth: { MAIL_RELAY_URL: relayUrl, GOOGLE_MAIL_CLIENT_ID: randomUUID(), GOOGLE_MAIL_CLIENT_SECRET: randomUUID() } } })
 const about = email => relay.told.flat().filter(stop => stop.email === email)

 // Told right after it is recorded, and never twice.
 await h.cmd('client.stop', { email: 'Ana@example.test', reason: 'On the phone' })
 const [{ at }] = (await read()).stops
 await cron(); await cron()
 assert.deepEqual(about('ana@example.test'), [{ email: 'ana@example.test', at }])
 // With the relay down the person's stop still stands. The schedule tells it later, with the same time.
 relay.up = false
 await take([{ email: 'ben@example.test', at: day(9), said_to: 'Another tool' }])
 await cron(); assert.deepEqual(about('ben@example.test'), [])
 relay.up = true
 await cron(); await cron()
 assert.deepEqual(about('ben@example.test'), [{ email: 'ben@example.test', at: endOf(day(9)) }])
 // Ben says it again after a yes to another tool. The relay hears the later time once.
 for (let n = 0; n < 2; n++) await take([{ email: 'ben@example.test', at: day(2), said_to: 'Another tool' }])
 await cron()
 assert.deepEqual(about('ben@example.test').map(stop => stop.at), [endOf(day(9)), endOf(day(2))])

 // A stop the relay heard from another tool: the letter is not sent, and nobody tells the relay its own stop.
 const dana = 'dana@buyer.example', clientId = await client(dana), said = '2026-03-04T10:00:00.000Z'
 relay.stops.set(dana, said)
 const offer = await prepare(clientId), count = relay.sent.length
 assert.match(JSON.stringify(await h.cmd('proposal.send', offer)), /asked not to be emailed on 2026-03-04 \(The company’s mail relay\), so nothing was sent/)
 assert.equal(relay.sent.length, count)
 assert.deepEqual((await read()).stops.at(-1), { email: dana, at: said, said_to: 'The company’s mail relay' })
 assert.match((await heldWords(offer.id)).why, /on 2026-03-04 \(The company’s mail relay\)/)
 await cron(); assert.deepEqual(about(dana), [])

 // The person asks Platter for mail again, after that. The yes stays, the relay still refuses, and Platter says so.
 await h.cmd('client.unstop', { email: dana, confirm: 'yes' })
 const second = await prepare(clientId, 'Second')
 assert.match(JSON.stringify(await h.cmd('proposal.send', second)), /asked for no more mail, so nothing was sent/)
 assert.equal(relay.sent.length, count)
 assert.equal((await h.state()).stops.some(stop => stop.email === dana), false)
 // The same when the relay names no day: nobody can say that the stop is newer than the yes.
 relay.stops.set(dana, undefined)
 assert.match(JSON.stringify(await h.cmd('proposal.send', await prepare(clientId, 'Third'))), /asked for no more mail, so nothing was sent/)
 assert.equal((await h.state()).stops.some(stop => stop.email === dana), false)

 // Without an answer the letter goes on to the relay, which refuses it itself. Others get theirs, and codes always go.
 const eve = 'eve@buyer.example', eveId = await client(eve, 'Eve Stone'), hers = await prepare(eveId, 'Hers')
 relay.up = false
 const { shareUrl } = await h.cmd('proposal.send', hers), path = new URL(shareUrl).pathname
 assert.deepEqual(relay.sent.slice(count).map(message => message.to), [eve])
 // The letter goes with the installation's own key, and the relay sets the sender itself.
 const letter = relay.sent.at(-1), transport = async () => (await h.db.prepare('SELECT status FROM p_mail WHERE proposal_id=?').bind(hers.id).all()).results.map(row => row.status)
 assert.equal(letter.key, 'Bearer ' + h.auth.MAIL_API_KEY)
 assert.ok(!Object.hasOwn(letter, 'from') && !Object.hasOwn(letter, 'installationId') && letter.text.includes(shareUrl))
 assert.equal((await h.state()).proposals.find(row => row.id === hers.id).delivery, 'accepted')
 relay.stops.set(eve, day(0) + 'T00:00:00.000Z')
 assert.match(JSON.stringify(await h.cmd('proposal.send', await prepare(eveId, 'Next'))), /asked for no more mail/)
 assert.equal((await read()).stops.at(-1).email, eve)
 const asked = relay.asked.length
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 assert.deepEqual([relay.sent.at(-1).to, relay.sent.at(-1).kind, relay.asked.length], [eve, 'auth', asked])
 const verified = await h.send(path + '/action?name=code.verify', { code: relay.sent.at(-1).text.match(/\b\d{6}\b/)[0] })
 assert.equal(verified.status, 200)
 assert.deepEqual(await transport(), ['accepted', 'accepted'])
 // After she signed, the relay still refuses a person's plain message. An agent's is held when the owner pauses agents while the relay is asked.
 assert.equal((await h.send(path + '/action?name=accept', { optionId: 'one', name: 'Eve Stone', consent: 'yes' }, verified.cookie)).status, 200)
 const plain = { id: hers.id, subject: 'Monday', text: 'We start at 8.' }, letters = () => relay.sent.filter(message => message.subject === 'Monday').length
 relay.up = true
 await h.cmd('client.unstop', { email: eve, confirm: 'yes' })
 assert.match((await h.cmd('client.message', { ...plain, requestId: 'one' })).message, /^Not sent\. /)
 relay.stops.delete(eve)
 await policy([letsSendsGo, autonomous])
 const writer = agent({ scopes: [...scopes, 'messages.send'] })
 await writer.call('platter.clients.message', { ...plain, ...once() }); assert.equal(letters(), 1)
 relay.meanwhile = () => pause(true)
 assert.match((await writer.call('platter.clients.message', { ...plain, text: 'We start at 9.', ...once() })).message, /^Not sent\. The right to send it ended/)
 relay.meanwhile = undefined; await pause(false)
 assert.equal((await h.db.prepare('SELECT held_reason FROM p_mail WHERE proposal_id=? ORDER BY rowid DESC').bind(hers.id).first()).held_reason, 'sender_not_authorized')
 assert.equal((await h.cmd('client.message', { ...plain, requestId: 'two' })).status, 'accepted'); assert.equal(letters(), 2)
 relay.up = false

 // Only a one-way mark is left of an erased person, so the relay has to know first.
 const { id } = await h.cmd('client.save', { name: 'Finn Lake', email: 'finn@example.test' })
 await h.cmd('client.stop', { email: 'finn@example.test' })
 const early = await act('client.erase', { id, confirmName: 'Finn Lake' })
 assert.equal(early.status, 409); assert.match(early.text, /Nothing was erased/)
 relay.up = true
 await h.cmd('client.erase', { id, confirmName: 'Finn Lake' })
 assert.equal(about('finn@example.test').length, 1)
 // Finn says stop again. No address is kept to tell the relay later, so whoever names Finn is asked to repeat it.
 relay.up = false
 const untold = await act('client.stop', { email: 'finn@example.test' })
 assert.equal(untold.status, 409); assert.match(untold.text, /Give the same again/)
 relay.up = true
 assert.equal((await act('client.stop', { email: 'finn@example.test' })).status, 200)
 assert.equal(about('finn@example.test').length, 2)
 assert.ok(!JSON.stringify((await h.db.prepare('SELECT * FROM p_contacts').all()).results).includes('finn'))

 // A letter through a person's own mailbox does not pass the relay, so it waits for the relay's answer.
 const start = await h.send('/api/platter/mailbox/authorize', { provider: 'gmail', mailboxEmail: mailbox, consent: true }, h.owner)
 const state = new URL(start.headers.get('location')).searchParams.get('state')
 assert.equal((await h.send('/api/platter/mailbox/callback?' + new URLSearchParams({ state, code: 'granted' }), undefined, h.owner)).status, 303)
 const gail = await client('gail@buyer.example', 'Gail West'), passed = relay.sent.length
 relay.up = false
 assert.match(JSON.stringify(await h.cmd('proposal.send', await prepare(gail))), /mail relay did not say whether this person asked for no more mail, so nothing was sent/)
 assert.deepEqual(gmail, [])
 relay.up = true
 await h.cmd('proposal.send', await prepare(gail, 'Second'))
 assert.equal(gmail.length, 1)
 relay.stops.set('gail@buyer.example', '2026-03-04T10:00:00.000Z')
 assert.match(JSON.stringify(await h.cmd('proposal.send', await prepare(gail, 'Third'))), /on 2026-03-04 \(The company’s mail relay\)/)
 assert.deepEqual([gmail.length, relay.sent.length], [1, passed])
})
