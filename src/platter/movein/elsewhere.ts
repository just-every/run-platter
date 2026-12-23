import { readCents } from './amounts'
import { products, type Product } from './old-product'
import type { RetainedOffer } from './pandadoc-report'
import { stoppedAmong } from '../stops'

export type Retained = { id: string; product: Product; moveinId: string; sha256: string; filename: string; title: string; disposition: string; offer: RetainedOffer
 /** What PandaDoc's report says was paid there so far, such as a deposit. */
 paidCents: number | null }
/** Two rows of p_imported_documents AS d are the same offer when one product gave both the same document id. */
export const sameOffer = "json_extract(d.data_json,'$.provider'),json_extract(d.data_json,'$.offer.documentId')"
/** What was reported last holds. Rows with one updated date, or none, are told apart by the import they came with. */
export const newestFirst = "COALESCE(json_extract(d.data_json,'$.offer.updated'),'') DESC,COALESCE(json_extract(d.data_json,'$.offer.later'),0) DESC,d.rowid DESC"
/** The newest row of each document another product reported. A document keeps every earlier row. */
export async function currentOffers(db: D1Database, state?: string): Promise<Retained[]> {
 return (await db.prepare(`SELECT id,provider,movein_id AS moveinId,sha256,filename,title,disposition,offer,paid FROM (SELECT json_extract(d.data_json,'$.report.Paid') AS paid, d.id,json_extract(d.data_json,'$.provider') AS provider,json_extract(d.data_json,'$.moveinId') AS movein_id,json_extract(d.data_json,'$.sha256') AS sha256,
   json_extract(d.data_json,'$.filename') AS filename,json_extract(d.data_json,'$.title') AS title,json_extract(d.data_json,'$.disposition') AS disposition,json_extract(d.data_json,'$.offer') AS offer,
   ROW_NUMBER() OVER (PARTITION BY ${sameOffer} ORDER BY ${newestFirst}) AS newest
  FROM p_imported_documents d WHERE json_extract(d.data_json,'$.offer.documentId') IS NOT NULL) WHERE newest=1 AND (? IS NULL OR json_extract(offer,'$.state')=?) ORDER BY title,id`)
  .bind(state ?? null, state ?? null).all<Omit<Retained, 'offer' | 'product' | 'paidCents'> & { offer: string; provider: string | null; paid: string | null }>()).results.map(({ provider, paid, ...row }) => {
   const product = products.find(product => product.toLowerCase() === provider) ?? 'PandaDoc'
   return { ...row, product, offer: JSON.parse(row.offer), paidCents: product === 'PandaDoc' && paid ? readCents(paid) : null }
  })
}
export const offerLine = ({ product, title, offer, paidCents }: Retained) => ({ ...(paidCents ? { paidCents } : {}), documentId: offer.documentId, product, title, status: offer.status, ...(offer.client ? { client: offer.client } : {}), ...(offer.due && offer.state !== 'signed' ? { openUntil: offer.due } : {}), ...(offer.expires && offer.state === 'open' ? { runsOut: offer.expires } : {}), sent: offer.sent ?? null, viewed: offer.viewed ?? null, totalCents: offer.cents, currency: offer.currency,
 recipients: offer.recipients, ...(offer.note ? { note: offer.note } : {}) })
/** The same lines, marked where somebody named on them is on the do-not-email list here. The old product does not read that list.
 * A report that prints no email still names the person, and the client list here knows their address.
 * An offer that names nobody yet is marked by the name of a client on the list in its title, and says so. */
