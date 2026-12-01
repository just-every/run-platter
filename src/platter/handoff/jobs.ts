import type { Bindings } from '../../auth.server'
import { providerCredential, providerFetch } from '../connections'
import { need } from '../model'
import type { PriceTable } from '../pricing'
import { vectorConnectionId, vectorHeaders, vectorTimeout } from './vector'

type Handoff = {
 id: string
 proposal_id: string
 revision: number
 connection_version: number
 started_at: number
 project_id: string | null
 tasks_created: number
}

export type VectorHandoffView = {
 proposal_id: string
 project_url: string | null
 tasks_created: number
 failure: string | null
 status: 'queued' | 'running' | 'complete' | 'failed' | 'restored'
}

type Scope = {
 title: string
 options: { id: string; label: string; tables?: PriceTable[] }[]
 selection?: { items: { label: string; quantity: number; recurrence?: { startsOn: string } }[] }
 paymentSchedule?: { rows: { kind: string; label: string; date?: string }[] }
}

// Retain the execution grant with the signature. Replayed or restored agreements cannot acquire a new grant.
export function vectorCompletion(db: D1Database, proposalId: string) {
 const id = crypto.randomUUID()
 return [
  db.prepare(`INSERT INTO p_vector_handoffs(id,proposal_id,revision,connection_version)
   SELECT ?,a.proposal_id,a.revision,c.version FROM p_acceptances a
   JOIN p_connections c ON c.id=? AND c.status='connected'
   JOIN p_connection_secrets s ON s.connection_id=c.id
   WHERE a.proposal_id=? ON CONFLICT(proposal_id) DO NOTHING`).bind(id, vectorConnectionId, proposalId),
  db.prepare('INSERT INTO p_vector_handoff_authority SELECT id FROM p_vector_handoffs WHERE id=? ON CONFLICT DO NOTHING').bind(id),
 ]
}

export async function vectorHandoffs(db: D1Database, proposalIds: string[]) {
 const rows = await db.prepare(`SELECT proposal_id,project_url,tasks_created,failure,
  CASE WHEN status IN ('queued','running') AND NOT EXISTS (
   SELECT 1 FROM p_vector_handoff_authority WHERE handoff_id=h.id
  ) THEN 'restored' ELSE status END AS status
  FROM p_vector_handoffs h WHERE proposal_id IN (SELECT value FROM json_each(?))`)
  .bind(JSON.stringify(proposalIds)).all<VectorHandoffView>()
 return new Map(rows.results.map(row => [row.proposal_id, row]))
}

function deliveryScope(frozen: Scope, optionId: string) {
 const option = frozen.options.find(candidate => candidate.id === optionId)
 need(option, 'The signed package is unavailable.')
 const lines = option.tables?.flatMap(table => table.lines) ?? []
 const tasks = [
  ...(lines.length ? lines.map(line => ({
   title: line.name,
   description: [line.description, `Agreed quantity: ${line.quantity} ${line.unit}`].filter(Boolean).join('\n\n'),
   ...(line.recurrence ? { startDate: line.recurrence.startsOn } : {}),
  })) : [{ title: option.label, description: '' }]),
  ...(frozen.selection?.items ?? []).map(item => ({
   title: item.label, description: `Agreed quantity: ${item.quantity}`,
   ...(item.recurrence ? { startDate: item.recurrence.startsOn } : {}),
  })),
 ]
 const milestones = (frozen.paymentSchedule?.rows ?? []).filter(row => row.kind === 'milestone')
 const targetDate = milestones.flatMap(row => row.date ? [row.date] : []).sort().at(-1)
 return {
  targetDate,
  tasks: tasks.map(task => {
   const matching = milestones.filter(row => row.label.trim().toLowerCase() === task.title.trim().toLowerCase())
   return { ...task, ...(matching.length === 1 && matching[0].date ? { dueDate: matching[0].date } : {}) }
  }),
 }
}

const expired = 'The handoff was interrupted. Check Vector for any project or tasks already created.'
const liveJob = "id=? AND status='running' AND started_at=?"

