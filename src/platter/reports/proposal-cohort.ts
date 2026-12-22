import { currentTime } from '../expiry-time'
import { need, type Actor } from '../model'
import { scope } from '../permissions'
import { firstPrices } from './first-price'

export function utcMidnight(date: string) {
 const at = Date.parse(date + 'T00:00:00Z')
 need(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) && date >= '0001-01-01' &&
  Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date, 'Use a real UTC date in YYYY-MM-DD form')
 return at
}

export function firstSendPeriod(firstSentFrom: string, firstSentTo: string) {
 const startAt = utcMidnight(firstSentFrom), lastDay = utcMidnight(firstSentTo)
 need(startAt <= lastDay, 'First send start exceeds end')
 return { firstSentFrom, firstSentTo, timeZone: 'UTC', startAt, endBefore: lastDay + 86400000 }
}

type Period = ReturnType<typeof firstSendPeriod>

type Evidence = {
 id: string; revision: number; status: 'sent' | 'accepted'; invitations: number
 gap: 'missing_send_event' | 'incomplete_send_history' | null
 event_id: string | null; sent_revision: number | null; occurred_at: number | null
 deadline_at: number | null; withdrawn_at: number | null; outcome: 'declined' | 'lost' | 'won' | null
 accepted_at: number | null; currency: string; option_id: string; total_cents: number; unpriced: number
}

// Read the live offer, even while an unsent negotiation sits beside it. Rank
// over the entire visible history BEFORE applying dates. Expiry restarts on
// reissue and an invitation can be queued many times for the same revision.
function offerEvidence(db: D1Database, actor: Actor, period: Period, observedAt: number) {
 const visibility = scope(actor, 'view')
 return db.prepare(`WITH visible AS (
   SELECT p.id, p.revision, p.status, p.previous_sent_revision
   FROM p_proposals p WHERE p.status IN ('sent','accepted') AND (${visibility.sql})
  ), sends AS (
   SELECT e.proposal_id, e.id, e.revision, e.occurred_at,
    MIN(e.revision) OVER (PARTITION BY e.proposal_id) AS earliest_revision,
    ROW_NUMBER() OVER (PARTITION BY e.proposal_id ORDER BY e.occurred_at, e.revision, e.id) AS position
   FROM p_webhook_events e JOIN visible v ON v.id=e.proposal_id
   WHERE e.type='proposal.sent' AND e.status='sent'
  ), invitations AS (
   SELECT m.proposal_id, COUNT(*) AS invitations, MIN(m.revision) AS invitation_revision
   FROM p_invitation_messages m JOIN visible v ON v.id=m.proposal_id GROUP BY m.proposal_id
  ), history AS (
   SELECT v.id, v.revision, v.status, s.id AS event_id, s.revision AS sent_revision, s.occurred_at,
    COALESCE(i.invitations,0) AS invitations,
    CASE WHEN s.id IS NULL THEN 'missing_send_event'
     -- A later transition cannot date a known earlier offer.
     WHEN typeof(s.occurred_at)!='integer' OR s.occurred_at>? OR s.revision>v.revision
      OR s.revision>v.previous_sent_revision OR s.revision>i.invitation_revision OR s.revision>s.earliest_revision
      OR EXISTS (SELECT 1 FROM p_withdrawals prior WHERE prior.proposal_id=v.id AND prior.revision<s.revision)
     THEN 'incomplete_send_history' END AS gap
   FROM visible v
   LEFT JOIN sends s ON s.proposal_id=v.id AND s.position=1
   LEFT JOIN invitations i ON i.proposal_id=v.id
  )
  SELECT h.*, x.deadline_at, w.withdrawn_at, COALESCE(o.kind,legacy.kind) AS outcome,
   a.accepted_at, a.currency, a.option_id, a.total_cents, json_array_length(a.snapshot,'$.options')=0 AS unpriced
  FROM history h
  LEFT JOIN p_expiry x ON x.proposal_id=h.id
  LEFT JOIN p_withdrawals w ON w.proposal_id=h.id AND w.revision=h.revision
  LEFT JOIN p_outcome_records o ON o.proposal_id=w.proposal_id AND o.revision=w.revision
  LEFT JOIN p_outcomes legacy ON legacy.proposal_id=w.proposal_id AND legacy.revision=w.revision
  LEFT JOIN p_acceptances a ON h.gap IS NULL AND a.proposal_id=h.id AND a.revision=h.revision
  WHERE h.gap IS NOT NULL OR (h.occurred_at>=? AND h.occurred_at<?)
  ORDER BY h.occurred_at,h.id`).bind(...visibility.values, observedAt, period.startAt, period.endBefore)
}

function decision(row: Evidence, observedAt: number): 'accepted' | 'unknown' | 'withdrawn' | 'expired' | 'open' {
 if (row.status === 'accepted') {
  return row.accepted_at !== null && row.accepted_at <= observedAt ? 'accepted' : 'unknown'
 }
 if (row.withdrawn_at !== null) return 'withdrawn'
 if (row.deadline_at !== null && row.deadline_at <= observedAt) return 'expired'
 return 'open'
}

export async function prepareProposalCohort(db: D1Database, actor: Actor, period: Period) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const observedAt = await currentTime(db)
 return {
  statement: offerEvidence(db, actor, period, observedAt),
  project: (result: D1Result) => proposalCohort(result.results as Evidence[], period, observedAt),
 }
}

export async function readProposalCohort(db: D1Database, actor: Actor, period: Period) {
 const query = await prepareProposalCohort(db, actor, period)
 const cohort = query.project(await query.statement.all())
 return { ...cohort, firstPrice: await firstPrices(db, cohort.rows, cohort.undated.rows.map(row => row.id)) }
}

function proposalCohort(evidence: Evidence[], period: Period, observedAt: number) {
 const rows = [], undated = []
 const counts = { proposals: 0, open: 0, accepted: 0, withdrawn: 0, expired: 0, unknown: 0 }
 const totals = new Map<string, { currency: string; count: number; totalCents: number }>()
 let unpricedAcceptedCount = 0
 for (const row of evidence) {
  const { id, revision, sent_revision: firstRevision, occurred_at: at } = row
  if (row.gap) {
   undated.push({ id, revision, reason: row.gap })
   continue
  }
  const status = decision(row, observedAt)
  counts.proposals++
  counts[status]++
  const acceptance = status === 'accepted' ? {
   revision, acceptedAt: row.accepted_at, currency: row.currency,
   optionId: row.unpriced ? null : row.option_id, totalCents: row.unpriced ? null : row.total_cents,
  } : null
  if (acceptance) {
   const { currency, totalCents } = acceptance
   if (totalCents === null) unpricedAcceptedCount++
   else {
    const total = totals.get(currency) ?? { currency, count: 0, totalCents: 0 }
    total.count++
    total.totalCents += totalCents
    need(Number.isSafeInteger(total.totalCents), 'Accepted value exceeds the exact reporting limit', 409)
    totals.set(currency, total)
   }
  }
  rows.push({ id, revision, status, firstSend: { eventId: row.event_id, revision: firstRevision, occurredAt: at },
   invitationsQueued: row.invitations, deadlineAt: row.deadline_at, withdrawnAt: row.withdrawn_at,
   recordedOutcome: row.outcome, acceptance })
 }
 return { period, observedAt, counts, rows, acceptedTotals: [...totals.values()].sort((a,b) => a.currency.localeCompare(b.currency)),
  unpricedAcceptedCount, undated: { count: undated.length, rows: undated } }
}
