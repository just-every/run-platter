// An invented joinery's November 2026 in PandaDoc's own export form, awkward rows included. Nobody here is real.
// `byHand` was worked out on paper from the rows and Platter's rules: offers close 30 days after sending, reminders go
// 2, 5 and 9 days after, no more than 3, one warning goes the day before closing, and Lisbon is on UTC in November.
import { strToU8, zipSync } from 'fflate'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { csv, reportColumns } from './pandadoc-studio.mjs'

const person = n => `Buyer Number${n} (buyer${n}@joinery-client.example)`
const line = (name, price, quantity, subtotal) => [name, price, quantity, subtotal]
export const offers = {
 // Signed on 5 November. One reminder, on the 4th. Two lines make 1,200.00.
 cabinets: { status: 'Completed', to: person(1), total: '1,200.00', sent: '2026-11-02 09:15:00', completed: '2026-11-05 14:00:00', lines: [line('Oak doors 2026', '€450.00', '2', '€900.00'), line('Fitting', '€300.00', '1', '€300.00')] },
 // 2.5 x 33.33 is 83.325. The old service printed 83.32 and Platter rounds to 83.33. Reminders on the 5th, 8th and 12th.
 repair: { status: 'Completed', to: person(2), total: '83.32', sent: '2026-11-03 10:00:00', completed: '2026-11-12 10:30:00', lines: [line('Joiner, per hour', '€33.33', '2.5', '€83.32')] },
 // Signed before its first reminder, and paid. The report gives a name and no email.
 shelves: { status: 'Paid', to: 'Buyer Number3', total: '500.00', sent: '2026-11-04 11:00:00', completed: '2026-11-06 10:00:00', paid: '2026-11-09 10:00:00' },
 // Signed on day 41. Here it closed on 9 November, with a warning on the 8th. Its PDF adds tax under the lines.
 staircase: { status: 'Completed', to: person(4), total: '2,000.00', sent: '2026-10-10 09:00:00', completed: '2026-11-20 12:00:00', lines: [line('Stairs', '€1,600.00', '1', '€1,600.00')], tax: '€400.00' },
 // Declined on the 10th, after reminders on the 7th and the 10th. The PDF and the report disagree about the price.
 windows: { status: 'Declined', to: person(5), total: '600.00', sent: '2026-11-05 09:00:00', declined: '2026-11-10 09:30:00', lines: [line('Window', '€310.00', '2', '€620.00')] },
 // The same buyer's other offer, still open. Reminders on the 8th, and after that no on the 11th and the 15th.
 porch: { status: 'Viewed', to: person(5), total: '650.00', sent: '2026-11-06 16:00:00' },
 // Ran out in the old service on 19 November. Here on 20 October, outside this month.
 gate: { status: 'Expired', to: person(6), total: '400.00', sent: '2026-09-20 09:00:00', expired: '2026-11-19 09:00:00' },
 // Still open there. Here it closed on 14 November, with a warning on the 13th. Its PDF shows a total and no lines.
 bench: { status: 'Sent', to: person(7), total: '800.00', sent: '2026-10-15 09:00:00', lines: [] },
 // On the do-not-email list.
 desk: { status: 'Viewed', to: person(8), total: '300.00', sent: '2026-11-09 09:00:00' },
 // Two people named, so no reminders. A discount of 100.00, and a deposit of 300.00 paid there.
 library: { status: 'Completed', deposit: '300.00', to: person(9) + ', ' + person(10), total: '900.00', sent: '2026-11-12 09:00:00', completed: '2026-11-18 09:00:00', lines: [line('Bookcase', '€500.00', '2', '€1,000.00')], discount: '€100.00' },
 // In another currency, so it cannot be made here and no reminder goes on the 5th.
 export: { status: 'Completed', to: person(11), total: '700.00', currency: 'USD', sent: '2026-11-03 12:00:00', completed: '2026-11-06 13:00:00' },
 // Signed on a day the report does not give. One of its prices comes back every month.
 floor: { status: 'Waiting for payment', to: person(12), total: '1,000.00', sent: '2026-11-10 09:00:00', updated: '2026-11-16 09:00:00', lines: [line('Oak floor', '€960.00', '1', '€960.00'), line('Waxing, each month', '€40.00', '1', '€40.00')] },
 voided: { status: 'Voided', to: person(13), total: '450.00', sent: '2026-11-02 08:00:00', updated: '2026-11-25 08:00:00' },
 // 1.200 is 1.20 to some people and 1,200.00 to others.
 door: { status: 'Completed', to: person(14), total: '1.200', sent: '2026-11-11 09:00:00', completed: '2026-11-12 09:00:00' },
 odd: { status: 'In limbo', to: person(15), total: '350.00', sent: '2026-11-13 09:00:00', updated: '2026-11-14 09:00:00' },
 // Ran out there on 8 November, opened again and signed on day 40. Here it closed the same day, with a warning on the 7th.
 pergola: { status: 'Completed', to: person(20), total: '1,500.00', sent: '2026-10-09 09:00:00', expired: '2026-11-08 00:00:00', completed: '2026-11-18 10:00:00' },
 // Ran out there and was sent again. The report keeps only the later sent day, so nothing here can be counted from the first.
 arbour: { status: 'Viewed', to: person(21), total: '640.00', sent: '2026-11-17 09:00:00', expired: '2026-11-15 00:00:00' },
 // Not part of November.
 summer: { status: 'Completed', to: person(16), total: '990.00', sent: '2026-08-03 09:00:00', completed: '2026-08-05 09:00:00' },
 december: { status: 'Sent', to: person(17), total: '120.00', sent: '2026-12-01 09:00:00', updated: '2026-12-10 09:00:00' },
 draft: { status: 'Draft', to: '', total: '' },
 undated: { status: 'Sent', to: person(18), total: '75.00', sent: 'last Tuesday' },
}
export const stopped = 'buyer8@joinery-client.example'
export const byHand = {
 cases: 17,
 measures: {
  'Offers looked at': ['17', '17', 'same'],
  'Totals worked out again from the PDF price lines': ['16 totals recorded', '2 the same, 1 different (by €0.01 in all), 14 not worked out', null],
  'Signed in these days': ['9 (1 with no day recorded)', '1 of these came after the offer would have closed here', 'old'],
  'Declined in these days': ['1', null, null],
  'Ran out in these days, with no answer yet': ['1; 2 others ran out, were opened again and are counted by their last status', '3, counting 1 signed there later and 1 opened again there', null],
  'Still open, or ended another way': ['6, by the last report brought in, whose newest change is from 2026-12-10: 4 still open, 2 taken back or unclear', null, null],
  'Days from sent to signed': ['4.5 in the middle, from 1 to 41', null, null],
  'Reminder emails, if a person had said yes to them on every offer': [null, '9: 2026-11-04, 2026-11-05, 2026-11-07, 2026-11-08 ×2, 2026-11-10, 2026-11-11, 2026-11-12, 2026-11-15; and 3 automatic expiry warnings: 2026-11-07, 2026-11-08, 2026-11-13', null],
  'Due after signing, that a bill could be made from': ['€7,183.32 and $700.00 USD in 8 signed offers, 1 of them recorded as paid and 1 in part (€300.00); 1 more with no total that can be read', '€5,183.33 in 6 signed offers; signatures that came too late only here and other currencies are left out', 'old'],
 },
}

