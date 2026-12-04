import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { harness } from './harness.mjs'
import { checkAgentArtifacts } from '../src/base/modules/agent-door/erasure.ts'
import { clientAgentArtifacts } from '../src/platter/agent/artifacts.ts'

const surface = JSON.parse(await readFile(new URL('../agent-surface.json', import.meta.url), 'utf8'))

test('Platter MCP challenges anonymous callers and admits the declared read tools with a current owner key', async () => {
 const h = await harness({ entry: 'src/server.ts' })
 try {
  await checkAgentArtifacts(h.db, clientAgentArtifacts)
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
  const anonymous = await h.send('/mcp', list)
  const metadataPath = '/.well-known/oauth-protected-resource/mcp'
  assert.equal(anonymous.status, 401)
  assert.match(anonymous.headers.get('www-authenticate'), /^Bearer /)
  assert.ok(anonymous.headers.get('www-authenticate').includes('resource_metadata="' + h.origin + metadataPath + '"'))
  const metadata = await h.send(metadataPath)
  assert.equal(metadata.status, 200)
  assert.equal(metadata.value.resource, h.origin + '/mcp')
  assert.deepEqual(metadata.value.scopes_supported, ['proposals:read'])
  assert.equal((await h.send('/mcp', list, h.owner)).status, 401, 'a native session does not authenticate MCP')

  const key = await h.cmd('agent.create', { label: 'Proposal inventory' })
  const headers = { authorization: 'Bearer ' + key.token }
  const authenticated = await h.send('/mcp', list, '', headers)
  assert.equal(authenticated.status, 200)
  assert.deepEqual(authenticated.value.result.tools.map(item => item.name).sort(), surface.tools.map(item => item.name).sort())

  const client = await h.cmd('client.save', { name: 'Harborlight', email: 'client@example.test' })
  const draft = await h.cmd('proposal.prepare', {
   clientId: client.id, title: 'Product photography', scope: 'Catalogue photos',
   optionOne: 'Studio', priceOne: '1200', optionTwo: 'On-site', priceTwo: '2400', depositPercent: '25',
  })
  const call = async name => (await h.send('/mcp', {
   jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} },
  }, '', headers)).value.result.structuredContent
  const { proposals } = await call('platter.proposals.list')
  assert.deepEqual(proposals, [{ id: draft.id, title: 'Product photography', status: 'draft', revision: 1, version: 1 }])
  const { templates } = await call('platter.templates.list')
  assert.ok(templates.some(item => item.id.startsWith('starter:')))
  const decisions = (await h.db.prepare("SELECT COUNT(*) AS count FROM agent_door_audit WHERE agent=? AND json_extract(row,'$.outcome')='done'").bind(key.id).first()).count
  assert.equal(decisions, 2)

  await h.cmd('agent.revoke', { id: key.id })
  assert.equal((await h.send('/mcp', list, '', headers)).status, 401)
 } finally {
  await h.close()
 }
})
