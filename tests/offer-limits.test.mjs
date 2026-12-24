import assert from 'node:assert/strict'
import test from 'node:test'
import { autonomous, businessLab, letsSendsGo, once } from './business-lab.mjs'
import { firstWeeks } from './first-weeks.mjs'
import { pdfPages } from './pdf-document.mjs'

const day = 86400000
const scopes = ['proposals.read', 'clients.write', 'proposals.write', 'requests.write', 'proposals.deliver', 'revisions.deliver', 'offers.suggest', 'offers.answer', 'followups.private.read', 'inputs.read', 'inputs.manage']
const imani = { name: 'Imani Vale', email: 'imani@vale.example' }
const item = { name: 'Logo', kind: 'file', required: true }

/** One invented buyer with one offer of USD 1,200.00. The test plays the buyer and the owner, and the agent through /mcp. */
async function negotiation(t) {
 const lab = await businessLab(t, { worker: 'tests/business-clock-worker.mjs' }), { h, mail, agent } = lab
 await lab.settings(); await lab.policy([letsSendsGo, autonomous])
 let owner = h.owner, cookie, verified
 const s = agent({ scopes }), { id: clientId } = await s.call('platter.clients.create', { ...imani, ...once() })
 const prepare = async title => s.call('platter.drafts.prepare', { clientId, title, scope: 'Three signs', depositPercent: 25, packages: [{ id: 'one', label: 'Signs', price: '1200.00' }], ...once() })
 const command = (name, input, status) => h.cmd(name, input, owner, status)
 const exact = async (who, id) => { const { revision, version } = await who.call('platter.proposals.read', { id }); return { id, revision, version } }
 const link = () => mail.findLast(m => /\/p\/[a-f0-9]{64}/.test(m.text)).text.match(/\/p\/[a-f0-9]{64}/)[0]
 /** Everything the buyer can open or download, as text. */
 const seen = async (...documents) => {
  const found = mail.map(m => JSON.stringify(m))
  for (const path of [link(), link() + '/data.json']) for (const session of ['', cookie]) found.push((await h.send(path, undefined, session)).text)
  for (const path of documents) {
   const pdf = await h.mf.dispatchFetch(h.origin + link() + path, { headers: { host: new URL(h.origin).host, cookie } })
   assert.equal(pdf.status, 200, path)
   found.push((await pdfPages(new Uint8Array(await pdf.arrayBuffer()))).join(' '))
  }
  return found
 }
 const buyer = async (name, input) => {
  // The buyer verifies once a day for each link, and stays signed in.
  if (verified !== link()) {
   await h.send(link() + '/action?name=code.request', {})
   ;({ cookie } = await h.send(link() + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] }))
   verified = link()
  }
  const result = await h.send(link() + '/action?name=' + name, input, cookie)
  assert.equal(result.status, 200, result.text)
  return result
 }
 const ask = async (text, revision = 1) => buyer('question.create', { revision, section: 'pricing', text })
 /** What an agent reads before it answers, from nothing but its own tools. */
 const due = async who => {
  const [row] = (await who.call('platter.followups.list', { period: 'due' })).rows, at = { id: row.id, revision: row.revision, version: row.version, followupStamp: row.followupStamp }
  const read = await who.call('platter.followups.inspect', at)
  return { ...read, answer: (text, more = {}) => who.answer('platter.offers.answer', { ...at, questionId: read.questions.find(q => q.status === 'open').id, text, ...more, ...once() }) }
 }
 const nextDay = async () => { verified = undefined; await lab.later(day); await lab.renew(); owner = await lab.signIn() }
 const today = async who => (await who.call('platter.proposals.overview', {})).today
 const options = async (who, id) => Object.fromEntries((await who.call('platter.buyers.options', { id })).options.map(option => [option.act, option]))
 /** The owner's own page, once first-run setup is behind them. */
 const staffPage = async id => {
  await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: owner, 'content-type': 'application/x-www-form-urlencoded' } })
  return (await h.send('/app/proposal?id=' + id, undefined, owner)).text
 }
 return { ...lab, s, staffPage, prepare, command, exact, seen, buyer, ask, due, nextDay, today, options }
}

