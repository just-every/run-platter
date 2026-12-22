import assert from 'node:assert/strict'
import test from 'node:test'
import * as week from './proposal-week-lab.mjs'

const reads = ['proposals.read', 'followups.private.read'], money = ['proposals.read', 'settlements.read']
const { alder, copperline } = week.offers

async function sent(studio, base, extra = {}) {
 const offer = { ...base }
 offer.clientId = (await studio.owner('client.save', { name: offer.client, email: offer.email })).id
 const draft = await studio.owner('proposal.prepare', { clientId: offer.clientId, title: offer.title, scope: offer.scope, depositPercent: offer.deposit, packages: offer.packages, ...extra })
 await studio.owner('proposal.approve', { id: draft.id, revision: 1, version: draft.version })
 await studio.owner('proposal.send', { id: draft.id, version: draft.version + 1 })
 return { ...offer, id: draft.id }
}
const next = async (studio, offer) => (await studio.agent('platter.proposals.overview')).open.find(row => row.id === offer.id)

test('FOLLOW-002 / FOLLOW-004 the overview and refusals name who can answer for the key that asks, and Stop holds an unsent notice', { timeout: 120000 }, async t => {
 const studio = await week.studio(t), { h, mail, at, owner, agent, buyer } = studio
 await at(week.monday, '09:00')
 const offer = await sent(studio, alder)
 // With approvals off a key's answer goes out by itself, so its notice can be stopped below.
 await owner('approval.policy', { version: 0, required: false, defaultRole: 'owner' })
 const answering = await studio.grant([...reads, 'offers.answer']), reading = await studio.grant([...reads, 'questions.answer']), plain = await studio.grant(['proposals.read'])
 await buyer(offer, 'question.create', { revision: 1, section: 'scope', text: 'Does the guide cover vans?' })

 const actor = async key => { studio.use(key); const { step, by, how } = (await next(studio, offer)).next; return { step, by, how } }
 const granted = await actor(answering)
 assert.deepEqual([granted.step, granted.by], ['answer_question', 'agent'])
 assert.match(granted.how, /platter\.offers\.answer.*different price, scope or term.*sales owner/)
 for (const key of [reading, plain]) {
  const other = await actor(key)
  assert.deepEqual([other.step, other.by], ['answer_question', 'person'])
  assert.doesNotMatch(other.how, /platter\.(offers|questions)\.answer/)
 }

 const due = async () => {
  const { id, revision, version, followupStamp } = (await agent('platter.followups.list', { period: 'due' })).rows.find(row => row.id === offer.id)
  const guard = { id, revision, version, followupStamp }
  return { ...guard, questionId: (await agent('read_proposal', guard)).questions.find(q => q.status === 'open').id }
 }
 studio.use(reading)
 assert.match((await agent('platter.questions.answer', { ...await due(), acceptedAt: 1, text: 'Yes.' })).refused, /this key cannot answer it\. Give the sales owner a suggested reply/)
 // A key holding both answering grants is sent to the other tool, not to a person.
 const both = await studio.grant([...reads, 'questions.answer', 'offers.answer'])
 studio.use(both)
 const wrongTool = (await agent('platter.questions.answer', { ...await due(), acceptedAt: 1, text: 'Yes.' })).refused
 assert.match(wrongTool, /Use platter\.offers\.answer/)
 assert.doesNotMatch(wrongTool, /sales owner/)

 studio.use(answering)
 const { answerId } = await agent('platter.offers.answer', { ...await due(), text: 'Vans are not in the guide.' })
 assert.equal((await next(studio, offer)).next.by, 'buyer')

 // Another owner of record means a person answers, whatever the key holds.
 await buyer(offer, 'question.create', { revision: 1, section: 'scope', text: 'And uniforms?' })
 const { sales_owner_id: ownerId } = await h.db.prepare('SELECT sales_owner_id FROM p_proposals WHERE id=?').bind(offer.id).first()
 await h.db.prepare('UPDATE p_proposals SET sales_owner_id=NULL WHERE id=?').bind(offer.id).run()
 assert.equal((await actor(answering)).by, 'person')
 await h.db.prepare('UPDATE p_proposals SET sales_owner_id=? WHERE id=?').bind(ownerId, offer.id).run()

 // A follow-up saved for later leaves the due list, where an agent reads and answers. The overview does not send it there.
 studio.use(answering)
 const { questionId } = await due(), { version } = await next(studio, offer)
 await owner('followup.schedule', { id: offer.id, version, dueDate: '2096-06-20', action: 'Check in' })
 assert.equal((await agent('platter.followups.list', { period: 'due' })).rows.length, 0)
 const parked = await actor(answering)
 assert.equal(parked.by, 'person')
 assert.match(parked.how, /saved for later/)

 // Stop ends every key. The answer stays, and its unsent notice never leaves.
 await h.db.prepare("UPDATE p_mail SET status='pending' WHERE id=?").bind(answerId).run()
 const before = mail.length
 await owner('agent.stop', { confirm: true })
 await owner('question.answer', { id: offer.id, questionId, text: 'Uniforms are included.' })
 assert.deepEqual(await h.db.prepare('SELECT status,held_reason FROM p_mail WHERE id=?').bind(answerId).first(), { status: 'uncertain', held_reason: 'sender_not_authorized' })
 assert.deepEqual(mail.slice(before).map(m => m.text.includes('Uniforms are included.')), [true])
})

