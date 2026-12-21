import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { endpoint, headers, lab, rpc } from './proposal-delivery-lab.mjs'
import { tool, scope, reference, invited, verified, evidence } from './signer-verification-lab.mjs'

const grant = { label: 'Verification desk', scopes: [scope] }
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }

async function signIn(l, email) {
 assert.equal((await l.h.send('/auth/magic-link', { email })).status, 202)
 const link = l.mail.at(-1).text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)?.[0]
 assert.ok(link)
 const response = await l.h.send('/auth/confirm', { token: new URL(link).searchParams.get('token') })
 assert.equal(response.status, 303)
 assert.ok(response.cookie)
 return response.cookie
}

async function accepted(l) {
 const offer = await invited(l, await l.approved())
 const accept = await verified(l, offer.path)
 await accept()
 return reference(offer)
}

// Retain a synthetic, pre-scope credential in its original storage format.
async function legacy(h) {
 const token = 'platter_' + randomBytes(32).toString('hex')
 const digest = createHash('sha256').update(token).digest('hex')
 await h.db.prepare(`INSERT INTO p_agent_keys(id,owner_id,owner_version,label,token_hash,created_at,expires_at)
  SELECT ?,id,version,'Legacy',?,?,? FROM oa_operators WHERE role='owner'`)
  .bind(crypto.randomUUID(), digest, Date.now(), Date.now() + 3600000).run()
 return { token }
}

