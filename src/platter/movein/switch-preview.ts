import { Buffer } from 'node:buffer'
import type { Bindings } from '../../auth.server'
import { isCurrency, moneyText } from '../currency'
import { workspaceCurrency } from '../currency-setting'
import { warningTime } from '../expiry'
import { addDays, calendarDate, currentTime, expiryDeadline, localDate, startOfDate } from '../expiry-time'
import { need, type Actor } from '../model'
import { pricedOptions } from '../pricing'
import { reminderTimes } from '../reminder-schedule'
import { reminderPolicy } from '../reminders'
import { installationZone } from '../reports/report-state'
import { countStops, stoppedAmong } from '../stops'
import { workspaceDefaults } from '../workspace'
import { readAmount, readCents, signFits } from './amounts'
import { documentImportCommand } from './document-import'
import { pdfPages } from './document-source'
import { currentOffers, newestFirst, ranOut as ranOutThere, sameOffer, saidNo, type Retained } from './elsewhere'

// What Platter would have done with the offers the old product really sent. It runs that history through the rules a live
// offer here follows: its pricing, closing date, reminder schedule, quiet hours and do-not-email list. It only reads.
const day = 86_400_000
/** Reading a PDF takes time. Newer offers are read first and the rest are counted as not worked out. */
const maxPdfs = 200, maxFiles = 8
type Better = 'old' | 'new' | 'same' | null
export type Measure = { label: string; old: string | null; new: string | null; better: Better }
export type Example = { at: string; title: string; old: string | null; new: string | null; better: Better; note?: string; url?: string }
/** One offer. A null time or reason is something the export does not hold. */
type Total = { cents: number; differs: number } | { reason: string; printed?: number }
/** What became of an offer, by the last report brought in. Every offer looked at has exactly one, so the lines add up to all of them. */
type Fate = 'signed' | 'signed later' | 'signed some day' | 'declined' | 'ran out' | 'still open' | 'declined later' | 'ran out later' | 'ran out before these days' | 'declined on a day not recorded' | 'ran out on a day not recorded' | 'taken back or unclear'
export type SwitchCase = { id: string; documentId: string; title: string; client: string; status: string; sentAt: number; signedAt: number | null; signed: boolean; fate: Fate; endedAt: number | null; endedUnknown: boolean; declinedAt: number | null; expiredAt: number | null; undated: { end: 'declined' | 'expired'; inside: boolean } | null; paid: boolean; paidPart: number | null
 cents: number | null; currency: string; foreign: boolean; total: Total; closesAt: number | null; reopened: number | null; resent: boolean; late: boolean; ranOutHere: boolean; reminders: number[] | null; warning: number | null; afterNo: number[]; noReminders: string | null; stopped: number | null; billable: number | null; url: string }

const count = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)
/** The currency cell is the file's own text, so only a real code is repeated. */
const cash = (cents: number, currency: string) => isCurrency(currency) ? moneyText(cents, currency, true) : (/^[A-Z]{3}$/.test(currency) ? currency : 'unknown currency') + ' ' + (cents / 100).toFixed(2)
function sums(rows: { cents: number; currency: string }[]) {
 const totals = new Map<string, number>()
 for (const row of rows) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.cents)
 return [...totals].map(([currency, cents]) => cash(cents, currency)).join(' and ')
}

