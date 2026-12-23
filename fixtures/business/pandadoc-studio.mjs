// An invented design agency leaving PandaDoc, written as the files PandaDoc hands over. Nobody here is real.
// Run it again:  node fixtures/business/pandadoc-studio.mjs OUTPUT_DIRECTORY [YYYY-MM-DD]
//
// What each file rests on (read December 2026):
//  contacts.csv   Support exports contacts; semicolons and these columns. support.pandadoc.com/en/articles/9715026
//  catalog.csv    Catalog > Export, all default and custom columns.        support.pandadoc.com/en/articles/9714700
//  documents.csv  Reports > Data analytics, the full CSV report, UTC+0.    support.pandadoc.com/en/articles/9714828
//  *.zip          Documents > select > Download, PDFs only.                support.pandadoc.com/en/articles/9714835
//  templates/     File > Download > Microsoft Word, one at a time.         support.pandadoc.com/en/articles/15049034
//  settings.json  Auto reminders and payment reminders, copied by hand.    support.pandadoc.com/en/articles/9714663
// Not documented, so assumed: the date text in the report, how a recipient is written in its cell, PDF names in the ZIP.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const DAY = 86_400_000
const code = (kind, n) => createHash('sha256').update(kind + n).digest('base64url').replace(/[-_]/g, 'x').slice(0, 22)
const pad = n => String(n).padStart(2, '0')
const utc = at => at === undefined ? '' : new Date(at).toISOString().slice(0, 19).replace('T', ' ')
const amount = cents => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })
export const csv = (rows, mark) => rows.map(row => row.map(cell => /["\r\n]/.test(cell = String(cell ?? '')) || cell.includes(mark) ? '"' + cell.replaceAll('"', '""') + '"' : cell).join(mark)).join('\r\n') + '\r\n'

export const reportColumns = ['Workspace', 'User name', 'User email', 'Document name', 'Template name', 'Template folder', 'Document recipients', 'Document status', ...['Created', 'Updated', 'Approved', 'Sent', 'Viewed', 'Completed', 'Paid', 'Expired', 'Declined', 'Removed'].map(word => word + ' date (UTC+0)'),
 'Total', 'Paid', 'Total currency', 'Time to sent (seconds)', 'Time to view (seconds)', 'Time to complete (seconds)', 'Viewed to completed (seconds)', 'Status changed manually', 'Signed in person', 'Document URL']

const first = ['Inês', 'João', 'Beatriz', 'Zoë', 'François', 'Søren', 'María', 'Jürgen', 'Chloé', 'Tomás', 'Ana', 'Núria', 'Liam', 'Aoife', 'Björn']
const last = ['Gonçalves', 'Álvarez', "O'Brien", 'Müller', 'Lefèvre', 'Østergaard', 'da Conceição', 'Nuñez', 'Smith-Hall', 'Correia', 'Sá', 'Duarte']
const trades = ['Bakery', 'Café', 'Architects', 'Dental', 'Vineyard', 'Cycles', 'Books', 'Ceramics', 'Hotel', 'Theatre', 'Foods', 'Legal']

export async function studio(now = Date.now()) {
 const today = Math.floor(now / DAY) * DAY, ago = (days, hours = 10, minutes = 0) => today - days * DAY + hours * 3_600_000 + minutes * 60_000
 const people = Array.from({ length: 180 }, (_, i) => {
  const company = `${last[(i * 5) % 12].replace(/^da /, '')} ${trades[i % 12]}${i >= 60 ? ' ' + (Math.floor(i / 60) + 1) : ''}`
  return { first: first[i % 15], last: last[(i * 7 + Math.floor(i / 15)) % 12], company, email: `contact${pad(i + 1)}@client-${i + 1}.example`, phone: i % 9 ? `+351 21 555 0${String(100 + i)}` : '' }
 })
 const name = person => person.first + ' ' + person.last
 const contact = (p, extra = {}) => ({ email: p.email, first_name: p.first, last_name: p.last, company: p.company, phone: p.phone, title: '', street_address: '', city: 'Lisboa', postal_code: '1200-001', country: 'PT', state: '', ...extra })
 const contacts = people.map(p => contact(p))
 contacts[6].company = 'Conceição; Filhos & Cª'
 // The same people again, as years of CRM syncs leave them, and three rows nobody can write to.
 const mess = [contact(people[0], { email: people[0].email.toUpperCase(), phone: '' }), contact(people[17], { email: ' ' + people[17].email }), contact(people[40], { company: people[40].company + ' Lda' }), contact(people[99]),
  contact(people[3], { email: '', first_name: 'Old', last_name: 'Reception' }), contact(people[4], { email: 'no-reply@', first_name: 'Test', last_name: 'Test' }), contact(people[5], { email: '', first_name: '', last_name: '', company: 'Imported 2019' })]
 const contactColumns = ['email', 'first_name', 'last_name', 'company', 'phone', 'title', 'street_address', 'city', 'postal_code', 'country', 'state']
 const contactsCsv = '\ufeff' + csv([contactColumns, ...[...contacts, ...mess].map(row => contactColumns.map(key => row[key]))], ';')

 const services = [['BRAND-01', 'Brand discovery workshop', 120000], ['BRAND-02', 'Logo and visual identity', 480000], ['WEB-01', 'Website design, per page', 65000], ['WEB-02', 'Website build', 720000], ['CARE-01', 'Website care', 18000, 'Monthly'], ['PRINT-01', 'Menu design', 45000],
  ['PHOTO-01', 'Photography half day', 60000], ['PHOTO-02', 'Photography full day', 105000], ['COPY-01', 'Copywriting, per page', 9500], ['SIGN-01', 'Shop sign artwork', 38000], ['SOCIAL-01', 'Social media kit', 52000], ['HOURLY', 'Design hour', 8500]]
 const catalogColumns = ['Name', 'SKU', 'Type', 'SKUs_in_bundle', 'Category', 'Price', 'Cost', 'Currency', 'Description', 'Images', 'Billing_frequency', 'Internal note']
 const catalog = services.map(([sku, title, cents, every], i) => [title, sku, 'regular', '', 'Services/' + sku.split('-')[0], (cents / 100).toFixed(2), (cents / 250).toFixed(2), 'EUR', i % 3 ? `${title} as agreed.` : `<p>${title}, <b>two rounds</b> of changes.</p>`, sku === 'SIGN-01' ? 'https://images.example/sign.png' : '', every ?? '', i ? '' : 'Ask Rita first'])
 catalog.push(['Café opening pack', 'PACK-01', 'bundle', 'BRAND-02:1,PRINT-01:2', 'Packages', '5200.00', '2000.00', 'EUR', 'Identity and two menus.', '', '', ''])
 catalog.push(['Logo (2019 price)', 'OLD-LOGO', 'regular', '', 'Archive', '900', '0', 'USD', '', '', '', 'Do not use'])

 const documents = []
 const add = (status, title, person, cents, dates, extra = {}) => documents.push({ id: code('document', documents.length), status, title, person, cents, currency: 'EUR', dates, ...extra })
 const jobs = ['Brand identity', 'Website redesign', 'Menu design', 'Photography', 'Shop signage', 'Social media kit']
 for (let i = 0; i < 60; i++) {
  const sent = ago(358 - i * 6, 9, i), viewed = sent + 5_400_000, completed = sent + (2 + i % 4) * DAY
  add(i % 6 === 5 ? 'Paid' : 'Completed', `${jobs[i % 6]} for ${people[i].company}`, people[i], 90_000 + i * 12_345, { created: sent - DAY, sent, viewed, completed, ...(i % 6 === 5 ? { paid: completed + DAY } : {}) })
 }
 // Two agreements share a name. One closed just before midnight UTC, when Lisbon in summer is already on the next day.
 documents[20].title = documents[21].title = 'Website care 2026'
 const summer = Date.UTC(new Date(now).getUTCFullYear(), 7, 31, 23, 40)
 documents[30].dates.completed = summer > now ? summer - 365 * DAY : summer
 // Signed on paper and closed by hand, so PandaDoc made no certificate.
 documents[12].manual = true
 const offers = [['Viewed', 4, 2], ['Sent', 1, 0], ['Viewed', 9, 1], ['Viewed', 12, 0, { signedBy: 1 }], ['Viewed', 6, 3, { signedBy: 1 }], ['Sent', 3, 0], ['Viewed', 20, 5], ['Viewed', 2, 1], ['Waiting for payment', 8, 2, { due: 3 }]]
 for (const [i, [status, days, opened, extra]] of offers.entries()) {
  const person = people[100 + i], sent = ago(days, 15), signed = status.startsWith('Waiting')
  add(status, `${['Rebrand', 'Autumn campaign', 'Packaging', 'New website', 'Hotel signage', 'Annual report', 'Wine labels', 'Book covers', 'Theatre season'][i]} for ${person.company}`, person, 240_000 + i * 55_000,
   { created: sent - DAY, sent, ...(opened || signed || status === 'Viewed' ? { viewed: sent + 7_200_000 } : {}), ...(signed ? { completed: undefined } : {}) },
   { ...(extra?.signedBy ? { second: people[120 + i] } : {}), ...(extra?.due ? { depositCents: 272_000, depositDue: new Date(today + extra.due * DAY).toISOString().slice(0, 10) } : {}) })
 }
 for (let i = 0; i < 6; i++) add('Expired', `${jobs[i]} quote`, people[130 + i], 70_000 + i * 1000, { created: ago(200 - i), sent: ago(199 - i), expired: ago(169 - i) })
 for (let i = 0; i < 4; i++) add('Draft', `Draft ${jobs[i]}`, i ? people[140 + i] : null, i ? 50_000 : null, { created: ago(30 - i) })
 for (let i = 0; i < 3; i++) add('Declined', `${jobs[i]} offer`, people[150 + i], 81_000, { created: ago(90), sent: ago(89), viewed: ago(88), declined: ago(80) })
 add('Scheduled', 'Spring lookbook', people[160], 150_000, { created: ago(1) })
 add('Completed', 'Logo, first version', people[161], 90_000, { created: ago(1500), sent: ago(1499), completed: ago(1490) }, { currency: 'USD' })

 const seconds = (from, to) => from === undefined || to === undefined ? '' : Math.round((to - from) / 1000)
 const recipient = (person, i) => i % 10 === 7 ? name(person) : `${name(person)} (${person.email})`
 const reportRow = (d, i) => {
  const at = d.dates, updated = Math.max(...Object.values(at).filter(Boolean))
  return ['Maré Studio', 'Rita Maré', 'rita@mare-studio.example', d.title, '', '', [d.person, d.second].filter(Boolean).map(p => recipient(p, i)).join(', '), d.status, utc(at.created), utc(updated), '', utc(at.sent), utc(at.viewed), utc(at.completed), utc(at.paid), utc(at.expired), utc(at.declined), '',
   d.cents === null ? '' : amount(d.cents), at.paid ? amount(d.cents) : '0.00', d.currency, seconds(at.created, at.sent), seconds(at.sent, at.viewed), seconds(at.sent, at.completed), seconds(at.viewed, at.completed), d.manual ? 'Yes' : 'No', 'No', `https://app.pandadoc.com/a/#/documents/${d.id}`]
 }
 const report = list => '\ufeff' + csv([reportColumns, ...list.map(d => reportRow(d, documents.indexOf(d)))], ',')
 // A row that appears twice, as it does when two report pages overlap.
 const documentsCsv = report([...documents, documents[3]])

 const pdf = async (d, signed) => {
  const file = await PDFDocument.create(), font = await file.embedFont(StandardFonts.Helvetica)
  file.setTitle(d.title); file.setCreationDate(new Date(now)); file.setModificationDate(new Date(now))
  const write = lines => { const page = file.addPage(); lines.forEach((line, i) => page.drawText(line, { x: 48, y: 780 - i * 20, size: 11, font })) }
  write([d.title, 'Prepared by Maré Studio', 'Prepared for ' + name(d.person) + ', ' + d.person.email, `Total ${d.currency} ${amount(d.cents)}`, ...(d.depositCents ? [`Deposit ${d.currency} ${amount(d.depositCents)}, due ${d.depositDue}`] : [])])
  // The studio's own closing page. Every proposal has it, signed or not.
  write(['Signature page', 'Signed for the client:', ...(d.second ? [name(d.person) + ' signed. Waiting for ' + name(d.second)] : [])])
  if (signed) write(['Signature Certificate', 'Reference number: ' + d.id, `${name(d.person)}  ${d.person.email}`, 'Signed ' + utc(d.dates.completed ?? d.dates.viewed) + ' UTC'])
  return Buffer.from(await file.save({ useObjectStreams: false }))
 }
 const zip = async (list, signed) => {
  const files = {}
  for (const d of list) {
   const stem = d.title.replace(/[/:]/g, '_').normalize('NFD')
   let filename = stem + '.pdf'
   for (let n = 1; files[filename]; n++) filename = `${stem} (${n}).pdf`
   files[filename] = [await pdf(d, signed && !d.manual), { mtime: new Date(Date.UTC(2026, 0, 1)) }]
  }
  return Buffer.from(zipSync(files))
 }
 const year = documents.slice(0, 60), open = documents.slice(60, 69)

 const xml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
 const paragraph = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`
 const table = rows => `<w:tbl>${rows.map(row => `<w:tr>${row.map(cell => `<w:tc>${paragraph(cell)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
 const word = body => Buffer.from(zipSync(Object.fromEntries(Object.entries({
  '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
 }).map(([path, text]) => [path, [strToU8(text), { mtime: new Date(Date.UTC(2026, 0, 1)) }]]))))
 const templates = services.map(([sku, title, cents], i) => {
  const quantity = 1 + i % 3
  // The care template came from a Portuguese colleague and writes money the Portuguese way.
  const money = value => i === 4 ? (value / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 }) + ' €' : '€' + amount(value)
  return { filename: `${title.replace(/[,/]/g, '')} – proposal.docx`, sku, quantity, cents: cents * quantity,
   bytes: word(paragraph(title, 'Heading1') + paragraph(`Prepared for [Client.FirstName] at [Client.Company].`) + paragraph('What you get', 'Heading2') + paragraph('Two rounds of changes and final files.') + table([['Name', 'SKU', 'Price', 'QTY', 'Subtotal'], [title, sku, money(cents), String(quantity), money(cents * quantity)]]) + paragraph('Terms', 'Heading2') + paragraph('40% deposit on signing. Balance in 14 days.')) }
 })

 const stopped = [people[9].email, people[104].email, 'press@former-client.example']
 return {
  now, company: 'Maré Studio', timeZone: 'Europe/Lisbon', currency: 'EUR', people, documents, open, year, templates, services, stopped,
  files: { contacts: contactsCsv, catalog: '\ufeff' + csv([catalogColumns, ...catalog], ','), documents: documentsCsv, signedZip: await zip(year, true), openZip: await zip(open, false) },
  /** The same report, exported again after something happened to these documents. */
  reportAfter(changes) {
   return report(documents.map(d => changes[d.title] ? { ...d, ...changes[d.title], dates: { ...d.dates, ...changes[d.title].dates } } : d))
  },
  pdf,
  settings: { autoReminders: { firstAfterDays: 5, repeatEveryDays: 5, on: true }, paymentReminders: { beforeDays: 3, onDueDate: true, afterDays: [7, 14, 21, 28] }, defaultDepositPercent: 40, expiry: 'never' },
  // Kept outside PandaDoc, because PandaDoc has no field for any of it.
  habits: ['Monday: Rita opens the document list, filters Viewed, and rings whoever opened a proposal twice.', 'The shared note "Do not email" is checked by hand before anything goes out.', 'Deposits are 40%, paid by card inside PandaDoc.', 'A new proposal starts from the nearest template, never from a blank page.', 'Signed PDFs are found by client name when a job is disputed.'],
  doNotEmail: stopped.map(email => ({ email, note: 'Asked us to stop' })),
  halfSigned: open.filter(d => d.second).map(d => ({ title: d.title, signed: name(d.person), waitingFor: name(d.second) })),
  deposit: open.filter(d => d.depositCents).map(d => ({ title: d.title, cents: d.depositCents, due: d.depositDue }))[0],
 }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const [, , out, day] = process.argv
 if (!out) throw Error('Name an output directory')
 const s = await studio(day ? Date.parse(day + 'T12:00:00Z') : undefined)
 await mkdir(join(out, 'templates'), { recursive: true })
 const files = { 'contacts.csv': s.files.contacts, 'catalog.csv': s.files.catalog, 'documents.csv': s.files.documents, 'completed-documents.zip': s.files.signedZip, 'open-documents.zip': s.files.openZip,
  'settings.json': JSON.stringify(s.settings, null, 1), 'people-know.json': JSON.stringify({ habits: s.habits, doNotEmail: s.doNotEmail, halfSigned: s.halfSigned, deposit: s.deposit }, null, 1) }
 for (const [path, body] of Object.entries(files)) await writeFile(join(out, path), body)
 for (const template of s.templates) await writeFile(join(out, 'templates', template.filename), template.bytes)
}
