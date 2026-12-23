import type { Bindings } from '../auth.server'
import { progressScopes } from './agent-registry'
import { depositStandsSql } from './agreement-change-model'
import { mismatchOf, mismatchSql } from './deposit-mismatch'
import { documentOf } from './documents/blocks'
import { mailStatusSql, notSentSql, refusalReason, unreachedSql } from './mail-outcome'
import { need, type Actor } from './model'
import { offerSigners } from './named-signers'
import { clientOffers } from './open-offer'
import { failureReason } from './payment-failure-notices'
import { groupRows } from './proposal-rows'
import { salesReport } from './state'
import { trackingSettings } from './tracking'
import { refusalWords, type Step } from './tracking/refusals'

type Refused = { proposal_id: string; revision: number; step: Step; reason: string; verified: number; refused_at: number }
type Payment = { deposit_cents: number; currency: string; snapshot: string; accepted_at: number; stands: number; received: number | null; received_at: number | null
 status: string | null; mismatch: string | null; started_at: number | null; authorized_at: number | null; failure: string | null; failed_at: number | null }
type Stopped = { step: 'delivery' | Step; reason: string; at: string | null; by?: 'buyer' | 'unverified visitor'; also?: string[] }

const time = (at: number | null | undefined) => at == null ? null : new Date(at).toISOString()
const visitor = (row: { verified: number }) => row.verified ? 'buyer' as const : 'unverified visitor' as const
const later = (a: Refused, b: Refused) => b.refused_at - a.refused_at || a.reason.localeCompare(b.reason)

export const cannotKnow = [
 'An opening that was not seen is not the same as not opened. A forwarded copy, a saved PDF or a page that did not reach Platter leaves no trace here.',
 'unverifiedAt is somebody with the link: the buyer, a colleague or a mail scanner. Never tell anyone the buyer opened it. Only a mailbox code shows that the buyer was there.',
 'Platter sees only what reaches it. A buyer whose browser, bank or company stopped them leaves nothing here, so stopped null means nothing was refused, not that nothing is wrong. Ask the buyer.',
]

/** The fields this buyer has to fill in before they can sign. Named from the offer itself, not from what the buyer typed. */
function requiredFields(offer: any) {
 return documentOf(offer).blocks.filter(block => block.type === 'field' && block.required).map(block => block.title)
}

function payment(row: Payment, refused: Refused[]): { payment: Record<string, unknown>; stopped: Stopped | null } {
 const { snapshot, currency, deposit_cents: depositCents } = row, offered = JSON.parse(snapshot).collectionPolicy
 const deposit = { currency, depositCents, startedAt: time(row.started_at), authorizedAt: time(row.authorized_at) }
 if (depositCents === 0) return { payment: { state: 'nothing_due' }, stopped: null }
 if (row.status === 'succeeded' || (row.received ?? 0) >= depositCents) return { payment: { state: 'paid', ...deposit, paidAt: time(row.received_at) }, stopped: null }
 if (!row.stands) return { payment: { state: 'price_changed', ...deposit }, stopped: null }
 const depositMismatch = mismatchOf(row.mismatch)
 if (row.status === 'processing' || depositMismatch) return { payment: { state: 'processing', ...deposit, ...(depositMismatch ? { depositMismatch } : {}) }, stopped: null }
 const failed = row.failed_at === null ? null : { at: time(row.failed_at), reason: failureReason(row.failure!) }
 const state = failed ? 'failed' : row.started_at !== null ? 'begun' : 'not_begun'
 const latest = refused.filter(r => r.step === 'pay').sort(later)[0]
 const stopped: Stopped | null = latest && latest.refused_at > (row.failed_at ?? 0) ? { step: 'pay', reason: refusalWords(latest.reason), at: time(latest.refused_at), by: visitor(latest) }
  : failed ? { step: 'pay', reason: failed.reason, at: failed.at, by: 'buyer' }
  : row.started_at !== null ? { step: 'pay', reason: row.authorized_at === null ? 'The buyer opened the payment form and did not finish it. No refusal is recorded.'
   : 'The buyer confirmed the payment and it has not gone through. No refusal is recorded.', at: time(row.authorized_at ?? row.started_at), by: 'buyer' }
  : null
 return { payment: { state, onlinePayment: Boolean(offered?.enabled), ...deposit, ...(failed ? { failed } : {}),
  ...(offered?.enabled ? {} : { note: 'The buyer cannot pay this deposit on their page. A person bills it or tells them how to pay. You can write that message for them: ask the buyer for something the job needs, then draft it as a reminder. A person sends it.' }) }, stopped }
}

