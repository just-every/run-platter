import { businessRecords } from './business-records'
import { cell } from './invoices'
import { type Actor } from './model'
import { listStops, spelled, stoppedAmong } from './stops'

type Person = { company: string; first: string; last: string; email: string; phone: string; title: string; notes: string }
type Contact = { company_id: string | null; company_name?: string; first_name?: string; last_name?: string; email?: string; phone?: string; title?: string; source_fields?: Record<string, string> }

// A phone number starts with a plus, which is no formula as long as only digits follow. Another program needs it as it is.
const phone = (value: string) => /^\+[\d ().-]+$/.test(value) ? value : cell(value)

/** Everyone the company knows here, once each, for another program: clients, imported contacts and people who are not to be emailed. */
export async function peopleCsv(db: D1Database, actor: Actor) {
 // This read refuses anyone but the active owner.
 const records = await businessRecords(db, actor) as { companies: { id: string; name?: string }[]; contacts: Contact[] }
 const [clients, stops] = await Promise.all([db.prepare('SELECT name,email,variable_fields FROM p_clients ORDER BY name,id').all<{ name: string; email: string; variable_fields: string }>(), listStops(db)])
 const companies = new Map(records.companies.map(company => [company.id, company.name ?? ''])), people = new Map<string, Person>(), others: Person[] = []
 for (const contact of records.contacts) {
  const person = { company: contact.company_name || companies.get(contact.company_id ?? '') || '', first: contact.first_name ?? '', last: contact.last_name ?? '', email: contact.email ?? '', phone: contact.phone ?? '', title: contact.title ?? '', notes: contact.source_fields?.Notes ?? contact.source_fields?.notes ?? '' }, address = person.email.trim().toLowerCase()
  // One address can stand for two people, such as a shared inbox. Neither is dropped.
  if (address && !people.has(address)) people.set(address, person)
  else others.push(person)
 }
 for (const client of clients.results) {
  const address = client.email.trim().toLowerCase(), fields = JSON.parse(client.variable_fields)
  const known = people.get(address)
  if (known) people.set(address, { ...known, phone: known.phone || fields.phone || '' })
  else people.set(address, { company: client.name, first: fields.firstName || (fields.lastName ? '' : fields.contactName) || '', last: fields.lastName ?? '', email: client.email, phone: fields.phone ?? '', title: fields.title ?? '', notes: '' })
 }
 const reasons = new Map(stops.map(stop => [spelled(stop.email), stop.reason])), stopped = await stoppedAmong(db, [...people.keys()]), named = new Set([...stopped.keys()].map(spelled))
 for (const { email } of stops) if (!named.has(spelled(email))) people.set(email, { company: '', first: '', last: '', email, phone: '', title: '', notes: '' })
 const rows = [...people.values(), ...others].map(person => {
  // A person who was erased and is a client again is still stopped, without the words they once gave.
  const address = person.email.trim().toLowerCase(), reason = reasons.get(spelled(address)) ?? (stopped.has(address) ? 'Asked not to be emailed' : undefined)
  return [person.company, person.first, person.last, person.email].map(cell).concat(phone(person.phone), [person.title, reason === undefined ? '' : 'yes', reason ?? '', person.notes].map(cell))
 })
 return [['Company', 'First name', 'Last name', 'Email', 'Phone', 'Title', 'Do not email', 'Reason', 'Notes'], ...rows].map(row => row.join(',')).join('\r\n') + '\r\n'
}
