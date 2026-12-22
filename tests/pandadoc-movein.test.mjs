import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { studio } from '../fixtures/business/pandadoc-studio.mjs'
import { businessLab, letsSendsGo } from './business-lab.mjs'
import { hash, mover, moverScopes, once } from './pandadoc-mover.mjs'

test('MIG-001 MIG-006 MIG-007 an agent moves a design agency from PandaDoc and runs its next week without a second offer', async t => {
 const s = await studio(), { h, settings, policy, agent, mail } = await businessLab(t)
 await settings({ display_name: s.company, timezone: s.timeZone })
 await policy([letsSendsGo, { id: 'all', class: '*', do: 'autonomous' }])
 const { call, answer } = agent({ scopes: moverScopes }), { upload, apply } = mover(call)

 // The currency is the owner's choice, made before the first price.
 await h.cmd('workspace.currency', { currency: s.currency })
 await call('platter.clients.stop', { emails: s.stopped, reason: 'On the studio’s own list', ...once() })

 const contacts = await upload('contacts', [['contacts.csv', s.files.contacts]]), first = await call('platter.movein.preview', { id: contacts })
 assert.equal(first.canApply, false)
 const people = { leaveOut: first.suggestedLeaveOut.map(entry => entry.line) }, reviewed = await call('platter.movein.preview', { id: contacts, ...people })
 assert.equal((await apply(contacts, reviewed.fingerprint, people)).clients, s.people.length)

 const catalog = await upload('catalog', [['catalog.csv', s.files.catalog]]), prices = { units: { HOURLY: 'hour', 'CARE-01': 'month' }, leaveUnpriced: ['OLD-LOGO'] }
 const priced = await call('platter.movein.preview', { id: catalog, ...prices })
 assert.deepEqual(priced.unpriced.map(item => item.sku), ['OLD-LOGO'])
 // Taken back while nothing uses it, then brought in again.
 await apply(catalog, priced.fingerprint, prices)
 assert.equal((await call('platter.movein.undo', { id: catalog, ...once() })).done, true)
 assert.equal((await call('platter.movein.status', {})).here.pricedItems, 0)
 const again = await upload('catalog', [['catalog.csv', s.files.catalog]])
 await apply(again, (await call('platter.movein.preview', { id: again, ...prices })).fingerprint, prices)

 const templates = await upload('templates', s.templates.map(template => [template.filename, template.bytes])), read = await call('platter.movein.preview', { id: templates })
 assert.deepEqual(read.templates.map(template => template.totalCents).sort(), s.templates.map(template => template.cents).sort())
 assert.ok(read.templates.every(template => template.lines.every(line => line.inPriceList)))
 await apply(templates, read.fingerprint)

 const half = s.halfSigned[0], halfId = s.open.find(document => document.title === half.title).id, notes = { [halfId]: half.signed + ' signed. Waiting for ' + half.waitingFor }
 const documents = await upload('documents', [['documents.csv', s.files.documents], ['completed.zip', s.files.signedZip], ['open.zip', s.files.openZip]])
 const report = await call('platter.movein.preview', { id: documents, notes })
 assert.deepEqual(report.chooseFor, [])
 const kept = await apply(documents, report.fingerprint, { notes }), waiting = s.open.filter(document => !document.status.startsWith('Waiting'))
 assert.deepEqual(kept.open.amounts.EUR, { documents: waiting.length, cents: waiting.reduce((sum, document) => sum + document.cents, 0) })
 const status = await call('platter.movein.status', {})
 assert.equal(status.openElsewhere.length, waiting.length)
 assert.deepEqual(status.paymentDueThere.map(offer => offer.title), [s.deposit.title])
 assert.equal(status.openElsewhere.find(offer => offer.documentId === halfId).note, notes[halfId])
 assert.equal(mail.length, 0)
 // Nobody knows what these offers first cost, so the count of first prices keeps them apart.
 const { firstPrice } = await agent({ scopes: ['proposals.read', 'reports.read'] }).call('platter.reports.first_sends', { firstSentFrom: '2020-01-01', firstSentTo: '2030-01-01' })
 assert.deepEqual([firstPrice.currencies, firstPrice.offers], [[], []])
 assert.ok(waiting.every(document => firstPrice.imported.documentIds.includes(document.id))); assert.equal(firstPrice.imported.count, firstPrice.imported.documentIds.length)

 // A signed agreement stays findable, and its certified PDF is the same bytes.
 const signed = (await call('platter.movein.records', { query: 'goncalves bakery', state: 'signed' })).records.find(record => record.files[0]?.certificate), file = await call('platter.movein.file', { fileId: signed.files[0].fileId })
 assert.equal(hash(Buffer.from(file.base64, 'base64')), file.sha256)

 // New work from a moved template: warned about the offer already out, refused for someone who said stop, sent to anyone else.
 const care = (await call('platter.templates.search', { query: 'website care' })).templates[0]
 const offer = async email => {
  const client = (await call('platter.proposals.search', { query: email })).clients[0]
  const draft = await call('platter.drafts.prepare_from_template', { clientId: client.id, templateId: care.id, templateVersion: care.version, depositPercent: 40, scope: 'Monthly website care', ...once() })
  await h.cmd('proposal.approve', { id: draft.id, revision: 1, version: draft.version })
  return { id: draft.id, revision: 1, version: draft.version + 1 }
 }
 const second = await offer(s.open[0].person.email), clash = await call('platter.deliveries.inspect', second)
 assert.deepEqual(clash.openElsewhere.map(open => open.title), [s.open[0].title])
 const refused = await offer(s.stopped[0])
 assert.match((await answer('platter.deliveries.inspect', refused)).text, /asked not to be emailed/)
 assert.equal((await h.send('/api/platter/command', { name: 'proposal.send', input: { id: refused.id, version: refused.version } }, h.owner)).status, 409)
 const fresh = await offer(s.people[30].email), look = await call('platter.deliveries.inspect', fresh)
 await call('platter.proposals.send', { ...fresh, digest: look.digest, ...once() })
 assert.deepEqual(mail.map(message => message.to), [[s.people[30].email]])

 // The half-signed offer completes in PandaDoc. Only what changed comes in, and it is no longer open.
 const now = Date.now(), later = s.reportAfter({ [half.title]: { status: 'Completed', dates: { completed: now } } })
 const pdf = await s.pdf({ ...s.open.find(document => document.title === half.title), status: 'Completed', dates: { completed: now } }, true)
 const change = await upload('documents', [['documents.csv', later], [half.title + '.pdf', pdf]]), changed = await call('platter.movein.preview', { id: change })
 assert.equal(changed.records, 1)
 await apply(change, changed.fingerprint)
 const finished = (await call('platter.movein.records', { query: half.title })).records
 assert.deepEqual([finished.length, finished[0].state, finished[0].note, finished[0].files[0].certificate], [1, 'signed', null, true])
 assert.equal((await call('platter.movein.status', {})).openElsewhere.length, waiting.length - 1)

 // Clients with a proposal stay, all of them, and the owner's page shows who asked for no email.
 assert.match((await answer('platter.movein.undo', { id: contacts, ...once() })).text, /Nothing was undone/)
 assert.equal((await call('platter.movein.status', {})).here.clients, s.people.length)
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 const page = await h.send('/app/clients', undefined, h.owner)
 assert.match(page.text, /Do not email/); assert.ok(page.text.includes(s.stopped[0]))
 // A person about to send sees the same warning on the proposal.
 const sending = await h.send('/app/proposal?id=' + second.id, undefined, h.owner)
 assert.match(sending.text, /still has an offer open in the product you moved from/)
})

