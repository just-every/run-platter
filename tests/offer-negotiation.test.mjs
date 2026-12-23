import assert from 'node:assert/strict'
import test from 'node:test'
import { monday, tuesday, studio, wednesday } from './proposal-week-lab.mjs'
import { stoppedSigning } from './stopped-signing.mjs'
import { laterFirstMonth } from './suggested-lines.mjs'

const first = ['proposals.read', 'proposals.write', 'requests.write', 'proposals.deliver', 'clients.write', 'followups.private.read', 'settlements.read', 'payments.record']
const added = ['revisions.deliver', 'offers.suggest', 'changes.read']
const dana = { client: 'Northgate Gym', email: 'dana@northgate.example' }
const work = { title: 'Member app', scope: 'Booking and class screens.', depositPercent: 10, packages: [{ id: 'one', label: 'App', price: '6000.00' }] }

/** One offer an agent prepared and sent after the owner approved it. */
async function sent(t, scopes = [...first, ...added], offer = work) {
 const s = await studio(t), { h, agent, owner } = s
 await s.at(monday)
 const key = await s.grant(scopes)
 s.use(key)
 const { id: clientId } = await agent('create_client', { name: dana.client, email: dana.email })
 const draft = { clientId, ...offer }, { id } = await agent('prepare_proposal', { ...draft, operationKey: 'deal-1' })
 const exact = async () => { const { revision, version } = await agent('read_proposal', { id }); return { id, revision, version } }
 const approve = async () => owner('proposal.approve', await exact())
 const send = async operationKey => { const at = await exact(), { digest } = await agent('inspect_delivery', at); return agent('platter.proposals.send', { ...at, digest, operationKey }) }
 const question = async () => {
  assert.equal(await s.buyer(dana, 'question.create', { revision: (await exact()).revision, section: 'pricing', text: 'Could it be 5,400?' }), 200)
  return h.db.prepare('SELECT id FROM p_questions ORDER BY rowid DESC LIMIT 1').first('id')
 }
 const setup = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(setup.status, 303)
 const page = async () => (await h.send('/app/proposal?id=' + id, undefined, h.owner)).text
 const link = () => s.mail.findLast(m => /\/p\/[a-f0-9]{64}/.test(m.text)).text.match(/\/p\/[a-f0-9]{64}/)[0]
 await agent('request_send', { id, revision: 1 })
 await approve()
 await send('send-1')
 return { ...s, key, id, clientId, draft, exact, approve, send, question, page, link }
}

test('NEG-001 / PROP-002 an agent carries a negotiated price from a suggestion to a signature', async t => {
 const s = await sent(t), { h, agent, owner, id, exact } = s
 // Sending settled the review it asked for.
 const { requests } = (await h.send('/api/platter/send-requests', undefined, h.owner)).value
 assert.deepEqual(requests.map(r => [r.status, r.resolved_by]), [['fulfilled', 'agent:' + s.key.id]])

 const questionId = await s.question(), original = s.link()
 assert.match((await agent('revise_proposal', { ...s.draft, id, version: 3 })).refused, /platter\.offers\.suggest/)
 const reply = await agent('platter.offers.suggest', { ...await exact(), questionId, reply: 'We can, without the class screens.' })
 const before = await exact(), offer = { ...before, questionId, optionId: 'one', price: '5400.00', note: 'They asked twice.' }
 const price = await agent('platter.offers.suggest', offer)
 // A lost response is safe to repeat, and neither suggestion reaches the buyer.
 assert.deepEqual(await agent('platter.offers.suggest', offer), price)
 assert.deepEqual([price.revision, price.sentRevision, price.state], [2, 1, 'waiting'])
 const shown = (await h.send(original)).text
 assert.ok(shown.includes('6,000.00') && !shown.includes('5,400.00') && !shown.includes('class screens.</p><p>We can'))
 const count = s.mail.length
 const staff = await s.page()
 for (const text of ['We can, without the class screens.', 'They asked twice.', 'Dismiss suggestion', 'Send this reply to client']) assert.ok(staff.includes(text), text)
 assert.match((await agent('inspect_delivery', await exact())).refused, /approval steps/)
 assert.equal(s.mail.length, count)

 // The owner dismisses the price. The sent offer is untouched and another suggestion can follow.
 await owner('offer-suggestion.dismiss', { id, version: price.version, suggestionId: price.suggestionId })
 assert.deepEqual([(await exact()).revision, (await h.send(original)).status], [1, 200])
 const second = await agent('platter.offers.suggest', { ...offer, ...await exact(), price: '5700.00' })
 assert.equal(second.revision, 3)
 // The owner sends a changed reply. The question is answered once.
 await owner('offer-suggestion.reply', { id, suggestionId: reply.suggestionId, text: 'We can do 5,700.' })
 await h.cmd('offer-suggestion.reply', { id, suggestionId: reply.suggestionId, text: 'Again' }, h.owner, 409)
 const states = async () => Object.fromEntries((await agent('platter.offers.suggestions', { id })).suggestions.map(x => [x.suggestionId, x.state]))
 assert.deepEqual(await states(), { [second.suggestionId]: 'waiting', [reply.suggestionId]: 'sent_changed', [price.suggestionId]: 'dismissed' })
 // Until a revision is sent the client can sign the one before. The firm knows it and can stop it.
 const outcomes = await stoppedSigning(s, [0, 0, 60, -60])
 assert.deepEqual([...outcomes].sort(), ['signed', 'stopped'])
})

