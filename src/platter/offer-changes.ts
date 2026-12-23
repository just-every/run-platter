import type { Bindings } from '../auth.server'
import { changeScopes } from './agent-registry'
import { recordExpiries } from './api/webhooks'
import { currentTime, startOfDate } from './expiry-time'
import { agentAuthority, need, type Actor } from './model'
import { scope } from './permissions'
import { installationZone } from './reports/report-state'

// A decline, loss or win also closes the client's links. That is the one outcome, not a withdrawal beside it.
// Each stream only grows, so its last row read is an exact place to continue.
// A time alone would miss a row recorded just after an earlier read.
export const changeCursor = '^c1(\\.[0-9]{1,16}){4}$'
const reason = (table: string, at: string, kind = '') => `(SELECT reason FROM ${table} r WHERE r.proposal_id=e.proposal_id AND r.revision=e.revision AND r.${at}=e.occurred_at${kind})`
const streams = [
 { row: 'e.rowid', at: 'e.occurred_at', sql: `SELECT e.rowid AS place,e.occurred_at AS at,e.id AS eventId,substr(e.type,10) AS change,e.proposal_id,e.revision,NULL AS questionId,
   CASE e.type WHEN 'proposal.withdrawn' THEN ${reason('p_withdrawals', 'withdrawn_at')}
    WHEN 'proposal.declined' THEN ${reason('p_outcome_records', 'occurred_at', " AND r.kind='declined'")}
    WHEN 'proposal.lost' THEN ${reason('p_outcome_records', 'occurred_at', " AND r.kind='lost'")} END AS reason
  FROM p_webhook_events e WHERE e.type<>'proposal.created'
   AND NOT (e.type='proposal.withdrawn' AND EXISTS(SELECT 1 FROM p_webhook_events o WHERE o.proposal_id=e.proposal_id AND o.revision=e.revision
    AND o.occurred_at=e.occurred_at AND o.type IN ('proposal.declined','proposal.lost','proposal.won')))` },
 { row: 'q.rowid', at: 'q.created_at', sql: `SELECT q.rowid AS place,q.created_at AS at,q.id AS eventId,'asked' AS change,q.proposal_id,q.revision,q.id AS questionId,NULL AS reason
  FROM p_questions q WHERE 1` },
 { row: 'a.rowid', at: 'a.created_at', sql: `SELECT a.rowid AS place,a.created_at AS at,a.id AS eventId,'answered' AS change,q.proposal_id,q.revision,q.id AS questionId,NULL AS reason
  FROM p_question_answers a JOIN p_questions q ON q.id=a.question_id WHERE 1` },
]
type Row = { place: number; at: number; eventId: string; change: string; id: string; revision: number; title: string; clientId: string; clientName: string
 questionId: string | null; reason: string | null; currency: string | null; totalCents: number | null; depositCents: number | null }

/** What changed on visible offers since a point. It reports records and sends nothing. */
export async function readChanges(env: Bindings, actor: Actor, input: { since?: string; cursor?: string; limit?: number }) {
 need(actor.role === 'agent' && actor.keyId && changeScopes.every(s => actor.scopes?.includes(s)), 'No grant for this action', 403)
 const db = env.DB, limit = input.limit ?? 50, now = await currentTime(db)
 const [since, ...places] = input.cursor ? input.cursor.split('.').slice(1).map(Number)
  : [input.since ? startOfDate(input.since, await installationZone(db)) : 0, 0, 0, 0]
 need([since, ...places].every(Number.isSafeInteger), 'Invalid cursor')
 // An offer closes by the clock. Record that here too, so this read never waits for the scheduled run.
 await recordExpiries(db, now)
 const visible = scope(actor, 'view'), grant = agentAuthority(actor)
 const pages = await db.batch<Row>(streams.map(({ sql, row, at }, i) => db.prepare(`SELECT x.*,p.id,p.title,c.id AS clientId,c.name AS clientName,s.currency,s.total_cents AS totalCents,s.deposit_cents AS depositCents
  FROM (${sql} AND ${row}>? AND ${at}>=?) x JOIN p_proposals p ON p.id=x.proposal_id JOIN p_clients c ON c.id=p.client_id
  LEFT JOIN p_acceptances s ON s.proposal_id=p.id AND s.revision=x.revision AND x.change='signed'
  WHERE (${visible.sql}) AND (${grant.sql}) ORDER BY x.place LIMIT ?`).bind(places[i], since, ...visible.values, ...grant.values, limit + 1)))
 const waiting = pages.map(page => page.results), changes = []
 while (changes.length < limit) {
  // Take the oldest head, and never skip ahead within a stream.
  const next = waiting.reduce((best, rows, i) => rows.length && (best < 0 || rows[0].at < waiting[best][0].at) ? i : best, -1)
  if (next < 0) break
  const { place, at, eventId, change, id, revision, title, clientId, clientName, questionId, reason, currency, totalCents, depositCents } = waiting[next].shift()!
  places[next] = place
  changes.push({ eventId, change, at: new Date(at).toISOString(), id, revision, title, clientId, clientName,
   ...(questionId ? { questionId } : {}), ...(reason === null ? {} : { reason }), ...(change === 'signed' ? { currency, totalCents, depositCents } : {}) })
 }
 return { observedAt: new Date(now).toISOString(), changes, more: waiting.some(rows => rows.length > 0), cursor: ['c1', since, ...places].join('.') }
}
