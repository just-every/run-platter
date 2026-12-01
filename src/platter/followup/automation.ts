import { currentTime, localDate } from '../expiry-time'
import { commit, need, text, type Actor } from '../model'
import { administrators } from '../permissions'
import { followupWrites } from './records'

export const automationEvents = {
 'proposal.sent': 'Proposal sent',
 'proposal.viewed': 'Proposal first viewed',
} as const
type AutomationEvent = keyof typeof automationEvents
type Rule = { event: AutomationEvent; enabled: number; active: number; version: number; action: string }
type Run = {
 id: string; event: AutomationEvent; proposal_id: string; revision: number; activation_id: string
 action: string; actor_id: string; queued_at: number; attempted_at: number | null
 attempts: number; status: 'pending' | 'failed' | 'succeeded'; error: string | null
}
type HistoryRun = Run & { title: string; active: number }
const activeRule = `r.activation_id=j.activation_id AND r.enabled=1
 AND EXISTS(SELECT 1 FROM p_automation_authority a WHERE a.event=r.event AND a.activation_id=r.activation_id)`
const pageSize = 25

export async function automationHistory(db: D1Database, actor: Actor, pageParam: string | null) {
 need(administrators.includes(actor.role),'Only the owner and admins manage proposal automations',403)
 const requested = Number(pageParam)
 const page = Number.isSafeInteger(requested) && requested > 0 && requested < Number.MAX_SAFE_INTEGER/pageSize ? requested : 1
 const [rules,history,tracking] = await db.batch([
  db.prepare(`SELECT r.event,r.enabled,r.version,r.action,a.activation_id IS NOT NULL AS active
   FROM p_automation_rule_settings r LEFT JOIN p_automation_authority a ON a.event=r.event AND a.activation_id=r.activation_id`),
  db.prepare(`SELECT j.*,p.title,r.activation_id IS NOT NULL AS active FROM p_automation_runs j
   JOIN p_proposals p ON p.id=j.proposal_id LEFT JOIN p_automation_rule_settings r ON ${activeRule}
   ORDER BY j.queued_at DESC,j.id DESC LIMIT ? OFFSET ?`).bind(pageSize+1,(page-1)*pageSize),
  db.prepare('SELECT 1 FROM p_tracking_authority WHERE singleton=1'),
 ])
 return {
  rules: rules.results as Rule[],
  runs: (history.results as HistoryRun[]).slice(0,pageSize),
  page, hasNext: history.results.length>pageSize, trackingEnabled: Boolean(tracking.results.length),
 }
}

// Keep this query identical for the preliminary failure message and the guard
// that runs inside the task transaction.
const availability = `SELECT COALESCE(m.time_zone,s.time_zone,'UTC') AS time_zone,
 CASE
  WHEN p.status<>'sent' OR p.revision<>? OR ex.deadline_at<=?
    OR EXISTS(SELECT 1 FROM p_acceptances a WHERE a.proposal_id=p.id)
    OR EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)
    OR EXISTS(SELECT 1 FROM p_negotiations n WHERE n.proposal_id=p.id)
   THEN 'This proposal revision is no longer open for follow-up.'
  WHEN o.id IS NULL THEN 'Assign an active sales owner before retrying.'
  WHEN EXISTS(SELECT 1 FROM p_followups f WHERE f.proposal_id=p.id AND f.revision=p.revision AND f.closed_at IS NULL)
   THEN 'Complete or dismiss the existing follow-up before retrying.'
  WHEN ?='proposal.viewed' AND NOT EXISTS(SELECT 1 FROM p_tracking_authority WHERE singleton=1)
   THEN 'Enable engagement tracking before retrying.'
 END AS error
 FROM p_proposals p LEFT JOIN p_expiry ex ON ex.proposal_id=p.id
 LEFT JOIN oa_operators o ON o.id=p.sales_owner_id AND o.status='active'
 LEFT JOIN p_members m ON m.operator_id=o.id
 LEFT JOIN p_installation_settings s ON s.singleton=1
 WHERE p.id=?`