test('FOLLOW-004 / NEG-001 a buyer who asks for less on four days hears only what is true about the price', { timeout: 120000 }, async t => {
 const { mail, agent, s, staffPage, prepare, command, exact, seen, buyer, ask, due, nextDay, today, options } = await negotiation(t)
 const { id } = await prepare('Shop signs')
 await command('proposal.approve', { id, version: 1, revision: 1 })
 const send = async (who, kind) => { const at = await exact(who, id), { digest } = await who.call(kind[0], at); return who.call(kind[1], { ...at, digest, ...once() }) }
 await send(s, ['platter.deliveries.inspect', 'platter.proposals.send'])

 // Day one. Nobody set a lowest price and nothing was said. The agent is told both.
 await ask('Could it be 1,100?')
 const first = await due(s)
 assert.partialDeepStrictEqual(first.limits.packages, [{ optionId: 'one', offeredCents: 120000, floor: { cents: null }, lastTold: null }])
 assert.match(first.limits.packages[0].floor.note, /None is set/)
 // Naming a lowest price for a package the offer does not have is refused before anything leaves.
 const count = mail.length
 assert.match((await first.answer('Ask me.', { limitPrice: '1100.00', limitOptionId: 'two' })).text, /limitOptionId is one of one/)
 assert.equal(mail.length, count)
 assert.equal((await first.answer('The price is 1,200.00. I will ask what else is possible.')).value.limitRecorded, null)

 // Day two. The owner sets a floor. The agent holds a higher price and states it.
 await nextDay()
 await command('offer.floor', { id, optionId: 'one', price: '873.21' })
 await ask('Then 1,000?')
 const second = await due(s), told = await today(s)
 assert.partialDeepStrictEqual(second.limits.packages[0], { floor: { cents: 87321, setOn: told }, lastTold: null })
 assert.partialDeepStrictEqual((await second.answer('1,050.00 is the lowest we go.', { limitPrice: '1050.00' })).value, { limitRecorded: { optionId: 'one', cents: 105000 }, notice: { status: 'accepted' } })

 // Day three. Another agent in a new session remembers nothing, and finds what was said, when and where.
 await nextDay()
 await ask('My last offer is 800.')
 const other = agent({ scopes, name: 'Evening agent' }), third = await due(other)
 const expected = { floor: { cents: 87321 }, lastTold: { cents: 105000, on: told, by: 'agent', revision: 1, emailNotice: 'accepted', questionId: second.questions.find(q => q.status === 'open').id } }
 assert.partialDeepStrictEqual(third.limits.packages[0], expected)
 assert.match(third.limits.packages[0].lastTold.where, /question about pricing, on their proposal page/)
 for (const read of [await other.call('platter.proposals.read', { id }), (await other.call('platter.proposals.overview', {})).open.find(row => row.id === id), await other.call('platter.offers.suggestions', { id })])
  assert.partialDeepStrictEqual(read.limits.packages[0], expected)
 // Information, not a block: a price under the floor still goes out if the agent says it.
 assert.equal((await third.answer('As we wrote, 1,050.00 is the lowest. 800.00 is not possible.', { limitPrice: '1050.00' })).code, null)
 // Without the right to answer or suggest, an agent is not told the floor.
 const reader = agent({ scopes: ['proposals.read'] }), plain = await reader.call('platter.proposals.read', { id })
 assert.equal(plain.limits.packages[0].floor.cents, null)
 assert.ok(!JSON.stringify([plain, await reader.call('platter.proposals.overview', {})]).includes('87321'))

 // Day four. The agent writes a reply that names a lower limit, and the owner sends it. Only then was it told.
 await nextDay()
 await ask('990 and I sign today.')
 const fourth = await due(other), at = await exact(other, id)
 const reply = await other.call('platter.offers.suggest', { ...at, questionId: fourth.questions.find(q => q.status === 'open').id, reply: 'We can do 990.00. That is final.', limitPrice: '990.00', ...once() })
 assert.equal((await other.call('platter.proposals.read', { id })).limits.packages[0].lastTold.cents, 105000)
 // Nothing is on its way yet, so the agent has no revised offer to announce.
 const before = await options(other, id)
 assert.partialDeepStrictEqual(before, { send_revised_offer: { can: false }, answer_question: { can: true, by: 'agent', tools: ['platter.offers.answer'] } })
 assert.match(before.send_revised_offer.reason, /no revised offer/)
 const page = await staffPage(id)
 for (const text of ['value="990.00"', 'value="873.21"', 'The buyer was last told $1,050.00 USD']) assert.ok(page.includes(text), text)
 assert.ok(!page.includes('Lowest price, internal'))
 await command('offer-suggestion.reply', { id, suggestionId: reply.suggestionId, text: 'We can do 990.00. That is final.', limitPrice: '990.00' })
 assert.partialDeepStrictEqual((await other.call('platter.proposals.read', { id })).limits.packages[0].lastTold, { cents: 99000, by: 'staff', on: await today(other) })
 await other.call('platter.offers.suggest', { ...await exact(other, id), optionId: 'one', price: '990.00', ...once() })
 assert.match((await options(other, id)).send_revised_offer.reason, /not approved|approval steps/)
 await command('proposal.approve', await exact(other, id))
 assert.partialDeepStrictEqual((await options(other, id)).send_revised_offer, { can: true, by: 'agent', tools: ['platter.revisions.inspect', 'platter.revisions.send'] })
 await send(other, ['platter.revisions.inspect', 'platter.revisions.send'])
 await ask('Thank you. Is the deposit due now?', 2)
 const unsigned = await seen('/download.pdf?optionId=one')
 await buyer('accept', { optionId: 'one', name: 'Imani Vale', consent: 'yes', revision: 2 })

 // The floor was on the proposal through all of it. No page, data, PDF or email the buyer has holds it.
 for (const text of [...unsigned, ...await seen('/agreement.pdf', '/certificate.pdf')]) assert.doesNotMatch(text, /873[.,]21|87321|limit:floor|Lowest price, internal|lastTold/)
 assert.ok(unsigned.some(text => text.includes('990.00')))
})

