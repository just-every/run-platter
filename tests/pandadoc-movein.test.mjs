import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { studio } from '../fixtures/business/pandadoc-studio.mjs'
import { businessLab, letsSendsGo } from './business-lab.mjs'
import { byHand, november, stopped } from '../fixtures/business/pandadoc-november.mjs'
import { fromDocuSign } from './docusign-movein.mjs'
import { hash, mover, moverScopes, once } from './pandadoc-mover.mjs'
import { fromQwilr } from './qwilr-movein.mjs'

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
 assert.deepEqual([status.newOffers.closeAfterDays, status.newOffers.email], [60, 'on'])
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

test('MIG-001 an owner sees what last month would have looked like here, against a table made by hand, and nothing moves', async t => {
 const { h, settings, policy, agent, mail, origin } = await businessLab(t, { provider: 'none' }), files = await november()
 await settings({ display_name: 'Lark Joinery', timezone: 'Europe/Lisbon' })
 await policy([letsSendsGo, { id: 'all', class: '*', do: 'autonomous' }])
 await h.cmd('workspace.currency', { currency: 'EUR' })
 await h.cmd('workspace.defaults', { version: 0, expiryDays: 30 })
 const { call, answer } = agent({ scopes: moverScopes }), month = { from: '2026-11-01', to: '2026-11-30' }
 // What the first offers from here will do is said where a move starts.
 const { newOffers } = await call('platter.movein.status', {})
 assert.deepEqual([newOffers.closeAfterDays, newOffers.email], [30, 'off'])
 assert.match(newOffers.closingDays, /Settings.*Workspace defaults.*start of that day/)
 const none = await call('platter.movein.compare', month)
 assert.match(none.headline, /^No history from the old service is here yet/); assert.deepEqual([none.cases, none.measures, none.examples], [0, [], []])

 await call('platter.clients.stop', { emails: [stopped], ...once() })
 await mover(call).bring('documents', [['documents.csv', files.report], ['documents.zip', files.zip]])
 // The owner finishes the one-time set-up, so the page opens for them.
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 // Every row of every table, but for the agent door's own log of who called it.
 const doorLog = ['p_audit', 'agent_door_agents', 'agent_door_audit', 'agent_door_relay', 'agent_door_usage']
 const rows = async () => {
  const names = (await h.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results.map(row => row.name).filter(name => !doorLog.includes(name))
  return Object.fromEntries(await Promise.all(names.map(async name => [name, hash(JSON.stringify((await h.db.prepare(`SELECT * FROM "${name}"`).all()).results))])))
 }
 const before = await rows(), shown = await call('platter.movein.compare', month)
 assert.deepEqual([shown.schema, shown.basis, shown.period, shown.cases], ['rer-switch-preview/1', 'replay', { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' }, byHand.cases])
 assert.deepEqual(Object.fromEntries(shown.measures.map(row => [row.label, [row.old, row.new, row.better]])), byHand.measures)
 const example = name => shown.examples.filter(row => row.url.endsWith('#case-' + files.id(name)))
 assert.deepEqual(example('staircase').map(row => [row.old, row.new, row.better]), [['Signed on 2026-11-20', 'Closed on 2026-11-09, before the signature', 'old']])
 assert.match(example('porch')[0].new, /^2 more emails .*2026-11-11, 2026-11-15$/)
 assert.deepEqual(example('repair').map(row => [row.old, row.new]), [['€83.32', '€83.33']])
 assert.equal(example('bench')[0].new, 'Closed on 2026-11-14 with no answer')
 assert.deepEqual(example('pergola').map(row => [row.old, row.new, row.better]), [['Ran out on 2026-11-08 and was opened again, signed on 2026-11-18', 'Closed on 2026-11-08, and would have had to be opened again here too', 'same']])
 assert.deepEqual(example('arbour').map(row => [row.old, row.new]), [['Ran out on 2026-11-15 and was sent again on 2026-11-17', null]])
 assert.ok(shown.examples.length <= 12 && shown.not_compared.length <= 6)
 assert.match(shown.headline, /1 offer could not have been made here in its currency, 1 signature worth €2,000\.00 would have come after the offer closed, unless changed and sent again on the way/)
 assert.match(shown.headline, /9 reminder emails would have gone if a person had said yes to all of them, and more for an offer changed on the way/)
 const unknown = shown.not_compared.join('\n')
 assert.match(unknown, /at most 3 reminders for each, 2, 5, 9 days after sending, weekends too/)
 assert.match(unknown, /the do-not-email list here holds 1 person, and the export does not say who else asked for no email/)
 assert.match(unknown, /for 1, its PDF adds tax, which Platter works out from the rates its owner sets/)
 assert.match(unknown, /for 1, a line of its PDF names a price that repeats/)
 // Nobody is named, and nothing a buyer or the old service wrote is repeated.
 assert.doesNotMatch(JSON.stringify(shown), /Buyer|@|Job |In limbo|last Tuesday/)

 // The owner's own page shows every offer behind it. Signed out, it asks for a sign-in.
 const path = shown.url.slice(origin.length), page = await h.send(path, undefined, h.owner)
 assert.equal(page.status, 200); assert.equal(page.text.match(/id="case-/g).length, byHand.cases); assert.match(page.text, /Job staircase/)
 assert.doesNotMatch((await h.send(path)).text, /Job staircase/)

 // A month with no offer is not a month without history, and days after the report are unknown.
 const empty = await call('platter.movein.compare', { from: '2026-05-01', to: '2026-05-31' })
 assert.deepEqual([empty.cases, empty.headline, empty.measures[0].old], [0, 'The imported report shows no offer with a buyer between 2026-05-01 and 2026-05-31.', '0'])
 assert.match((await call('platter.movein.compare', { from: '2026-12-15', to: '2026-12-16' })).headline, /stops on 2026-12-10, so nothing is known/)
 assert.match((await answer('platter.movein.compare', { from: '2026-11-30', to: '2026-11-01' })).text, /from is after to/)
 assert.deepEqual(await rows(), before)
 assert.equal(mail.length, 0)
})

test('MIG-001 MIG-002 MIG-004 MIG-006 an agent brings a company over from Qwilr, DocuSign or Proposify with the files as they are', async t => {
 await fromQwilr(t)
 await fromDocuSign(t)
 const { settings, policy, agent, mail } = await businessLab(t)
 await settings({ display_name: 'Larch Studio', timezone: 'America/New_York' })
 await policy([letsSendsGo, { id: 'all', class: '*', do: 'autonomous' }])
 const { call, answer } = agent({ scopes: moverScopes }), { upload, apply } = mover(call), from = { from: 'Proposify' }
 const pdf = async lines => { const doc = await PDFDocument.create(), page = doc.addPage(), font = await doc.embedFont(StandardFonts.Helvetica); lines.forEach((text, i) => page.drawText(text, { x: 40, y: 700 - i * 20, size: 11, font })); return Buffer.from(await doc.save()) }

 // The fee file has no SKU, one price written with a comma and one fee charged each month.
 const fees = await upload('catalog', [['fees.csv', 'Name,Price,Quantity,Description,Type,Optional for clients,Adjustable,Tags\nWebsite build,"6,900.00",1,<p>All <b>pages</b></p>,Fixed,No,No,web\nWebsite care,180.00,1,,Monthly,No,No,\nDomain,96.00,1,,Annually,No,No,\nRetainer,500.00,1,,Recurring,No,No,\n']], from)
 const priced = await call('platter.movein.preview', { id: fees })
 assert.ok(!priced.warnings.some(({ code }) => code === 'price_needs_review'), JSON.stringify(priced.warnings))
 assert.deepEqual(priced.priced.map(({ sku, unitCents, every }) => [sku, unitCents, every]), [['WEBSITE-BUILD', 690000, 'one-off'], ['WEBSITE-CARE', 18000, 'monthly'], ['DOMAIN', 9600, 'annual']])
 // The file does not say how often a fee called Recurring is charged, so it is not sold as if it were charged once.
 assert.deepEqual(priced.unpriced.map(({ sku }) => sku), ['RETAINER'])
 await apply(fees, priced.fingerprint)
 const people = await upload('contacts', [['book.csv', 'Given,Family,Firm,Mail\nAda,Marsh,Marsh Tiles,ada@example.com\nBen,Cole,Cole Joinery,ben@example.com\n']], from)
 assert.deepEqual((await call('platter.movein.preview', { id: people })).files[0].columns, ['Given', 'Family', 'Firm', 'Mail'])
 const book = { columns: { first_name: 'Given', last_name: 'Family', company_name: 'Firm', email: 'Mail' } }
 assert.equal((await apply(people, (await call('platter.movein.preview', { id: people, ...book })).fingerprint, book)).clients, 2)

 const heading = 'Document,Stage,Client,Contact,Contact email,Value,Created,Sent,Due date,Closed\n'
 const open = 'Rebrand,Viewed,Marsh Tiles,Ada Marsh,ada@example.com,"$5,200.00",03/04/2026,03/05/2026,04/03/2026,\n'
 const rest = 'Site,Won,Cole Joinery,Ben Cole,ben@example.com,"$1,000.00",01/02/2026,01/03/2026,,01/09/2026\nSite,Awaiting Payment,Marsh Tiles,Ada Marsh,ada@example.com,"$2,000.00",01/02/2026,01/03/2026,,01/10/2026\nPoster,Lost,Marsh Tiles,Ada Marsh,ada@example.com,$90.00,01/02/2026,01/03/2026,,01/11/2026\nIdea,Draft,,,,,02/02/2026,,,\nSign,Paused,Cole Joinery,Ben Cole,ben@example.com,$70.00,02/02/2026,,,\n'
 const how = { columns: { title: 'Document', status: 'Stage', client: 'Client', contact: 'Contact', email: 'Contact email', total: 'Value', created: 'Created', sent: 'Sent', due: 'Due date', closed: 'Closed' }, currency: 'USD' }
 const signed = [['Site.pdf', await pdf(['Site', 'Total $2,000.00', 'Signed by: Ada Marsh', 'ada@example.com'])], ['Site (1).pdf', await pdf(['Site', 'Total $1,000.00', 'ben@example.com'])]]
 const first = await upload('documents', [['table.csv', heading + open + rest], ...signed], from)
 // Nobody has said yet what the columns hold, so nothing can be imported from them.
 assert.equal((await call('platter.movein.preview', { id: first })).canApply, false)
 assert.ok((await call('platter.movein.preview', { id: first, ...how })).problems.some(problem => problem.code === 'date_unreadable'))
 const review = { ...how, dateOrder: 'month-day-year' }, preview = await call('platter.movein.preview', { id: first, ...review })
 assert.deepEqual(preview.problems.map(problem => [problem.title, problem.code]).sort(), [['Rebrand', 'open_without_pdf'], ['Sign', 'unknown_status'], ['Site', 'signed_without_signature']])
 // The table prints no document id, so the preview gives the ones a note is needed for.
 const due = preview.unfinishedThere.find(offer => offer.status === 'Awaiting Payment'), notes = { [due.documentId]: 'Deposit of $800.00 still to be paid there' }
 assert.deepEqual(preview.unfinishedThere.map(offer => offer.title).sort(), ['Rebrand', 'Sign', 'Site'])
 const kept = await apply(first, (await call('platter.movein.preview', { id: first, ...review, notes })).fingerprint, { ...review, notes })
 assert.deepEqual([kept.signed.amounts.USD.cents, kept.open.amounts.USD.cents, kept.unknown.amounts.USD.cents, kept.closed.documents, kept.draft.withoutTotal], [300000, 520000, 7000, 1, 1])
 const status = await call('platter.movein.status', {})
 assert.deepEqual(status.openElsewhere.map(offer => [offer.title, offer.openUntil ?? null]), [['Rebrand', '2026-04-03'], ['Sign', null]])
 assert.deepEqual(status.paymentDueThere.map(offer => [offer.title, offer.client, offer.totalCents, offer.note]), [['Site', 'Marsh Tiles', 200000, notes[due.documentId]]])
 assert.match(status.cutover, /finish in Proposify.*To go back to Proposify, start new offers there again/)
 // The same comparison reads this product's words: Won is signed, and Lost is a no.
 const month = await call('platter.movein.compare', { from: '2026-01-01', to: '2026-01-31' })
 assert.deepEqual([month.cases, ...['Signed in these days', 'Declined in these days'].map(label => month.measures.find(row => row.label === label).old)], [3, '2', '1'])
 // January is January in New York.
 assert.deepEqual(month.period, { from: '2026-01-01T05:00:00.000Z', to: '2026-02-01T05:00:00.000Z' }); assert.match(month.headline, /between 2026-01-01 and 2026-01-31/)
 // The table gives days without a time. All three went out on 3 January in New York, so their reminders count from there.
 assert.match(month.measures.find(row => row.label.startsWith('Reminder emails')).new, /^6: 2026-01-05 ×3, 2026-01-08 ×3;/)
 const found = await call('platter.movein.records', { query: 'marsh', state: 'signed' })
 assert.deepEqual([found.count, found.records[0].files[0].filename, found.records[0].sent.on], [1, 'Site.pdf', '2026-01-03'])

 // The deposit was paid there. The note about it ends with the status, and the preview says so before the import.
 const won = await upload('documents', [['table.csv', heading + open + rest.replace('Awaiting Payment', 'Won')]], from), ended = (await call('platter.movein.preview', { id: won, ...review })).problems.filter(problem => problem.code === 'note_ended')
 assert.equal(ended.length, 1)
 assert.match(ended[0].message, new RegExp(`Deposit of \\$800\\.00 still to be paid there.*${due.documentId}`))

 // Signed there since: the same table again brings only that row, and the offer is no longer open.
 const later = await upload('documents', [['table.csv', heading + open.replace('Viewed', 'Won') + rest]], from), change = await call('platter.movein.preview', { id: later, ...review })
 assert.equal(change.records, 1)
 await apply(later, change.fingerprint, review)
 // Ben asked for no email. The old product does not know, so its open offer to him says so.
 await call('platter.clients.stop', { emails: ['ben@example.com'], ...once() })
 for (const offers of [(await call('platter.movein.status', {})).openElsewhere, (await call('platter.proposals.overview', {})).openElsewhere.offers.filter(offer => offer.title === 'Sign')]) assert.deepEqual(offers.map(offer => [offer.title, offer.askedNotToBeEmailed]), [['Sign', true]])
 assert.match((await answer('platter.movein.upload', { id: later, ...from, from: 'PandaDoc', filename: 'x.csv', size: 1, sha256: hash('x'), position: 0, base64: 'eA==', ...once() })).text, /is from Proposify/)
 // A table that prints no email. One amount is in euros, and two documents share a title, so their PDFs share a file name.
 const plainHow = { columns: { title: 'Document', status: 'Stage', client: 'Client', contact: 'Contact', total: 'Value', created: 'Created' }, currency: 'USD', dateOrder: 'month-day-year' }
 const plainTable = (name, stage = 'Sent') => 'Document,Client,Contact,Stage,Value,Created\nMenu,Marsh Tiles,Ada Marsh,Won,$300.00,03/01/2026\nMenu,Cole Joinery,Ben Cole,Won,$300.00,03/01/2026\nVitrine,Cole Joinery,Ben Cole,Sent,"€4,800.00",03/02/2026\n' + `${name},Marsh Tiles,Ada Marsh,${stage},$700.00,03/03/2026\n`
 const menus = [['Menu.pdf', await pdf(['Menu', 'for Cole Joinery', 'Signed by: B. C.'])], ['Menu (1).pdf', await pdf(['Menu', 'for Marsh Tiles', 'Signed by: A. M.'])]]
 const plain = async (table, pdfs = [], extra = {}) => { const id = await upload('documents', [['plain.csv', table], ...pdfs], from), given = { ...plainHow, ...extra }, seen = await call('platter.movein.preview', { id, ...given }); assert.deepEqual(seen.chooseFor, []); if (!seen.problems.some(problem => problem.code === 'not_in_this_report' && problem.message.includes('sameAs'))) await apply(id, seen.fingerprint, given); return { id, ...seen } }
 const fresh = await plain(plainTable('Clinic'), menus)
 assert.deepEqual(fresh.totals.open.amounts, { USD: { documents: 1, cents: 70000 }, EUR: { documents: 1, cents: 480000 } })
 assert.deepEqual((await call('platter.movein.records', { query: 'menu cole' })).records.map(row => row.files[0].filename), ['Menu.pdf'])
 // Ben asked for no email. This table names him without his address.
 const there = async () => (await call('platter.movein.status', {})).openElsewhere.filter(offer => offer.title !== 'Sign').map(offer => [offer.title, offer.askedNotToBeEmailed ?? false])
 assert.deepEqual(await there(), [['Clinic', false], ['Vitrine', true]])
 // Ada's colleague is offered something else. The open offer to Ada at the same company is named.
 const colleague = await call('platter.clients.create', { name: 'Marsh Tiles', email: 'cy@example.com', ...once() })
 const beside = await call('platter.drafts.prepare', { clientId: colleague.id, title: 'Poster', scope: 'One poster', depositPercent: 0, packages: [{ id: 'one', label: 'Poster', price: '90.00' }], ...once() })
 assert.deepEqual(beside.openElsewhere.map(offer => [offer.title, offer.matchedBy]), [['Clinic', 'name']])
 // Renamed there, it would count twice. The next table says what is missing, and later ones remember the answer.
 const renamed = await plain(plainTable('Clinic and booking')), sameAs = JSON.parse(renamed.problems.find(problem => problem.title === 'Clinic').message.match(/\{.*\}/)[0])
 await apply(renamed.id, (await call('platter.movein.preview', { id: renamed.id, ...plainHow, sameAs })).fingerprint, { ...plainHow, sameAs })
 assert.deepEqual(await there(), [['Clinic and booking', false], ['Vitrine', true]])
 await plain(plainTable('Clinic and booking', 'Won'))
 assert.deepEqual(await there(), [['Vitrine', true]])
 assert.equal(mail.length, 0)
})
