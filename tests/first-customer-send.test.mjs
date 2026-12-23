import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { autonomous, businessLab, letsSendsGo, once, package_, selling } from './business-lab.mjs'

const day = 86400000, timeZone = 'America/Chicago'

test('PROP-002 / FOLLOW-001 / FOLLOW-012 the owner says yes to the exact words of the first email of each kind, later ones go by themselves, and the owner takes that back', async t => {
 const lab = await businessLab(t, { worker: 'tests/business-clock-worker.mjs' }), { h, mail, origin, agent } = lab
 await lab.settings(); await lab.policy([autonomous])
 const s = agent({ scopes: [...selling, 'offers.answer', 'followups.private.read', 'reminders.schedule'] })
 let owner = h.owner, n = 0
 const to = email => mail.filter(message => message.to.includes(email))
 const offer = async title => {
  const email = `buyer${++n}@buyer.example`, { id: clientId } = await s.call('platter.clients.create', { name: 'Buyer ' + n, email, ...once() })
  const { id } = await s.call('platter.drafts.prepare', { clientId, title, scope: 'New site', depositPercent: 25, packages: package_, ...once() })
  // A person's approval inside Platter settles the content. It is not the yes to email it.
  await h.cmd('proposal.approve', { id, revision: 1, version: 1 })
  const at = { id, revision: 1, version: 2 }, { digest } = await s.call('platter.deliveries.inspect', at)
  return { id, email, input: { ...at, digest, ...once() } }
 }
 const send = input => s.answer('platter.proposals.send', input)
 const approval = async id => (await h.send('/agents/api/approvals/' + id, undefined, owner)).value.approval
 const answer = async ({ pending }, action, more = {}) => {
  const { revision, summary_sha256 } = await approval(pending.id), response = await h.send(`/agents/api/approvals/${pending.id}/${action}`, { revision, summary_sha256, ...more }, owner)
  assert.equal(response.status, 200, response.text)
 }
 const need = async name => (await s.rpc('tools/list')).value.result.tools.find(tool => tool.name === name)._meta['com.runeditrun/standing'].map(kind => kind.yes)
 /** What the paired Business reads for the owner's Today. */
 const today = async ({ text }) => {
  const request = JSON.parse(text).result._meta['com.runeditrun/business-request'].arguments
  const pull = await lab.sign('rer-native-approval-read+jwt', { v: 1, iss: 'https://business.example', aud: origin, sub: request.installation, business: request.business, manager: request.actor,
   owner: request.owner, approval: request.id, decision: request.decision, jti: randomUUID(), iat: lab.now(), exp: lab.now() + 50 })
  return (await h.send('/api/rer/native-approval-read', { pull }, '', { 'Rer-Native-Approval-Owner-Authority': 'v1', 'Rer-Native-Approval-Policy-Change': 'v1', 'Rer-Business-Today': 'v1' })).value
 }

 // The first offer waits under one open rule. A no sends nothing and gives the agent the reason.
 assert.deepEqual(await need('platter.proposals.send'), ['needed'])
 const first = await offer('Shop signs'), no = await send(first.input)
 assert.ok(no.pending, no.text)
 // The day's list tells of the request while it waits and after a no, and never offers the send as the agent's next step.
 const next = async () => (await s.call('platter.proposals.overview', {})).open.find(row => row.id === first.id).next
 let step = await next()
 assert.deepEqual([step.step, step.by], ['send_offer', 'person']); assert.match(step.why, /still waits for the owner’s yes/)
 await answer(no, 'reject', { reason: 'Call them first.' })
 step = await next()
 assert.deepEqual([step.step, step.by], ['send_offer', 'person']); assert.match(step.why, /the owner said no when an agent asked to send it\. Nothing was sent\./)
 const declined = await send(first.input)
 assert.equal(declined.code, 'approval_rejected'); assert.match(declined.text, /Call them first\./)
 assert.equal(to(first.email).length, 0)

 // A lasting yes to the exact words, pressed twice, sends once. Today shows the owner the same words and address.
 const again = { ...first.input, ...once() }, held = await send(again), shown = await today(held)
 assert.partialDeepStrictEqual(shown, { state: 'pending', standing: true, ask: { title: 'Send an offer to its client', subject: 'Shop signs', to: [first.email] } })
 // A client on the older protocol reads the wait in words. They hold up this send and no other offer.
 const plain = await h.send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'platter.proposals.send', arguments: again } }, '', { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
  authorization: 'Bearer ' + await lab.sign('at+jwt', { iss: 'https://business.example', aud: origin + '/mcp', sub: 'person-owner', email: h.auth.OWNER_EMAIL, act: { sub: s.id, name: 'Sales agent', specialist: 'sales' }, client_id: 'chat',
   scope: [...selling, 'offers.answer', 'followups.private.read', 'reminders.schedule'].join(' '), business: 'northstar', consent: s.consent, jti: randomUUID(), iat: lab.now(), exp: lab.now() + 300 }) })
 const waits = JSON.parse(plain.value.result.content[0].text)
 assert.equal(waits.code, 'approval_required'); assert.match(waits.next, /Do not ask for this one again in another way\. Work on other offers can go on/)
 const { revision, summary_sha256, summary } = await approval(held.pending.id), press = () => h.send(`/agents/api/approvals/${held.pending.id}/approve`, { revision, summary_sha256, yes: 'standing' }, owner)
 await Promise.all([press(), press()])
 assert.equal((await s.call('platter.proposals.send', again)).submission, 'accepted')
 const [sent, ...more] = to(first.email)
 assert.deepEqual(more, [])
 const words = `Subject: ${sent.subject}\n\n${sent.text}`.replace(/https:\/\/studio\.example\/p\/[a-f0-9]{64}/, '[the client’s private link to this offer]')
 // After those words the request tells of the warning this offer also sends.
 assert.equal(shown.ask.text.split('\n\n\nThen, ')[0], words); assert.equal(summary.text, shown.ask.text)
 assert.equal((await today(held)).state, 'executed')

 // The next one goes by itself. Reminders and answers are kinds of their own.
 assert.deepEqual(await need('platter.proposals.send'), ['standing'])
 const second = await offer('Van lettering')
 await s.call('platter.proposals.send', second.input)
 assert.equal(to(second.email).length, 1)
 const plan = id => ({ id, revision: 1, timeZone, afterDays: [2, 5], ...once() }), asked = plan(first.id), reminders = await s.answer('platter.reminders.schedule', asked)
 assert.match((await approval(reminders.pending.id)).summary.text, /^Subject: Reminder: Shop signs\n/)
 await answer(reminders, 'approve', { yes: 'standing' })
 assert.equal((await s.call('platter.reminders.schedule', asked)).reminders.willSend, true)
 await s.call('platter.reminders.schedule', plan(second.id))

 // An answer the owner reads a day later goes out as it was asked.
 const link = to(second.email)[0].text.match(/\/p\/[a-f0-9]{64}/)[0]
 await h.send(link + '/action?name=code.request', {})
 const { cookie } = await h.send(link + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })
 assert.equal((await h.send(link + '/action?name=question.create', { revision: 1, section: 'pricing', text: 'Does this cover both vans?' }, cookie)).status, 200)
 const row = (await s.call('platter.followups.list', { period: 'due' })).rows.find(item => item.id === second.id), at = { id: row.id, revision: row.revision, version: row.version, followupStamp: row.followupStamp }
 const { questions } = await s.call('platter.followups.inspect', at), reply = { ...at, questionId: questions[0].id, text: 'Yes, both vans.', ...once() }, before = to(second.email).length
 const waiting = await s.answer('platter.offers.answer', reply)
 assert.ok(waiting.pending, waiting.text); assert.equal(to(second.email).length, before)
 await lab.later(day + 3600000); await lab.renew(); owner = await lab.signIn()
 assert.match((await approval(waiting.pending.id)).summary.text, /Does this cover both vans\?[\s\S]*Yes, both vans\./)
 await answer(waiting, 'approve', { yes: 'once' })
 assert.equal((await s.call('platter.offers.answer', reply)).notice.status, 'accepted')
 assert.equal(to(second.email).length, before + 1)

 // Taken back: the next offer waits again, and so do reminders set on the lasting yes. Those the owner said yes to go on.
 const { standing } = (await h.send('/agents/api/standing', undefined, owner)).value
 assert.deepEqual(standing.map(item => item.surface).sort(), ['platter.offers.first', 'platter.offers.reminders'])
 for (const { id } of standing) assert.equal((await h.send(`/agents/api/standing/${id}/take-back`, {}, owner)).status, 200)
 const third = await offer('Menu boards')
 const later = await send(third.input)
 assert.ok(later.pending); assert.equal(to(third.email).length, 0)
 const outlook = async id => (await s.call('platter.proposals.read', { id })).reminders
 assert.equal((await outlook(first.id)).willSend, true)
 assert.match((await outlook(second.id)).missing, /took back the yes/)
 assert.equal((await outlook(second.id)).expiryWarning, undefined)
 const [, told] = (await approval(later.pending.id)).summary.text.split('\n\n\nThen, unless the client has signed, declined or stopped email by then, one automatic expiry warning email 1 day before the offer closes, which is 60 days after the day it is sent, outside quiet hours:\n\n')
 await answer(later, 'approve', { yes: 'once' }); await s.call('platter.proposals.send', third.input)

 // A company rule that names client sends is the yes already.
 await lab.policy([letsSendsGo, autonomous])
 const film = await offer('Window film')
 await s.call('platter.proposals.send', film.input)
 assert.deepEqual(await need('platter.proposals.send'), ['not_needed'])

 // The warning goes once, in the client's allowed hours, in the words the owner said yes to. As with reminders, one sent on a yes
 // since taken back, or let through by a rule that showed nobody the words, gets none.
 const closes = async ({ id }) => h.db.prepare('SELECT deadline_at,expires_on FROM p_expiry WHERE proposal_id=?').bind(id).first()
 const warnings = ({ email }) => to(email).filter(message => message.subject.startsWith('Expiry warning:'))
 const worker = await h.mf.getWorker(), run = (from, hours) => worker.scheduled({ scheduledTime: new Date(from.deadline_at - hours * 3600000), cron: '*/15 * * * *' })
 await run(await closes(first), 32)
 assert.deepEqual([first, second].map(item => warnings(item).length), [1, 0], 'the first one the owner read; the second went on the yes since taken back')
 const last = await closes(third)
 await run(last, 17); assert.equal(warnings(third).length, 0, 'still quiet hours')
 await run(last, 16); await run(last, 15)
 const [warning, ...twice] = warnings(third)
 assert.deepEqual(twice, [])
 assert.equal(`Subject: ${warning.subject}\n\n${warning.text}`.replace(/https:\/\/studio\.example\/p\/[a-f0-9]{64}/, '[the client’s private link to this offer]').replace(last.expires_on, '[the expiry date]'), told)
 assert.equal(warnings(film).length, 0)
})

