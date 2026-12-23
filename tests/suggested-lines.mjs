import assert from 'node:assert/strict'
import { lab } from './followup-agent-lab.mjs'

/** NEG-001 PRICE-003: a client asks for a later first month, an agent suggests it, and only the owner’s yes changes the offer. */
export async function laterFirstMonth(t) {
 const { h, client, issue, call, read } = await lab(t), key = await issue(['proposals.read', 'proposals.write', 'offers.suggest'])
 const fees = (startsOn, setup = '1400.00') => [{ optionId: 'ads', name: 'Fees', lines: [
  { name: 'Set-up', quantity: '1', unit: 'project', unitPrice: setup }, { name: 'Ad care', quantity: '1', unit: 'month', unitPrice: '700.00', recurrence: { interval: 'monthly', term: 12, startsOn } }] }]
 const { id } = await read({ clientId: client, title: 'Season ads', scope: 'Ads for the season.', terms: 'Paid by transfer.\nThe monthly fee starts on 15 April 2096. Either side can stop it.', depositPercent: 10, packages: [{ id: 'ads', label: 'Ads' }], pricingTables: fees('2096-04-15') }, 'prepare_proposal', key)
 const now = async () => { const { revision, version } = await read({ id }, 'read_proposal', key); return { id, revision, version } }
 await h.cmd('proposal.approve', await now())
 const link = new URL((await h.cmd('proposal.send', await now())).shareUrl).pathname
 const suggest = async args => { const { value } = await call(args, 'platter.offers.suggest', key); return value.result ?? { isError: true, content: [{ text: value.error.message }] } }
 const at = await now(), change = { ...at, pricingTables: fees('2096-05-01'), terms: 'Paid by transfer.\nThe monthly fee starts on 1 May 2096. Either side can stop it.', note: 'Asked by phone.' }
 for (const [args, why] of [[{ ...at, pricingTables: fees('2096-04-15') }, /Enter a change/], [{ ...at, pricingTables: [] }, /every price line/], [{ ...change, optionId: 'ads', price: '9000.00' }, /or pricingTables/]]) {
  const refused = await suggest(args)
  assert.equal(refused.isError, true); assert.match(refused.content[0].text, why)
 }
 const saved = JSON.parse((await suggest(change)).content[0].text)
 // A lost answer is safe to repeat.
 assert.deepEqual(JSON.parse((await suggest(change)).content[0].text), saved)
 assert.deepEqual([saved.revision, saved.sentRevision, saved.state], [2, 1, 'waiting'])
 assert.equal((await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })).status, 303)
 const page = async path => (await h.send(path)).text, staff = await h.send('/app/proposal?id=' + id, undefined, h.owner)
 for (const text of ['Now: Ad care: 1 month at USD 700.00, monthly, 12 payments from 2096-04-15', 'Suggested: Ad care: 1 month at USD 700.00, monthly, 12 payments from 2096-05-01', 'Now in the terms: The monthly fee starts on 15 April 2096.', 'Suggested in the terms: The monthly fee starts on 1 May 2096.', 'Asked by phone.']) assert.ok(staff.text.includes(text), text)
 assert.equal(staff.text.includes('Now: Set-up') || staff.text.includes('Now in the terms: Paid'), false)
 assert.ok((await page(link)).includes('2096-04-15') && !(await page(link)).includes('2096-05-01') && !(await page(link)).includes('1 May 2096'))

 await h.cmd('proposal.approve', { id, revision: 2, version: saved.version })
 const revised = new URL((await h.cmd('proposal.send', { id, revision: 2, version: saved.version + 1 })).shareUrl).pathname
 assert.ok((await page(revised)).includes('2096-05-01') && !(await page(revised)).includes('2096-04-15'))
 // The offer to sign has the new sentence, and the client sees what it replaced.
 const terms = day => `Paid by transfer.\nThe monthly fee starts on ${day} 2096. Either side can stop it.`
 for (const text of [`Terms</h2><p class="preserve">${terms('1 May')}</p>`, `<del>${terms('15 April')}</del>`]) assert.ok((await page(revised)).includes(text), text)
 assert.equal((await now()).revision, 2)
}
