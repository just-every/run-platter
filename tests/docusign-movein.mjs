import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { businessLab, letsSendsGo } from './business-lab.mjs'
import { mover, moverScopes } from './pandadoc-mover.mjs'

// An invented joiner's DocuSign account. The columns follow DocuSign's own description of its two reports.
const ids = { mill: '1B6F0C2E-0A11-4C55-9D10-2F6A1E7C0001', couple: '1B6F0C2E-0A11-4C55-9D10-2F6A1E7C0002', first: '1B6F0C2E-0A11-4C55-9D10-2F6A1E7C0003', second: '1B6F0C2E-0A11-4C55-9D10-2F6A1E7C0004', no: '1B6F0C2E-0A11-4C55-9D10-2F6A1E7C0005', late: '1B6F0C2E-0A11-4C55-9D10-2F6A1E7C0006' }
const csv = rows => '\uFEFF' + rows.map(row => row.map(cell => /[",]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell).join(',')).join('\r\n') + '\r\n'
const envelopeColumns = ['Envelope ID', 'Subject', 'Sender Name', 'Recipient Name', 'Sent On', 'Last Activity', 'Completed On', 'Completion Time (DD:HH:MM)', 'Status', 'Recipient Email', 'Expiration Date', 'Voided On', 'Voided Reason', 'Reason for Declining']
const envelopes = coupleDone => [envelopeColumns,
 [ids.mill, 'Complete with Docusign: Mill stairs.docx', 'Tom Reed', 'Mill Ltd', '7/3/2026 11:30:00 PM', '7/6/2026 9:00:00 AM', '7/6/2026 9:00:00 AM', '02:09:30', 'Completed', 'office@mill.example', '', '', '', ''],
 ...['Ann Lake', 'Bo Lake'].map((name, i) => [ids.couple, 'Complete with Docusign: Lake kitchen.docx', 'Tom Reed', name, '12/1/2026 10:00:00 AM', coupleDone ? '1/5/2027 8:00:00 AM' : '12/3/2026 10:00:00 AM', coupleDone ? '1/5/2027 8:00:00 AM' : '', '', coupleDone ? 'Completed' : 'Delivered', ['ann', 'bo'][i] + '@lake.example', '3/31/2027 10:00:00 AM', '', '', '']),
 [ids.first, 'Please DocuSign: Barn doors.docx', 'Tom Reed', 'Cy Barn', '11/20/2026 10:00:00 AM', '11/20/2026 10:00:00 AM', '', '', 'Sent', 'cy@barn.example', '3/20/2027 10:00:00 AM', '', '', ''],
 [ids.second, 'Please DocuSign: Barn doors.docx', 'Tom Reed', 'Cy Barn', '11/22/2026 10:00:00 AM', '11/22/2026 10:00:00 AM', '', '', 'Sent', 'cy@barn.example', '3/22/2027 10:00:00 AM', '', '', ''],
 [ids.no, 'Hatch, painted.docx', 'Tom Reed', 'Di Ford', '10/2/2026 10:00:00 AM', '10/4/2026 10:00:00 AM', '', '', 'Declined', 'di@ford.example', '', '', '', 'Too dear'],
 [ids.late, 'Porch.docx', 'Tom Reed', 'Ed Moor', '6/1/2026 10:00:00 AM', '9/29/2026 10:00:00 AM', '', '', 'Voided', 'ed@moor.example', '9/29/2026 10:00:00 AM', '9/29/2026 10:00:00 AM', 'Envelope has expired.', '']]
const people = [['Envelope ID', 'Subject', 'Status', 'Sender', 'Recipient Name', 'Recipient Email', 'Routing Order', 'Action', 'Completed On'],
 [ids.couple, 'Complete with Docusign: Lake kitchen.docx', 'Delivered', 'Tom Reed', 'Ann Lake', 'ann@lake.example', '1', 'Signed', '12/3/2026 10:00:00 AM'],
 [ids.couple, 'Complete with Docusign: Lake kitchen.docx', 'Delivered', '', 'Bo Lake', 'bo@lake.example', '1', 'Sent', '']]
async function pdf(id, certificate) {
 const file = await PDFDocument.create(), font = await file.embedFont(StandardFonts.Helvetica)
 file.addPage().drawText('Docusign Envelope ID: ' + id, { x: 40, y: 780, size: 8, font })
 if (certificate) file.addPage().drawText('Certificate Of Completion\nEnvelope Id: ' + id.replaceAll('-', ''), { x: 40, y: 700, size: 10, font })
 return file.save()
}

/** MIG-001: a company that signed in DocuSign brings its own reports: who has signed, what runs out when, and no invented amounts. */
export async function fromDocuSign(t) {
 const { h, settings, policy, agent, mail } = await businessLab(t)
 await settings({ display_name: 'Reed Joinery', timezone: 'Europe/London' })
 await policy([letsSendsGo, { id: 'all', class: '*', do: 'autonomous' }])
 await h.cmd('workspace.currency', { currency: 'GBP' })
 const { call, answer } = agent({ scopes: moverScopes }), { upload, apply, bring, undo } = mover(call)
 // Two envelopes share a title and a file name. Only the ID inside each PDF tells them apart.
 const signed = zipSync({ 'Mill stairs.pdf': await pdf(ids.mill, true) }), open = zipSync({ 'Lake kitchen.pdf': await pdf(ids.couple), 'a/Barn doors.pdf': await pdf(ids.second), 'b/Barn doors.pdf': await pdf(ids.first) })
 const files = done => [['Envelope Report.csv', csv(envelopes(done))], ['completed.zip', signed], ['open.zip', open]]

 // Without the report about people, nobody can say which of the two has signed, and nothing claims to.
 const alone = await upload('documents', files()), short = await call('platter.movein.preview', { id: alone })
 assert.ok(short.problems.some(problem => problem.code === 'who_signed_unknown'))

 // An address book saved with commas comes in like PandaDoc's own file with semicolons.
 const heading = ['email', 'first_name', 'last_name', 'company', 'phone', 'title', 'street_address', 'city', 'postal_code', 'country', 'state', 'notes']
 const book = await bring('contacts', [['contacts.csv', csv([heading, ['office@mill.example', 'May', 'Mill', 'Mill Ltd', '', '', '1 High Street, Rear', 'York', '', 'GB', '', 'Ring first; no post']])]])
 assert.deepEqual([book.preview.contacts, book.preview.clients.new, book.preview.problems], [1, 1, []])

 const notes = { [ids.mill]: 'Second half of GBP 4,000 due 15 January' }, whole = [...files(), ['Envelope Recipient Report.csv', csv(people)]]
 const { id, preview, here } = await bring('documents', whole, { notes })
 assert.deepEqual([preview.rows, preview.records, preview.chooseFor, preview.pdfs.notRead], [9, 6, [], []])
 assert.deepEqual(here, { signed: { documents: 1, withoutTotal: 1, amounts: {} }, open: { documents: 3, withoutTotal: 3, amounts: {} }, closed: { documents: 2, withoutTotal: 2, amounts: {} } })
 assert.ok(preview.problems.some(problem => problem.code === 'no_amounts')); assert.match(preview.problems.find(problem => problem.code === 'partly_signed').message, /Signed: Ann Lake\. Not yet: Bo Lake/)
 const records = async query => (await call('platter.movein.records', { query })).records
 const [kitchen] = await records('lake'), [mill] = await records('mill'), [porch] = await records('moor'), doors = await records('barn')
 assert.deepEqual(kitchen.recipients, [{ name: 'Ann Lake', email: 'ann@lake.example', signed: true }, { name: 'Bo Lake', email: 'bo@lake.example', signed: false }])
 assert.deepEqual([kitchen.title, kitchen.product, kitchen.state, kitchen.totalCents, kitchen.runsOut.on], ['Lake kitchen', 'DocuSign', 'open', null, '2027-03-31'])
 // 11:30 pm in London is still the third there. The certificate names the envelope without its dashes.
 assert.deepEqual([mill.sent, mill.note, mill.files[0].certificate], [{ at: '2026-07-03T22:30:00.000Z', on: '2026-07-03' }, notes[ids.mill], true])
 assert.deepEqual([porch.state, porch.status, porch.reason, porch.runsOut], ['closed', 'Voided', 'Envelope has expired.', undefined])
 assert.equal(new Set(doors.map(door => door.files[0].fileId)).size, 2)
 for (const door of doors) assert.match(Buffer.from((await call('platter.movein.file', { fileId: door.files[0].fileId })).base64, 'base64').toString('latin1').slice(0, 5), /%PDF/)
 // A no has no day in this report, and an envelope that ran out was voided for it. Neither is left out of the comparison.
 const autumn = await call('platter.movein.compare', { from: '2026-09-01', to: '2026-10-31' })
 const line = (answer, label) => answer.measures.find(row => row.label === label)?.old
 assert.deepEqual(['Declined in these days', 'Ran out in these days, with no answer yet'].map(label => line(autumn, label)), ['1 (1 with no day recorded)', '1'])

 // A newer Envelope Report alone does not say who has signed. Ann still has, so nobody asks her again.
 const newer = envelopes(false).map(row => row[0] === ids.couple ? row.with(5, '12/5/2026 10:00:00 AM') : row), again = await bring('documents', [['Envelope Report.csv', csv(newer)]])
 assert.match(again.preview.problems.find(problem => problem.code === 'who_signed_unknown').message, /earlier report: Ann Lake/)
 assert.deepEqual((await records('lake'))[0].recipients, [{ name: 'Ann Lake', email: 'ann@lake.example', signed: true }, { name: 'Bo Lake', email: 'bo@lake.example' }])
 await undo(again.id)

 // Bo signs. The same reports again bring one change and nothing twice.
 const later = await bring('documents', [['Envelope Report.csv', csv(envelopes(true))]])
 assert.deepEqual([later.preview.records, later.preview.unchangedRows], [1, 5])
 const status = await call('platter.movein.status', {})
 assert.deepEqual([status.here.retainedDocuments.signed.documents, status.openElsewhere.map(offer => offer.runsOut).sort()], [2, ['2027-03-20T10:00:00.000Z', '2027-03-22T10:00:00.000Z']])
 assert.equal(status.from, 'DocuSign', 'the report itself says which product it came from'); assert.match(status.cutover, /void/); assert.equal(mail.length, 0)
 await undo(later.id)
 assert.equal((await records('lake'))[0].state, 'open')

 // Ann said stop and her client record was erased. Only a one-way mark is left, and DocuSign's open envelope to her still says so.
 const { id: ann } = await h.cmd('client.save', { name: 'Ann Lake', email: 'ann@lake.example' })
 await h.cmd('client.stop', { email: 'ann@lake.example' })
 await h.cmd('client.erase', { id: ann, confirmName: 'Ann Lake' })
 const { here: counted, openElsewhere: marked } = await call('platter.movein.status', {})
 assert.deepEqual([counted.askedNotToBeEmailed, marked.filter(offer => offer.askedNotToBeEmailed).map(offer => offer.title)], [1, ['Lake kitchen']])

 // 3/4 could be March or April. With nothing to say which, no date is claimed.
 const unclear = await upload('documents', [['report.csv', csv([['Envelope ID', 'Subject', 'Recipient Name', 'Sent On', 'Status'], [ids.late.replace(/6$/, '7'), 'Gate.docx', 'Flo Hay', '3/4/2026 10:00:00 AM', 'Sent']])]])
 const gate = await call('platter.movein.preview', { id: unclear })
 assert.match(gate.problems.find(problem => problem.code === 'date_unreadable').message, /day or the month/)
 await apply(unclear, gate.fingerprint)
 assert.equal((await records('gate'))[0].sent, null)

 // The company adds what its own list says a job is worth. A later report without that column does not lose it.
 const shed = ids.late.replace(/6$/, '8'), columns = ['Envelope ID', 'Subject', 'Recipient Name', 'Recipient Email', 'Sent On', 'Status']
 const worth = await bring('documents', [['report.csv', csv([[...columns, 'Total', 'Total currency'], [shed, 'Shed.docx', 'Gil Ash', 'gil@ash.example', '12/30/2026 10:00:00 AM', 'Sent', '1,250.00', 'GBP']])]])
 assert.deepEqual(worth.here.open.amounts, { GBP: { documents: 1, cents: 125000 } })
 const since = await bring('documents', [['report.csv', csv([[...columns, 'Completed On'], [shed, 'Shed.docx', 'Gil Ash', 'gil@ash.example', '12/30/2026 10:00:00 AM', 'Completed', '1/3/2027 10:00:00 AM']])]])
 assert.deepEqual(since.here.signed.amounts, worth.here.open.amounts)
 // A report of a few days at the start of a month holds no day above 12. It has no readable date, and still says the later step.
 const loft = ids.late.replace(/6$/, '9'), week = [...columns, 'Last Activity', 'Expiration Date']
 await bring('documents', [['report.csv', csv([week, [loft, 'Loft.docx', 'Hal Orr', 'hal@orr.example', '12/10/2026 10:00:00 AM', 'Delivered', '12/12/2026 10:00:00 AM', '2/20/2027 10:00:00 AM']])]])
 const signedSince = await bring('documents', [['report.csv', csv([week, [loft, 'Loft.docx', 'Hal Orr', 'hal@orr.example', '12/10/2026 10:00:00 AM', 'Completed', '1/8/2027 10:00:00 AM', '2/8/2027 10:00:00 AM']])]])
 assert.ok(signedSince.preview.problems.some(problem => problem.code === 'date_unreadable'))
 assert.deepEqual([(await records('loft'))[0].state, (await records('loft'))[0].sent.on, (await call('platter.movein.status', {})).openElsewhere.some(offer => offer.title === 'Loft')], ['signed', '2026-12-10', false])
 // An old report found again later does not open it again.
 await bring('documents', [['report.csv', csv([week, [loft, 'Loft.docx', 'Hal Orr', 'hal@orr.example', '12/10/2026 10:00:00 AM', 'Sent', '12/10/2026 10:00:00 AM', '2/8/2027 10:00:00 AM']])]])
 assert.equal((await records('loft'))[0].state, 'signed')
 // An offer sent in October and signed in November is still told in October's comparison, whose lines add up to the first one.
 // A draft that carries a day and is thrown away later was never with a buyer.
 const roof = ids.late.replace(/6$/, 'a'), fence = ids.late.replace(/6$/, 'b')
 for (const [status, date] of [['Draft', '14'], ['Voided', '15']]) await bring('documents', [['report.csv', csv([week, [roof, 'Roof.docx', 'Ida Fen', 'ida@fen.example', '10/13/2026 10:00:00 AM', status, `10/${date}/2026 10:00:00 AM`, '']])]])
 await bring('documents', [['report.csv', csv([[...columns, 'Completed On'], [fence, 'Fence.docx', 'Joe Kerr', 'joe@kerr.example', '10/20/2026 10:00:00 AM', 'Completed', '11/14/2026 10:00:00 AM']])]])
 const october = await call('platter.movein.compare', { from: '2026-09-01', to: '2026-10-31' }), rows = october.measures.map(row => [row.label, parseInt(row.old ?? '')])
 assert.deepEqual([(await records('roof'))[0].sent, october.cases - autumn.cases], [null, 1])
 assert.match(line(october, 'Signed later'), /^1, by the last report brought in, whose newest change is from /); assert.match(october.headline, /signed in these days and 1 later/)
 assert.equal(rows.slice(2, rows.findIndex(([label]) => label.startsWith('Still open')) + 1).reduce((sum, [, n]) => sum + n, 0), rows[0][1])
 const broken = await upload('documents', [['report.csv', csv([['Envelope ID', 'Recipient Name'], ['1.2E+34', 'Flo Hay']])]])
 assert.match((await answer('platter.movein.preview', { id: broken })).text, /no whole Envelope ID/)
}
