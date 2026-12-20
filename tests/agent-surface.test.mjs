import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { capabilitySet, CORE_CAPABILITIES } from '../node_modules/@runeditrun/rer/modules/agent-door/capabilities.mjs'
import { AGENT_CLASSES } from '../node_modules/@runeditrun/rer/modules/agent-door/conformance/surface.mjs'
import { agentSurface } from '../scripts/agent-surface.mjs'
import { parseContract } from '../src/base/seed-contract.mjs'
import { endpoint, instant, lab, reference, today } from './followup-agent-lab.mjs'
import { compareList, runJourney } from './agent-surface-lab.mjs'

const bytes = await readFile('agent-surface.json', 'utf8')
const surface = JSON.parse(bytes)
const scopes = ['proposals.read', 'settlements.read', 'clients.write', 'catalog.read', 'discovery.write', 'proposals.write', 'requests.write']
const funded = 'read_funded_proposal_cohort'
const names = tools => tools.map(tool => tool.name)

test('SURFACE-001 public map regenerates from the local registry with real contract clauses', async () => {
 assert.equal(bytes, JSON.stringify(agentSurface(), null, 2) + '\n')
 const contract = await readFile('CONTRACT.md', 'utf8')
 const clauses = new Set(parseContract(contract).clauses.map(c => c.id))
 assert.deepEqual([surface.schema, surface.seed, surface.method, surface.endpoint, surface.scopeMatch],
  ['rer-agent-surface/1', 'platter', 'POST', endpoint, 'all'])
 assert.ok(contract.includes('**Specialist: ' + surface.specialist + '.**'))
 assert.deepEqual(capabilitySet(surface.capabilities).declared, CORE_CAPABILITIES)
 assert.equal(surface.authority.signedBusiness, false)
 assert.equal(surface.authority.businessPause, false)
 assert.equal(surface.authority.generalReplay, false)
 assert.equal(surface.authority.policyConformance, 'held')
 for (const action of ['Approval', 'Sending', 'Signing', 'Payments', 'Refunds'])
  assert.equal(surface.authority['machine' + action], false)
 for (const item of [...surface.tools, ...surface.notTools])
  assert.ok(item.clauses.length && item.clauses.every(id => clauses.has(id)))
 for (const tool of surface.tools) {
  assert.ok(tool.classes.length && tool.classes.every(cls => AGENT_CLASSES.includes(cls)), tool.name)
  assert.ok(tool.requiredScopes.length && tool.requiredScopes.every(scope => scopes.includes(scope)), tool.name)
  assert.equal(tool.scope, tool.requiredScopes.join(' '))
  if (tool.requiredScopes.includes('settlements.read')) assert.equal(tool.requiresPaymentAccess, true)
 }
 assert.deepEqual(surface.tools.find(t => t.name === funded).requiredScopes, ['proposals.read', 'settlements.read'])
})