test('PROP-002 / SEND-004 the owner reads each price as offered beside the most it could come to, and the agent reads what its buyer will meet', async t => {
 const lab = await businessLab(t), { h, agent } = lab
 await lab.settings(); await lab.policy([autonomous])
 const s = agent({ scopes: selling }), { id: clientId } = await s.call('platter.clients.create', { name: 'Ash Bakery', email: 'ash@buyer.example', ...once() })
 const fields = { clientId, title: 'New oven', scope: 'Supply and fit one oven.', depositPercent: 30, packages: [
  { id: 'one', label: 'Oven', price: '1.00', discountAmount: '100.00', optionalItems: [{ id: 'old', label: 'Take the old one away', unitPrice: '180.00', min: 1, max: 1, quantity: 1, editable: false }] },
  { id: 'two', label: 'Oven, no fitting', price: '2500.00' }], pricingTables: [{ optionId: 'one', name: 'Work', lines: [{ name: 'Oven and fitting', quantity: '1', unit: 'job', unitPrice: '3050.00' }] }] }
 const { id } = await s.call('platter.drafts.prepare', { ...fields, ...once() })
 await h.cmd('proposal.approve', { id, revision: 1, version: 1 })
 const at = { id, revision: 1, version: 2 }, { digest } = await s.call('platter.deliveries.inspect', at)
 const input = { ...at, digest, ...once() }, held = await s.answer('platter.proposals.send', input)
 const { summary, revision, summary_sha256 } = (await h.send('/agents/api/approvals/' + held.pending.id, undefined, h.owner)).value.approval
 // Policy weighs the most it could come to. The owner also reads what the client reads.
 assert.deepEqual(summary.amount, { value: 323000, currency: 'USD' })
 assert.deepEqual(summary.items.slice(-3), ['Oven: USD 2,950.00', 'Oven, no fitting: USD 2,500.00',
  'The amount, USD 3,230.00, is not the price offered. It is the most this offer could come to, with every optional item and before any discount'])
 assert.equal((await h.send(`/agents/api/approvals/${held.pending.id}/approve`, { revision, summary_sha256, yes: 'once' }, h.owner)).status, 200)
 assert.equal((await s.call('platter.proposals.send', input)).submission, 'accepted')
 await lab.policy([letsSendsGo, autonomous])
 await whatTheBuyerMeets(lab)
})