const amount = String.raw`-?(?:[$€£]|[A-Z]{3} ?)?\d[\d.,'’]*[.,]\d{2}(?: ?(?:€|[A-Z]{3}(?![A-Za-z])))?`
const heading = /(?:^|\s)(?:name|item|product|description) (?:unit )?(?:price|rate) (?:qty|quantity) (?:subtotal|total|amount)(?=\s)/gi
const line = new RegExp(String.raw`\s*(.{1,400}?) (${amount}) (\d{1,7}(?:\.\d{1,4})?) (${amount})(?=\s|$)`, 'y')
// Without the i flag: it would take the first word of the next sentence, such as "The", for a currency code.
const foot = new RegExp(String.raw`\s*([Ss]ubtotal|SUBTOTAL|[Dd]iscount|DISCOUNT|[Tt]otal|TOTAL)\s*:? (${amount})(?=\s|$)`, 'y')
const taxed = /\s*(?:sales |total )?(?:tax|vat|gst)\b/iy
const repeating = /\b(?:monthly|yearly|annually|quarterly|weekly|recurring|(?:per|a|each|every) (?:week|month|quarter|year))\b/i
/** The printed price table worked out again by Platter's own pricing. Text that does not add up as printed is never guessed at. */
export function priceAgain(pages: string[], currency: string): { cents: number; printed: number } | { reason: string } {
 const text = pages.join('\n').replace(/\s+/g, ' '), heads = [...text.matchAll(heading)], unread = { reason: 'its PDF shows no price table that can be read' }
 if (!heads.length) return unread
 let cents = 0, shown = 0
 for (const head of heads) {
  const lines: { name: string; quantity: string; unit: string; unitPrice: string }[] = [], feet: Record<string, number> = {}
  let at = head.index + head[0].length, printed = 0
  const money = (written: string) => { const read = readAmount(written); return read && signFits(read.sign, currency) ? readCents(written) : null }
  for (;;) {
   foot.lastIndex = at
   const end = foot.exec(text)
   if (end) {
    const value = money(end[2]), name = end[1].toLowerCase()
    if (value === null || name in feet) return unread
    feet[name] = value; at = foot.lastIndex
    if (name === 'total') break
    continue
   }
   line.lastIndex = at
   const row = Object.keys(feet).length ? null : line.exec(text)
   taxed.lastIndex = at
   if (!row) return taxed.test(text) ? { reason: 'its PDF adds tax, which Platter works out from the rates its owner sets' } : unread
   if (repeating.test(row[1])) return { reason: 'a line of its PDF names a price that repeats, which is agreed here for its whole term, so the sums above hold it once' }
   const unit = money(row[2]), subtotal = money(row[4])
   if (unit === null || subtotal === null || unit < 0) return unread
   // A line with its own discount or tax, or one not chosen, does not multiply out to what is printed.
   if (Math.abs(unit * Number(row[3]) - subtotal) > 1) return { reason: 'a line of its PDF is not price times quantity' }
   printed += subtotal; at = line.lastIndex
   lines.push({ name: 'Line ' + (lines.length + 1), quantity: row[3], unit: 'each', unitPrice: (unit / 100).toFixed(2) })
  }
  const discount = Math.abs(feet.discount ?? 0)
  if (!lines.length || Math.abs(printed - discount - feet.total) > lines.length) return { reason: 'the lines of its PDF do not add up to the total printed there' }
  shown += feet.total
  try {
   cents += pricedOptions([{ id: 'one', label: 'Offer', cents: 1, ...(discount ? { discountFixedCents: discount } : {}) }], [{ optionId: 'one', name: 'Prices', lines }])[0].cents
  } catch (error) { if (!(error as { status?: number }).status) throw error; return { reason: 'Platter would refuse a price or quantity in it' } }
 }
 return { cents, printed: shown }
}

/** Prices from the retained PDFs of these offers, read from the same checked originals as a download. */
async function pricesOf(db: D1Database, actor: Actor, offers: Retained[]) {
 const wanted = new Map(offers.map(entry => [entry.id, entry])), found = new Map<string, Total>()
 // The newest PDF of each offer, which may have come with an earlier report than its newest row.
 const newest = (await db.prepare(`WITH d AS (SELECT rowid,id,data_json,FIRST_VALUE(id) OVER (PARTITION BY ${sameOffer} ORDER BY ${newestFirst}) AS current FROM p_imported_documents d WHERE json_extract(d.data_json,'$.offer.documentId') IS NOT NULL)
  SELECT * FROM (SELECT m.id AS movein,d.current AS id,json_extract(d.data_json,'$.sha256') AS sha256,json_extract(d.data_json,'$.offer.updated') AS updated,ROW_NUMBER() OVER (PARTITION BY ${sameOffer} ORDER BY ${newestFirst}) AS place
  FROM d JOIN p_document_moveins m ON m.id=json_extract(d.data_json,'$.moveinId') WHERE m.owner_id=? AND json_extract(d.data_json,'$.sha256')<>'' AND d.current IN (SELECT value FROM json_each(?))) WHERE place=1`)
  .bind(actor.id, JSON.stringify([...wanted.keys()])).all<{ movein: string; id: string; sha256: string; updated: string | null }>()).results.sort((a, b) => (wanted.get(b.id)!.offer.sent ?? '').localeCompare(wanted.get(a.id)!.offer.sent ?? ''))
 const read = newest.slice(0, maxPdfs), moves = [...new Set(read.map(row => row.movein))]
 for (const row of newest) found.set(row.id, { reason: 'there were too many PDFs to read at once, so ask for a shorter period' })
 for (const movein of moves.slice(0, maxFiles)) {
  const { originals } = await documentImportCommand(db, { ...actor, role: 'owner' }, 'document-import.journal', { id: movein }) as unknown as { originals: { name: string; original: { status: string; base64?: string } }[] }
  for (const row of read.filter(row => row.movein === movein)) {
   const file = originals.find(file => file.name === 'documents/' + row.sha256 + '.pdf')?.original, { offer } = wanted.get(row.id)!
   if (!file?.base64) { found.set(row.id, { reason: 'its PDF is not kept here' }); continue }
   const priced = priceAgain(await pdfPages(Buffer.from(file.base64, 'base64')), offer.currency)
   if ('reason' in priced) { found.set(row.id, priced); continue }
   // Two records of the old product that disagree are no difference between the two products.
   found.set(row.id, priced.printed === offer.cents ? { cents: priced.cents, differs: priced.cents - offer.cents }
    : row.updated !== (offer.updated ?? null) ? { reason: 'its PDF is older than its row in the report' } : { reason: 'its PDF and the report show different totals', printed: priced.printed })
  }
 }
 return found
}