test('SURFACE-001 built Worker lists precisely the active grant and refuses a partial grant for the joined report', async t => {
 const { h, rpc, call, reader, issue, tick } = await lab(t)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Lab REST', scopes: ['proposals.read'] }, h.owner)
 assert.equal(rest.status, 200)
 assert.equal((await rpc('tools/list', {}, rest.value)).status, 403)

 const list = async grant => {
  const r = await rpc('tools/list', {}, grant)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  compareList(surface, r.value.result.tools, grant.scopes)
  return r.value.result.tools
 }
 await list(await h.cmd('agent.create', { label: 'Default preparation' }))
 const all = await list(await issue(scopes))
 const registry = JSON.parse((await rpc('resources/read', { uri: surface.discoveryUri })).value.result.contents[0].text)
 assert.deepEqual(registry.authority, surface.authority)
 assert.deepEqual(names(all), Object.keys(registry.compatibilityTools))
 assert.deepEqual(names(all).filter(name => registry.jobs.some(job => job.name === name && job.status === 'unavailable')), [])
 assert.ok(registry.jobs.some(job => job.status === 'held' && job.compatibilityTools.includes('request_send')))
 const joined = await issue(['proposals.read', 'settlements.read'])
 await list(joined)
 const args = surface.journey.find(step => step.tool === funded).args
 for (const scope of scopes) {
  const grant = await issue([scope])
  const tools = await list(grant)
  assert.ok(!names(tools).includes(funded))
  const denied = (await call(args, funded, grant)).value.result
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /403/)
 }
 const followups = all.find(t => t.name === 'platter.followups.list').inputSchema.properties
 assert.ok(followups.period.enum.includes('due'))
 assert.equal(followups.cursor.type, 'string')
 const proposal = all.find(t => t.name === 'read_proposal').inputSchema.properties
 assert.deepEqual([proposal.revision.type, proposal.version.type], ['integer', 'integer'])
 const settlement = all.find(t => t.name === 'read_settlements').inputSchema.properties
 assert.deepEqual([settlement.id.type, settlement.receivedFrom.format, settlement.receivedTo.format], ['string', 'date', 'date'])

 const short = await issue(['proposals.read'], instant + 1)
 await list(short)
 await tick(instant + 1)
 await h.cmd('agent.revoke', { id: reader.id })
 for (const ended of [reader, short]) {
  assert.equal((await rpc('tools/list', {}, ended)).status, 401)
  assert.equal((await call({}, 'platter.followups.list', ended)).status, 401)
 }
 await list(joined)
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await rpc('tools/list', {}, joined)).status, 401)
 assert.equal((await call({}, 'read_settlements', joined)).status, 401)
})

test('SURFACE-001 built Worker separates native roles from grant visibility on due pages and guarded reads', async t => {
 const { h, rpc, call, reader, member, native, retained, schedule, read, conflict } = await lab(t, ['manager', 'billing'])
 const team = await h.cmd('team.create', { name: 'Lab sales' })
 const manager = await member('manager', [team.id]), billing = await member('billing', [])
 const message = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
 for (const cookie of ['', h.owner, manager.cookie, billing.cookie])
  assert.equal((await h.send(endpoint, message, cookie)).status, 401)
 for (const cookie of [manager.cookie, billing.cookie]) {
  const grant = await h.send('/api/platter/command', { name: 'agent.create', input: { label: 'Refused', scopes } }, cookie)
  assert.equal(grant.status, 403)
 }
 for (const [id, date] of [['earlier', '2096-03-09'], ['today', today], ['later', '2096-03-11']]) {
  await retained(id, { ownerId: manager.id, status: 'draft' })
  await schedule(id, date)
 }
 const due = { period: 'due', limit: 1 }
 const first = await read(due)
 const next = { ...due, cursor: first.nextCursor }
 const second = await read(next)
 assert.deepEqual([first.count, second.count, second.nextCursor], [2, 2, null])
 const rows = [...first.rows, ...second.rows]
 assert.deepEqual(rows.map(r => r.id), ['earlier', 'today'])
 assert.deepEqual(rows.map(reference), (await native(manager.cookie)).rows.filter(r => r.period !== 'upcoming').map(reference))
 assert.equal((await h.send('/api/platter/followups', undefined, billing.cookie)).status, 403)
 const ref = reference(rows[0])
 assert.deepEqual(reference(await read(ref, 'read_proposal')), ref)
 for (const stale of [{ ...ref, revision: 2 }, { ...ref, version: 2 }]) {
  const denied = (await call(stale, 'read_proposal')).value.result
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /409/)
 }
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Team', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { ...ref, folderId: folder.id, shareConsent: true })
 await conflict(next)
 assert.deepEqual((await read(due)).rows.map(r => r.id), ['today'])
 assert.ok((await native(manager.cookie)).rows.some(r => r.id === ref.id))
 const missing = (await call({ id: 'missing' }, 'read_proposal')).value.result
 assert.match(missing.content[0].text, /404/)
 assert.deepEqual((await call(ref, 'read_proposal')).value.result, missing)
 compareList(surface, (await rpc('tools/list', {})).value.result.tools, reader.scopes)
})