test('ACCESS-001 built Worker limits discovery and direct calls to explicit agent grants', async t => {
 const l = await lab(t)
 const { h, transport, issue, call } = l
 const ready = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(ready.status, 303)
 const form = await h.send('/app/access', undefined, h.owner)
 assert.equal(form.status, 200)
 const options = [...form.text.matchAll(/<input type="checkbox" name="scope:([^"]+)" value="yes">/g)]
 const choices = options.filter(([, name]) => name === scope)
 assert.equal(choices.length, 1, 'One unchecked, enabled choice for verification')
 const key = await h.cmd('agent.create', { label: grant.label, ['scope:' + choices[0][1]]: 'yes', expiryUtc: '', review: 'required' })
 assert.deepEqual(key.scopes, grant.scopes)
 const protocolVersion = '2025-06-18'
 const init = await transport({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion, capabilities: {}, clientInfo: { name: 'Local verification lab', version: '1' },
 } }, key)
 assert.equal(init.value.result.protocolVersion, protocolVersion)
 assert.equal((await transport({ jsonrpc: '2.0', method: 'notifications/initialized' }, key)).status, 202)
 const discover = async k => (await transport(list, k)).value.result.tools
 const tools = await discover(key)
 assert.deepEqual(tools.map(t => t.name), [tool])
 assert.equal(tools[0].annotations.readOnlyHint, true)
 assert.deepEqual(tools[0].inputSchema.required, ['id', 'revision'])
 const meta = tools[0]._meta['io.runeditrun.platter.registry']
 assert.equal(meta.scope, scope)
 const discovery = await transport({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'platter://registry' } }, key)
 const registry = JSON.parse(discovery.value.result.contents[0].text)
 assert.deepEqual(registry.compatibilityTools[tool], meta)
 assert.equal(registry.authority.policyConformance, 'held')
 for (const right of ['machineApproval', 'machineSending', 'machineSigning', 'machineRefunds'])
  assert.equal(registry.authority[right], false)
 const ref = await accepted(l)
 const old = await legacy(h)
 const grants = [old, await h.cmd('agent.create', { label: 'Original default' }), l.key,
  await issue({ scopes: ['proposals.read', 'settlements.read', 'followups.private.read'] })]
 for (const k of grants) {
  assert.ok(!(await discover(k)).some(t => t.name === tool))
  await call(tool, ref, k, /403/)
  assert.ok(!/Private signature|verificationMethod|verificationStatus|identityStatus/.test(JSON.stringify(await call('read_proposal', ref, k))))
 }
 const both = await issue({ scopes: ['proposals.read', 'settlements.read', 'followups.private.read', 'proposals.deliver', scope] })
 assert.deepEqual(await call(tool, ref, both), await call(tool, ref, key))
 for (const name of ['read_proposal', 'read_engagement', 'read_settlements']) {
  const result = await call(name, { id: ref.id }, both)
  assert.ok(!/Private signature|verificationMethod|verificationStatus|identityStatus/.test(JSON.stringify(result)))
 }
 const context = (k) => h.send('/api/platter/agent/context', undefined, '', headers(k))
 assert.equal((await context(key)).status, 403)
 const broad = await context(both)
 assert.equal(broad.status, 200)
 assert.ok(!/Private signature|verificationMethod|verificationStatus|identityStatus/.test(broad.text))
 for (const name of ['read_proposal','read_engagement','read_settlements','search_proposals','platter.followups.list'])
  await call(name, ['search_proposals','platter.followups.list'].includes(name) ? {} : { id: ref.id }, key, /403/)
 for (const name of ['agent.create','proposal.approve','proposal.send','proposal.accept','signer.method','payment.record','tracking.erase'])
  assert.equal((await h.send('/api/platter/agent/command', { name, input: ref }, '', headers(key))).status, 403)
 for (const args of [{ id: ref.id }, { ...ref, revision: 0 }, { ...ref, revision: '1' }, { ...ref, revision: 1.1 },
  { ...ref, email: 'private@example.test' }, { ...ref, followupStamp: 'Private' }, { ...ref, ownerId: 'Private' }]) {
  const r = await transport(rpc(tool, args), key)
  assert.equal(r.value.error.code, -32602)
  assert.ok(!/Private|@/.test(r.text))
 }
 assert.equal((await h.send(endpoint, rpc(tool, ref), h.owner)).status, 401)
 assert.equal((await h.send(endpoint, rpc(tool, ref), '', { ...headers(key), origin: 'https://other.example' })).status, 403)
 assert.equal((await h.send('/api/platter/v1/keys', grant, h.owner)).status, 400)
 const rest = (await h.send('/api/platter/v1/keys', { ...grant, scopes: ['proposals.read'] }, h.owner)).value
 assert.equal((await transport(rpc(tool, ref), rest)).status, 403)
 const audit = await h.send('/api/platter/audit?actor=agent:' + key.id, undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(row => [row.action, row.subject]), [['mcp.' + tool, ref.id]])
 assert.ok(!/Private signature|mailbox code|verifiedAt|verificationMethod|channel_verified|\/p\//.test(audit.text))
})

test('ACCESS-001 built Worker checks owner, live folder, deadline, revoke and Stop on every verification read', async t => {
 const l = await lab(t, { persistent: true })
 const { h } = l
 const key = await l.issue(grant)
 const ref = await accepted(l)
 const expected = await evidence(l, key, ref)
 const original = await h.state()
 const absent = await evidence(l, key, { id: 'absent', revision: 1 }, /404/)
 const restricted = await h.cmd('team.create', { name: 'Private team' })
 const folder = await h.cmd('folder.save', { name: 'Private folder', kind: 'proposal', teams: [restricted.id], shareConsent: true })
 await h.cmd('proposal.folder', { ...ref, version: original.proposals[0].version, folderId: folder.id, shareConsent: true })
 assert.deepEqual(await evidence(l, key, ref, /404/), absent)
 assert.deepEqual(await evidence(l, key, { ...ref, revision: 9 }, /404/), absent)
 await h.cmd('team.member', { teamId: restricted.id, operatorId: original.actor.id })
 assert.deepEqual(await evidence(l, key, ref), expected)
 const ended = async k => {
  for (const input of [list, rpc(tool, ref)]) {
   const r = await l.transport(input, k)
   assert.equal(r.status, 401)
   assert.ok(!r.text.includes(ref.id) && !/Private|@|mailbox code|verifiedAt|acceptedAt/.test(r.text))
  }
 }
 const expiresAt = Date.now() + 3600000
 const temporary = await l.issue({ ...grant, expiresAt })
 assert.deepEqual(await evidence(l, temporary, ref), expected)
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(expiresAt), cron: '*/15 * * * *' })
 await ended(temporary)
 await h.cmd('agent.revoke', { id: key.id })
 await ended(key)
 const stopped = await l.issue(grant)
 assert.deepEqual(await evidence(l, stopped, ref), expected)
 await h.cmd('agent.stop', { confirm: true })
 await ended(stopped)
 await l.restart()
 await ended(temporary)
 await ended(key)
 await ended(stopped)
 assert.deepEqual(await evidence(l, await l.issue(grant), ref), expected)
})

