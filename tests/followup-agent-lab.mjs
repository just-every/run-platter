import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'

export const endpoint = '/api/platter/agent/mcp'
export const tool = 'platter.followups.list'
export const today = '2096-03-10'
export const instant = Date.parse(today + 'T09:59:59.999Z')
export const reference = ({ id, revision, version }) => ({ id, revision, version })
export const fields = clientId => ({
 clientId, title: 'Private title', scope: 'Private revised scope', depositPercent: 25,
 packages: [{ id: 'one', label: 'Private option', price: '240' }],
})

// Production suppresses local auth mail. Capture only sign-in at the repo's
// mailbox edge, then reopen that store on the built Worker for all product calls.
async function staffSessions(root, roles, outboundService) {
 const setup = await harness({ root, unclaimed: true, outboundService })
 try { await applyMigrations(setup.db) } finally { await setup.close() }
 const h = await harness({ root, outboundService })
 const sessions = new Map()
 try {
  for (const role of roles) {
   const email = role + '@example.test'
   assert.equal((await h.send('/auth/invite', { email, displayName: 'Private ' + role, role: 'member', returnTo: '/app' }, h.owner)).status, 202)
   sessions.set(role, await h.signIn(email))
  }
  return { sessions, root, auth: h.auth, owner: h.owner, origin: h.origin }
 } finally { await h.close() }
}

export async function lab(t, roles = []) {
 let outbound = 0
 const outboundService = () => { outbound++; assert.fail('Unexpected outbound request') }
 const root = roles.length ? await mkdtemp(join(tmpdir(), 'platter-followup-')) : undefined
 let h
 t.after(async () => {
  try { await h?.close() } finally { if (root) await rm(root, { recursive: true, force: true }) }
  assert.equal(outbound, 0)
 })
 const { sessions, ...store } = root ? await staffSessions(root, roles, outboundService) : {}
 h = await harness({ ...store, entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false, outboundService })
 const tick = async at => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(at), cron: '*/15 * * * *' })
 await tick(instant)
 const owner = (await h.state()).actor.id
 const { id: client } = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const issue = (scopes = ['proposals.read'], expiresAt = null) =>
  h.cmd('agent.create', { label: 'Private reader', scopes, expiresAt })
 const reader = await issue()
 let sequence = 0
 const rpc = (method, params, grant = reader) => h.send(endpoint, { jsonrpc: '2.0', id: ++sequence, method, params }, '',
  { authorization: 'Bearer ' + grant.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
 const call = (args, name = tool, grant) => rpc('tools/call', { name, arguments: args }, grant)
 const read = async (args = {}, name = tool, grant = reader) => {
  const r = await call(args, name, grant)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.value.error, undefined)
  assert.equal(r.value.result.isError, undefined)
  if (name === tool) {
   assert.ok(!/private|@|client|title|label|action|resolution|draft|subject|body|note|scope|signer|recipient|share|viewId|section|invoice|deposit|charge|token|\/p\//i.test(r.text))
   assert.ok(!r.text.includes(reader.token))
   assert.ok(!r.text.includes(grant.token))
  }
  return JSON.parse(r.value.result.content[0].text)
 }
 const conflict = async (args, grant) => {
  const { result } = (await call(args, tool, grant)).value
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /restart without a cursor.*409/)
  assert.ok(!result.content[0].text.includes(args.cursor))
 }
 const native = async (cookie = h.owner) => {
  const r = await h.send('/api/platter/followups', undefined, cookie)
  assert.equal(r.status, 200)
  return r.value
 }
 const member = async (role, teams) => {
  const cookie = sessions.get(role)
  assert.ok(cookie)
  const { id } = (await h.state(cookie)).actor
  await h.cmd('member.set', { operatorId: id, version: 0, role, teams })
  return { cookie, id }
 }

 // Retained synthetic business records, with no invitations, deliveries or
 // transport authority. All subsequent staff actions go through the Worker.
 const retained = async (id, { ownerId = owner, cents = 10000, currency = 'USD', status = 'sent',
  created = instant, sent = null, question = false, bounce = false } = {}) => {
  const options = [{ id: 'one', label: 'Private option', cents }]
  const snapshot = { id, client_id: client, revision: 1, title: 'Private title', scope: 'Private scope', options, deposit_bps: 2500, currency }
  const writes = [h.db.prepare(`INSERT INTO p_proposals
   (id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,sales_owner_id,sales_owner_name)
   VALUES(?,?,'Private title','Private scope',1,1,?,2500,?,'Private staff',?,?,?,'Private owner')`)
   .bind(id, client, status, JSON.stringify(options), created, currency, ownerId),
   h.db.prepare(`INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency)
    VALUES(?,1,?,'Private staff',?,?)`).bind(id, JSON.stringify(snapshot), created, currency)]
  if (sent !== null) writes.push(h.db.prepare("INSERT INTO p_expiry(proposal_id,mode,sent_at) VALUES(?,'never',?)").bind(id, sent))
  if (question) writes.push(h.db.prepare(`INSERT INTO p_questions(id,proposal_id,revision,client_id,client_email,section,text,created_at)
   VALUES(?,?,1,?,'buyer@example.test','scope','Private question',?)`).bind('q-' + id, id, client, created))
  if (bounce) writes.push(h.db.prepare(`INSERT INTO p_bounce_notices(id,proposal_id,recipient,sender_id,created_at)
   VALUES(?,?,'buyer@example.test',?,?)`).bind('b-' + id, id, ownerId, created))
  await h.db.batch(writes)
  return snapshot
 }
 const schedule = (id, dueDate, cookie) => h.cmd('followup.schedule', { id, dueDate, action: 'Private action' }, cookie)
 return { h, owner, reader, client, issue, rpc, call, read, conflict, native, member, retained, schedule, tick }
}

