import { need, text, email, type Actor } from './model'
import { proposalSignatures, recipientInput, recipientPlan, requiredRecipient, type Recipient } from './recipients'

/** The client's own people an agent names on a draft, as the plan the owner would save. A person still approves it and only the owner sends it. */
export async function namedSigners(db: D1Database, actor: Actor, clientId: unknown, given: unknown, old: any): Promise<Recipient[]> {
 const before = old ? recipientPlan(old) : []
 need(before.every(r => r.role === 'signer' && r.group === 1), 'The owner set roles or a signing order on this offer. Only the owner changes who signs it.', 403)
 need(Array.isArray(given) && given.length !== 1 && given.length <= 10, 'Name everyone who signs, from two to ten people and the client among them. Leave signers out when only the client signs. On a revision an empty list goes back to the client alone.')
 if (!given.length) return []
 const people = given.map((person: any) => {
  need(person && typeof person === 'object' && Object.keys(person).every(key => ['name', 'email'].includes(key)),
   'Each signer takes only a name and an email. Only the owner adds another role, the firm’s own signature or a signing order.')
  const address = email(person.email)
  return { id: before.find(r => r.email === address)?.id ?? crypto.randomUUID(), name: text(person.name, 'a signer name', 200), email: address, role: 'signer', group: 1 }
 })
 const client = await db.prepare('SELECT email FROM p_clients WHERE id=?').bind(clientId).first<{ email: string }>()
 need(client, 'Client not found', 404)
 const own = people.find(r => r.email === client.email.trim().toLowerCase())
 need(own, 'Name the client among the signers, with the email address saved for them. If they do not sign, ask the owner to set who does.')
 const firm = await db.prepare("SELECT email FROM oa_operators WHERE status='active' AND lower(email) IN (SELECT value FROM json_each(?))").bind(JSON.stringify(people.map(r => r.email))).first<{ email: string }>()
 need(!firm, `${firm?.email} belongs to the firm. Name only people who sign for the client. Only the owner adds the firm’s own signature.`, 403)
 // Fields on the page that belong to the client go to the first signer.
 return recipientInput([own, ...people.filter(r => r !== own)], actor)
}

export interface OfferSigners {
 people: (Omit<Recipient, 'group'> & { order?: number; signedAt: string | null })[]
 /** Set while the offer is out with the client. */
 stillToSign?: string[]; note?: string
}
/** Who signs each offer and who has not yet, for offers where that is set. It never carries a private link. */
export async function offerSigners(db: D1Database, offers: any[]) {
 const revisionOf = (p: any) => p.negotiating ? p.sentRevision : p.revision
 const signaturesFor = await proposalSignatures(db, offers.filter(p => recipientPlan(p).length).map(p => ({ id: p.id, revision: revisionOf(p) })))
 return (p: any): OfferSigners | undefined => {
  const plan = recipientPlan(p).filter(requiredRecipient)
  if (!plan.length) return undefined
  const signed = new Map(signaturesFor(p.id).filter((s: any) => s.voided_at === null).map((s: any) => [s.slot_id, s.signed_at as number]))
  const ordered = new Set(plan.map(r => r.group)).size > 1, open = p.status === 'sent' || p.negotiating && !p.activeWithdrawal
  const people = plan.map(({ id, name, email, role, group }) => ({ id, name, email, role, ...(ordered ? { order: group } : {}), signedAt: signed.has(id) ? new Date(signed.get(id)!).toISOString() : null }))
  return { people, ...(open ? { stillToSign: people.filter(person => person.signedAt === null).map(person => person.name),
    note: 'The agreement is complete once everyone has signed. No reminder emails go out for it. An expiry warning, if one is set, goes only to whoever has not signed. Otherwise a person writes to them.' }
   : ['draft', 'approved'].includes(p.status) ? { note: 'Each person signs for themselves. After approval only the owner sends this offer, from the proposal page.' } : {}) }
 }
}
