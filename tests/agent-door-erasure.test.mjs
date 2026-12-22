import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { businessLab } from './business-lab.mjs'

test('AGENT-004 erasing a client closes a waiting call that names them and removes what it carried', async t => {
 const { h, settings, policy, agent } = await businessLab(t), email = 'temporary.joiner@example.test'
 await settings()
 await policy([{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
 const { answer } = agent({ scopes: ['clients.read', 'clients.write'] }), args = { idempotency_key: randomUUID(), name: 'Temporary Joiner', email }
 const held = await answer('platter.clients.create', args)
 assert.ok(held.pending, held.text)
 const row = async () => (await h.db.prepare('SELECT state,saved FROM agent_door_approvals').all()).results[0]
 assert.ok((await row()).saved.includes(email))

 const { id } = await h.cmd('client.save', { name: 'Temporary Joiner', email })
 await h.cmd('client.erase', { id, confirmName: 'Temporary Joiner' })
 const after = await row()
 assert.equal(after.state, 'refused')
 assert.ok(!after.saved.includes(email))
 assert.equal((await answer('platter.clients.create', args)).code, 'subject_erased')
 assert.equal((await h.state()).clients.some(client => client.email === email), false)
})