test('FOLLOW-002 / PAY-008 late and returned money joins the day once and a payment id never crosses agreements', { timeout: 120000 }, async t => {
 const studio = await week.studio(t), { at, agent, buyer } = studio
 await at(week.monday, '09:00')
 await studio.owner('report.time-zone', { timeZone: week.zone })
 const paymentTerms = { netDays: 15, milestones: [{ label: 'Launch', date: '2096-06-20', percent: 100 }] }
 const signed = await sent(studio, alder, { paymentTerms }), other = await sent(studio, copperline, { paymentTerms })
 for (const offer of [signed, other]) assert.equal(await buyer(offer, 'accept', { optionId: 'one', name: 'Sam Baker', consent: true }), 200)
 const recorder = await studio.grant([...money, 'payments.record']), finance = await studio.grant(money), sales = await studio.grant(['proposals.read'])
 studio.use(finance)
 // The deposits are due on the day they are signed. The daily look names both at once, not only when they are late.
 const { open: due } = await agent('platter.proposals.overview')
 assert.deepEqual(due.map(entry => [entry.next.step, entry.next.by, entry.money.dueCents]).sort(), due.map(entry => ['due_payment', 'person', entry.money.dueCents]).sort())
 assert.deepEqual(due.map(entry => entry.id).sort(), [signed.id, other.id].sort())
 assert.equal(due.find(entry => entry.id === signed.id).money.dueCents, 180000)

 await at(week.tuesday, '09:00')
 const row = await next(studio, signed)
 assert.deepEqual([row.next.step, row.next.by, row.next.since, row.money], ['late_payment', 'person', '2096-06-04', { currency: 'USD', lateCents: 180000, returnedOpenCents: 0, review: false }])
 assert.doesNotMatch(row.next.how, /platter\.payments\.record/)
 studio.use(sales)
 assert.deepEqual((await agent('platter.proposals.overview')).open, [])
 studio.use(recorder)
 assert.match((await next(studio, signed)).next.how, /platter\.payments\.record/)

 const [deposit] = (await agent('platter.billing.read', { id: signed.id })).obligations
 const paid = { id: signed.id, revision: 1, currency: 'USD', paymentId: 'pay-1', amountCents: 180000, method: 'wire', reference: 'WIRE-1', receivedOn: '2096-06-05', obligationRef: deposit.obligationRef }
 assert.match((await agent('platter.payments.record', { ...paid, id: other.id })).refused, /another agreement/)
 assert.equal((await agent('platter.payments.record', paid)).alreadyRecorded, false)
 assert.equal((await agent('platter.payments.record', paid)).alreadyRecorded, true)
 const { obligationRef, ...unnamed } = paid
 assert.match((await agent('platter.payments.record', { ...unnamed, id: other.id })).refused, /already names a different receipt/)
 assert.equal((await studio.h.db.prepare('SELECT COUNT(*) AS n FROM p_payment_records').first()).n, 1)
 assert.equal(await next(studio, signed), undefined)

 const back = { id: signed.id, revision: 1, currency: 'USD', returnId: 'back-1', paymentId: 'pay-1', amountCents: 180000, reason: 'Bank recall', returnedOn: '2096-06-05' }
 assert.match((await agent('platter.payments.return', { ...back, id: other.id })).refused, /not recorded on this agreement/)
 await agent('platter.payments.return', back)
 const returned = await next(studio, signed)
 assert.deepEqual([returned.next.step, returned.next.by, returned.money.lateCents, returned.money.returnedOpenCents], ['returned_money', 'person', 0, 180000])
})