/** Whole days where the company is, both included, as every day here is shown. Without dates, last calendar month. */
export function comparePeriod(from: string | undefined, to: string | undefined, now: number, zone: string) {
 need(Boolean(from) === Boolean(to), 'Give from and to together, or neither for last calendar month')
 need([from, to].every(date => !date || /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))), 'Write from and to as days, YYYY-MM-DD')
 const first = localDate(now, zone).slice(0, 7) + '-01', start = startOfDate(from ?? addDays(first, -1).slice(0, 7) + '-01', zone), end = startOfDate(to ? addDays(calendarDate(to), 1) : first, zone)
 need(start < end, 'from is after to')
 // A clock change makes a day an hour longer.
 need(end - start < 367 * day, 'Choose up to 366 days')
 need(start < now, 'Choose a period that has begun')
 return { start, end: Math.min(end, now) }
}

export async function switchPreview(env: Bindings, actor: Actor, input: { from?: string; to?: string }) {
 const db = env.DB, now = await currentTime(db), zone = await installationZone(db), { start, end } = comparePeriod(input.from || undefined, input.to || undefined, now, zone)
 const on = (at: number) => localDate(at, zone), within = (at: number | null): at is number => at !== null && at >= start && at < end
 const page = env.AUTH_ORIGIN + '/app/switch-preview?from=' + on(start) + '&to=' + on(end - 1), base = { schema: 'rer-switch-preview/1' as const, basis: 'replay' as const, period: { from: new Date(start).toISOString(), to: new Date(end).toISOString() }, ran_at: new Date(now).toISOString() }
 const span = `between ${on(start)} and ${on(end - 1)}`, answer = (headline: string, cases: SwitchCase[], measures: Measure[], examples: Example[], not_compared: string[]) => ({ answer: { ...base, cases: cases.length, headline, measures, examples, not_compared, url: page }, cases, zone })
 const offers = await currentOffers(db), others = Number(await db.prepare("SELECT COUNT(*) AS n FROM p_imported_documents WHERE json_extract(data_json,'$.offer.documentId') IS NULL").first('n'))
 // A day written without a time is that day where the company is, not the evening before it.
 const time = (text?: string) => !text ? null : /^\d{4}-\d{2}-\d{2}$/.test(text) ? startOfDate(text, zone) : Date.parse(text)
 // An export is a picture of one day. Its newest change is the last moment it is known to describe.
 const known = Math.max(0, ...offers.flatMap(({ offer }) => [offer.created, offer.updated, offer.sent, offer.viewed, offer.completed, offer.paid, offer.expired, offer.declined, offer.removed].flatMap(text => time(text) ?? [])))
 if (!offers.length) return answer('No history from the old service is here yet, so nothing can be said about this period.', [], [], [],
  ['Nothing was compared: bring in the old product’s report of its documents first, with its PDFs so that totals can be worked out again.', ...(others ? [`${count(others, 'imported record')} without a row in that report cannot be compared.`] : [])])

 const [defaults, policy, stopCount, currency] = [await workspaceDefaults(db), await reminderPolicy(db), await countStops(db), await workspaceCurrency(db)]
 const stops = new Map([...await stoppedAmong(db, offers.flatMap(({ offer }) => offer.recipients.flatMap(person => person.email || [])))].map(([email, stop]) => [email, Date.parse(stop.at)]))
 const horizon = Math.min(end, known + 1), sent = offers.filter(({ offer }) => offer.sent && offer.state !== 'draft'), undated = offers.filter(({ offer }) => !offer.sent && offer.state !== 'draft').length
 const noes = sent.flatMap(({ id, offer }) => saidNo(offer) && offer.declined ? offer.recipients.flatMap(person => person.email ? [{ id, email: person.email, at: time(offer.declined)! }] : []) : [])
 const looked = sent.flatMap(entry => {
  const { offer } = entry, sentAt = time(offer.sent)!, is = (status: string) => offer.status.toLowerCase() === status, signed = offer.state === 'signed'
  const signedAt = signed ? time(offer.completed) : null, declinedAt = saidNo(offer) ? time(offer.declined) : null, expired = ranOutThere(offer), expiredAt = expired ? time(offer.expired) : null, updated = time(offer.updated) ?? known
  // Open and run-out offers had no answer. Any other status without its date ended on a day nobody can name.
  const unanswered = offer.state === 'open' || expired, answeredAt = signedAt ?? declinedAt ?? (is('removed') || is('deleted') ? time(offer.removed) : null)
  // A run-out day on an offer that then went on: the old service let it run out, and somebody there opened it again. When its
  // sent day is the later one, the first is not in the report, so no day here can be counted from it.
  const lapse = expired ? null : time(offer.expired), reopened = lapse !== null && lapse <= (answeredAt ?? known) ? lapse : null, resent = reopened !== null && sentAt >= reopened
  const dated = !resent && (unanswered || answeredAt !== null)
  // Sent and last changed inside the period, so whatever happened to it happened there.
  const part = signed && Boolean(entry.paidCents) && offer.cents !== null && entry.paidCents! < offer.cents
  const inside = signedAt === null ? sentAt >= start && updated < end : within(signedAt)
  const no = saidNo(offer), way = no ? 'declined' : 'ran out', endedAt = no ? declinedAt : expiredAt
  const fate: Fate = signed ? inside ? 'signed' : signedAt === null ? 'signed some day' : 'signed later'
   : !no && !expired ? offer.state === 'open' ? 'still open' : 'taken back or unclear'
   : endedAt === null ? inside ? way : `${way} on a day not recorded` : within(endedAt) ? way : endedAt < start ? 'ran out before these days' : `${way} later`
  // An offer that could not be made here closes nowhere and reminds nobody.
  const foreign = offer.cents !== null && offer.currency !== '' && offer.currency !== currency
  const { expiresOn, deadlineAt } = expiryDeadline(foreign || defaults.expiryDays === null ? 'never' : 'days', defaults.expiryDays, null, sentAt, zone)
  const to = [...new Set(offer.recipients.flatMap(person => person.email || []))], stop = to.flatMap(email => stops.get(email) ?? []).sort((a, b) => a - b)[0] ?? null
  const until = Math.min(horizon, answeredAt ?? Infinity), goes = (at: number | null): at is number => within(at) && at < until
  const noReminders = foreign ? `it cannot be made here, where every price is in ${currency}` : stop !== null ? 'on the do-not-email list' : offer.recipients.length > 1 ? 'several people named' : null
  const reminders = noReminders ? [] : !dated ? null : reminderTimes({ afterDays: defaults.reminderDays, beforeDays: defaults.beforeExpiryDays, cap: defaults.reminderCap }, sentAt, zone, { expiresOn, deadlineAt }, policy, [], sentAt).map(slot => slot.at).filter(goes)
  const warnAt = dated && stop === null && deadlineAt !== null && defaults.warningDays !== null ? warningTime(deadlineAt, defaults.warningDays, zone, policy, sentAt) : null
  const warning = goes(warnAt) ? warnAt : null, ranOutHere = dated && deadlineAt !== null && within(deadlineAt) && deadlineAt < until, last = answeredAt ?? expiredAt ?? (unanswered ? known : updated)
  if (sentAt >= end || last < start && !ranOutHere && !reminders?.length && warning === null) return []
  const afterNo = [...reminders ?? [], ...warning === null ? [] : [warning]].filter(at => noes.some(no => no.id !== entry.id && no.at <= at && to.includes(no.email))).sort((a, b) => a - b)
  return [{ entry, value: { id: entry.id, documentId: offer.documentId, title: entry.title, client: offer.recipients.map(person => person.name || person.email).join(', '), status: offer.status, sentAt, signedAt: within(signedAt) ? signedAt : null, signed: signed && inside, fate, endedAt: signedAt ?? endedAt, endedUnknown: sentAt < start && !unanswered && answeredAt === null, declinedAt: within(declinedAt) ? declinedAt : null, expiredAt: within(expiredAt) ? expiredAt : null,
   undated: saidNo(offer) && declinedAt === null ? { end: 'declined' as const, inside } : expired && expiredAt === null ? { end: 'expired' as const, inside } : null,
   // The status is Paid once a deposit is in, so the amount says more than the status.
   paid: signed && !part && (is('paid') || Boolean(offer.paid) || Boolean(entry.paidCents)), paidPart: part ? entry.paidCents : null, cents: offer.cents, currency: offer.currency, foreign, closesAt: deadlineAt, reopened, resent, late: signedAt !== null && reopened === null && deadlineAt !== null && within(signedAt) && signedAt >= deadlineAt, ranOutHere, reminders, warning, afterNo, noReminders, stopped: stop, url: page + '#case-' + encodeURIComponent(offer.documentId) } }]
 })
 const priced = await pricesOf(db, actor, looked.filter(({ value }) => value.cents !== null && value.currency === currency).map(({ entry }) => entry))
 const cases: SwitchCase[] = looked.map(({ value }) => {
  const total: Total = value.cents === null ? { reason: 'the report holds no total that can be read' } : value.currency !== currency ? { reason: `it is not in ${currency}, the only currency this workspace prices in` } : priced.get(value.id) ?? { reason: 'no PDF of it is here' }
  const cents = 'cents' in total ? total.cents : value.cents
  return { ...value, total, billable: value.signed && !value.late && value.currency === currency && cents !== null && cents > 0 ? cents : null }
 }).sort((a, b) => a.sentAt - b.sentAt || a.documentId.localeCompare(b.documentId))
 const ends = known < end ? [`The newest change in the imported report is from ${on(known)}, and nothing after that is known.`] : []
 const omitted = [...undated ? [`${count(undated, 'offer')} with no readable sent date`] : [], ...others ? [`${count(others, 'imported record')} without a row in the report`] : []]
 if (!cases.length) return answer(known < start ? `The imported history stops on ${on(known)}, so nothing is known about the days ${span}.` : `The imported report shows no offer with a buyer ${span}.`, [], known < start ? [] : [{ label: 'Offers looked at', old: '0', new: '0', better: 'same' }], [],
  ['This covers only what the old product’s report holds.', ...ends, ...omitted.length ? [`Left out: ${omitted.join(' and ')}.`] : []])

 const same = cases.filter(row => 'cents' in row.total && !row.total.differs), differ = cases.filter(row => 'cents' in row.total && row.total.differs), unread = cases.length - same.length - differ.length
 // With no day for its end, an earlier offer may have been over before this period began. The export of Qwilr gives none.
 const earlier = cases.filter(row => row.endedUnknown).length
 const signed = cases.filter(row => row.signed), late = cases.filter(row => row.late), ranOut = cases.filter(row => row.ranOutHere)
 const reopened = cases.filter(row => within(row.reopened)), alike = ranOut.filter(row => row.reopened !== null)
 // An end the old product gives no day for still happened, so it is counted and named, never left out.
 const became = (...fates: Fate[]) => cases.filter(row => fates.includes(row.fate))
 const ended = (fate: Fate) => { const all = became(fate), noDay = all.filter(row => row.endedAt === null).length; return all.length + (noDay ? ` (${noDay} with no day recorded)` : '') }
 const remaining = (['still open', 'declined later', 'ran out later', 'ran out before these days', 'declined on a day not recorded', 'ran out on a day not recorded', 'taken back or unclear'] as const).flatMap(fate => { const n = became(fate).length; return n ? [{ n, fate }] : [] })
 const rest = remaining.reduce((sum, row) => sum + row.n, 0), signedLater = became('signed later').length, signedSomeDay = became('signed some day').length, report = `by the last report brought in, whose newest change is from ${on(known)}`
 const waits = signed.flatMap(row => row.signedAt === null ? [] : Math.round((row.signedAt - row.sentAt) / day)).sort((a, b) => a - b)
 const middle = waits.length % 2 ? waits[(waits.length - 1) / 2] : (waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2
 const reminders = cases.flatMap(row => row.reminders ?? []), warnings = cases.flatMap(row => row.warning ?? []), gap = (row: SwitchCase) => 'cents' in row.total ? row.total.differs : 0
 const days = (times: number[]) => {
  const byDay = new Map<string, number>()
  for (const at of times.sort((a, b) => a - b)) byDay.set(on(at), (byDay.get(on(at)) ?? 0) + 1)
  const list = [...byDay].map(([date, n]) => date + (n > 1 ? ' ×' + n : ''))
  return list.slice(0, 12).join(', ') + (list.length > 12 ? ` and ${list.length - 12} more days` : '')
 }
 const due = signed.filter(row => row.cents !== null && row.cents > 0), bill = cases.flatMap(row => row.billable === null ? [] : [{ cents: row.billable, currency }]), paid = due.filter(row => row.paid).length, parts = due.flatMap(row => row.paidPart === null ? [] : [{ cents: row.paidPart, currency: row.currency }])
 const measures: Measure[] = [
  { label: 'Offers looked at', old: String(cases.length) + (earlier ? `, ${earlier} of them sent earlier and ended on an unknown day, perhaps before this period` : ''), new: String(cases.length), better: 'same' },
  { label: 'Totals worked out again from the PDF price lines', old: `${count(cases.filter(row => row.cents !== null).length, 'total')} recorded`, better: unread || differ.length ? null : 'same',
   new: `${same.length} the same, ${differ.length} different${differ.length ? ` (by ${cash(differ.reduce((sum, row) => sum + Math.abs(gap(row)), 0), currency)} in all)` : ''}, ${unread} not worked out` },
  // From here to "Still open" the lines add up to the offers looked at.
  { label: 'Signed in these days', old: ended('signed'), new: late.length ? `${count(late.length, 'of these', 'of these')} came after the offer would have closed here` : null, better: late.length ? 'old' : null },
  ...signedLater ? [{ label: 'Signed later', old: `${signedLater}, ${report}`, new: null, better: null }] : [],
  ...signedSomeDay ? [{ label: 'Signed on an unknown day, perhaps outside this period', old: String(signedSomeDay), new: null, better: null }] : [],
  { label: 'Declined in these days', old: ended('declined'), new: null, better: null },
  { label: 'Ran out in these days, with no answer yet', old: ended('ran out') + (reopened.length ? `; ${count(reopened.length, 'other')} ran out, ${reopened.length === 1 ? 'was opened again and is counted by its' : 'were opened again and are counted by their'} last status` : ''),
   new: ranOut.length + (late.length || alike.length ? `, counting ${[late.length ? `${late.length} signed there later` : '', alike.length ? `${alike.length} opened again there` : ''].filter(Boolean).join(' and ')}` : ''), better: null },
  { label: 'Still open, or ended another way', old: rest ? `${rest}, ${report}: ${remaining.map(({ n, fate }) => n + ' ' + fate).join(', ')}` : '0', new: null, better: null },
  { label: 'Days from sent to signed', old: waits.length ? `${middle} in the middle, from ${waits[0]} to ${waits.at(-1)}` : null, new: null, better: null },
  { label: 'Reminder emails, if a person had said yes to them on every offer', old: null, better: null,
   new: `${reminders.length}${reminders.length ? ': ' + days(reminders) : ''}; and ${count(warnings.length, 'automatic expiry warning')}${warnings.length ? ': ' + days(warnings) : ''}` },
  { label: 'Due after signing, that a bill could be made from', better: bill.length < due.length ? 'old' : null,
   old: (due.length ? `${sums(due as { cents: number; currency: string }[])} in ${count(due.length, 'signed offer')}, ${paid} of them recorded as paid${parts.length ? ` and ${parts.length} in part (${sums(parts)})` : ''}` : '0') + (signed.length > due.length ? `; ${signed.length - due.length} more with no total that can be read` : ''), new: (bill.length ? `${sums(bill)} in ${count(bill.length, 'signed offer')}` : '0') + (bill.length < due.length ? '; signatures that came too late only here and other currencies are left out' : '') },
 ]

 const about = (row: SwitchCase) => `Offer${row.cents === null ? '' : ' of ' + cash(row.cents, row.currency)} sent ${on(row.sentAt)}`, iso = (at: number) => new Date(at).toISOString()
 const kinds: Example[][] = [
  late.map(row => ({ at: iso(row.signedAt!), title: about(row), old: `Signed on ${on(row.signedAt!)}`, new: `Closed on ${on(row.closesAt!)}, before the signature`, better: 'old', note: `Here the buyer would have had to ask for it to be opened again, unless it was changed and sent again on the way: that starts its days anew, and the report does not show it. Offers close after ${count(defaults.expiryDays!, 'day')} because this workspace is set that way, and that can be changed.`, url: row.url })),
  cases.filter(row => row.afterNo.length).map(row => ({ at: iso(row.afterNo[0]), title: about(row) + ', to somebody who then declined another offer', old: null, new: `${count(row.afterNo.length, 'more email')} about this offer after that no: ${days(row.afterNo)}`, better: null, note: 'A reminder goes only if a person said yes to them on this offer; the expiry warning goes by itself. A no here stops the emails about that offer only. The do-not-email list stops them all. The export does not say what the old service sent.', url: row.url })),
  [...differ].sort((a, b) => Math.abs(gap(b)) - Math.abs(gap(a))).map(row => ({ at: iso(row.sentAt), title: about(row), old: cash(row.cents!, row.currency), new: cash(row.cents! + gap(row), row.currency), better: null, note: `Worked out from the lines in its PDF, ${cash(Math.abs(gap(row)), row.currency)} ${gap(row) > 0 ? 'more' : 'less'}. Platter rounds each line to the nearest cent.`, url: row.url })),
  cases.flatMap(row => 'printed' in row.total ? [{ at: iso(row.sentAt), title: about(row), old: `${cash(row.cents!, row.currency)} in the report, ${cash(row.total.printed!, row.currency)} in its PDF`, new: null, better: null, note: 'The old service’s own records disagree, so there is no total to compare with.', url: row.url }] : []),
  alike.map(row => ({ at: iso(row.closesAt!), title: about(row), old: `Ran out on ${on(row.reopened!)} and was opened again${row.signedAt === null ? '' : ', signed on ' + on(row.signedAt)}`, new: `Closed on ${on(row.closesAt!)}, and would have had to be opened again here too`, better: on(row.closesAt!) === on(row.reopened!) ? 'same' : null, url: row.url })),
  reopened.filter(row => row.resent).map(row => ({ at: iso(row.reopened!), title: about(row), old: `Ran out on ${on(row.reopened!)} and was sent again on ${on(row.sentAt)}`, new: null, better: null, note: 'The report no longer shows the day it was first sent, so its closing day, reminders and warning here are not known.', url: row.url })),
  cases.filter(row => row.ranOutHere && !row.late && row.reopened === null).map(row => ({ at: iso(row.closesAt!), title: about(row), old: row.expiredAt !== null ? `Ran out on ${on(row.expiredAt)}` : row.undated?.end === 'expired' || /^expired$/i.test(row.status) ? 'Ran out on another day' : 'Not run out in the report', new: `Closed on ${on(row.closesAt!)} with no answer`, better: null, url: row.url })),
  cases.filter(row => row.expiredAt !== null && !row.foreign && !row.ranOutHere && row.closesAt !== row.expiredAt).map(row => ({ at: iso(row.expiredAt!), title: about(row), old: `Ran out on ${on(row.expiredAt!)}`, new: row.closesAt === null ? 'Would not run out' : `Closed on ${on(row.closesAt)}, ${row.closesAt < row.expiredAt! ? 'earlier' : 'later'}`, better: null, url: row.url })),
  cases.filter(row => row.stopped !== null).map(row => ({ at: iso(row.sentAt), title: about(row) + ', to somebody on your do-not-email list', old: `Sent on ${on(row.sentAt)}`, new: 'Not emailed: the offer, its reminders and its warning are refused', better: row.stopped! <= row.sentAt ? 'new' : null, ...(row.stopped! <= row.sentAt ? {} : { note: `The list has them from ${on(row.stopped!)}, after this offer was sent.` }), url: row.url })),
  cases.filter(row => row.foreign).map(row => ({ at: iso(row.sentAt), title: about(row), old: 'Sent in that currency', new: `Cannot be made here: this workspace prices in ${currency} only`, better: 'old', url: row.url })),
 ]
 // The worst of every kind comes before the second of any.
 const examples = Array.from({ length: 12 }, (_, rank) => kinds.flatMap(kind => kind[rank] ?? [])).flat().slice(0, 12)

 const reasons = new Map<string, number>()
 for (const { total } of cases) if ('reason' in total) reasons.set(total.reason, (reasons.get(total.reason) ?? 0) + 1)
 const several = cases.filter(row => row.noReminders === 'several people named').length, open = cases.filter(row => row.reminders === null && !row.resent).length, again = cases.filter(row => row.reminders === null && row.resent).length, nameless = cases.filter(row => !row.stopped && row.client && !looked.find(({ entry }) => entry.id === row.id)!.entry.offer.recipients.some(person => person.email)).length
 const closing = defaults.expiryDays === null ? 'offers that never close' : `offers that close ${defaults.expiryDays} days after sending`
 const not_compared = [
  'Only reminders and expiry warnings are counted. A buyer here also gets the offer, sign-in codes, a signed copy and a withdrawal notice by email. The export does not hold the reminders the old service sent, and nobody can know whether a different day or email would have changed a buyer’s answer.',
  `The replay uses this workspace’s settings of today: ${closing}, and at most ${count(defaults.reminderCap, 'reminder')} for each${defaults.reminderDays.length ? `, ${defaults.reminderDays.join(', ')} days after sending, weekends too` : ''}, on days in ${zone} because the buyer’s own time zone is not recorded; an offer that was changed and sent again starts its closing day and reminders anew here, but is counted from the one sent day the report shows; no reminder here goes without a person’s yes on that offer.`,
  `Reminders: ${[stopCount ? `the do-not-email list here holds ${count(stopCount, 'person', 'people')}, and the export does not say who else asked for no email` : 'nobody is on the do-not-email list here, and the export does not say who asked for no email, so ask the company', ...several ? [`${count(several, 'offer')} naming several people would get none here`] : [], ...open ? [`${count(open, 'offer')} whose answer has no date could not be counted`] : [], ...again ? [`${count(again, 'offer')} sent again there after running out could not be counted`] : [],
   ...nameless ? [`${count(nameless, 'offer')} with no email address in the report could not be checked against the do-not-email list`] : []].join('; ')}.`,
  ...(unread ? [`${count(unread, 'total')} could not be worked out again: ${[...reasons].map(([reason, n]) => `for ${n}, ${reason}`).join('; ')}.`] : []),
  'The report does not say which deposit was asked, when the rest is due or whether a price changed after signing, so what each buyer owes now is unknown, and these agreements are billed where they were before, never from here.',
  ...(ends.length || omitted.length ? [[ends.length ? `The newest change in the imported report is from ${on(known)}, and nothing after that is known` : '', omitted.length ? `left out: ${omitted.join(' and ')}` : ''].filter(Boolean).join('; ').replace(/^l/, 'L') + '.'] : []),
 ]
 const unansweredHere = ranOut.filter(row => !row.late && row.reopened === null).length, foreign = cases.filter(row => row.foreign).length
 const facts = [foreign ? `${count(foreign, 'offer')} could not have been made here in ${foreign === 1 ? 'its' : 'their'} currency` : '', late.length ? `${count(late.length, 'signature')}${late.some(row => row.cents) ? ` worth ${sums(late.flatMap(row => row.cents ? [{ cents: row.cents, currency: row.currency }] : []))}` : ''} would have come after the offer closed, unless changed and sent again on the way` : '', unansweredHere ? `${count(unansweredHere, 'offer')} would have run out with no answer` : '', alike.length ? `${count(alike.length, 'offer')} would have closed and had to be opened again, as in the old service` : '', differ.length ? `${count(differ.length, 'total')} would have differed` : '',
  reminders.length ? `${count(reminders.length, 'reminder email')} would have gone if a person had said yes to all of them, and more for an offer changed on the way` : '', unread ? `${count(unread, 'total')} could not be checked` : ''].filter(Boolean)
 const joined = facts.length > 1 ? facts.slice(0, -1).join(', ') + ' and ' + facts.at(-1) : facts[0] ?? 'nothing in the report would have gone differently'
 const subject = earlier === cases.length ? `Of ${count(earlier, 'offer')} sent earlier that ended on an unknown day, perhaps before ${on(start)}` : `Of ${count(cases.length - earlier, 'offer')} with a buyer ${span}${earlier ? ` and ${earlier} sent earlier that ended on an unknown day, perhaps before it` : ''}`
 const signatures = [`${signed.length} of ${cases.length} signed in these days`, `${signedLater} later`, ...signedSomeDay ? [`${signedSomeDay} on an unknown day`] : []]
 return answer(`${subject}, had they gone from Platter, ${joined}. In the old service, by the report up to ${on(known)}: ${signatures.slice(0, -1).join(', ')} and ${signatures.at(-1)}.`, cases, measures, examples, not_compared)
}