/** PROP-002 / SEND-004: a draft tells the agent what its buyer will meet: no way to pay the deposit, and the day it closes. */
async function whatTheBuyerMeets({ h, agent }) {
 const s = agent({ scopes: selling }), { id: clientId } = await s.call('platter.clients.create', { name: 'Elm Cafe', email: 'elm@buyer.example', ...once() })
 const draft = await s.call('platter.drafts.prepare', { clientId, title: 'New counter', scope: 'Supply and fit one counter.', depositPercent: 30, packages: package_, ...once() }), { id } = draft
 // Nothing on the page says how to pay this deposit, and the closing date is the installation's own.
 assert.equal(draft.depositPayment.online, false); assert.match(draft.depositPayment.note, /no way to pay it on the offer.*put in terms how the firm takes it, with the account details/)
 const extra = await s.answer('platter.drafts.prepare', { clientId, title: 'Counter and sink', scope: 'One counter.', depositPercent: 30, ...once(),
  packages: [{ ...package_[0], optionalItems: [{ id: 'sink', label: 'Fit the sink', unitPrice: '180.00', min: 0, max: 1, quantity: 1, editable: false }] }] })
 assert.match(JSON.stringify(extra), /starts unselected, so it needs no minimum of 0/)
 assert.equal(draft.closes.after, '60 days after it is sent'); assert.match(draft.closes.note, /A person changes that/)
 await h.cmd('expiry.set', { id, revision: 1, version: 1, mode: 'days', days: 30, warningDays: 1 })
 const { version, closes } = await s.call('platter.proposals.read', { id })
 assert.equal(closes.after, '30 days after it is sent')
 await h.cmd('proposal.approve', { id, revision: 1, version })
 const at = { id, revision: 1, version: version + 1 }, inspected = await s.call('platter.deliveries.inspect', at)
 assert.deepEqual([inspected.closes.after, inspected.depositPayment.online], ['30 days after it is sent', false])
 await s.call('platter.proposals.send', { ...at, digest: inspected.digest, ...once() })
 const sent = await s.call('platter.proposals.read', { id })
 assert.deepEqual([sent.status, sent.closes, sent.depositPayment], ['sent', undefined, undefined])
}
