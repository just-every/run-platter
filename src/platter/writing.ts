import { documentOf } from './documents/blocks'
import { currentTime } from './expiry'
import { copyCosts } from './internal-pricing'
import { commit, exact, need, snapshot, text, type Actor } from './model'
import { permitted, scope } from './permissions'

export const writingOperations = {
 rewrite: { label: 'Rewrite', targets: null },
 shorten: { label: 'Shorten', targets: null },
 tone: { label: 'Change tone', targets: ['Professional', 'Friendly', 'Direct'] },
 summary: { label: 'Summarize', targets: null },
 translate: { label: 'Translate', targets: ['English', 'Spanish', 'French', 'German', 'Portuguese'] },
} as const

type Operation = keyof typeof writingOperations
interface WritingRequest {
 id: string
 proposal_id: string
 block_id: string
 editor_id: string
 version: number
 revision: number
 operation: Operation
 target: string | null
 suggestion: string | null
 agent_key_id: string | null
}

const editable = "status IN ('draft','approved')"
const currentProposal = `EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=? AND revision=? AND ${editable})`
const currentGuard = (row: { id: string; version: number; revision: number }) =>
 ({ sql: currentProposal, values: [row.id, row.version, row.revision] })

function sourceText(row: { document: unknown }, blockId: string) {
 const block = documentOf(row).blocks.find(b => b.id === blockId)
 need(block?.type === 'text' && block.text.trim(), 'Choose a text block with saved text')
 return block.text
}

function requestView(request: WritingRequest) {
 return { requestId: request.id, id: request.proposal_id, blockId: request.block_id,
  version: request.version, revision: request.revision, operation: request.operation, target: request.target, riskClass: 'standard' }
}

export async function writingCommand(db: D1Database, actor: Actor, name: string, input: Record<string, unknown>) {
 need(actor.role !== 'agent', 'A person requests and reviews writing suggestions', 403)
 const row = await permitted(db, actor, input.id, 'edit')
 const blockId = text(input.blockId, 'a block id')
 const request = await db.prepare('SELECT * FROM p_writing_requests WHERE proposal_id=? AND block_id=? AND editor_id=?')
  .bind(row.id, blockId, actor.id).first<WritingRequest>()
 const current = request?.version === row.version && request?.revision === row.revision && ['draft','approved'].includes(row.status)

 if (name === 'writing.status') {
  need(Object.keys(input).every(key => ['id','blockId'].includes(key)), 'Use only the proposal and block ids')
  if (!request) return { request: null }
  if (!current) return { request: { ...requestView(request), status: 'stale' } }
  return { request: { ...requestView(request), status: request.suggestion === null ? 'waiting' : 'ready',
   original: sourceText(row, blockId), suggestion: request.suggestion } }
 }

 if (name === 'writing.request') {
  need(Object.keys(input).every(key => ['id','blockId','version','operation','target'].includes(key)), 'Writing requests accept only text operations')
  exact(row, input)
  need(['draft','approved'].includes(row.status), 'Choose a current draft or approved proposal', 409)
  sourceText(row, blockId)
  const operation = input.operation as Operation
  need(typeof operation === 'string' && Object.hasOwn(writingOperations, operation), 'Choose a writing operation')
  const targets: readonly string[] | null = writingOperations[operation].targets
  const target = input.target ?? null
  need(targets ? typeof target === 'string' && targets.includes(target) : target === null, 'Choose a tone or language for this operation')
  need(!await db.prepare("SELECT 1 FROM p_proposal_block_locks WHERE proposal_id=? AND section=?").bind(row.id,'block:'+blockId).first(),
   'Unlock this text block before requesting a suggestion', 403)
  const requestId = crypto.randomUUID()
  await commit(db, actor, [db.prepare(`INSERT INTO p_writing_requests(id,proposal_id,block_id,editor_id,version,revision,operation,target,requested_at)
   VALUES(?,?,?,?,?,?,?,?,?)
   ON CONFLICT(proposal_id,block_id,editor_id) DO UPDATE SET id=excluded.id,version=excluded.version,revision=excluded.revision,
   operation=excluded.operation,target=excluded.target,requested_at=excluded.requested_at,suggestion=NULL,agent_key_id=NULL
   WHERE p_writing_requests.version<>excluded.version OR p_writing_requests.revision<>excluded.revision`)
   .bind(requestId, row.id, blockId, actor.id, row.version, row.revision, operation, target, Date.now())], false, currentGuard(row))
  const queued = await db.prepare('SELECT * FROM p_writing_requests WHERE proposal_id=? AND block_id=? AND editor_id=?')
   .bind(row.id, blockId, actor.id).first<WritingRequest>()
  need(queued && queued.version === row.version && queued.operation === operation && queued.target === target,
   'Dismiss the existing writing request before choosing another operation', 409)
  return { id: row.id, requestId: queued.id }
 }

 need(Object.keys(input).every(key => ['id','blockId','requestId'].includes(key)), 'Review only the saved text suggestion')
 need(request && request.id === input.requestId, 'This writing request is no longer available', 409)
 const remove = db.prepare('DELETE FROM p_writing_requests WHERE id=?').bind(request.id)
 if (name === 'writing.dismiss') {
  await commit(db, actor, [remove], false, { sql: 'EXISTS(SELECT 1 FROM p_writing_requests WHERE id=?)', values: [request.id] })
  return { id: row.id }
 }

 need(name === 'writing.accept', 'Unknown writing command', 404)
 need(current, 'This suggestion is stale. Reload the proposal and request a new suggestion.', 409)
 need(request.suggestion !== null, 'The assistant has not submitted a suggestion yet', 409)
 sourceText(row, blockId)
 const document = JSON.parse(row.document)
 const block = document.blocks.find((block: { id: string }) => block.id === blockId)
 block.text = request.suggestion
 // Validate the changed document without rebuilding pricing or normalizing unrelated stored blocks.
 documentOf({ document })
 const revision = row.revision + 1, at = await currentTime(db)
 const guard = currentGuard(row)
 guard.sql += ' AND EXISTS(SELECT 1 FROM p_writing_requests WHERE id=? AND suggestion IS NOT NULL)'
  + ' AND NOT EXISTS(SELECT 1 FROM p_proposal_block_locks WHERE proposal_id=? AND section=?)'
 guard.values.push(request.id, row.id, 'block:'+blockId)
 await commit(db, actor, [
  db.prepare("UPDATE p_proposals SET document=?,revision=?,version=version+1,status='draft',prepared_by=?,approved_by=NULL,approved_at=NULL WHERE id=?")
   .bind(JSON.stringify(document), revision, actor.email, row.id),
  db.prepare('INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,?,?,?,?,?)')
   .bind(row.id, revision, JSON.stringify(snapshot({ ...row, document, revision })), actor.email, at, row.currency),
  db.prepare('DELETE FROM p_shares WHERE proposal_id=?').bind(row.id),
  copyCosts(db, row.id, row.revision, row.id, revision),
  db.prepare('UPDATE p_library_uses SET linked=0 WHERE proposal_id=? AND block_id=? AND linked=1').bind(row.id, blockId),
  remove,
 ], false, guard)
 return { id: row.id, blockId, text: request.suggestion, revision, version: row.version + 1, riskClass: 'standard' }
}

