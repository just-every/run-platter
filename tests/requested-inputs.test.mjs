import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyMigrations } from './d1-template.mjs'
import { endpoint, fields, lab } from './followup-agent-lab.mjs'
import { harness } from './harness.mjs'

const png = extra => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(extra)])
const afterDue = Date.parse('2096-03-21T00:00Z')
const items = [
 { name: 'Logo', detail: 'Transparent background', kind: 'file', required: true },
 { name: 'Opening hours', kind: 'fact', required: true },
 { name: 'Use of team photos', kind: 'permission', required: true },
 { name: 'Old brochure', kind: 'file', required: true },
 { name: 'Slogan', kind: 'fact', required: false },
]
const unescape = value => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"')

async function verify(h, path, id) {
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const mail = await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %' ORDER BY created_at DESC LIMIT 1").bind(id).first()
 return (await h.send(path + '/action?name=code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })).cookie
}

/** Fill in the form the buyer page actually shows for one item. */
function buyerPage(h, path, cookie) {
 const view = async (session = cookie) => (await h.send(path, undefined, session)).text
 const post = async (action, values, file, session = cookie) => {
  const body = new FormData()
  for (const [name, value] of Object.entries(values)) body.set(name, value)
  if (file) body.set('file', new File([file.bytes], file.name, { type: file.type ?? 'application/octet-stream' }))
  const encoded = new Response(body)
  const response = await h.mf.dispatchFetch(h.origin + action, { method: 'POST', redirect: 'manual', body: await encoded.arrayBuffer(),
   headers: { origin: h.origin, ...(session ? { cookie: session } : {}), 'content-type': encoded.headers.get('content-type') } })
  return { status: response.status, text: await response.text() }
 }
 const form = async (name, reply) => {
  const article = (await view()).split('<article class="input-item"').find(part => part.includes(`<h3>${name}</h3>`))
  assert.ok(article, name)
  for (const [, tag, contents] of article.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)) {
   const values = Object.fromEntries([...contents.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(([, key, value]) => [key, unescape(value)]))
   if (values.reply === reply) return { action: unescape(tag.match(/action="([^"]+)"/)[1]), values }
  }
  assert.fail(`No ${reply} form for ${name}`)
 }
 const answer = async (name, extra, file) => {
  const { action, values } = await form(name, extra.reply ?? 'send')
  return post(action, { ...values, ...extra }, file)
 }
 return { view, post, form, answer }
}

// Everything money, terms, acceptance or sending depends on.
async function commercial(h) {
 const tables = ['p_proposals', 'p_revisions', 'p_approvals', 'p_acceptances', 'p_signature_facts', 'p_shares', 'p_mail', 'p_reminder_runs',
  'p_collection_intents', 'p_payment_records', 'p_payment_allocations', 'p_refunds', 'p_invoices', 'p_sms_runs', 'p_notification_outbox']
 const read = async () => (await h.db.batch(tables.map(name => h.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`)))).map(r => JSON.stringify(r.results))
 const before = await read()
 return async () => (await read()).forEach((value, i) => assert.ok(value === before[i], tables[i] + ' changed'))
}

async function setup(t) {
 const worker = await lab(t), { h, client, issue, call, read } = worker
 const key = await issue(['proposals.read', 'inputs.manage']), use = (name, args) => read(args, 'platter.inputs.' + name, key)
 const refuse = async (name, args, status, grant = key) => {
  const { result } = (await call(args, 'platter.inputs.' + name, grant)).value
  assert.equal(result.isError, true)
  assert.ok(result.content[0].text.endsWith(`(${status})`), result.content[0].text)
 }
 const { id } = await h.cmd('proposal.prepare', fields(client))
 const send = async () => {
  await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
  const path = new URL((await h.cmd('proposal.send', { id, version: 2 })).shareUrl).pathname
  const cookie = await verify(h, path, id)
  return { path, cookie, buyer: buyerPage(h, path, cookie) }
 }
 const item = async name => (await use('read', { id })).items.findLast(entry => entry.name === name)
 return { ...worker, key, use, refuse, id, send, item }
}

test('FOLLOW-012 an agent asks a buyer for what a job needs and never mistakes an ask for an arrival', async t => {
 const { h, key, use, refuse, id, send, item, read, issue, tick, reader } = await setup(t)
 assert.equal((await read({ id }, 'read_proposal')).inputs.state, 'nothing_asked')
 await refuse('request', { id, items, dueOn: '2096-03-20' }, 403, reader)
 const asked = await use('request', { id, items, dueOn: '2096-03-20' })
 assert.equal(asked.buyerPage.open, false)
 await refuse('request', { id, items: [items[0]], dueOn: '2096-03-20' }, 409)

 const { path, cookie, buyer } = await send(), unchanged = await commercial(h)
 // A visitor with the link but no verified mailbox learns nothing and cannot answer.
 assert.ok(!(await buyer.view('')).includes('Transparent background'))
 const logo = await buyer.form('Logo', 'send')
 assert.equal((await buyer.post(logo.action, { ...logo.values, text: 'x', rights: 'yes' }, undefined, '')).status, 401)

 // Partly answered: a file, a fact, a refusal, and one thing the buyer never had.
 assert.equal((await buyer.answer('Logo', { rights: 'yes' }, { name: 'logo.png', bytes: png('first') })).status, 200)
 assert.equal((await buyer.answer('Opening hours', { text: '9 to 5' })).status, 200)
 assert.equal((await buyer.answer('Use of team photos', { rights: 'no' })).status, 200)
 assert.equal((await buyer.answer('Old brochure', { reply: 'unavailable', proceed: 'yes' })).status, 200)
 const part = await use('read', { id })
 assert.deepEqual(part.items.map(entry => entry.status), ['received', 'received', 'no_permission', 'unavailable', 'owed'])
 assert.equal(part.inputs.state, 'waiting')
 assert.deepEqual(part.inputs.goingWithout.map(entry => entry.name), ['Old brochure'])
 // The summary an ordinary reader gets carries no buyer words or files.
 const summary = JSON.stringify((await read({ id }, 'read_proposal')).inputs)
 assert.ok(summary.includes('Opening hours') && !summary.includes('9 to 5') && !summary.includes('logo.png'))

 // Received is not usable. A replacement needs its own check.
 const first = (await item('Logo')).answers.at(-1)
 await use('check', { id, itemId: (await item('Logo')).itemId, answerId: first.answerId, fits: false, note: 'White background' })
 assert.ok((await buyer.view()).includes('White background'))
 assert.equal((await buyer.answer('Logo', { rights: 'yes' }, { name: 'logo.png', bytes: png('second') })).status, 200)
 await refuse('check', { id, itemId: (await item('Logo')).itemId, answerId: first.answerId, fits: true }, 409)
 const second = (await item('Logo')).answers.at(-1)
 const download = grant => h.mf.dispatchFetch(h.origin + second.file.download, { headers: { authorization: 'Bearer ' + grant.token } })
 assert.deepEqual(Buffer.from(await (await download(key)).arrayBuffer()), png('second'))
 assert.equal((await download(reader)).status, 403)
 await use('check', { id, itemId: (await item('Logo')).itemId, answerId: second.answerId, fits: true })
 const usable = await item('Logo')
 assert.deepEqual([usable.status, usable.answers.length, usable.answers.at(-1).check.role], ['usable', 2, 'agent'])
 const photos = await item('Use of team photos')
 await refuse('check', { id, itemId: photos.itemId, answerId: photos.answers.at(-1).answerId, fits: true }, 409)

 // Unsafe files never land.
 for (const [name, bytes] of [['logo.svg', '<svg onload="x"/>'], ['logo.png', '<script>x</script>'], ['logo.png.html', 'x']])
  assert.equal((await buyer.answer('Logo', { rights: 'yes' }, { name, bytes: Buffer.from(bytes) })).status, 415, name)
 assert.equal((await buyer.answer('Logo', { rights: 'yes' }, { name: 'big.png', bytes: png(Buffer.alloc(11 * 1024 * 1024)) })).status, 413)
 assert.equal((await item('Logo')).answers.length, 2)

 // The buyer can take permission back, and the file stops being usable.
 const { itemId } = await item('Logo')
 assert.equal((await h.send(path + '/action?name=input.permission', { itemId }, '')).status, 401)
 assert.equal((await h.send(path + '/action?name=input.permission', { itemId }, cookie)).status, 200)
 assert.equal((await item('Logo')).status, 'no_permission')
 assert.equal((await download(key)).status, 403)

 // Past the date an unanswered item reads expired. Asking again or withdrawing settles it.
 await unchanged()
 await tick(afterDue)
 const slogan = await item('Slogan')
 assert.equal(slogan.status, 'expired')
 const replaced = await use('replace', { id, itemId: slogan.itemId, dueOn: '2096-04-01', detail: 'Six words at most' })
 assert.deepEqual(replaced.items.map(entry => entry.status), ['replaced', 'owed'])
 for (const name of ['Logo', 'Opening hours', 'Use of team photos']) await use('withdraw', { id, itemId: (await item(name)).itemId })
 await refuse('withdraw', { id, itemId }, 409)
 const later = buyerPage(h, path, await verify(h, path, id))
 assert.equal((await later.answer('Slogan', { text: 'Fresh daily' })).status, 200)
 const { state, goingWithout } = (await use('read', { id })).inputs
 assert.deepEqual([state, goingWithout.length], ['ready', 1])

 // Another buyer's session cannot reach this proposal's items.
 const { id: other } = await h.cmd('client.save', { name: 'Second buyer', email: 'second@example.test' })
 const theirs = await h.cmd('proposal.prepare', fields(other))
 await h.cmd('proposal.approve', { id: theirs.id, version: 1, revision: 1 })
 const theirPath = new URL((await h.cmd('proposal.send', { id: theirs.id, version: 2 })).shareUrl).pathname
 const stranger = buyerPage(h, theirPath, await verify(h, theirPath, theirs.id)), open = await later.form('Slogan', 'send')
 assert.equal((await stranger.post(open.action, { ...open.values, text: 'x' })).status, 401)
 assert.equal((await stranger.post(open.action.replace(path, theirPath), { ...open.values, text: 'x' })).status, 404)
 const stopped = await issue(['proposals.read', 'inputs.manage'])
 await h.cmd('agent.revoke', { id: stopped.id })
 assert.equal((await h.send(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, '', { authorization: 'Bearer ' + stopped.token })).status, 401)
})

test('FOLLOW-012 items on a signed agreement change no money or terms, and only a person sends the reminder', async t => {
 const { h, key, use, refuse, id, send, item, read, call } = await setup(t)
 const { path, cookie, buyer } = await send()
 assert.equal((await h.send(path + '/action?name=accept', { name: 'Private Signer', optionId: 'one', consent: true }, cookie)).status, 200)
 // How to pay belongs in what the buyer signs. A customer number of another service is not account details.
 const account = 'DE89 3704 0044 ' + '0532 0130 00'
 for (const wrong of [{ items: [{ ...items[0], detail: 'Then pay to ' + account }] }, { items: [{ ...items[0], name: 'Deposit to sort code 12-34-56' }] }, { items: [items[0]], note: 'Our bank account is 12345678' }])
  await refuse('request', { id, dueOn: '2096-03-20', ...wrong }, 400)
 const asked = await use('request', { id, items: [{ ...items[0], detail: 'As used in ads account 123-456-7890' }], dueOn: '2096-03-20', note: 'Needed before design starts' })
 await refuse('replace', { id, itemId: asked.items[0].itemId, dueOn: '2096-03-21', detail: account }, 400)
 const unchanged = await commercial(h)
 const draft = await use('remind', { id, message: 'Could you send the logo this week?' })
 assert.equal(draft.sent, false)
 await refuse('remind', { id, message: 'Pay at https://example.test' }, 400)
 assert.equal((await call({ id }, 'platter.inputs.send', key)).value.result.isError, true)
 assert.equal((await buyer.answer('Logo', { rights: 'yes', text: 'In our shared folder, "Brand"' })).status, 200)
 const { itemId, answers } = await item('Logo')
 await use('check', { id, itemId, answerId: answers.at(-1).answerId, fits: false, note: 'The folder is empty' })
 await unchanged()
 assert.equal((await read({ id }, 'read_proposal')).inputs.state, 'waiting')

 const mail = async () => (await h.db.prepare("SELECT recipient,body,status FROM p_mail WHERE subject LIKE 'Still needed%'").all()).results
 assert.deepEqual(await mail(), [])
 await h.cmd('input.send-notice', { id, noticeId: draft.noticeId, message: 'Could you send the logo this week?' })
 const [sent, ...rest] = await mail()
 assert.deepEqual([sent.recipient, sent.status, rest.length], ['buyer@example.test', 'local', 0])
 assert.ok(sent.body.includes('Logo') && sent.body.includes(path))
 await h.cmd('input.send-notice', { id, message: 'Again' }, h.owner, 429)
 assert.equal((await h.send(path + '/action?name=input.stop-emails', {}, cookie)).status, 200)
 await h.cmd('input.send-notice', { id, message: 'Again' }, h.owner, 409)
 assert.equal((await mail()).length, 1)
})

test('FOLLOW-012 a refused or taken back file stays closed whatever the buyer sends next, and is retained with the proposal', async t => {
 const { h, key, use, id, send, item } = await setup(t)
 await use('request', { id, items: [items[0], items[3]], dueOn: '2096-03-20' })
 const { path, cookie, buyer } = await send()
 const download = async (name, answer) => (await h.mf.dispatchFetch(h.origin + (await item(name)).answers.at(answer).file.download, { headers: { authorization: 'Bearer ' + key.token } })).status
 const takeBack = async name => (await h.send(path + '/action?name=input.permission', { itemId: (await item(name)).itemId }, cookie)).status

 // Refused, then "I do not have this". The refusal still covers the file.
 assert.equal((await buyer.answer('Old brochure', { rights: 'no' }, { name: 'brochure.png', bytes: png('brochure') })).status, 200)
 assert.equal(await download('Old brochure', 0), 403)
 assert.equal((await buyer.answer('Old brochure', { reply: 'unavailable', proceed: 'yes' })).status, 200)
 assert.equal(await download('Old brochure', 0), 403)

 // Taken back, then a different file sent with permission. Only the new file opens.
 assert.equal((await buyer.answer('Logo', { rights: 'yes' }, { name: 'first.png', bytes: png('first') })).status, 200)
 assert.equal(await takeBack('Logo'), 200)
 assert.equal((await buyer.answer('Logo', { rights: 'yes' }, { name: 'second.png', bytes: png('second') })).status, 200)
 assert.deepEqual([await download('Logo', 0), await download('Logo', -1)], [403, 200])
 assert.equal((await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })).status, 303)
 const screen = (await h.send('/app/proposal?id=' + id, undefined, h.owner)).text, { answers } = await item('Logo')
 assert.deepEqual(answers.map(answer => screen.includes(`href="/api/platter/inputs/${id}/${answer.answerId}"`)), [false, false, true])

 // Permission given with a file can still be taken back after saying "I do not have this".
 assert.equal((await buyer.answer('Logo', { reply: 'unavailable', proceed: 'yes' })).status, 200)
 assert.equal(await download('Logo', 2), 200)
 assert.ok((await buyer.view()).includes('Take back permission to use this'))
 assert.equal(await takeBack('Logo'), 200)
 assert.equal(await download('Logo', 2), 403)
 const logo = await item('Logo')
 assert.deepEqual([logo.status, logo.answers.at(-1).proceedWithout, logo.answers.length], ['unavailable', true, 5])
 assert.ok(!(await buyer.view()).includes('Take back permission to use this'))

 // A client with a proposal is retained, and erasing engagement keeps the answers.
 const { client_id: clientId } = await h.db.prepare('SELECT client_id FROM p_proposals WHERE id=?').bind(id).first()
 await h.cmd('client.erase', { id: clientId, confirmName: 'Private buyer' }, h.owner, 409)
 await h.cmd('tracking.erase', { id, confirm: 'erase' })
 assert.deepEqual(await item('Logo'), logo)
})

test('FOLLOW-012 an item reminder and a manual reminder share one place in the day', async t => {
 const { h, use, id, send, item, tick } = await setup(t)
 await use('request', { id, items: [items[0]], dueOn: '2096-03-20' })
 await send()
 const { version } = (await h.state()).proposals.find(proposal => proposal.id === id)
 await h.cmd('reminder.configure', { id, version, enabled: false, timeZone: 'Etc/UTC', cap: 0 })
 const manual = (requestId, status) => h.cmd('reminder.send', { id, requestId, subject: 'Your proposal', message: 'Have you had a look?' }, h.owner, status)
 await h.cmd('input.send-notice', { id, message: 'Could you send the logo?' })
 await manual('synthetic-inputs-1', 429)
 await tick(Date.parse('2096-03-12T09:00Z'))
 await manual('synthetic-inputs-2', 200)
 await h.cmd('input.send-notice', { id, message: 'Again' }, h.owner, 429)
 assert.equal((await item('Logo')).status, 'owed')
})

test('FOLLOW-012 a reminder stays held without a mail sender and is withheld if the buyer opts out before one exists', async t => {
 const root = await mkdtemp(join(tmpdir(), 'inputs-held-')), delivered = []
 let h
 t.after(async () => { try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) } })
 const open = async (mail, session) => {
  await h?.close()
  h = await harness({ root, origin: 'https://platter.example', assetsDirectory: 'dist/client', entry: 'dist/server/index.js', ...session,
   auth: { ...session?.auth, AUTH_LOCAL: 'false', ...mail },
   outboundService: async request => { delivered.push((await request.json()).subject); return Response.json({ id: 'edge-' + delivered.length }) } })
 }
 await open({}, { unclaimed: true })
 await applyMigrations(h.db)
 await open({})
 const session = { auth: h.auth, owner: h.owner }, { id: clientId } = await h.cmd('client.save', { name: 'Buyer', email: 'buyer@example.test' })
 const held = async () => (await h.db.prepare("SELECT status,held_reason FROM p_mail WHERE subject LIKE 'Still needed%' ORDER BY rowid").all()).results
 const buyers = []
 for (const title of ['Stops reminders', 'Keeps reminders']) {
  const { id } = await h.cmd('proposal.prepare', { ...fields(clientId), title })
  await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
  const path = new URL((await h.cmd('proposal.send', { id, version: 2 })).shareUrl).pathname
  const dueOn = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)
  await h.cmd('input.request', { id, dueOn, items: [{ name: 'Logo', kind: 'file', required: true }] })
  await h.cmd('input.send-notice', { id, message: 'Could you send this?' })
  buyers.push({ id, path, cookie: await verify(h, path, id) })
 }
 assert.deepEqual(await held(), [{ status: 'pending', held_reason: null }, { status: 'pending', held_reason: null }])
 assert.deepEqual(delivered, [])
 assert.equal((await h.send(buyers[0].path + '/action?name=input.stop-emails', {}, buyers[0].cookie)).status, 200)

 await open({ MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-platter-inputs' }, session)
 await h.db.prepare('UPDATE p_shares SET code_sent_at=0').run()
 for (const { path } of buyers) await h.send(path + '/action?name=code.request', {})
 assert.deepEqual(delivered.filter(subject => subject.startsWith('Still needed')), ['Still needed: Keeps reminders'])
 assert.deepEqual(await held(), [{ status: 'uncertain', held_reason: 'sender_not_authorized' }, { status: 'accepted', held_reason: null }])
})
