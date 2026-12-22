import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { businessLab } from './business-lab.mjs'

const selling = ['proposals.read', 'clients.write', 'proposals.write', 'requests.write', 'proposals.deliver', 'payments.record']
const once = () => ({ idempotency_key: randomUUID() })
const autonomous = { id: 'all', class: '*', do: 'autonomous' }
const held = { id: 'offers', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }
const package_ = [{ id: 'one', label: 'Site', price: '1200.00' }]

test('AI-003 / ACCESS-001 a paired Business sells through its own policy, approval, Pause and Stop without a key', async t => {
 const { h, origin, mail, settings, policy, agent, decide, pause } = await businessLab(t)

 // The owner's own key works before pairing and is untouched by everything after it.
 const key = await h.cmd('agent.create', { label: 'Existing key', scopes: ['proposals.read'] })
 const keyed = async (path = '/api/platter/agent/mcp') => (await h.send(path, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, '', { authorization: 'Bearer ' + key.token, 'mcp-protocol-version': '2025-06-18' }))
 const before = (await keyed()).text

 // Discovery and pairing. The company's time zone arrives with its settings; one the owner chose here is kept.
 assert.deepEqual((await h.send('/.well-known/oauth-protected-resource/mcp')).value.resource, origin + '/mcp')
 assert.equal((await h.state()).timeZone, 'UTC')
 assert.deepEqual((await settings({ display_name: 'Northstar', timezone: 'Australia/Brisbane' })).value.applied, ['display_name', 'timezone'])
 assert.equal((await h.state()).timeZone, 'Australia/Brisbane')
 await h.cmd('report.time-zone', { timeZone: 'Europe/Paris' })
 await settings({ display_name: 'Northstar', timezone: 'Australia/Perth' })
 assert.equal((await h.state()).timeZone, 'Europe/Paris')

 // No policy, no work.
 const seller = agent({ scopes: selling })
 assert.equal((await seller.answer('platter.proposals.overview', {})).status, 401)
 await policy([autonomous, held, { id: 'money', class: 'money', do: 'blocked' }])
 assert.equal((await keyed('/mcp')).status, 401)

 // Prepare. The overview says who acts next, and nothing can be sent before Platter's own approval.
 const { id: clientId } = await seller.call('platter.clients.create', { name: 'Avery Buyer', email: 'avery@buyer.example', ...once() })
 const draft = await seller.call('platter.drafts.prepare', { clientId, title: 'Site refresh', scope: 'New site', depositPercent: 25, packages: package_, ...once() })
 assert.deepEqual((await seller.call('platter.proposals.overview', {})).open.map(row => [row.id, row.next.by]), [[draft.id, 'person']])
 await seller.refused('record_changed', 'platter.deliveries.inspect', draft)
 await seller.call('platter.proposals.request_review', { id: draft.id, revision: 1, ...once() })
 await h.cmd('proposal.approve', draft)

 // Send. Company policy holds the exact offer, and only the decision sends it, once.
 const offer = { id: draft.id, revision: 1, version: 2 }, { digest, recipient } = await seller.call('platter.deliveries.inspect', offer)
 assert.equal(recipient, 'avery@buyer.example')
 const submission = { ...offer, digest, ...once() }, lookup = { originalKey: submission.idempotency_key }
 const rejected = await seller.answer('platter.proposals.send', { ...submission, ...once() })
 assert.equal((await decide(rejected.pending.id, 'reject')).result.state, 'rejected')
 const waiting = await seller.answer('platter.proposals.send', submission)
 assert.ok(waiting.pending)
 assert.equal((await seller.call('platter.deliveries.lookup', lookup)).found, false)
 assert.equal(mail.length, 0)
 const { shown, result } = await decide(waiting.pending.id, 'approve')
 assert.deepEqual([shown.summary.target.email, shown.summary.amount], ['avery@buyer.example', { value: 120000, currency: 'USD' }])
 assert.equal(result.state, 'executed')
 const sent = await seller.call('platter.proposals.send', submission), found = await seller.call('platter.deliveries.lookup', lookup)
 assert.deepEqual([sent.mailId, found.found, found.submission, found.deliveryEvent, found.clientResponse], [found.mailId, true, 'accepted', null, 'none_recorded'])
 assert.deepEqual(mail.map(message => message.to), [['avery@buyer.example']])
 assert.equal((await seller.call('platter.proposals.engagement', { id: draft.id })).status, 'sent')
 const { value: audit } = await h.send('/agents/api/audit', undefined, h.owner)
 assert.ok(audit.rows.some(row => row.tool === 'platter.proposals.send' && row.agent.id === seller.id && row.outcome === 'done' && row.decision_id))

 // Refused: by policy, by permission, and by an offer that changed after it was inspected.
 await seller.refused('policy_blocked', 'platter.payments.record', { id: draft.id, revision: 1, currency: 'USD', paymentId: 'bt-1', amountCents: 30000, method: 'wire', reference: 'W1', receivedOn: '2026-01-01', ...once() })
 await agent({ scopes: ['proposals.read'] }).refused('insufficient_scope', 'platter.proposals.send', { ...submission, ...once() })
 const second = await seller.call('platter.drafts.prepare', { clientId, title: 'Care plan', scope: 'Care', depositPercent: 25, packages: package_, ...once() })
 await h.cmd('proposal.approve', second)
 const stale = { id: second.id, revision: 1, version: 2 }, preview = await seller.call('platter.deliveries.inspect', stale)
 const pending = await seller.answer('platter.proposals.send', { ...stale, digest: preview.digest, ...once() })
 await seller.call('platter.drafts.revise', { id: second.id, version: 2, clientId, title: 'Care plan', scope: 'More care', depositPercent: 25, packages: package_, ...once() })
 assert.equal((await decide(pending.pending.id, 'approve')).result.state, 'refused')
 assert.equal(mail.length, 1)

 // Pause refuses reads and writes, and resuming restores them.
 await pause(true)
 await seller.refused('agents_paused', 'platter.proposals.read', { id: draft.id })
 await pause(false)
 await seller.call('platter.proposals.read', { id: draft.id })

 // Withdrawing one permission ends that connection only. Stop agent access ends the rest and every issued key.
 const other = agent({ scopes: ['proposals.read'] })
 await other.call('platter.proposals.search', {})
 assert.equal((await keyed()).text, before)
 await policy([autonomous], { revoked: { agents: [], consents: [seller.consent] } })
 assert.equal((await seller.answer('platter.proposals.read', { id: draft.id })).status, 401)
 await other.call('platter.proposals.search', {})
 await h.cmd('agent.stop', { confirm: 'yes' })
 assert.ok((await other.answer('platter.proposals.search', {})).code)
 assert.equal((await keyed()).status, 401)
 const again = agent({ scopes: ['proposals.read'] })
 await again.call('platter.proposals.search', {})

 // Stopping the Business ends the whole connection, and an old document cannot bring it back.
 // The owner confirms the stop from their own mailbox first.
 const stop = () => h.send('/auth/settings/business', {}, h.owner)
 assert.equal((await stop()).status, 403)
 assert.ok((await h.send('/auth/step-up', { action: 'business:stop', returnTo: '/auth/settings/identity' }, h.owner)).status < 300)
 const link = new URL(mail.at(-1).text.match(/https:\/\/\S+/)[0])
 await h.send('/auth/confirm', { token: link.searchParams.get('token') ?? link.hash.replace(/^#(token=)?/, '') }, h.owner)
 assert.equal((await stop()).status, 200)
 assert.ok((await again.answer('platter.proposals.search', {})).code)
 assert.equal((await settings({ display_name: 'Northstar' })).status, 404)
 assert.equal((await h.cmd('client.save', { name: 'Still working', email: 'works@example.test' })).id.length > 0, true)
})