export async function writingRequests(db: D1Database, actor: Actor, limit: number) {
 need(actor.role === 'agent' && actor.keyId, 'An agent credential is required', 403)
 const access = scope(actor, 'edit')
 const { results } = await db.prepare(`SELECT r.*,p.document,p.title FROM p_writing_requests r
  JOIN p_proposals p ON p.id=r.proposal_id AND p.version=r.version AND p.revision=r.revision
  WHERE r.suggestion IS NULL AND p.${editable} AND (${access.sql})
  ORDER BY r.requested_at,r.id LIMIT ?`).bind(...access.values, limit)
  .all<WritingRequest & { document: string; title: string }>()
 return { requests: results.map(request => ({ ...requestView(request), title: request.title, text: sourceText(request, request.block_id) })) }
}

export async function submitWritingSuggestion(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 need(actor.role === 'agent' && actor.keyId, 'An agent credential is required', 403)
 const requestId = text(input.requestId, 'a writing request id')
 const suggestion = text(input.text, 'a text suggestion', 10000)
 const request = await db.prepare('SELECT * FROM p_writing_requests WHERE id=?').bind(requestId).first<WritingRequest>()
 need(request, 'This writing request is no longer available', 409)
 const row = await permitted(db, actor, request.proposal_id, 'edit')
 need(row.version === request.version && row.revision === request.revision && ['draft','approved'].includes(row.status), 'This writing request is stale', 409)
 need(sourceText(row, request.block_id) !== suggestion, 'Suggest changed text')
 if (request.agent_key_id === actor.keyId && request.suggestion === suggestion) return requestView(request)
 need(request.suggestion === null, 'A suggestion is already waiting for review', 409)
 const guard = currentGuard(row)
 guard.sql += ' AND EXISTS(SELECT 1 FROM p_writing_requests WHERE id=? AND suggestion IS NULL)'
 guard.values.push(requestId)
 await commit(db, actor, [db.prepare('UPDATE p_writing_requests SET suggestion=?,agent_key_id=? WHERE id=?')
  .bind(suggestion, actor.keyId, requestId)], false, guard)
 return requestView(request)
}