export async function offerLines(db: D1Database, offers: Retained[]) {
 const people = offers.flatMap(entry => entry.offer.recipients), known = people.some(person => !person.email) || offers.some(entry => !entry.offer.recipients.length) ? await buyers(db) : []
 const stopped = await stoppedAmong(db, [...people.flatMap(person => person.email || []), ...known.map(client => client.email)]), names = [...new Set(known.filter(client => stopped.has(client.email)).flatMap(namesOf))]
 return offers.map(entry => ({ ...offerLine(entry), ...(entry.offer.recipients.some(person => person.email ? stopped.has(person.email) : names.includes(plain(person.name))) ? { askedNotToBeEmailed: true }
  : !entry.offer.recipients.length && inTitle(entry.title, names) ? { askedNotToBeEmailed: true, matchedBy: 'title' } : {}) }))
}
const buyers = async (db: D1Database) => (await db.prepare('SELECT name,email,variable_fields FROM p_clients').all<Buyer>()).results
const namesOf = (client: Buyer) => [client.name, JSON.parse(client.variable_fields || '{}').contactName ?? ''].map(plain).filter(Boolean)
/** Signed there, with money still to come there. Asking for it here would ask twice. */
export const awaitingPayment = ({ offer }: Retained) => /^(a)?waiting/i.test(offer.status) && offer.state === 'signed'
/** A buyer's no, in the words of each product. */
export const saidNo = ({ status }: { status: string }) => /^(declined|lost)$/i.test(status)
/** It ran out with no answer. DocuSign voids such an envelope and gives that as the reason. */
export const ranOut = ({ status, reason }: { status: string; reason?: string }) => /^expired$/i.test(status) || /^voided$/i.test(status) && /\bexpired\b/i.test(reason ?? '')
/** Qwilr's export names no buyer until they accept. The page's own title is all there is, so a client named in it is a reason to look. */
const inTitle = (title: string, names: string[]) => { const words = ` ${plain(title).replace(/[^\p{L}\p{N}&]+/gu, ' ')} `; return names.some(name => name.length > 3 && words.includes(` ${name.replace(/[^\p{L}\p{N}&]+/gu, ' ').trim()} `)) }
const plain = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
type Buyer = { name: string; email: string; variable_fields?: string | null }
const openElsewhereNote = 'This buyer already has these offers from the product you moved from. If this one is for the same work, do not send it: finish the old one there, or have it voided there first. matchedBy name is the same person or company, perhaps at another address: recipients says who has it.'
const signedNote = 'This buyer accepted these in the product you moved from. If this one is for the same work, do not send it: it is agreed already. If it takes the place of one, say so in its scope and end the old one where it is billed.'
/** What the old product holds of this buyer, for whoever drafts, checks or says yes to an offer here: what is still open there, and what they accepted there, newest first. */
export async function buyerElsewhere(db: D1Database, client: Buyer) {
 const all = await currentOffers(db), open = sameBuyer(all.filter(isOpen), client)
 const signed = sameBuyer(all.filter(entry => entry.offer.state === 'signed').sort((a, b) => (b.offer.sent ?? '').localeCompare(a.offer.sent ?? '')), client)
 return { ...(open.length ? { openElsewhere: open, openElsewhereNote } : {}), ...(signed.length ? { signedElsewhere: { count: signed.length, offers: signed.slice(0, 5) }, signedElsewhereNote: signedNote } : {}) }
}
/** The same about the buyer of one offer here, so that whoever drafts it hears before asking a person for a yes. */
export async function elsewhereFor(db: D1Database, proposalId: string) {
 const buyer = await db.prepare('SELECT c.name,c.email,c.variable_fields FROM p_proposals p JOIN p_clients c ON c.id=p.client_id WHERE p.id=?').bind(proposalId).first<Buyer>()
 return buyer ? buyerElsewhere(db, buyer) : {}
}
const isOpen = (entry: Retained) => ['open', 'unknown'].includes(entry.offer.state)
export const stillOpen = async (db: D1Database) => (await currentOffers(db)).filter(isOpen)
/** Which of these offers another product holds for this client. Matched by email, or by the name of the person or company, so an offer to a colleague or to another address counts too. */
export function sameBuyer(open: Retained[], client: Buyer) {
 const names = namesOf(client)
 return open.flatMap(entry => {
  const by = entry.offer.recipients.some(person => person.email === client.email.toLowerCase()) ? 'email' : entry.offer.recipients.some(person => [person.name, entry.offer.client ?? ''].some(name => names.includes(plain(name)))) ? 'name'
   : !entry.offer.recipients.length && inTitle(entry.title, names) ? 'title' : null
  return by ? [{ ...offerLine(entry), matchedBy: by }] : []
 })
}