test('NEG-001 / PROP-002 an agent matches a price, adds work and rewords an offer made of lines', async t => {
 const lines = [{ name: 'Units and doors', quantity: '1', unit: 'set', unitPrice: '7200.00' }, { name: 'Fitting', quantity: '8', unit: 'day', unitPrice: '500.00' }]
 const s = await sent(t, undefined, { title: 'New kitchen', scope: 'Supply and fit one kitchen.', depositPercent: 25,
  packages: [{ id: 'kitchen', label: 'Kitchen', price: '0.01' }, { id: 'plan', label: 'Plan only', price: '300.00' }], pricingTables: [{ optionId: 'kitchen', name: 'Work', lines }] })
 const { h, agent, id, exact } = s, suggest = async input => agent('platter.offers.suggest', { ...await exact(), optionId: 'kitchen', ...input })
 const waiting = () => h.db.prepare('SELECT snapshot FROM p_negotiations WHERE proposal_id=?').bind(id).first('snapshot').then(JSON.parse)
 const told = async () => (await agent('platter.offers.suggestions', { id })).suggestions.find(row => row.state === 'waiting').text

 // A matched price keeps both lines and takes the difference off as a discount the buyer can see.
 const matched = await suggest({ price: '10900.00' })
 let [kitchen, plan] = (await waiting()).options
 assert.deepEqual([kitchen.cents, kitchen.discount.fixedCents, kitchen.tables[0].lines.map(line => line.lineTotalCents), plan.cents], [1090000, 30000, [720000, 400000], 30000])
 assert.match(await told(), /Kitchen: USD 10900\.00 instead of USD 11200\.00\. The lines stay and a discount/)

 // More work at a higher price names itself. The newer suggestion starts from what the buyer has, not from the last one.
 assert.match((await suggest({ price: '11650.00' })).refused, /Say in addition/)
 assert.match((await suggest({ price: '10900.00', addition: 'Oak worktop' })).refused, /higher price/)
 const at = await exact(), more = { ...at, optionId: 'kitchen', price: '11650.00', addition: 'Oak worktop, cut and fitted' }
 const added = await agent('platter.offers.suggest', more)
 assert.deepEqual(await agent('platter.offers.suggest', more), added)
 assert.ok(added.revision > matched.revision)
 ;[kitchen] = (await waiting()).options
 assert.deepEqual([kitchen.cents, kitchen.discount, kitchen.tables[0].lines.map(line => [line.name, line.lineTotalCents]).at(-1)], [1165000, undefined, ['Oak worktop, cut and fitted', 45000]])
 // On a package with one price the added work is told in the scope.
 await suggest({ optionId: 'plan', price: '350.00', addition: 'A second site visit' })
 assert.equal((await waiting()).scope, 'Supply and fit one kitchen.\n\nA second site visit')
 // New words alone leave every price as the buyer has it, and the owner reads both versions.
 await suggest({ optionId: undefined, title: 'New oak kitchen', scope: 'Supply and fit one oak kitchen.' })
 const reworded = await waiting()
 assert.deepEqual([reworded.title, reworded.scope, reworded.options.map(option => option.cents)], ['New oak kitchen', 'Supply and fit one oak kitchen.', [1120000, 30000]])
 for (const part of ['New title: “New oak kitchen” instead of “New kitchen”.', 'Now in the scope: Supply and fit one kitchen.', 'Suggested in the scope: Supply and fit one oak kitchen.']) assert.ok((await told()).includes(part), part)

 await suggest({ price: '10900.00' })
 assert.match((await agent('inspect_delivery', await exact())).refused, /approval/)
 assert.ok(!(await h.send(s.link())).text.includes('10,900.00'))
 await s.approve()
 await s.send('send-2')
 const page = (await h.send(s.link())).text
 for (const text of ['Units and doors', 'Fitting', '10,900.00', '300.00']) assert.ok(page.includes(text), text)
 assert.match(page, /Kitchen: \$11,200\.00 USD with a fixed reduction of \$300\.00 USD = \$10,900\.00 USD</); assert.match(page, /Package discount: −\$300\.00/); assert.doesNotMatch(page, />[^<]*\b0% (off|·)/)
 // A note goes to the owner with a price. A reply has none, and the refusal says so.
 assert.match((await suggest({ optionId: undefined, reply: 'We can.', note: 'Ring them', questionId: id })).refused, /A note or addition goes only with a price/)
 assert.equal(await s.buyer(dana, 'accept', { optionId: 'kitchen', name: 'Dana Reed', consent: 'yes', revision: (await exact()).revision }), 200)
 assert.equal((await agent('read_settlements', { id })).agreements[0].totalCents, 1090000)
 await laterFirstMonth(t)
})