async function attempt(db: D1Database, run: Run, at: number, actor?: Actor) {
 const match = `j.id=? AND j.status=? AND j.attempts=? AND EXISTS(SELECT 1 FROM p_automation_rule_settings r WHERE ${activeRule})`
 const expected = [run.id,run.status,run.attempts]
 const candidateArgs = [run.revision,at,run.event,run.proposal_id]
 const candidate = await db.prepare(availability).bind(...candidateArgs).first<{time_zone: string; error: string | null}>()
 const update = (status: 'succeeded' | 'failed', error: string | null) => db.prepare(
  `UPDATE p_automation_runs AS j SET status=?,error=?,attempted_at=?,attempts=attempts+1 WHERE ${match}`,
 ).bind(status,error,at,...expected)
 const write = async (writes: D1PreparedStatement[]) => {
  if(actor) await commit(db,actor,writes,true)
  else await db.batch(writes)
 }

 let problem = candidate ? candidate.error : 'This proposal revision is no longer open for follow-up.'
 if(candidate && !problem) {
  try {
   await write([
    db.prepare(`INSERT INTO p_guard(ok) VALUES(
     EXISTS(SELECT 1 FROM p_automation_runs j WHERE ${match})
     AND EXISTS(SELECT 1 FROM (${availability}) AS ready WHERE ready.error IS NULL AND ready.time_zone=?)
    )`).bind(...expected,...candidateArgs,candidate.time_zone),
    ...followupWrites(db,{
     id:run.proposal_id,revision:run.revision,action:run.action,
     dueDate:localDate(at,candidate.time_zone),actorId:actor?.id??run.actor_id,at,
    }),
    update('succeeded',null),
    db.prepare('DELETE FROM p_guard'),
   ])
  } catch {
   // A failed batch rolls back both task writes. The same run and attempt must
   // still be current before recording a failure, including on a concurrent retry.
   const latest = await db.prepare(availability).bind(...candidateArgs).first<{error: string | null}>()
   problem = latest?.error ?? 'The follow-up could not be saved. Reload and retry the run.'
  }
 }
 if(problem) await write([update('failed',problem)])
 return db.prepare('SELECT status,error,attempts FROM p_automation_runs WHERE id=?')
  .bind(run.id).first<Pick<Run,'status'|'error'|'attempts'>>()
}

export async function runFollowupAutomations(db: D1Database, source?: {id: string; event: AutomationEvent}) {
 const query = db.prepare(`SELECT j.* FROM p_automation_runs j JOIN p_automation_rule_settings r ON ${activeRule}
  WHERE j.status='pending'${source ? ' AND j.proposal_id=? AND j.event=?' : ''} ORDER BY j.queued_at,j.id LIMIT 25`)
 const {results} = await (source ? query.bind(source.id,source.event) : query).all<Run>()
 if(!results.length) return
 const at = await currentTime(db)
 for(const run of results) await attempt(db,run,at)
}

export async function processProposalAutomation(db: D1Database, id: string, event: AutomationEvent) {
 try {
  await runFollowupAutomations(db,{id,event})
 } catch {
  // The source has already committed. Cron can take another pass at any pending run.
  console.error('Proposal automation could not be processed after the event.')
 }
}

export async function automationCommand(db: D1Database, actor: Actor, name: string, input: Record<string,unknown>) {
 need(administrators.includes(actor.role),'Only the owner and admins manage proposal automations',403)
 if(name==='automation.retry') {
  const id = text(input.id,'a run')
  const run = await db.prepare(`SELECT j.* FROM p_automation_runs j JOIN p_automation_rule_settings r ON ${activeRule} WHERE j.id=?`)
   .bind(id).first<Run>()
  need(run && run.status==='failed' && run.attempts===Number(input.attempts),'This run or attempt is no longer available to retry. Reload the history.',409)
  const result = await attempt(db,run,await currentTime(db),actor)
  need(result && result.attempts>run.attempts,'This run is no longer available to retry. Reload the history.',409)
  return {id,...result}
 }
 need(name==='automation.save'||name==='automation.disable','Unknown automation action',404)
 const event = input.event
 need(event==='proposal.sent'||event==='proposal.viewed','Choose a proposal event')
 const version = Number(input.version)
 need(Number.isSafeInteger(version)&&version>=0,'Select a current rule version')
 const guard = {sql:'COALESCE((SELECT version FROM p_automation_rule_settings WHERE event=?),0)=?',values:[event,version]}
 const writes = name==='automation.disable'
  ? [
   db.prepare('DELETE FROM p_automation_authority WHERE event=?').bind(event),
   db.prepare('UPDATE p_automation_rule_settings SET enabled=0,version=version+1 WHERE event=?').bind(event),
  ]
  : [
   db.prepare(`INSERT INTO p_automation_rule_settings(event,activation_id,enabled,version,action,actor_id) VALUES(?,?,1,1,?,?)
      ON CONFLICT(event) DO UPDATE SET
      activation_id=CASE WHEN EXISTS(SELECT 1 FROM p_automation_authority a WHERE a.event=p_automation_rule_settings.event)
       THEN p_automation_rule_settings.activation_id ELSE excluded.activation_id END,
      enabled=1,version=version+1,action=excluded.action,actor_id=excluded.actor_id`)
    .bind(event,crypto.randomUUID(),text(input.action,'a follow-up action',1000),actor.id),
   db.prepare(`INSERT INTO p_automation_authority(event,activation_id)
    SELECT event,activation_id FROM p_automation_rule_settings WHERE event=?
    ON CONFLICT(event) DO UPDATE SET activation_id=excluded.activation_id`).bind(event),
  ]
 await commit(db,actor,writes,true,guard)
 return {id:event}
}
