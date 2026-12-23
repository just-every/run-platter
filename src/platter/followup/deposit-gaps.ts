import { agentAuthority, hash, need, type Actor } from '../model'
import { takesAllotment } from '../payment-allocations'
import type { Allocation } from '../payment-application'
import { prepareSettlements, settlement } from '../reports/recorded-revenue'
import { applicationStatements, describes, settlementApplication } from '../reports/settlement-application'

type Request = { owner?: string; limit?: number; cursor?: string }
type Terms = {
 id: string; snapshot: string | null; ownerId: string | null
 sentAt: number | null; offerDeadlineAt: number | null; disputed: number
}

/** Limits that say only which amount a receipt or a return belonged to, never that the money itself is in doubt. */
const explained = ['no_frozen_schedule', 'several_signers','unknown_history', 'unattributed_return']

// Use the same scoped snapshot and evidence rules as exact settlement reads.
// No proposal state, private threads or follow-up dates enter this projection.
export async function readDepositGaps(db: D1Database, actor: Actor, { owner, limit = 50, cursor }: Request) {
 need(actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const source = await prepareSettlements(db, actor)
 const guard = agentAuthority(actor)
 const [access, money, terms, records] = await db.batch([
  db.prepare(`SELECT MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AS observedAt
   WHERE ${guard.sql}`).bind(Date.now(), ...guard.values),
  source.statement, ...applicationStatements(db, actor),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const { observedAt } = access.results[0] as { observedAt: number }
 const agreements = source.project(money, true)
 const byId = new Map((terms.results as Terms[]).map(t => [t.id, t]))
 const allocations = new Map<string, Allocation[]>()
 for (const row of records.results as Allocation[]) {
  const group = allocations.get(row.proposal_id) ?? []
  group.push(row)
  allocations.set(row.proposal_id, group)
 }

 const rows = []
 for (const agreement of agreements.values()) {
  const { id, revision, acceptedAt, currency, totalCents, depositCents } = agreement
  const { ownerId, sentAt, offerDeadlineAt, snapshot, disputed } = byId.get(id)!
  if (owner && (ownerId ?? 'unrecorded') !== owner) continue
  const { remainingDepositCents, unappliedCents, limits } = await settlementApplication(agreement, snapshot, allocations.get(id) ?? [])
  const { depositShortfallCents, outstandingCents, overpaidCents, receivedCents, refundedCents, uncertainRefundCents, depositMismatch } = settlement(agreement)
  // Paid in full to the cent: which amount a receipt was for no longer matters. Anything that could still move money keeps the row.
  if (outstandingCents === 0 && overpaidCents === 0 && !disputed && !depositMismatch && !agreement.processingCents && limits.every(l => explained.includes(l))) continue
  const review = Boolean(disputed || depositMismatch) || remainingDepositCents === null || !limits.every(describes)
  // Where no payment can be put on the deposit itself, received money covers it as part of the whole.
  const applied = remainingDepositCents === 0 || snapshot !== null && !takesAllotment(JSON.parse(snapshot))
  if (!review && applied && depositShortfallCents === 0) continue
  rows.push({ id, revision, ownerId, acceptedAt, sentAt, offerDeadlineAt, currency, totalCents, depositCents,
   ...(agreement.change ? { currentTotalCents: agreement.change.totalCents, currentDepositCents: agreement.change.depositCents } : {}), receivedCents, refundedCents, uncertainRefundCents, unappliedCents, remainingDepositCents, depositShortfallCents, outstandingCents,
   ...(agreement.processingCents ? { processingCents: agreement.processingCents } : {}), ...(depositMismatch ? { depositMismatch } : {}), limits, disputed: Boolean(disputed), review })
 }

 // Bind only the visible ordered results. Hidden changes must not disturb a page.
 const count = rows.length
 if (!cursor && count <= limit) return { observedAt, rows, count, nextCursor: null }
 const stamp = await hash(JSON.stringify(['deposit-gaps-v1', actor.id, actor.keyId, owner, limit, rows]))
 const cursorAt = async (offset: number) => offset + '.' + await hash(JSON.stringify([stamp, offset]))
 const start = cursor ? Number(cursor.split('.')[0]) : 0
 if (cursor) need(start < count && cursor === await cursorAt(start),
  'Deposit evidence changed or cursor invalid. Discard prior pages and restart without a cursor.', 409)
 const end = start + limit
 return { observedAt, rows: rows.slice(start, end), count, nextCursor: end < count ? await cursorAt(end) : null }
}
