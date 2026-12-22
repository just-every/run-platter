import assert from 'node:assert/strict'
import test from 'node:test'
import { buyingPath, sellerScopes, twelveOffers } from './buying-path-lab.mjs'

const day = 86400000
// Made by hand from the offers the lab plays, in cents: what was first asked, what was agreed, and who.
const table = {
 acceptedAtFirstPrice: [540000, 540000, ['first', 'choice', 'unpaid', 'declined', 'halfway']],
 acceptedAfterCut: [500000, 420000, ['cut', 'twice']],
 acceptedAfterRise: [100000, 120000, ['rise']],
 acceptedAfterOtherChange: [150000, 150000, ['scope']],
 lostOverPrice: [500000, undefined, ['dear']],
 lostOtherReason: [220000, undefined, ['inhouse']],
 lostNoReason: [0, undefined, []],
 withdrawnByFirm: [100000, undefined, ['withdrawn']],
 wonWithoutSignature: [0, undefined, []],
 expired: [110000, undefined, ['expired']],
 open: [490000, undefined, ['silent', 'field', 'old', 'glanced', 'unopened']],
 unknown: [0, undefined, []],
}

test('REPORT-001 TRACK-001 TRACK-004 an agent reads what buyers did with the first price and what stopped each one, and the owner decides who sees that and whether it is kept', async t => {
 // The mail service takes everything until the last part, where it refuses.
 let takesMail = true
 const lab = await buyingPath(t, { answered: () => takesMail || new Response('Refused', { status: 403 }) }), { seller, offers, h } = lab, { replaced } = await twelveOffers(lab)
 const until = lab.today(), from = new Date(Date.parse(until) - 5 * day).toISOString().slice(0, 10), period = { firstSentFrom: from, firstSentTo: until }
 const names = Object.fromEntries(Object.values(offers).map(o => [o.id, o.name]))

 const { firstPrice } = await seller.call('platter.reports.first_sends', period), [usd, ...others] = firstPrice.currencies
 assert.deepEqual([usd.currency, others.length, usd.offers, usd.decided, usd.enough], ['USD', 0, 18, 11, false])
 assert.match(usd.note, /too few/)
 for (const [result, [asked, agreed, who]] of Object.entries(table)) {
  const row = usd[result]
  assert.deepEqual([row.count, row.firstFromCents, row.firstToCents, row.agreedCents, row.ids.map(id => names[id])], [who.length, asked, asked, agreed, who], result)
 }
 // Every offer behind a count is listed with its own amounts.
 const each = Object.fromEntries(firstPrice.offers.map(row => [names[row.id], row]))
 assert.deepEqual([each.twice.firstFromCents, each.twice.agreedCents, each.twice.revisionsSent], [300000, 240000, 3])
 assert.deepEqual([each.first.firstFromCents, each.first.agreedCents], [100000, 100000], 'The dearer draft never reached the buyer')
 assert.deepEqual([each.choice.optionId, each.choice.agreedCents], ['two', 140000])
 assert.deepEqual([firstPrice.unknownFirstPrice.count, firstPrice.imported.count], [0, 0])

 const { by, tracking, count, cannotKnow } = await lab.progress()
 assert.equal(tracking.on, true); assert.equal(count, 14); assert.match(cannotKnow.join(' '), /not the same as not opened.*mail scanner.*Ask the buyer/)
 assert.deepEqual(['first', 'dear', 'inhouse', 'withdrawn'].filter(name => by[name]), [], 'Paid, lost and withdrawn offers have no buyer on the way')
 const stopped = name => [by[name].reached, by[name].stopped?.step ?? null, by[name].stopped?.reason ?? null]
 assert.deepEqual(stopped('field'), ['signing', 'sign', 'A required field on the offer was not filled in. The offer requires: Purchase order number.'])
 assert.deepEqual(stopped('old'), ['sent', 'open', 'This link belongs to an earlier version of the offer or to an earlier signer. The newest link replaced it.'])
 assert.deepEqual(stopped('declined'), ['payment', 'pay', 'The payment method has insufficient funds.'])
 assert.deepEqual(stopped('halfway'), ['payment', 'pay', 'The buyer opened the payment form and did not finish it. No refusal is recorded.'])
 assert.match(by.expired.stopped.reason, /^The offer expired unsigned on /); assert.match(by.expired.stopped.also[0], /buyer: The offer has expired/)
 assert.deepEqual(stopped('silent'), ['signing', null, null]); assert.ok(by.silent.opened.buyerAt)
 assert.deepEqual(stopped('unpaid'), ['signed', null, null]); assert.deepEqual([by.unpaid.payment.state, by.unpaid.payment.onlinePayment], ['not_begun', true])
 assert.match(by.cut.payment.note, /cannot pay this deposit on their page/)
 // Somebody with the link is not the buyer, and an opening nobody saw is only that.
 assert.deepEqual(stopped('glanced'), ['opened', null, null]); assert.deepEqual([by.glanced.opened.buyerAt, typeof by.glanced.opened.unverifiedAt], [null, 'string'])
 assert.equal(by.old.stopped.by, 'unverified visitor')
 assert.deepEqual([by.unopened.reached, by.unopened.opened.seen], ['sent', false])

 // The buyer with the replaced link gets a page that says what to do.
 assert.equal(replaced.status, 404); assert.match(replaced.text, /Contact the firm for a current invitation/)
 // The record holds a code and a time and nothing of the buyer's.
 const kept = (await h.db.prepare('SELECT * FROM p_refused_steps ORDER BY refused_at').all()).results
 assert.deepEqual(kept.map(row => [names[row.proposal_id], row.step, row.reason, row.verified]), [['field', 'sign', 'field_missing', 1], ['old', 'open', 'link_replaced', 0], ['expired', 'sign', 'offer_expired', 1]])
 assert.deepEqual(Object.keys(kept[0]), ['proposal_id', 'revision', 'step', 'reason', 'verified', 'refused_at'])

 // A first email that was refused reached nobody: it is not a sent offer to the buyer, and its price is not a first price.
 takesMail = false
 const { id } = await lab.offer('refused', '700.00')
 const { by: after } = await lab.progress(seller, { id })
 assert.deepEqual([after.refused.reached, after.refused.stopped.step], ['not_sent', 'delivery'])
 assert.match(after.refused.stopped.reason, /^The email with the link did not go out\. The mail service refused this message, so it was not sent/)
 const unsent = (await seller.call('platter.reports.first_sends', period)).firstPrice
 assert.deepEqual([unsent.notDelivered, unsent.currencies[0].offers, unsent.currencies[0].open], [{ count: 1, ids: [id] }, 18, usd.open])

 // A send Platter cannot date gives no first price, and none is guessed.
 await h.db.prepare("DELETE FROM p_webhook_events WHERE type='proposal.sent' AND proposal_id=?").bind(offers.unpaid.id).run()
 const gap = (await seller.call('platter.reports.first_sends', period)).firstPrice
 assert.deepEqual([gap.unknownFirstPrice, gap.currencies[0].acceptedAtFirstPrice.count], [{ count: 1, ids: [offers.unpaid.id] }, 4])

 // At a second studio the owner decides who sees how far a buyer got, and whether it is kept.
 {
 const lab = await buyingPath(t, { tracking: false }), { offer, arrive, yes, h, agent, command } = lab
 const kept = async () => (await h.db.prepare('SELECT COUNT(*) AS n FROM p_refused_steps').first()).n
 const who = await offer('quiet', '1000.00'), buyer = await arrive(who)
 const refuse = async () => assert.equal((await buyer.act('accept', { ...yes, consent: 'no' })).status, 400)

 // Off: nothing is kept, and the answer says that it is off instead of saying nobody opened it.
 await refuse()
 assert.equal(await kept(), 0)
 const off= await lab.progress()
 assert.deepEqual([off.tracking.on, off.by.quiet.opened, off.by.quiet.stopped], [false, { seen: null }, null])
 assert.ok(off.by.quiet.signing.mailboxProvedAt, 'A code is a business record')

 // On: the page tells the buyer, and the refusal is there for the agent. The buyer's name is not.
 await lab.track(true)
 await refuse()
 assert.match((await h.send(buyer.path)).text, /the firm sees which step, why and when/)
 const on = await lab.progress(lab.seller, { id: who.id })
 assert.match(on.offers[0].stopped.reason, /box that confirms the offer/)
 assert.doesNotMatch(JSON.stringify(on), /Robin Vale|@buyer\.example/)

 // The other proposal reads do not carry it, so it has its own grant at both entrances.
 const plain = agent({ scopes: sellerScopes.filter(scope => scope !== 'engagement.read') })
 assert.equal((await plain.answer('platter.buyers.progress', {})).code, 'insufficient_scope')
 const key = async scopes => {
  const { token } = await command('agent.create', { label: 'Reader', scopes })
  return async (method, params) => (await h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method, params }, '', { authorization: 'Bearer ' + token, 'mcp-protocol-version': '2025-06-18' })).value
 }
 const reader = await key(['proposals.read']), granted = await key(['proposals.read', 'engagement.read'])
 assert.ok(!(await reader('tools/list')).result.tools.some(tool => tool.name === 'platter.buyers.progress'))
 const { isError, content: [refusal] } = (await reader('tools/call', { name: 'platter.buyers.progress', arguments: {} })).result
 assert.equal(isError, true); assert.equal(refusal.text, 'No grant for this tool (403)')
 const answer = JSON.parse((await granted('tools/call', { name: 'platter.buyers.progress', arguments: {} })).result.content[0].text)
 assert.deepEqual([answer.offers[0].id, answer.offers[0].reached], [who.id, 'signing']); assert.match(answer.paymentsHidden, /settlements\.read/)

 // Erased with the views, gone with their age, and out of reach once the owner turns measuring off.
 assert.equal(await kept(), 1)
 await command('tracking.erase', { id: who.id, confirm: 'erase' })
 assert.equal(await kept(), 0)
 await refuse()
 await h.db.prepare('UPDATE p_refused_steps SET refused_at=refused_at-?').bind(91 * day).run()
 assert.equal((await lab.progress()).by.quiet.stopped, null)
 assert.equal(await kept(), 0)
 await refuse()
 await lab.track(false)
 assert.equal((await lab.progress()).by.quiet.stopped, null)
 }
})
