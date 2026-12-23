import assert from 'node:assert/strict'
import { once } from './business-lab.mjs'
import { receiptInput } from './payment-allocation-fixture.mjs'

const avery = { name: 'Avery Buyer', email: 'avery@buyer.example' }, blake = { name: 'Blake Partner', email: 'blake@buyer.example' }
// Two people sign and one line has a date: the date is the line's, never a signer's.
const care = { title: 'Garden care', scope: 'One visit a month', depositPercent: 25, packages: [{ id: 'care', label: 'Care' }],
 pricingTables: [{ optionId: 'care', name: 'Fees', lines: [{ name: 'Visit', quantity: '1', unit: 'month', unitPrice: '200.00', recurrence: { interval: 'monthly', term: 3, startsOn: '2097-02-01' } }] }] }

/** An agent names who signs for the client, a person approves, only the owner sends, and the agent sees who has not signed. */
export async function namedSignersThroughDoor({ h, mail, seller, finance, clientId }) {
 const fields = { clientId, ...care }, prepare = signers => ['platter.drafts.prepare', { ...fields, signers, ...once() }]
 const refused = async (signers, reason) => {
  const { code, text } = await seller.answer(...prepare(signers))
  assert.ok(code, 'refused')
  assert.match(text, reason)
 }
 await refused([avery], /two to ten people/)
 await refused([blake, { name: 'Casey Third', email: 'casey@buyer.example' }], /Name the client among the signers/)
 await refused([avery, { ...blake, email: 'AVERY@buyer.example' }], /own mailbox/)
 await refused([avery, { ...blake, role: 'countersigner' }], /Only the owner adds another role/)
 await refused([avery, { name: 'The Owner', email: h.auth.OWNER_EMAIL }], /belongs to the firm/)

 const { id } = await seller.call(...prepare([blake, avery])), read = () => seller.call('platter.proposals.read', { id })
 const change = async signers => seller.answer('platter.drafts.revise', { ...fields, id, version: (await read()).version, ...(signers ? { signers } : {}), ...once() })
 const names = async () => (await read()).signers?.people.map(person => person.name)
 assert.deepEqual(await names(), ['Avery Buyer', 'Blake Partner'])
 await change([])
 assert.equal(await names(), undefined)
 await change([avery, blake])
 await change()
 assert.deepEqual(await names(), ['Avery Buyer', 'Blake Partner'])

 // What the owner set stays the owner's.
 const plan = JSON.parse((await read()).recipient_plan), save = async recipients => h.cmd('recipient.save', { id, version: (await read()).version, recipients })
 await save([...plan, { id: 'firm', name: 'Owner', email: h.auth.OWNER_EMAIL, role: 'countersigner', group: 2 }])
 assert.match((await change([avery, blake])).text, /Only the owner changes who signs it/)
 assert.equal((await change()).code, null)
 assert.deepEqual((await read()).signers.people.map(person => [person.role, person.order]), [['signer', 1], ['signer', 1], ['countersigner', 2]])
 await save(plan)

 // A person approves. No agent sends it, and nobody is told otherwise.
 const draft = await read(), exact = { id, revision: draft.revision, version: draft.version + 1 }
 await h.cmd('proposal.approve', { id, revision: draft.revision, version: draft.version })
 await seller.refused('not_permitted', 'platter.deliveries.inspect', exact)
 const next = async () => (await seller.call('platter.proposals.overview', {})).open.find(row => row.id === id).next
 const option = async act => (await seller.call('platter.buyers.options', { id })).options.find(row => row.act === act)
 assert.deepEqual([(await next()).step, (await next()).by], ['send_offer', 'person'])
 assert.deepEqual([(await option('send_first_offer')).can, (await option('send_first_offer')).by], [true, 'person'])
 await h.cmd('client.stop', { email: blake.email })
 assert.match((await option('send_first_offer')).reason, /blake@buyer\.example asked not to be emailed/)
 await h.cmd('proposal.send', { id, version: exact.version }, h.owner, 409)
 await h.cmd('client.unstop', { email: blake.email, confirm: 'yes' })
 const before = mail.length, sent = await h.cmd('proposal.send', { id, version: exact.version })
 assert.deepEqual(mail.slice(before).flatMap(message => message.to).sort(), [avery.email, blake.email])

 const status = () => seller.call('platter.proposals.engagement', { id })
 const sign = async person => {
  const path = new URL(sent.recipients.find(r => r.email === person.email).shareUrl).pathname
  assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
  const { cookie } = await h.send(path + '/action?name=code.verify', { code: mail.findLast(message => message.to.includes(person.email)).text.match(/\b\d{6}\b/)[0] })
  assert.equal((await h.send(path + '/action?name=accept', { name: person.name, optionId: 'care', consent: true }, cookie)).status, 200)
  return async () => (await h.send(path, undefined, cookie)).text
 }
 assert.deepEqual((await status()).signers.stillToSign, ['Avery Buyer', 'Blake Partner'])
 const averySees = await sign(avery), waiting = /Waiting for the remaining recipients/
 assert.match(await averySees(), waiting)
 const half = await status()
 assert.deepEqual([half.status, half.signers.stillToSign, half.signers.people.map(person => Boolean(person.signedAt))], ['sent', ['Blake Partner'], [true, false]])
 assert.match((await next()).why, /Still to sign: Blake Partner\./)
 assert.match((await option('send_link_again')).reason, /already signed/)
 assert.match((await option('write_message')).reason, /^Not everyone has signed this offer/)
 for (const share of sent.recipients) assert.ok(!JSON.stringify([half, await read()]).includes(new URL(share.shareUrl).pathname.split('/').at(-1)), 'no private link reaches an agent')
 for (const sees of [averySees, await sign(blake)]) { const page = await sees(); assert.match(page, /This agreement is complete/); assert.doesNotMatch(page, waiting) }
 const whole = await status()
 assert.match((await option('write_message')).note, /^A plain email to Avery Buyer, who signed first, and to nobody else/)
 // One agreement and one set of months, whoever signed.
 const money = async () => (await finance.call('platter.billing.read', { id })).obligations
 assert.deepEqual((await money()).map(row => [row.kind, row.amountCents, row.issueOn]).slice(1), [['recurring', 5000, '2097-02-01'], ['recurring', 20000, '2097-03-01'], ['recurring', 20000, '2097-04-01']])
 assert.deepEqual([whole.status, whole.signers.stillToSign, whole.acceptance.totalCents, whole.acceptance.depositCents], ['accepted', undefined, 60000, 15000])
 await h.cmd('payment.record', { ...receiptInput(id, 'wire', '150'), revision: exact.revision, receivedOn: new Date().toISOString().slice(0, 10) })
 const [deposit] = await money()
 assert.equal(deposit.status, 'paid')
 assert.match(deposit.note, /^150\.00 is money received for the whole agreement/)
}
