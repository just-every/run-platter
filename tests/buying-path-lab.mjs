import assert from 'node:assert/strict'
import { autonomous, businessLab, letsSendsGo, once, selling } from './business-lab.mjs'
import { depositEdge } from './collection-journey.mjs'

const day = 86400000
export const sellerScopes = [...selling, 'revisions.deliver', 'offers.suggest', 'changes.read', 'billing.read', 'settlements.read', 'reports.read', 'engagement.read']
const one = price => [{ id: 'one', label: 'Site', price }]
const orderNumber = { version: 1, blocks: [{ id: 'po', type: 'field', title: 'Purchase order number', text: '', fieldKind: 'text', required: true, recipientRole: 'client' }] }

/**
 * Invented offers from one invented studio, played on the built Worker. The agent works through the agent door only.
 * The owner approves, starts a change of scope and records a loss. Each buyer uses their own emailed link and code.
 * Stripe and the mail company are simulated at the network edge.
 */
export async function buyingPath(t, { tracking = true, answered } = {}) {
 const stripe = depositEdge(), lab = await businessLab(t, { worker: 'tests/business-clock-worker.mjs', payments: stripe.outboundService, answered })
 const { h, mail, agent } = lab
 await lab.settings()
 await lab.policy([letsSendsGo, autonomous])
 let owner = h.owner
 const command = (name, input) => h.cmd(name, input, owner)
 const track = enabled => command('tracking.settings', { enabled: enabled ? 'yes' : 'no', alerts: 'no', consent: 'yes', retentionDays: 90, quietMinutes: 30 })
 if (tracking) await track(true)
 await command('provider.connect', { provider: 'stripe', version: 0, token: 'synthetic-key', publishableKey: 'synthetic-publishable', webhookSecret: 'synthetic-webhook-secret', consent: true })
 const seller = agent({ scopes: sellerScopes }), offers = {}
 const at = async id => { const { revision, version } = await seller.call('platter.proposals.read', { id }); return { id, revision, version } }
 const send = async (id, [inspect, go]) => {
  const exact = await at(id), { digest } = await seller.call(inspect, exact)
  return seller.call(go, { ...exact, digest, ...once() })
 }
 /** One offer sent by the agent. `prepared` is the owner's or agent's work on the draft before it goes. */
 const offer = async (name, packages, prepared) => {
  const email = name + '@buyer.example', { id: clientId } = await seller.call('platter.clients.create', { name: 'Buyer ' + name, email, ...once() })
  const { id } = await seller.call('platter.drafts.prepare', { clientId, title: 'Site for ' + name, scope: 'New site', depositPercent: 25, packages: typeof packages === 'string' ? one(packages) : packages, ...once() })
  offers[name] = { name, id, clientId, email }
  await prepared?.(id)
  await command('proposal.approve', await at(id))
  await send(id, ['platter.deliveries.inspect', 'platter.proposals.send'])
  return offers[name]
 }
 const card = async id => command('payment.collection', { ...await at(id), completion: 'due', paymentMethods: ['card'] })
 const goOut = async id => {
  await command('proposal.approve', await at(id))
  await send(id, ['platter.revisions.inspect', 'platter.revisions.send'])
 }
 /** The agent suggests another price, the owner approves it and the agent sends it. */
 const reprice = async ({ id }, price) => {
  await seller.call('platter.offers.suggest', { ...await at(id), optionId: 'one', price, ...once() })
  await goOut(id)
 }
 /** Only a person can start a revision that changes the scope. */
 const rescope = async ({ id, clientId, name }, scope, price) => {
  await command('proposal.negotiate', { ...await at(id), clientId, title: 'Site for ' + name, scope, depositPercent: '25', packages: one(price) })
  await goOut(id)
 }
 const newest = (email, pattern) => mail.findLast(m => m.to.includes(email) && pattern.test(m.text)).text.match(pattern)[0]
 const link = ({ email }) => newest(email, /\/p\/[a-f0-9]{64}/)
 /** The buyer opens their newest link and proves their mailbox. */
 const arrive = async who => {
  const path = link(who)
  assert.equal((await h.send(path)).status, 200)
  assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
  const { cookie } = await h.send(path + '/action?name=code.verify', { code: newest(who.email, /\b\d{6}\b/) })
  assert.ok(cookie)
  assert.equal((await h.send(path, undefined, cookie)).status, 200)
  return { path, act: (name, input) => h.send(path + '/action?name=' + name, input, cookie), post: (name, input) => h.send(path + '/' + name, input, cookie) }
 }
 const yes = { name: 'Robin Vale', optionId: 'one', consent: 'yes' }
 const sign = async (who, input = yes) => {
  const buyer = await arrive(who), answer = await buyer.act('accept', input)
  assert.equal(answer.status, 200, answer.text)
  return buyer
 }
 const startCard = async buyer => assert.equal((await buyer.post('payment.json', { method: 'card', consent: 'yes' })).status, 200)
 const pay = async (who, outcome) => {
  const buyer = await sign(who)
  await startCard(buyer)
  const saved = await h.db.prepare('SELECT * FROM p_collection_intents WHERE proposal_id=?').bind(who.id).first()
  assert.equal((await buyer.post('payment-consent.json', { consent: true, cents: saved.cents })).status, 200)
  stripe.fail(saved, 'insufficient_funds')
  if (outcome === 'paid') {
   const intent = stripe.intents.get(saved.provider_intent)
   intent.status = 'succeeded'
   Object.assign(intent.latest_charge, { status: 'succeeded', paid: true, failure_code: null })
  }
  // Stripe dates a charge in whole seconds, and Platter never accepts one older than the buyer's yes.
  stripe.intents.get(saved.provider_intent).latest_charge.created = Math.ceil(saved.updated_at / 1000)
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal((await buyer.post('payment-status.json', {})).status, 200)
 }
 /** Each buyer by the offer's short name. */
 const progress = async (reader = seller, input = {}) => {
  const value = await reader.call('platter.buyers.progress', input), names = Object.fromEntries(Object.values(offers).map(o => [o.id, o.name]))
  return { ...value, by: Object.fromEntries(value.offers.map(row => [names[row.id], row])) }
 }
 return { ...lab, stripe, seller, offers, command, track, offer, card, at, reprice, rescope, link, arrive, sign, startCard, pay, yes, progress, orderNumber,
  /** Days pass. Everybody signs in again. */
  async days(count) { await lab.later(count * day); await lab.renew(); owner = await lab.signIn() },
  today: () => new Date(lab.now() * 1000).toISOString().slice(0, 10) }
}