test('MIG-007 PAY-001 a moved document takes no money or price change, and its deposit note ends when PandaDoc marks it paid', async t => {
 const s = await studio(), { h, settings, policy, agent } = await businessLab(t)
 await settings({ display_name: s.company, timezone: s.timeZone })
 await policy([letsSendsGo, { id: 'all', class: '*', do: 'autonomous' }])
 const { call, answer } = agent({ scopes: [...moverScopes, 'settlements.read', 'payments.record', 'payments.return', 'agreements.change'] }), { bring } = mover(call)
 const document = s.year[0], note = 'Deposit of EUR 360.00 still to be paid'
 const kept = async () => (await call('platter.movein.records', { query: document.title })).records.find(record => record.documentId === document.id)
 await bring('documents', [['documents.csv', s.files.documents]], { notes: { [document.id]: note } })
 assert.equal((await kept()).note, note)

 // Neither a moved document nor an id nothing has is a Platter agreement. The answer says so, and that nothing ran.
 const today = new Date().toISOString().slice(0, 10)
 for (const id of [document.id, randomUUID()]) {
  const about = { id, revision: 1, currency: 'EUR' }
  for (const [name, args] of [
   ['platter.agreements.change', { changeId: 'less', kind: 'cancelled', currentTotalCents: document.cents, newTotalCents: 0, agreedOn: today, agreedBy: 'Both', reason: 'Cancelled' }],
   ['platter.payments.record', { paymentId: 'in', amountCents: 100, method: 'wire', reference: 'in', receivedOn: today }],
   ['platter.payments.return', { returnId: 'out', paymentId: 'in', amountCents: 100, reason: 'Sent back', returnedOn: today }],
  ]) {
   const refused = await answer(name, { ...about, ...args, ...once() })
   assert.equal(refused.code, 'record_not_found', name + ': ' + refused.text)
   assert.match(refused.text, /nothing was recorded/)
  }
 }
 for (const table of ['p_agreement_changes', 'p_payment_records', 'p_refunds']) assert.equal(await h.db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'), 0)

 // The note was about money still to come, so it does not follow the document once it is paid there.
 await bring('documents', [['documents.csv', s.reportAfter({ [document.title]: { status: 'Paid', dates: { paid: Date.now() } } })]])
 const paid = await kept()
 assert.deepEqual([paid.status, paid.note], ['Paid', null])
})