/** How far each buyer got and what Platter refused them on the way. It reports records. It changes and sends nothing. */
export async function readBuyerProgress(env: Bindings, actor: Actor, input: { id?: string; limit?: number; offset?: number }) {
 need(actor.role === 'agent' && actor.keyId && progressScopes.every(scope => actor.scopes?.includes(scope)), 'No grant for this action', 403)
 const db = env.DB, { limit = 50, offset = 0 } = input, money = actor.scopes!.includes('settlements.read')
 const { proposals, now } = await salesReport(env, actor, 'queue', input.id === undefined ? {} : { candidateIds: [input.id] })
 need(input.id === undefined || proposals.length, 'Proposal not found', 404)
 const ids = JSON.stringify(proposals.map(p => p.id)), listed = 'proposal_id IN (SELECT value FROM json_each(?))'
 // What is past its retention was deleted by the report above. Turned off means not read either, whatever is still waiting for its retention to end.
 const tracking = await trackingSettings(db), measured = tracking.enabled ? '1' : '0'
 const [sends, shares, signatures, mails, payments, views, refusals, began] = await db.batch<any>([
  db.prepare(`SELECT proposal_id,revision,MIN(occurred_at) AS at,${unreachedSql('e.proposal_id', 'e.revision')} AS unreached FROM p_webhook_events e WHERE type='proposal.sent' AND ${listed} GROUP BY proposal_id,revision ORDER BY at`).bind(ids),
  db.prepare(`SELECT proposal_id,revision,MIN(code_sent_at) AS asked,MAX(session_verified_at) AS proved FROM p_shares WHERE ${listed} GROUP BY proposal_id,revision`).bind(ids),
  db.prepare(`SELECT proposal_id,revision,COUNT(*) AS signed FROM p_recipient_signatures WHERE ${listed} GROUP BY proposal_id,revision`).bind(ids),
  // The newest mail that carries the link the buyer has now.
  db.prepare(`SELECT m.proposal_id,m.created_at AS at,m.held_reason,${mailStatusSql()} AS status,${notSentSql()} AS unsent,(SELECT MIN(created_at) FROM p_bounce_notices b WHERE b.proposal_id=m.proposal_id AND b.closed_at IS NULL) AS bounced
   FROM p_mail m WHERE m.${listed} AND EXISTS(SELECT 1 FROM p_shares s WHERE s.proposal_id=m.proposal_id AND instr(m.body,s.token)) ORDER BY m.created_at,m.rowid`).bind(ids),
  db.prepare(`SELECT a.proposal_id,a.deposit_cents,a.currency,a.snapshot,a.accepted_at,${depositStandsSql('a')} AS stands,i.status,${mismatchSql('i')} AS mismatch,i.created_at AS started_at,i.authorized_at,
    (SELECT SUM(r.cents) FROM p_payment_records r WHERE r.proposal_id=a.proposal_id AND r.revision=a.revision) AS received,
    (SELECT MAX(r.recorded_at) FROM p_payment_records r WHERE r.proposal_id=a.proposal_id AND r.revision=a.revision) AS received_at,
    f.reason AS failure,f.attempted_at AS failed_at
   FROM p_acceptances a LEFT JOIN p_collection_intents i ON i.proposal_id=a.proposal_id AND i.revision=a.revision
   LEFT JOIN p_deposit_recovery f ON f.id=(SELECT id FROM p_deposit_recovery WHERE intent_id=i.id ORDER BY attempted_at DESC,rowid DESC LIMIT 1)
   WHERE ${money ? 1 : 0} AND a.${listed}`).bind(ids),
  db.prepare(`SELECT proposal_id,revision,verified,MIN(viewed_at) AS first,MAX(viewed_at) AS last,COUNT(*) AS times FROM p_views WHERE ${measured} AND ${listed} GROUP BY proposal_id,revision,verified`).bind(ids),
  db.prepare(`SELECT * FROM p_refused_steps WHERE ${measured} AND ${listed}`).bind(ids),
  db.prepare('SELECT authorized_at AS at FROM p_tracking_authority WHERE singleton=1'),
 ])
 const of = Object.fromEntries(Object.entries({ sends, shares, signatures, mails, payments, views, refusals }).map(([name, { results }]) => [name, groupRows(results, 'proposal_id')])) as Record<string, (id: string) => any[]>
 const signersFor = await offerSigners(db, proposals), clientHas = await clientOffers(db, proposals.filter(p => !p.acceptance).map(p => p.id))
 const measuredSince = tracking.enabled ? Math.max(began.results[0]?.at ?? 0, now - tracking.retention_days * 86400000) : null

 const offers = proposals.flatMap(p => {
  const revision = p.negotiating ? p.sentRevision : p.revision
  const signed = Boolean(p.acceptance), out = signed || p.status === 'expired' || p.negotiating && !p.activeWithdrawal || p.status === 'sent'
  if (!out) return []
  const here = (rows: any[]) => rows.filter(row => row.revision === revision)
  const [share] = here(of.shares(p.id)), partly = here(of.signatures(p.id))[0]?.signed ?? 0, mail = of.mails(p.id).at(-1)
  const seen = here(of.views(p.id)), proven = seen.find(row => row.verified), anybody = seen.find(row => !row.verified)
  const proved = share?.proved ?? null, refused: Refused[] = of.refusals(p.id)
  // An email that was refused or held is no send, unless something shows that the buyer got the offer another way.
  const sent = of.sends(p.id).filter(row => !row.unreached || row.revision === revision && (seen.length || proved !== null))
  const last = sent.findLast(row => row.revision === revision), notSent = !last && of.sends(p.id).some(row => row.revision === revision)

  const opened = { ...(tracking.enabled ? { seen: seen.length > 0, buyerAt: time(proven?.first), buyerLastAt: time(proven?.last), unverifiedAt: time(anybody?.first) } : { seen: null }) }
  // What was refused before the buyer got past it no longer stops them.
  const past = Math.max(proved ?? 0, ...seen.map(row => row.last))
  const blocking = signed ? [] : refused.filter(row => row.step === 'sign' ? row.revision === revision
   : row.step === 'verify' ? row.revision === revision && row.refused_at > (proved ?? 0) : row.step === 'open' && row.refused_at > past).sort(later)
  const waitingFor = signersFor(p)?.stillToSign
  const signing = signed ? { state: 'signed', signedAt: time(p.acceptance.acceptedAt) }
   : { state: blocking.some(row => row.step === 'sign') ? 'refused' : partly ? 'partly_signed' : share?.asked != null || proved !== null ? 'begun' : 'not_begun',
    codeAskedAt: time(share?.asked), mailboxProvedAt: time(proved), ...(partly ? { signatures: partly } : {}), ...(waitingFor ? { stillToSign: waitingFor } : {}) }

  const [row] = of.payments(p.id) as Payment[], paid = signed && row ? payment(row, refused.filter(r => r.revision === p.acceptance.revision)) : null
  const [latest, ...others] = blocking, undelivered = !signed && proved === null && !seen.length && mail && (mail.bounced !== null || of.mails(p.id).every(row => row.unsent))
  // While another version is being prepared, the row holds that version's fields and not the ones the buyer has.
  const fields = latest && /^field_/.test(latest.reason) && !p.negotiating ? requiredFields(p) : []
  const expired = !signed && p.expiry.expired
  const has = clientHas.get(p.id)
  const stopped: Stopped | null = signed ? paid?.stopped ?? null
   : has?.state === 'stopped' ? { step: 'sign', reason: has.says, at: null }
   : expired ? { step: 'sign', reason: `The offer expired unsigned on ${time(p.expiry.deadlineAt)}. Nobody can sign it until a person reopens it or sends a revision.`, at: time(p.expiry.deadlineAt),
    ...(blocking.length ? { also: blocking.map(told) } : {}) }
   : undelivered ? { step: 'delivery', reason: mail.bounced !== null ? 'The email with the link bounced.' : ['The email with the link did not go out.', refusalReason(mail.held_reason)].filter(Boolean).join(' '), at: time(mail.bounced ?? mail.at) }
   : latest ? { step: latest.step, reason: refusalWords(latest.reason) + (fields.length ? ` The offer requires: ${fields.join(', ')}.` : ''), at: time(latest.refused_at), by: visitor(latest),
    ...(others.length ? { also: others.map(told) } : {}) } : null
  const reached = paid && paid.payment.state !== 'not_begun' ? 'payment' : signed ? 'signed' : signing.state !== 'not_begun' ? 'signing' : opened.seen ? 'opened' : notSent ? 'not_sent' : 'sent'
  return [{ id: p.id, title: p.title, clientName: p.clientName, revision, reached, stopped,
   sent: { at: time(last?.at ?? null), firstAt: time(sent[0]?.at), revisionsSent: sent.length, email: mail?.status ?? null, closesAt: signed ? null : time(p.expiry.deadlineAt) },
   opened, signing, ...(signed ? { payment: paid?.payment ?? { state: 'hidden', reason: 'Seeing payments needs the settlements.read permission.' } } : {}) }]
 })
 const settled = (row: typeof offers[number]) => ['paid', 'nothing_due', 'price_changed', 'hidden'].includes(String((row.payment as any)?.state))
 // A sale with nothing left to do on the buyer's page is no buyer on the way. Asked for by id, it still answers.
 const open = input.id === undefined ? offers.filter(row => !settled(row)) : offers
 need(input.id === undefined || open.length, 'The buyer has no open offer or agreement here: it was not sent yet, or was withdrawn, declined or lost.', 409)
 open.sort((a, b) => Number(b.stopped !== null) - Number(a.stopped !== null) || (b.stopped?.at ?? '').localeCompare(a.stopped?.at ?? '') || (a.sent.at ?? '').localeCompare(b.sent.at ?? '') || a.id.localeCompare(b.id))
 const end = offset + limit
 return { observedAt: time(now), tracking: tracking.enabled ? { on: true, since: time(measuredSince), retentionDays: tracking.retention_days, note: 'Openings and refused steps from before since are not known.' }
  : { on: false, note: 'The owner measures no views, so Platter does not say whether an offer was opened or a step refused. Signatures and payments are business records and still show.' },
  ...(money ? {} : { paymentsHidden: 'Signed offers are not listed, because seeing payments needs the settlements.read permission.' }),
  offers: open.slice(offset, end), count: open.length, nextOffset: end < open.length ? end : null, cannotKnow }
}

function told(row: Refused) {
 return `${time(row.refused_at)}, ${visitor(row)}: ${refusalWords(row.reason)}`
}
