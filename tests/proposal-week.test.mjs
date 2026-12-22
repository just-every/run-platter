import assert from 'node:assert/strict'
import test from 'node:test'
import * as week from './proposal-week-lab.mjs'

// Print every call and answer with: PLATTER_WEEK_TRACE=1 node --test tests/proposal-week.test.mjs
const show = event => console.log(event.time ? `\n===== ${event.time} =====`
 : `${event.who}: ${event.name} ${JSON.stringify(event.input)}\n  -> ${JSON.stringify(event.value)}`)
const scopes = ['proposals.read', 'proposals.write', 'requests.write', 'proposals.deliver', 'clients.write', 'followups.private.read', 'inputs.manage']

test('FOLLOW-002 / FOLLOW-005 an agent runs a week of proposals, knows what to do first and reports what was signed, lost and stuck', { timeout: 120000 }, async t => {
 const { offers, briefs, monday, tuesday, wednesday, thursday, friday } = week
 const { alder, copperline, harrow, marlowe, northgate, pemberton, quill, rook } = offers, { tidewater, sable } = briefs
 const studio = await week.studio(t, { trace: process.env.PLATTER_WEEK_TRACE ? show : undefined })
 const { at, owner, agent, buyer, supply } = studio

 // Four weeks of history, made by the owner and the buyers themselves.
 await at('05-08', '09:00')
 await owner('report.time-zone', { timeZone: week.zone })
 studio.use(await studio.grant(scopes))
 for (const offer of Object.values(offers)) {
  await at(...(offer.sent ?? offer.drafted))
  offer.clientId = (await owner('client.save', { name: offer.client, email: offer.email })).id
  const draft = await owner('proposal.prepare', { clientId: offer.clientId, title: offer.title, scope: offer.scope, depositPercent: offer.deposit, packages: offer.packages })
  offer.id = draft.id
  if (!offer.sent) continue
  const { version } = await owner('expiry.set', { id: offer.id, version: draft.version, mode: 'days', days: offer.days })
  await owner('proposal.approve', { id: offer.id, revision: 1, version })
  await owner('proposal.send', { id: offer.id, version: version + 1 })
 }
 await agent('platter.inputs.request', { id: harrow.id, dueOn: '2096-06-05', note: 'Needed before design starts', items: [
  { name: 'Logo', detail: 'PNG or PDF', kind: 'file', required: true }, { name: 'Opening hours', kind: 'fact', required: true },
  { name: 'Staff photos', kind: 'file', required: true }] })
 await at('06-03', '18:00')
 const vans = 'How many rounds of changes do we get, and does the guide cover vans?'
 await buyer(alder, 'question.create', { revision: 1, section: 'scope', text: vans })
 await buyer(copperline, 'question.create', { revision: 1, section: 'pricing', text: 'We like the Core shop. Could you do it for $10,000?' })

 const plan = async () => (await agent('platter.proposals.overview')).open
 const steps = open => open.map(row => [row.clientName, row.next.step, row.next.by])
 const row = (open, offer) => open.find(entry => entry.id === offer.id)
 const question = async offer => {
  const due = (await agent('platter.followups.list', { period: 'due' })).rows.find(entry => entry.id === offer.id)
  return (await agent('read_proposal', { id: offer.id, revision: due.revision, version: due.version, followupStamp: due.followupStamp })).questions[0]
 }
 const prepare = async brief => {
  brief.clientId = (await agent('create_client', { name: brief.client, email: brief.email })).id
  brief.id = (await agent('prepare_proposal', { clientId: brief.clientId, title: brief.title, scope: brief.scope, depositPercent: brief.deposit, packages: brief.packages })).id
  await agent('request_send', { id: brief.id, revision: 1 })
 }
 const deliver = async offer => {
  const { id, revision, version } = row(await plan(), offer)
  const { digest } = await agent('inspect_delivery', { id, revision, version })
  assert.equal((await agent('platter.proposals.send', { id, revision, version, digest, operationKey: crypto.randomUUID() })).submission, 'accepted')
 }

 // Monday. Two buyers are waiting, and the bigger offer is first.
 await at(monday)
 const first = await plan()
 assert.deepEqual(steps(first), [
  ['Copperline Cycles', 'answer_question', 'person'], ['Alder & Finch Bakery', 'answer_question', 'person'],
  ['Quill Books', 'approve_offer', 'person'], ['Pemberton Homes', 'decide_expired', 'person'], ['Northgate Gym', 'check_in', 'person'],
  ['Rook Coffee', 'wait', 'buyer'], ['Harrow Dental', 'wait', 'buyer'], ['Marlowe Legal', 'wait', 'buyer']])
 assert.match(row(first, northgate).next.why, /Sent 2096-05-08, 27 days ago, with nothing back/)
 // The overview never carries a buyer's words, address or link.
 assert.ok(!/rounds of changes|\$10,000|@|\/p\//.test(JSON.stringify(first)))
 assert.equal((await question(alder)).text, vans)
 // The owner's part: an unsigned question, a price and an approval are the owner's to decide.
 await owner('question.answer', { id: alder.id, questionId: (await question(alder)).id, text: 'Two rounds are included. Vans are not in the guide.' })
 await owner('question.negotiate', { id: copperline.id, version: row(first, copperline).version, questionId: (await question(copperline)).id, optionId: 'one', price: '10500.00' })
 await agent('request_send', { id: quill.id, revision: 1 })
 assert.match(row(await plan(), quill).next.how, /already requested/)
 await owner('proposal.approve', { id: quill.id, revision: 1, version: 1 })
 assert.deepEqual([row(await plan(), quill).next.step, row(await plan(), quill).next.by], ['send_offer', 'agent'])
 await deliver(quill)

 // Tuesday. The answered buyer is no longer urgent. The new price is stuck with the owner, not the buyer.
 await at(tuesday)
 const second = await plan()
 assert.deepEqual(steps(second).slice(0, 2), [['Copperline Cycles', 'approve_revision', 'person'], ['Pemberton Homes', 'decide_expired', 'person']])
 assert.equal(row(second, alder).next.step, 'wait')
 const { version } = row(second, copperline)
 await owner('proposal.approve', { id: copperline.id, revision: 2, version })
 assert.equal(row(await plan(), copperline).next.step, 'send_revision')
 await owner('proposal.send', { id: copperline.id, version: version + 1 })
 await prepare(tidewater)
 await at(tuesday, '19:00')
 await supply(harrow, 'Logo', { rights: 'yes' }, { name: 'logo.png', bytes: week.png })
 await supply(harrow, 'Opening hours', { text: '8 to 5 on weekdays' })

 // Wednesday. What arrived needs a check. What did not is now late.
 await at(wednesday)
 const third = await plan()
 assert.deepEqual(steps(third)[0], ['Harrow Dental', 'settle_items', 'agent'])
 for (const item of (await agent('platter.inputs.read', { id: harrow.id })).items.filter(entry => entry.status === 'received'))
  await agent('platter.inputs.check', { id: harrow.id, itemId: item.itemId, answerId: item.answers.at(-1).answerId, fits: true })
 const owing = row(await plan(), harrow).next
 assert.equal(owing.step, 'chase_items')
 assert.match(owing.why, /still owes: Staff photos\. Due 2096-06-05/)
 await agent('platter.inputs.remind', { id: harrow.id, message: 'We still need the staff photos before design can start.' })
 await owner('proposal.approve', { id: tidewater.id, revision: 1, version: 1 })
 await deliver(tidewater)
 await at(wednesday, '15:00')
 assert.equal(await buyer(marlowe, 'accept', { optionId: 'one', name: 'Priya Shah', consent: true }), 200)

 // Thursday. The second brief comes in, and one buyer says no in the evening, already Friday in UTC.
 await at(thursday)
 await prepare(sable)
 await at(thursday, '18:30')
 await buyer(rook, 'decline', { revision: 1, reason: 'We hired a designer in-house' })

 // Friday evening in the studio is Saturday in UTC. The week is still the studio's own.
 await at(friday, '17:30')
 const report = await agent('platter.proposals.overview', { decidedFrom: '2096-06-04', decidedTo: '2096-06-08' })
 assert.deepEqual(report.decided.signed.map(({ clientName, signedOn, chosen, totalCents, depositCents }) => [clientName, signedOn, chosen, totalCents, depositCents]),
  [['Marlowe Legal', '2096-06-06', 'Website', 1450000, 580000]])
 assert.deepEqual(report.decided.signedTotals, [{ currency: 'USD', count: 1, totalCents: 1450000, depositCents: 580000 }])
 assert.deepEqual(report.decided.lost.map(({ clientName, on, by, reason, offer }) => [clientName, on, by, reason, offer.toCents]),
  [['Rook Coffee', '2096-06-07', 'buyer', 'We hired a designer in-house', 525000]])
 assert.deepEqual([report.decided.withdrawn, report.decided.recordedWon], [[], []])
 assert.deepEqual(steps(report.open), [
  ['Sable Theatre', 'approve_offer', 'person'], ['Harrow Dental', 'chase_items', 'agent'],
  ['Pemberton Homes', 'decide_expired', 'person'], ['Northgate Gym', 'check_in', 'person'],
  ['Alder & Finch Bakery', 'wait', 'buyer'], ['Quill Books', 'wait', 'buyer'], ['Copperline Cycles', 'wait', 'buyer'], ['Tidewater Kayaks', 'wait', 'buyer']])
 // Ten proposals: one signed, one lost, eight open. Nothing is counted twice or missing.
 assert.equal(report.openCount + report.decided.signed.length + report.decided.lost.length, Object.keys(offers).length + Object.keys(briefs).length)
 assert.deepEqual((await agent('platter.proposals.overview', { decidedFrom: '2096-05-28', decidedTo: '2096-06-03' })).decided.signed, [])

 // A narrower grant is told who acts instead, and paging keeps the same order.
 studio.use(await studio.grant(['proposals.read']))
 const page = await agent('platter.proposals.overview', { limit: 3, offset: 1 })
 assert.deepEqual([page.open.map(entry => entry.clientName), page.nextOffset, page.open[0].next.by], [['Harrow Dental', 'Pemberton Homes', 'Northgate Gym'], 4, 'person'])
 assert.match((await agent('platter.proposals.overview', { decidedFrom: '2096-06-04' })).refused, /together/)
 studio.use(await studio.grant(['settlements.read']))
 assert.match((await agent('platter.proposals.overview')).refused, /403/)
})