test('ACCESS-001 built Worker keeps verification with the sales owner even across a native ownership handoff', async t => {
 const l = await lab(t)
 const { h } = l
 const old = await l.issue(grant)
 const ref = await accepted(l)
 const email = 'second-owner@example.test'
 assert.equal((await h.send('/auth/invite', { email, displayName: 'Private colleague', role: 'member', returnTo: '/app' }, h.owner)).status, 202)
 const staff = await signIn(l, email)
 await h.cmd('agent.create', grant, staff, 403)
 const person = (await h.state(staff)).actor
 const current = await signIn(l, h.auth.OWNER_EMAIL)
 assert.equal((await h.send('/auth/operator/role', { operatorId: person.id, role: 'owner' }, current)).status, 200)
 const successor = await signIn(l, email)
 const second = await h.cmd('agent.create', grant, successor)
 const absent = await evidence(l, second, { id: 'absent', revision: 1 }, /404/)
 assert.deepEqual(await evidence(l, second, ref, /404/), absent)
 const original = await h.state(current)
 assert.ok((await h.state(successor)).proposals.some(p => p.id === ref.id))
 assert.equal((await evidence(l, old, ref)).status, 'accepted')
 assert.equal((await h.send('/auth/operator/role', { operatorId: original.actor.id, role: 'admin' }, successor)).status, 200)
 assert.equal((await l.transport(rpc(tool, ref), old)).status, 401)
 assert.deepEqual(await evidence(l, second, ref, /404/), absent)
})

test('PRIV-001 built Worker honors tracking erasure and retained agreement boundaries without recreating records', async t => {
 const l = await lab(t)
 const { h } = l
 const key = await l.issue(grant)
 await h.cmd('tracking.settings', { enabled: 'yes', consent: 'yes', alerts: 'no', retentionDays: 30, quietMinutes: 5 })
 const ref = await accepted(l)
 const expected = await evidence(l, key, ref)
 assert.ok(await l.count('p_views', 'verified=1') > 0)
 await h.cmd('tracking.hold', { ...ref, held: 'yes', reason: 'Private retention' })
 await h.cmd('tracking.erase', { ...ref, confirm: 'erase' }, h.owner, 409)
 await h.cmd('tracking.hold', { ...ref, held: 'no' })
 await h.cmd('tracking.erase', { ...ref, confirm: 'erase' })
 const unused = await h.cmd('client.save', { name: 'Private unused', email: 'unused@example.test' })
 await h.cmd('client.erase', { id: unused.id, confirmName: 'Private unused' })
 await h.cmd('client.erase', { id: l.fields.clientId, confirmName: 'Example Buyer' }, h.owner, 409)
 const effects = () => Promise.all(['p_views','p_tracking_transport','p_tracking_alerts','p_clients','p_signature_facts','p_acceptances',
  'p_approvals','p_payment_records','p_invoices','p_send_requests','p_notification_outbox','p_mail','p_sms_runs'].map(table => l.count(table)))
 const before = await effects()
 assert.deepEqual(before.slice(0, 6), [0,0,0,1,1,1])
 assert.deepEqual(await evidence(l, key, ref), expected)
 assert.deepEqual(await effects(), before)
})