test('SURFACE-001 built Worker runs the public journey through narrow grants and reconciles outcomes with native records', async t => {
 const { h, client, results, checkProtected } = await runJourney(t, surface)
 await checkReview(h, client, results)
 await checkSettlement(h, client, results)
 await h.cmd('agent.stop', { confirm: true })
 assert.deepEqual((await h.state()).sendRequests.map(r => [r.id, r.status]), [[results.review.request.id, 'pending']])
 await checkProtected()
})

async function checkReview(h, client, { prices, contact, notes, starter, draft, revision, inspect, review, outcome }) {
 assert.equal(prices.items.find(item => item.sku === 'CONSULT').unitCents, 10000)
 assert.deepEqual(notes.unmatchedRequests, [])
 const owner = await h.state()
 assert.ok(owner.clients.some(c => c.id === contact.id))
 for (const result of [notes, starter, revision]) {
  const record = owner.proposals.find(p => p.id === result.id)
  assert.deepEqual(reference(record), reference(result))
  assert.deepEqual([record.client_id, record.status, record.approval.complete], [contact.id, 'draft', false])
 }
 assert.deepEqual(revision, { id: draft.id, revision: 2, version: 2 })
 assert.deepEqual(reference(inspect), revision)
 assert.deepEqual([inspect.canApprove, inspect.canSend, inspect.approval.required], [false, false, true])
 assert.deepEqual([outcome.id, outcome.revision, outcome.status, outcome.delivery, outcome.acceptance],
  [draft.id, 2, 'draft', null, null])
 const requester = await client(['requests.write'])
 const request = { id: draft.id, revision: 2 }
 assert.deepEqual(JSON.parse((await requester.call('request_send', request)).content[0].text), review)
 assert.deepEqual((await h.state()).sendRequests.map(r => [r.id, r.proposal_id, r.revision, r.status, r.actionable]),
  [[review.request.id, draft.id, 2, 'pending', 1]])
 for (const name of ['proposal.approve', 'proposal.send', 'proposal.sign', 'payment.refund']) {
  const refused = await requester.call(name, request)
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /403/)
 }

 const audit = await h.send('/api/platter/audit?action=mcp.request_send', undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(r => r.actor_id), Array(2).fill('agent:' + requester.id))
 await h.cmd('agent.revoke', { id: requester.id })
}

async function checkSettlement(h, client, { accepted, agreement, balance, funding }) {
 assert.deepEqual(reference(accepted.proposals.find(p => p.id === 'reissue')), reference(agreement))
 const [row] = balance.agreements
 assert.equal(balance.agreements.length, 1)
 assert.deepEqual([row.id, row.revision, row.totalCents, row.currency], ['reissue', 2, agreement.acceptance.totalCents, 'USD'])
 assert.deepEqual([row.receivedCents, row.refundedCents, row.netReceivedCents], [5000, 5000, 0])
 const report = await h.send('/api/platter/pipeline?view=recorded-revenue&receivedTo=2024-03-31', undefined, h.owner)
 assert.equal(report.status, 200)
 const native = report.value.rows.find(r => r.id === row.id).recordedRevenue
 const joined = funding.rows.find(r => r.id === row.id)
 assert.deepEqual([balance.period.totals[0].netReceivedCents, native.netReceivedCents, joined.funding.throughCutoff.netReceivedCents],
  [5000, 5000, 5000])

 const finance = await client(['settlements.read'])
 const team = await h.cmd('team.create', { name: 'Restricted' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Restricted', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { ...reference(agreement), folderId: folder.id, shareConsent: true })
 compareList(surface, await finance.list(), ['settlements.read'])
 const missing = await finance.call('read_settlements', { id: 'absent' })
 assert.match(missing.content[0].text, /404/)
 assert.deepEqual(await finance.call('read_settlements', { id: row.id }), missing)
}
