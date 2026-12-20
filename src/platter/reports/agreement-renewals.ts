import { addDays, calendarDate } from '../expiry-time'
import { agentAuthority, need, type Actor } from '../model'
import { scope } from '../permissions'
import { occurrence, recurrenceInput, type Recurrence } from '../recurring'
import { utcMidnight } from './proposal-cohort'

export function renewalPeriod(renewalFrom: string, renewalTo: string) {
 need(utcMidnight(renewalFrom) <= utcMidnight(renewalTo), 'Renewal start exceeds end')
 return { renewalFrom, renewalTo }
}

type Period = ReturnType<typeof renewalPeriod>
type Evidence = {
 id: string; revision: number; option_id: string | null
 frozen_id: string | null; frozen_revision: number | null
 option_count: number | null; matches: number; selected: string | null
 recurring: string | null; followups: string
}
type Fee = Partial<Recurrence> & { renewalOn?: string }
type Followup = { termEnd: string; renewsOn: string; dueDate: string; closedAt: number | null }

// Keep the acceptance and its reviews in one scoped read. Never join one review
// to every fee line, or load the signed document, contacts or review text.
function evidence(db: D1Database, actor: Actor) {
 const visibility = scope(actor, 'view')
 return db.prepare(`WITH visible AS (
   SELECT p.id, p.revision, a.option_id, CASE WHEN json_valid(a.snapshot) THEN a.snapshot END AS frozen
   FROM p_proposals p LEFT JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision
   WHERE p.status='accepted' AND (${visibility.sql})
  )
  SELECT id, revision, option_id,
   json_extract(frozen,'$.id') AS frozen_id, json_extract(frozen,'$.revision') AS frozen_revision,
   CASE WHEN json_type(frozen,'$.options')='array' THEN json_array_length(frozen,'$.options') END AS option_count,
   (SELECT count(*) FROM json_each(frozen,'$.options') o
    WHERE CASE WHEN o.type='object' THEN json_extract(o.value,'$.id') END=v.option_id) AS matches,
   json_extract(frozen,'$.selection.optionId') AS selected,
   CASE WHEN json_type(frozen,'$.selection.fees.recurring')='array'
    THEN json_extract(frozen,'$.selection.fees.recurring') END AS recurring,
   (SELECT json_group_array(json_object('termEnd',f.term_end,'renewsOn',f.renews_on,
     'dueDate',f.due_date,'closedAt',f.closed_at))
    FROM p_renewal_followups f WHERE f.proposal_id=v.id) AS followups
  FROM visible v ORDER BY id`).bind(...visibility.values)
}

function followup(work: Followup[], termEnd: string, renewsOn: string) {
 const related = work.filter(f => f.termEnd === termEnd || f.renewsOn === renewsOn)
 if (!related.length) return { status: 'not_recorded' }
 const [row] = related
 if (related.length !== 1 || row.termEnd !== termEnd || row.renewsOn !== renewsOn ||
  (row.closedAt !== null && !Number.isSafeInteger(row.closedAt))) return { status: 'ambiguous' }
 try {
  return { status: row.closedAt === null ? 'open' : 'closed', dueDate: calendarDate(row.dueDate) }
 } catch { return { status: 'ambiguous' } }
}

// The recorded renewal day is required. Recomputing an occurrence only checks
// consistency, never supplies a missing date or projects another renewal.
function checkedFee(fee: Fee) {
 if (typeof fee?.startsOn !== 'string' || !Number.isInteger(fee.term) || typeof fee.renewalOn !== 'string') return
 try {
  const { recurrence } = recurrenceInput({ interval: fee.interval, startsOn: fee.startsOn, term: fee.term })
  if (recurrence && occurrence(recurrence, recurrence.term) === fee.renewalOn)
   return { recurrence, renewsOn: fee.renewalOn }
 } catch { /* An invalid archived line must not hide other dates. */ }
}

function agreementTerms(fees: Fee[], work: Followup[], period: Period) {
 const byDate = new Map<string, Map<string, Recurrence>>()
 let invalid = false
 for (const fee of fees) {
  const checked = checkedFee(fee)
  if (!checked) { invalid = true; continue }
  const { recurrence, renewsOn } = checked
  if (renewsOn < period.renewalFrom || renewsOn > period.renewalTo) continue
  const distinct = byDate.get(renewsOn) ?? new Map<string, Recurrence>()
  distinct.set(JSON.stringify(recurrence), recurrence)
  byDate.set(renewsOn, distinct)
 }
 const terms = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([renewsOn, schedules]) => {
  const termEnd = addDays(renewsOn, -1)
  return { renewsOn, termEnd, recurrences: [...schedules.values()], followup: followup(work, termEnd, renewsOn) }
 })
 return { terms, invalid }
}

export async function readAgreementRenewals(db: D1Database, actor: Actor, period: Period) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const guard = agentAuthority(actor)
 const [access, result] = await db.batch([
  db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values),
  evidence(db, actor),
 ])
 need(access.results.length === 1, 'Agent access ended', 401)
 const rows = [], unresolved = []
 let termCount = 0
 for (const row of result.results as Evidence[]) {
  const { id, revision, option_id: optionId } = row
  if (optionId === null) {
   unresolved.push({ id, revision, reason: 'missing_acceptance' })
  } else if (row.frozen_id !== id || row.frozen_revision !== revision || row.option_count === null) {
   unresolved.push({ id, revision, reason: 'invalid_snapshot' })
  } else if (row.option_count === 0) {
   continue // Signature-only document.
  } else if (row.matches !== 1 || (row.selected !== null && row.selected !== optionId)) {
   unresolved.push({ id, revision, reason: 'selection_mismatch' })
  } else {
   const fees: Fee[] = row.recurring ? JSON.parse(row.recurring) : []
   if (!row.selected || !fees.length) {
    unresolved.push({ id, revision, reason: 'no_recurring_evidence' })
    continue
   }
   const { terms, invalid } = agreementTerms(fees, JSON.parse(row.followups), period)
   if (invalid) unresolved.push({ id, revision, reason: 'invalid_term' })
   if (!terms.length) continue
   termCount += terms.length
   rows.push({ id, revision, optionId, terms })
  }
 }
 // SQL orders by ID, so agreements with the same earliest renewal stay stable.
 rows.sort((a, b) => a.terms[0].renewsOn.localeCompare(b.terms[0].renewsOn))
 return { period, counts: { agreements: rows.length, terms: termCount }, rows, unresolved,
  renewalProposal: 'unknown',
  basis: 'Inclusive renewal dates from accepted recurring fees. Count each agreement once and each of its distinct dates once. ' +
   'Only exact dated reviews are linked. Renewal, churn, collection and payment outcomes remain unknown.' }
}
