import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { history } from './funded-cohort-history.mjs'
import { harness } from './harness.mjs'

export function compareList(surface, list, granted) {
 const visible = surface.tools.filter(tool => tool.requiredScopes.every(scope => granted.includes(scope)))
 assert.deepEqual(list.map(t => t.name), visible.map(t => t.name), granted.join(' '))
 for (const [i, tool] of list.entries()) {
  const local = tool._meta['io.runeditrun.platter.registry']
  const map = visible[i]
  assert.deepEqual(map.requiredScopes, local.requiredScopes ?? [local.scope])
  assert.deepEqual(map.clauses, local.coreClauses)
  assert.deepEqual(map.classes, local.classes)
  assert.equal(map.readOnly, local.readOnly)
  assert.equal(map.readOnly, tool.annotations.readOnlyHint)
  assert.equal(map.nativeAction, local.nativeAction)
  assert.equal(map.result, local.result)
  assert.equal(map.requiresPaymentAccess, local.requiresPaymentAccess)
 }
}

async function connect(h, endpoint, scopes) {
 const grant = await h.cmd('agent.create', { label: 'Lab ' + scopes.join(' '), scopes })
 const headers = { authorization: 'Bearer ' + grant.token, accept: 'application/json, text/event-stream' }
 let sequence = 0
 const rpc = async (method, params) => {
  const response = await h.send(endpoint, { jsonrpc: '2.0', id: ++sequence, method, params }, '', headers)
  assert.equal(response.status, 200)
  assert.equal(response.value.error, undefined, method)
  return response.value.result
 }
 const init = await rpc('initialize', {
  protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'platter-lab', version: '1' },
 })
 assert.equal(init.protocolVersion, '2025-06-18')
 headers['mcp-protocol-version'] = init.protocolVersion
 const ready = await h.send(endpoint, { jsonrpc: '2.0', method: 'notifications/initialized' }, '', headers)
 assert.equal(ready.status, 202)
 const list = async () => (await rpc('tools/list', {})).tools
 const call = (name, args) => rpc('tools/call', { name, arguments: args })
 return { list, call, id: grant.id }
}

// Compare actual business state, including in-place changes. Successful
// reads may add audit entries. No tool may affect the protected records.
async function records(db, tables) {
 const rows = await db.batch(tables.map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')))
 return rows.map(r => r.results)
}
const workingRecords = db => records(db, ['p_clients', 'p_proposals', 'p_revisions', 'p_send_requests'])
const protectedRecords = db => records(db, ['p_approvals', 'p_approval_decisions', 'p_mail', 'p_invitation_messages',
 'p_notification_outbox', 'p_sms_runs', 'p_acceptances', 'p_invoices', 'p_collection_intents', 'p_payment_records', 'p_refunds'])

function argumentsFor(step, results) {
 return JSON.parse(JSON.stringify(step.args), (_, value) => {
  if (!value?.$from) return value
  const result = value.pointer.split('/').slice(1).reduce((item, field) => item[field], results[value.$from])
  assert.notEqual(result, undefined, step.id + ' ' + value.pointer)
  return result
 })
}

export async function runJourney(t, surface) {
 let outbound = 0
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 t.after(async () => { await h.close(); assert.equal(outbound, 0) })
 await history(h)
 await h.cmd('catalog.save', { sku: 'CONSULT', name: 'Consultation', unit: 'hour', unitPrice: '100.00' })
 const before = await protectedRecords(h.db)
 const clients = new Map(), results = {}, exercised = new Set()
 const client = async scopes => {
  const key = scopes.join(' ')
  if (!clients.has(key)) {
   const session = await connect(h, surface.endpoint, scopes)
   compareList(surface, await session.list(), scopes)
   clients.set(key, session)
  }
  return clients.get(key)
 }
 const reader = await client(['proposals.read'])
 for (const step of surface.journey) {
  const tool = surface.tools.find(item => item.name === step.tool)
  const session = await client(tool.requiredScopes)
  const args = argumentsFor(step, results)
  const initial = await workingRecords(h.db)
  if (!tool.readOnly) {
   const denied = await reader.call(tool.name, args)
   assert.equal(denied.isError, true)
   assert.match(denied.content[0].text, /403/)
   assert.deepEqual(await workingRecords(h.db), initial)
  }
  const result = await session.call(tool.name, args)
  assert.ok(!result.isError, step.id + ' failed')
  const after = await workingRecords(h.db)
  assert.equal(tool.readOnly, isDeepStrictEqual(initial, after), step.id)
  assert.deepEqual(tool.classes, step.expect.map(item => item.class))
  if (['proposal.prepare', 'proposal.prepare-discovery', 'proposal.revise'].includes(tool.nativeAction)) {
   assert.deepEqual(result._meta.classification.classes, tool.classes)
   assert.deepEqual(result._meta.companyPolicy, { evaluated: false, decision: null })
  }
  results[step.id] = JSON.parse(result.content[0].text)
  exercised.add(tool.name)
 }
 assert.deepEqual(exercised, new Set(surface.tools.map(tool => tool.name)))
 return { h, client, results, checkProtected: async () => assert.deepEqual(await protectedRecords(h.db), before) }
}