export async function november() {
 const at = Object.entries(offers), id = name => 'nov' + name.padEnd(19, '0')
 const row = ([name, offer]) => {
  const updated = offer.updated ?? [offer.sent, offer.completed, offer.paid, offer.expired, offer.declined].filter(text => /^\d/.test(text ?? '')).sort().at(-1) ?? '2026-11-01 08:00:00'
  const cells = { 'Document name': 'Job ' + name, 'Document recipients': offer.to, 'Document status': offer.status, 'Created date (UTC+0)': '2026-08-01 08:00:00', 'Updated date (UTC+0)': updated, 'Sent date (UTC+0)': offer.sent, 'Completed date (UTC+0)': offer.completed,
   'Paid date (UTC+0)': offer.paid, 'Expired date (UTC+0)': offer.expired, 'Declined date (UTC+0)': offer.declined, Total: offer.total, Paid: offer.deposit ?? '0.00', 'Total currency': offer.currency ?? 'EUR', 'Status changed manually': 'No', 'Document URL': 'https://app.pandadoc.com/a/#/documents/' + id(name) }
  return reportColumns.map(column => cells[column] ?? '')
 }
 const files = {}
 for (const [name, offer] of at) if (offer.lines) {
  const file = await PDFDocument.create(), font = await file.embedFont(StandardFonts.Helvetica), page = file.addPage(), write = (cells, i) => cells.forEach((cell, x) => cell && page.drawText(cell, { x: [48, 300, 380, 440][x], y: 780 - i * 20, size: 11, font }))
  file.setTitle('Job ' + name)
  const sum = offer.lines.reduce((total, cells) => total + Number(cells[3].replace(/[€,]/g, '')), 0), money = value => '€' + value.toLocaleString('en-US', { minimumFractionDigits: 2 })
  const total = sum - Number((offer.discount ?? '€0').slice(1)) + Number((offer.tax ?? '€0').slice(1))
  const rows = offer.lines.length ? [['Name', 'Price', 'QTY', 'Subtotal'], ...offer.lines, ['Subtotal', '', '', money(sum)], ...(offer.discount ? [['Discount', '', '', '-' + offer.discount]] : []), ...(offer.tax ? [['Tax', '', '', offer.tax]] : []), ['Total', '', '', money(total)]] : [['Total EUR ' + offer.total]]
  for (const [i, cells] of [['Job ' + name], ['Prepared for the buyer named in the report'], ...rows, ['The rest in 14 days.']].entries()) write(cells, i)
  if (offer.completed) file.addPage().drawText('Signature Certificate', { x: 48, y: 780, size: 11, font })
  files['Job ' + name + '.pdf'] = await file.save({ useObjectStreams: false })
 }
 return { id, report: '\ufeff' + csv([reportColumns, ...at.map(row), row(at[0])], ','), zip: Buffer.from(zipSync({ ...files, 'read me.txt': strToU8('Not a document') })) }
}