test('NEG-001 / PROP-002 only a grant for revised offers sends one, after a person approves it', async t => {
 const s = await sent(t, [...first, 'offers.suggest']), { h, agent, owner, id, exact } = s
 const old = s.link()
 // Even a key that follows an open workspace policy cannot replace the buyer's terms alone.
 const open = await h.cmd('agent.create', { label: 'Open policy', scopes: [...first, ...added], review: 'policy', expiresAt: null })
 await owner('approval.policy', { version: 0, required: 'no', defaultRole: 'owner' })
 s.use(open)
 await agent('platter.offers.suggest', { ...await exact(), optionId: 'one', price: '5400.00' })
 assert.match((await agent('inspect_delivery', await exact())).refused, /approval/)
 await s.approve()
 // Another key's approved revision is not this key's to replace, and its older grant sends first offers only.
 s.use(s.key)
 assert.match((await agent('platter.offers.suggest', { ...await exact(), optionId: 'one', price: '1.00' })).refused, /already approved/)
 assert.match((await agent('inspect_delivery', await exact())).refused, /revisions\.deliver.*\(403\)/)
 s.use(open)
 const at = await exact(), preview = await agent('inspect_delivery', at), count = s.mail.length
 assert.deepEqual([preview.revision, preview.replacesRevision, preview.recipient, preview.approval], [2, 1, dana.email, 'approved'])
 const input = { ...at, digest: preview.digest, operationKey: 'send-2' }
 assert.match((await agent('platter.proposals.send', { ...input, digest: '0'.repeat(64) })).refused, /Inspect/)
 const receipt = await agent('platter.proposals.send', input)
 assert.deepEqual(await agent('platter.proposals.send', input), receipt)
 assert.deepEqual([receipt.currentRevision, receipt.submission, s.mail.length], [2, 'accepted', count + 1])
 assert.notEqual(s.link(), old)
 assert.ok(!(await h.send(old)).text.includes('5,400.00'))
 assert.ok((await h.send(s.link())).text.includes('5,400.00'))
 assert.equal(await s.buyer(dana, 'accept', { optionId: 'one', name: 'Dana Reed', consent: 'yes', revision: 2 }), 200)

 // The deposit has one possible place. A payment that could mean two things names who decides.
 const paid = { id, revision: 2, currency: 'USD', paymentId: 'wire-1', amountCents: 54000, method: 'wire', reference: 'W1', receivedOn: '2096-06-04' }
 const unclear = await agent('platter.payments.record', { ...paid, paymentId: 'wire-0', amountCents: 10000 })
 assert.equal(unclear.appliedCents, 0)
 assert.match(unclear.why, /Deposit 540\.00 \(.*deposit\).*undated balance.*owner, an administrator or billing/)
 for (const alreadyRecorded of [false, true]) assert.partialDeepStrictEqual(await agent('platter.payments.record', paid), { alreadyRecorded, appliedCents: 54000 })
 const [agreement] = (await agent('read_settlements', { id })).agreements
 assert.deepEqual([agreement.depositShortfallCents, agreement.application.remainingDepositCents, agreement.application.unappliedCents], [0, 0, 10000])
})

