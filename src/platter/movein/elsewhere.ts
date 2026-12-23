import type { RetainedOffer } from './pandadoc-report'

export type Retained = { id: string; moveinId: string; sha256: string; filename: string; title: string; disposition: string; offer: RetainedOffer }
/** The newest row of each document another product reported. A document keeps every earlier row. */
export async function currentOffers(db: D1Database, state?: string): Promise<Retained[]> {
 return (await db.prepare(`SELECT id,movein_id AS moveinId,sha256,filename,title,disposition,offer FROM (SELECT d.id,json_extract(d.data_json,'$.moveinId') AS movein_id,json_extract(d.data_json,'$.sha256') AS sha256,
   json_extract(d.data_json,'$.filename') AS filename,json_extract(d.data_json,'$.title') AS title,json_extract(d.data_json,'$.disposition') AS disposition,json_extract(d.data_json,'$.offer') AS offer,
   ROW_NUMBER() OVER (PARTITION BY json_extract(d.data_json,'$.offer.documentId') ORDER BY COALESCE(json_extract(d.data_json,'$.offer.updated'),'') DESC,COALESCE(json_extract(d.data_json,'$.offer.later'),0) DESC,d.rowid DESC) AS newest
  FROM p_imported_documents d WHERE json_extract(d.data_json,'$.offer.documentId') IS NOT NULL) WHERE newest=1 AND (? IS NULL OR json_extract(offer,'$.state')=?) ORDER BY title,id`)
  .bind(state ?? null, state ?? null).all<Omit<Retained, 'offer'> & { offer: string }>()).results.map(row => ({ ...row, offer: JSON.parse(row.offer) }))
}
export const offerLine = ({ title, offer }: Retained) => ({ documentId: offer.documentId, title, status: offer.status, sent: offer.sent ?? null, viewed: offer.viewed ?? null, totalCents: offer.cents, currency: offer.currency,
 recipients: offer.recipients, ...(offer.note ? { note: offer.note } : {}) })
/** Signed there, with money still to come there. Asking for it here would ask twice. */
export const awaitingPayment = ({ offer }: Retained) => /^waiting/i.test(offer.status) && offer.state === 'signed'
/** Qwilr's export names no buyer until they accept. The page's own title is all there is, so a client named in it is a reason to look. */
const inTitle = (title: string, names: string[]) => { const words = ` ${plain(title).replace(/[^\p{L}\p{N}&]+/gu, ' ')} `; return names.some(name => name.length > 3 && words.includes(` ${name.replace(/[^\p{L}\p{N}&]+/gu, ' ').trim()} `)) }
const plain = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
/** Offers another product still has open with this client. Matched by email, or by name where the export gave no email. */
type Buyer = { name: string; email: string; variable_fields?: string | null }
export const openElsewhere = async (db: D1Database, client: Buyer) => sameBuyer(await stillOpen(db), client)
export const openElsewhereNote = 'This buyer already has these offers from the product you moved from. If this one is for the same work, do not send it: finish the old one there, or have it voided there first.'
/** The same question about the buyer of one offer here, so that whoever drafts it hears before asking a person for a yes. */
export async function openElsewhereFor(db: D1Database, proposalId: string) {
 const buyer = await db.prepare('SELECT c.name,c.email,c.variable_fields FROM p_proposals p JOIN p_clients c ON c.id=p.client_id WHERE p.id=?').bind(proposalId).first<Buyer>()
 return buyer ? openElsewhere(db, buyer) : []
}
export const stillOpen = async (db: D1Database) => (await currentOffers(db)).filter(entry => ['open', 'unknown'].includes(entry.offer.state))
export function sameBuyer(open: Retained[], client: Buyer) {
 const names = [client.name, JSON.parse(client.variable_fields || '{}').contactName ?? ''].map(plain).filter(Boolean)
 return open.flatMap(entry => {
  const by = entry.offer.recipients.some(person => person.email === client.email.toLowerCase()) ? 'email' : entry.offer.recipients.some(person => !person.email && names.includes(plain(person.name))) ? 'name'
   : !entry.offer.recipients.length && inTitle(entry.title, names) ? 'title' : null
  return by ? [{ ...offerLine(entry), matchedBy: by }] : []
 })
}