test('FOLLOW-012 / PROP-002 an agent learns what cannot be sent or asked before it says anything', { timeout: 120000 }, async t => {
 const { h, mail, s, policy, prepare, command, exact, options, ask } = await negotiation(t), dueOn = new Date(Date.now() + 9 * day).toISOString().slice(0, 10)
 const { id } = await prepare('Window signs')
 // An unsent offer: items can be asked for and wait, nothing can be sent yet, and a reminder is refused instead of saved.
 const line = (await h.state()).proposals.find(p => p.id === id).internalPricing.lines[0]
 const costed = await command('pricing.cost', { id, version: 1, lineKey: line.key, unitCost: '600' })
 await command('pricing.delivery.floor', { marginFloor: '35' })
 await s.call('platter.inputs.request', { id, dueOn, items: [item], ...once() })
 const draft = await options(s, id)
 assert.partialDeepStrictEqual(draft, { send_first_offer: { can: false }, send_link_again: { can: false }, answer_question: { can: false }, ask_for_items: { can: true, by: 'agent' }, remind_about_items: { can: false } })
 assert.match(draft.ask_for_items.note, /cannot see this until the proposal is sent/)
 assert.match((await s.answer('platter.inputs.remind', { id, message: 'Please send the logo.', ...once() })).text, /Send the proposal first/)
 await command('proposal.approve', { id, version: costed.version, revision: costed.revision })
 assert.partialDeepStrictEqual((await options(s, id)).send_first_offer, { can: true, by: 'agent', tools: ['platter.deliveries.inspect', 'platter.proposals.send'] })
 const at = await exact(s, id), { digest } = await s.call('platter.deliveries.inspect', at)
 await s.call('platter.proposals.send', { ...at, digest, ...once() })
 // With no price set on the offer, the floor is the company margin floor on the recorded cost: 600 / 0.65, rounded up.
 const { limits } = await s.call('platter.proposals.read', { id })
 assert.equal(limits.packages[0].floor.cents, 92308)
 assert.doesNotMatch(JSON.stringify(limits), /60000|3500|35%/)
 assert.partialDeepStrictEqual((await options(s, id)).remind_about_items, { can: true, by: 'person', tools: ['platter.inputs.remind'] })

 // Policy asks a person about whatever reaches a buyer. A request that cannot work is refused without asking them.
 await policy([{ id: 'ext', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }, autonomous])
 const waiting = () => h.db.prepare('SELECT COUNT(*) AS n FROM agent_door_approvals').first('n'), before = await waiting()
 assert.match((await s.answer('platter.inputs.request', { id, dueOn, items: [item], ...once() })).text, /already asked for/)
 assert.match((await s.answer('platter.inputs.withdraw', { id, itemId: 'nothing', ...once() })).text, /Item not found/)
 assert.equal(await waiting(), before)
 // One that can work still waits for the person, and its repeat still finds the same request.
 const fresh = { id, dueOn, items: [{ ...item, name: 'Opening hours', kind: 'fact' }], ...once() }, held = await s.answer('platter.inputs.request', fresh)
 assert.ok(held.pending, held.text)
 assert.deepEqual((await s.answer('platter.inputs.request', fresh)).pending, held.pending)
 await policy([letsSendsGo, autonomous])

 // The buyer asks for no email. Every act that would email them says so before it is tried, and a link only a person can pass on.
 await ask('Can you phone me about this?', (await exact(s, id)).revision)
 await s.call('platter.clients.stop', { emails: [imani.email], ...once() })
 const count = mail.length, stopped = await options(s, id)
 assert.match(stopped.remind_about_items.reason, /asked not to be emailed/)
 assert.equal(stopped.send_link_again.by, 'person'); assert.match(stopped.send_link_again.note, /asked not to be emailed.*Make the client link without email/)
 assert.match(stopped.answer_question.note, /answer to their own question is still emailed.*a person tells them instead/)
 assert.equal(stopped.ask_for_items.can, true)
 assert.match((await s.answer('platter.inputs.remind', { id, message: 'Please send the logo.', ...once() })).text, /asked not to be emailed/)
 assert.equal(mail.length, count)
 await firstWeeks(t)
})