async function dispatchHandoff(env: Bindings, job: Handoff) {
 const db = env.DB
 const accepted = await db.prepare('SELECT snapshot,option_id FROM p_acceptances WHERE proposal_id=? AND revision=?')
  .bind(job.proposal_id, job.revision).first<{ snapshot: string; option_id: string }>()
 need(accepted, 'The signed agreement is unavailable.')
 const credential = await providerCredential(env, vectorConnectionId)
 const { instanceOrigin, teamId, leadOperatorId, devKey } = credential.secret
 need(credential.connection.version === job.connection_version, 'The Vector connection changed after signing.')
 const agreement = new URL('/app/proposal', env.AUTH_ORIGIN)
 agreement.searchParams.set('id', job.proposal_id)
 agreement.hash = 'signed-agreement'
 const frozen = JSON.parse(accepted.snapshot) as Scope
 const { tasks, targetDate } = deliveryScope(frozen, accepted.option_id)

 let projectId = job.project_id
 const create = async (kind: 'projects' | 'issues', body: Record<string, unknown>) => {
  need(await db.prepare(`SELECT 1 FROM p_vector_handoffs WHERE ${liveJob}`).bind(job.id, job.started_at).first(), expired)
  await providerFetch(env, credential, instanceOrigin + '/api/v1/' + kind, {
   method: 'POST',
   headers: { ...vectorHeaders(devKey), 'content-type': 'application/json' },
   body: JSON.stringify(body), signal: AbortSignal.timeout(vectorTimeout),
  }, async response => {
   const label = kind === 'projects' ? 'project' : 'task'
   need(response.status === 201, `Vector did not confirm the ${label} (HTTP ${response.status}).`)
   const result = await response.json().catch(() => null) as { id?: string } | null
   need(result && typeof result.id === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(result.id),
    `Vector returned no usable ${label} ID.`)
   if (kind === 'projects') {
    projectId = result.id
    await db.prepare(`UPDATE p_vector_handoffs SET project_id=?,project_url=? WHERE ${liveJob}`)
     .bind(projectId, instanceOrigin + '/app/projects/' + projectId, job.id, job.started_at).run()
   } else {
    await db.prepare(`UPDATE p_vector_handoffs SET tasks_created=tasks_created+1 WHERE ${liveJob}`)
     .bind(job.id, job.started_at).run()
   }
  })
 }

 if (!projectId) {
  await create('projects', {
   name: frozen.title.slice(0, 120).trimEnd(),
   description: `[Signed agreement in Platter](${agreement.href})`,
   leadOperatorId, ...(targetDate ? { targetDate } : {}),
  })
 }
 need(projectId, 'The Vector project could not be confirmed.')
 // Checkpoint only confirmed writes. Release the claim between batches, never after an uncertain write.
 const end = Math.min(job.tasks_created + 10, tasks.length)
 for (const task of tasks.slice(job.tasks_created, end)) {
  await create('issues', { ...task, teamId, projectId })
 }
 await db.prepare(`UPDATE p_vector_handoffs SET status=?,started_at=NULL WHERE ${liveJob}`)
  .bind(end === tasks.length ? 'complete' : 'queued', job.id, job.started_at).run()
}

export async function runVectorHandoffs(env: Bindings) {
 const db = env.DB
 await db.prepare(`UPDATE p_vector_handoffs SET status='failed',failure=?,started_at=NULL
  WHERE status='running' AND started_at<? AND EXISTS (
   SELECT 1 FROM p_vector_handoff_authority WHERE handoff_id=p_vector_handoffs.id
  )`).bind(expired, Date.now() - 15 * 60_000).run()
 const queued = await db.prepare(`SELECT h.id FROM p_vector_handoffs h
  JOIN p_vector_handoff_authority a ON a.handoff_id=h.id WHERE h.status='queued'
  ORDER BY h.rowid LIMIT 5`).all<{ id: string }>()
 for (const { id } of queued.results) {
  const job = await db.prepare(`UPDATE p_vector_handoffs SET status='running',started_at=?
   WHERE id=? AND status='queued' RETURNING *`).bind(Date.now(), id).first<Handoff>()
  if (!job) continue
  try { await dispatchHandoff(env, job) }
  catch (error) {
   const reason = error instanceof Error && 'status' in error ? error.message : 'The Vector handoff could not be confirmed.'
   await db.prepare(`UPDATE p_vector_handoffs SET status='failed',failure=?,started_at=NULL WHERE ${liveJob}`)
    .bind(reason, job.id, job.started_at).run()
  }
 }
}