// Exact safe fields, native order and whole-result totals on every page.
export async function parity(read, native, limit = 2) {
 const rows = []
 let cursor
 do {
  const page = await read({ limit, cursor })
  assert.deepEqual([page.count, page.totals, page.today, page.timeZone], [native.count, native.totals, native.today, native.timeZone])
  assert.equal(page.rows.length, Math.min(limit, native.count - rows.length))
  rows.push(...page.rows)
  cursor = page.nextCursor
  if (rows.length === native.count) assert.equal(cursor, null)
  else assert.equal(typeof cursor, 'string')
 } while (cursor)
 // An offer’s reminders are said beside the native row, in these fields only.
 for (const { reminders } of rows) if (reminders) for (const key of Object.keys(reminders))
  assert.ok(['revision', 'willSend', 'nextOn', 'dates', 'timeZone', 'missing', 'who', 'earlier'].includes(key), key)
 assert.deepEqual(rows.map(({ reminders, ...row }) => row), native.rows.map(({ id, revision, version, ownerId, ownerToday, dueDate, period, timeZone,
  scheduled, reason, engagement, termEnd, currency, valueCents }) => ({
  id, revision, version, ownerId, ownerToday, dueDate, period, timeZone, scheduled, reason, engagement,
  ...(termEnd ? { termEnd } : {}), currency, valueCents,
 })))
 return rows
}

export const privateScopes = ['proposals.read', 'followups.private.read']
export const guard = row => ({ ...reference(row), followupStamp: row.followupStamp })

export async function managerLab(t, roles) {
 const worker = await lab(t, roles)
 const manager = await worker.issue(privateScopes)
 const list = (args = {}) => worker.read({ period: 'due', ...args }, tool, manager)
 const inspect = row => worker.read(guard(row), 'read_proposal', manager)
 const refused = async (input, code = 409, grant = manager) => {
  const { result } = (await worker.call(input, 'read_proposal', grant)).value
  assert.equal(result.isError, true)
  assert.ok(result.content[0].text.endsWith('(' + code + ')'))
  assert.doesNotMatch(result.content[0].text, /private|@|[a-f0-9]{64}/i)
  return result
 }
 const stale = async (page, row, limit) => {
  await worker.conflict({ period: 'due', limit, cursor: page.nextCursor }, manager)
  await refused(guard(row))
 }
 const waiting = async cookie => {
  const r = await worker.h.send('/api/platter/questions', undefined, cookie ?? worker.h.owner)
  assert.equal(r.status, 200)
  return r.value.questions
 }
 return { ...worker, manager, list, inspect, refused, stale, waiting }
}