/** The twelve ways an offer can go, and three more ways a buyer gets stuck. */
export async function twelveOffers(lab) {
 const { h, offer, card, command, at, reprice, rescope, arrive, sign, startCard, pay, link, yes } = lab
 // The agent first drafted 1,600.00. Only what the buyer got counts.
 const first = await offer('first', '1600.00', async id => {
  await lab.seller.call('platter.drafts.revise', { id, version: (await at(id)).version, title: 'Site for first', clientId: lab.offers.first.clientId, scope: 'New site', depositPercent: 25, packages: [{ id: 'one', label: 'Site', price: '1000.00' }], ...once() })
  await card(id)
 })
 await pay(first, 'paid')
 const cut = await offer('cut', '2000.00')
 await reprice(cut, '1800.00'); await sign(cut)
 const twice = await offer('twice', '3000.00')
 await reprice(twice, '2700.00'); await reprice(twice, '2400.00'); await sign(twice)
 const scope = await offer('scope', '1500.00')
 await rescope(scope, 'New site without the shop', '1500.00'); await sign(scope)
 const rise = await offer('rise', '1000.00')
 await reprice(rise, '1200.00'); await sign(rise)
 const choice = await offer('choice', [{ id: 'one', label: 'Site', price: '800.00' }, { id: 'two', label: 'Site and shop', price: '1400.00' }])
 await sign(choice, { ...yes, optionId: 'two' })
 // The owner records why it was lost.
 const dear = await offer('dear', '5000.00')
 await command('proposal.lose', { ...await at(dear.id), reason: 'Price too high' })
 const inhouse = await offer('inhouse', '2200.00')
 assert.equal((await (await arrive(inhouse)).act('decline', { revision: 1, reason: 'We will build it ourselves' })).status, 410)
 const silent = await offer('silent', '900.00')
 await arrive(silent)
 const expired = await offer('expired', '1100.00', async id => command('expiry.set', { ...await at(id), mode: 'days', days: 1 }))
 const unpaid = await offer('unpaid', '1000.00', card)
 await sign(unpaid)
 const declined = await offer('declined', '1000.00', card)
 await pay(declined, 'failed')
 const halfway = await offer('halfway', '1000.00', card)
 await startCard(await sign(halfway))
 const field = await offer('field', '1000.00', async id => command('proposal.variables', { ...await at(id), fields: { document: lab.orderNumber } }))
 const missing = await (await arrive(field)).act('accept', yes)
 assert.equal(missing.status, 400); assert.match(missing.text, /Complete required field: Purchase order number/)
 const old = await offer('old', '1000.00'), oldLink = link(old)
 await reprice(old, '950.00')
 const replaced = await h.send(oldLink)
 // Somebody opened this link, but nobody proved who.
 const glanced = await offer('glanced', '1000.00')
 assert.equal((await h.send(link(glanced))).status, 200)
 await offer('unopened', '1000.00')
 // A withdrawal is no lost sale, and nobody said why.
 const withdrawn = await offer('withdrawn', '1000.00')
 await command('proposal.withdraw', { ...await at(withdrawn.id), reason: 'Sent by mistake' })
 await lab.days(2)
 const late = await arrive(expired), tooLate = await late.act('accept', yes)
 assert.equal(tooLate.status, 409); assert.match(tooLate.text, /This proposal has expired/)
 return { replaced }
}