test('NEG-001 / PROP-002 a reply goes out as the agent wrote it, and a revised offer it inspected is held when the owner stops agents or the terms move', async t => {
 const s = await sent(t), { agent, owner, id, exact } = s, questionId = await s.question()
 const { suggestionId } = await agent('platter.offers.suggest', { ...await exact(), questionId, reply: 'Hi Dana,\n\nYes, from 1 February.' })
 // A browser posts a text box with other line endings. That is not a changed reply.
 await owner('offer-suggestion.reply', { id, suggestionId, text: 'Hi Dana,\r\n\r\nYes, from 1 February.' })
 const { suggestions: [reply] } = await agent('platter.offers.suggestions', { id })
 assert.deepEqual([reply.state, reply.sentText], ['sent', undefined])

 await owner('proposal.negotiate', { ...s.draft, id, version: (await exact()).version, scope: 'Booking screens only.' })
 // An agent never overwrites a person's revision.
 assert.match((await agent('platter.offers.suggest', { ...await exact(), optionId: 'one', price: '1.00' })).refused, /someone else/)
 await s.approve()
 const at = await exact(), { digest } = await agent('inspect_delivery', at), count = s.mail.length
 await owner('proposal.revise', { ...s.draft, id, version: at.version, scope: 'Class screens only.' })
 assert.match((await agent('platter.proposals.send', { ...at, digest, operationKey: 'late' })).refused, /\(409\)/)
 await owner('agent.stop', { confirm: true })
 assert.equal((await s.h.send('/api/platter/agent/mcp', {}, '', { authorization: 'Bearer ' + s.key.token })).status, 401)
 assert.equal(s.mail.length, count)
})

test('FOLLOW-005 one paged list hands every outcome on once, to a key that was granted it', async t => {
 const s = await sent(t), { agent, owner, id, clientId } = s
 const early = await s.grant(first)
 assert.match((await s.rpc('tools/call', { name: 'platter.proposals.changes', arguments: {} }, early)).result.content[0].text, /403/)
 const seen = []
 let cursor
 const poll = async () => {
  const names = []
  for (let more = true; more;) {
   const page = await agent('platter.proposals.changes', { limit: 1, ...(cursor ? { cursor } : {}) })
   seen.push(...page.changes); names.push(...page.changes.map(c => c.change)); ({ cursor, more } = page)
  }
  return names.sort()
 }
 assert.deepEqual(await poll(), ['approved', 'sent'])
 assert.deepEqual(await poll(), [])
 await s.question()
 assert.deepEqual(await poll(), ['asked'])
 // The same id returns for a repeated draft or a known client. Different input under one key is refused.
 const again = await agent('prepare_proposal', { ...s.draft, operationKey: 'deal-1' })
 assert.deepEqual([again.id, again.alreadyPrepared], [id, true])
 assert.match((await agent('prepare_proposal', { ...s.draft, title: 'Other', operationKey: 'deal-1' })).refused, /409/)
 assert.ok((await agent('create_client', { name: 'Dana', email: dana.email })).refused.includes(clientId))

 await s.buyer(dana, 'decline', { revision: 1, reason: 'Budget moved' })
 assert.deepEqual(await poll(), ['declined'], 'one answer from the client is one change')
 assert.equal(seen.find(c => c.change === 'declined').reason, 'Budget moved')
 assert.match((await agent('platter.offers.suggest', { ...await s.exact(), optionId: 'one', price: '1.00' })).refused, /declined or withdrawn/)
 const listed = async status => (await agent('search_proposals', { status })).proposals.map(p => p.id)
 assert.deepEqual([await listed('declined'), await listed('withdrawn'), await listed('sent')], [[id], [], []])

 const next = await agent('prepare_proposal', { ...s.draft, operationKey: 'deal-2' })
 await owner('expiry.set', { id: next.id, version: next.version, mode: 'days', days: 1 })
 const ready = await agent('read_proposal', { id: next.id })
 await owner('proposal.approve', { id: next.id, revision: 1, version: ready.version })
 await owner('proposal.send', { id: next.id, version: ready.version + 1 })
 await s.at(tuesday); await s.at(wednesday)
 assert.deepEqual(await poll(), ['approved', 'expired', 'sent'])
 assert.deepEqual(await listed('expired'), [next.id])
 assert.equal(new Set(seen.map(c => c.eventId)).size, seen.length)
})
