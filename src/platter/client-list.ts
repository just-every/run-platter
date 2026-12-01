import { cell } from './invoices'

type Client = { id: string; name: string; email: string; variable_fields?: string | null }
type Profile = { contactName?: string; firstName?: string; lastName?: string; title?: string; address?: string; custom?: Record<string, string> }

export function clientList(clients: Client[], query: string) {
  const term = query.trim().toLowerCase()
  return clients.map(client => {
    const profile: Profile = JSON.parse(client.variable_fields ?? '{}')
    return { ...client, profile, category: profile.custom?.Category ?? '' }
  }).filter(client => [client.name, client.email, client.category].some(value => value.toLowerCase().includes(term)))
}

export function clientCsv(clients: Client[], query: string) {
  const lines = [['Name', 'Email', 'Category', 'Contact name', 'First name', 'Last name', 'Contact title', 'Postal address']]
  for (const { name, email, category, profile } of clientList(clients, query)) {
    lines.push([name, email, category, profile.contactName ?? '', profile.firstName ?? '', profile.lastName ?? '', profile.title ?? '', profile.address ?? ''])
  }
  return lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n'
}
