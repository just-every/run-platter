import assert from 'node:assert/strict'
import { autonomous, businessLab, letsSendsGo } from './business-lab.mjs'
import { mover, moverScopes, once } from './pandadoc-mover.mjs'

const header = 'Page name,Page ID,Status,Created date,Published date,Is template,Currency,Page value,Acceptance status,Accepted total,Accepter name/email,Public/shareable URL,Total views'
const page = (name, id, status, value, { acceptance = '', total = '', by = '', template = 'false', views = 1, sent = '2026-12-03' } = {}) =>
 [name, id, status, '2026-12-02T17:20:00Z', sent + 'T17:20:00Z', template, 'USD', value, acceptance, total, by, 'https://pages.example/' + id, views].map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')
const csv = rows => [['pages.csv', [header, ...rows, ''].join('\n')]]

/** MIG-004: an agent moves a freelancer’s offers from Qwilr, is told what is still open there, and brings a later answer over. */
export async function fromQwilr(t) {
 const { h, settings, policy, agent, mail } = await businessLab(t)
 await settings({ display_name: 'Juniper Lane Marketing', timezone: 'America/Denver' })
 await policy([letsSendsGo, autonomous])
 const { call, answer } = agent({ scopes: moverScopes }), { upload, apply, bring, undo } = mover(call)
 const signed = page('Harbor Bakery social', 'harbor-1', 'Accepted', '2450.00', { acceptance: 'Accepted', total: '2450.00', by: 'Lena Fischer (Lena.Harbor@example.com)' })
 const byHand = page('Copper Kettle launch', 'copper-1', 'Accepted', '2250.00', { acceptance: 'Manually accepted', total: '0' })
 const template = page('TEMPLATE retainer', 'template-1', 'Draft', '', { template: 'true' })
 const quarry = (status, extra) => page('Quarry Road Climbing\nMembership campaign', 'quarry-1', status, '2850.00', { sent: '2026-12-05', ...extra })
 const first = await bring('qwilr', csv([signed, byHand, quarry('Live'), template]))
 assert.deepEqual(first.here, { pages: 4, totals: { signed: { documents: 2, withoutTotal: 0, amounts: { USD: { documents: 2, cents: 470000 } } }, open: { documents: 1, withoutTotal: 0, amounts: { USD: { documents: 1, cents: 285000 } } } } })
 assert.equal(JSON.stringify(first.preview).includes('pages.example'), false, 'no sharing link is kept')

 const status = await call('platter.movein.status', {})
 assert.deepEqual(status.openElsewhere.map(offer => [offer.documentId, offer.totalCents]), [['quarry-1', 285000]])
 assert.deepEqual(status.moveIns.map(move => [move.kind, move.state]), [['qwilr', 'complete']])
 const { records } = await call('platter.movein.records', { query: 'lena.harbor@example.com' })
 assert.deepEqual([records.length, records[0].state, records[0].closedByHand], [1, 'signed', false])

 // Qwilr gives no day for a yes or a no, so an earlier page is not counted as one that was with a buyer in the period.
 assert.match((await call('platter.movein.compare', { from: '2026-12-05', to: '2026-12-05' })).headline, /^Of 1 offer with a buyer between 2026-12-05 and 2026-12-05 and 2 sent earlier that ended on an unknown day, perhaps before it, had they gone/)

 // What the same buyer accepted there is said too, so that nobody is offered agreed work again.
 const { id: bakery } = await call('platter.clients.create', { name: 'Harbor Bakery', email: 'lena.harbor@example.com', ...once() })
 const repeat = await call('platter.drafts.prepare', { clientId: bakery, title: 'Harbor Bakery social', scope: 'Social posts', depositPercent: 25, packages: [{ id: 'one', label: 'Social', price: '2450.00' }], ...once() })
 assert.deepEqual([repeat.openElsewhere, repeat.signedElsewhere.count, repeat.signedElsewhere.offers.map(signed => [signed.documentId, signed.matchedBy])], [undefined, 1, [['harbor-1', 'email']]])
 await h.cmd('proposal.approve', { id: repeat.id, revision: 1, version: repeat.version })
 assert.match((await call('platter.deliveries.inspect', { id: repeat.id, revision: 1, version: repeat.version + 1 })).signedElsewhereNote, /agreed already/)
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.match((await h.send('/app/proposal?id=' + repeat.id, undefined, h.owner)).text, /This buyer already accepted this in the product you moved from[^]*Harbor Bakery social/, 'the owner reads it where the send button is')
 // The same buyer is about to get a second offer from here.
 const { id: clientId } = await call('platter.clients.create', { name: 'Quarry Road Climbing', email: 'sanne@quarry.example', ...once() })
 // A stop recorded here is shown on their open page there, which names them only in its title.
 const marks = async () => (await call('platter.movein.status', {})).openElsewhere.map(offer => [offer.askedNotToBeEmailed, offer.matchedBy])
 assert.deepEqual(await marks(), [[undefined, undefined]])
 await call('platter.clients.stop', { emails: ['sanne@quarry.example'], reason: 'Asked for no more mail', ...once() })
 assert.deepEqual(await marks(), [[true, 'title']])
 await h.cmd('client.unstop', { email: 'sanne@quarry.example', confirm: true })
 assert.deepEqual(await marks(), [[undefined, undefined]])
 const draft = await call('platter.drafts.prepare', { clientId, title: 'Membership campaign', scope: 'Campaign', depositPercent: 25, packages: [{ id: 'one', label: 'Campaign', price: '2850.00' }], ...once() })
 assert.deepEqual(draft.openElsewhere.map(open => [open.documentId, open.matchedBy]), [['quarry-1', 'title']], 'said with the draft, before a person is asked for a yes')
 await h.cmd('proposal.approve', { id: draft.id, revision: 1, version: draft.version })
 const about = { id: draft.id, revision: 1, version: draft.version + 1 }, look = () => call('platter.deliveries.inspect', about)
 assert.deepEqual((await look()).openElsewhere.map(open => [open.documentId, open.matchedBy]), [['quarry-1', 'title']])

 // Declined there two weeks later. Only that page comes over, and taking it back shows it open again.
 const later = await bring('qwilr', csv([signed, byHand, quarry('Declined', { views: 8 }), template]))
 assert.deepEqual([later.preview.records, later.preview.changed, later.preview.pages[0].before], [1, 1, 'Live'])
 assert.equal((await look()).openElsewhere, undefined)
 await undo(later.id)
 assert.equal((await look()).openElsewhere.length, 1)
 // An address book takes several calls. "done" comes only when its clients are here too.
 const people = Array.from({ length: 60 }, (_, i) => `Shop ${i},Person,${i},person-${i}@shops.example`)
 const book = await upload('contacts', [['people.csv', ['Business,First,Last,E-mail', ...people, ''].join('\n')]], { from: 'Qwilr' }), columns = { company_name: 'Business', first_name: 'First', last_name: 'Last', email: 'E-mail' }
 assert.deepEqual(await apply(book, (await call('platter.movein.preview', { id: book, columns })).fingerprint, { columns }), { contacts: 60, companies: 60, clients: 60 })
 // Qwilr takes any word as a unit. Platter names the ones it knows, and the unit given by SKU replaces the word.
 const prices = 'Description,Quantity,Cost Per Item,Unit Name,RecurringFrequency\nOnline shop,1,7400.00,shop,\nCare plan,1,120.00,month,Monthly\n'
 const listed = await upload('catalog', [['prices.csv', prices]], { from: 'Qwilr' }), units = { 'ONLINE-SHOP': 'project' }
 assert.deepEqual((await call('platter.movein.preview', { id: listed })).unpriced.map(row => [row.sku, row.reason]), [['ONLINE-SHOP', 'Choose a catalog unit: hour, day, month, project or each, not shop']])
 const { fingerprint, priced } = await call('platter.movein.preview', { id: listed, units })
 assert.deepEqual(priced.map(row => [row.sku, row.unit, row.unitCents]), [['ONLINE-SHOP', 'project', 740000], ['CARE-PLAN', 'month', 12000]])
 assert.equal((await apply(listed, fingerprint, { units })).priced, 2)
 const again = await answer('platter.movein.upload', { kind: 'qwilr', filename: 'pages.pdf', size: 4, sha256: '0'.repeat(64), position: 0, base64: 'AAAAAA==', ...once() })
 assert.match(again.text, /is one CSV file/)
 assert.equal(mail.length, 0)
}
