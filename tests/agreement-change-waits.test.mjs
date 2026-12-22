import assert from 'node:assert/strict'
import test from 'node:test'
import { businessLab, autonomous, once } from './business-lab.mjs'
import { allocationAgreement } from './payment-allocation-fixture.mjs'

const day = 86_400_000
const rules = [autonomous, { id: 'offers', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'P30D' }]

test('AI-003 / PAY-007 a lower price held by company policy and approved 29 days later is recorded exactly once', async t => {
 const { h, settings, policy, agent, respond, renew, later, signIn } = await businessLab(t, { worker: 'tests/business-clock-worker.mjs' })
 await settings()
 await policy(rules)
 // USD 1000 signed, 30% of it as deposit, nothing paid yet.
 const { id } = await allocationAgreement(h)
 const scopes = ['proposals.read', 'settlements.read', 'agreements.change'], seller = agent({ scopes })
 // The same agent after it signed in again: the Business gives every new sign-in its own consent.
 const back = () => agent({ scopes, id: seller.id })
 const rows = async () => (await h.db.prepare('SELECT * FROM p_agreement_changes').all()).results
 const owed = async () => (await back().call('platter.settlements.read', {})).agreements.find(row => (row.proposalId ?? row.id) === id).outstandingCents
 const change = { id, revision: 1, currency: 'USD', changeId: 'cn-1', kind: 'reduced', currentTotalCents: 100000, newTotalCents: 80000,
  agreedOn: new Date().toISOString().slice(0, 10), agreedBy: 'Avery Buyer and the studio owner', reason: 'Synthetic goodwill credit', ...once() }

 const waiting = await seller.answer('platter.agreements.change', change)
 assert.ok(waiting.pending, waiting.text)
 assert.equal(Math.round((Date.parse(waiting.pending.expires_at) - Date.now()) / day), 30)

 await later(29 * day)
 await renew()
 await signIn()
 assert.equal((await back().answer('platter.agreements.change', change)).pending?.id, waiting.pending.id)
 assert.deepEqual([(await rows()).length, await owed()], [0, 100000])
 const { result } = await respond(waiting.pending.id, 'approve')
 assert.equal(result.state, 'executed', JSON.stringify(result))

 const first = await back().call('platter.agreements.change', change), second = await back().call('platter.agreements.change', change)
 assert.deepEqual(second, first)
 const recorded = await rows()
 assert.deepEqual(recorded.map(row => [row.proposal_id, row.previous_cents, row.total_cents]), [[id, 100000, 80000]])
 assert.ok(recorded[0].recorded_at - Date.now() > 28 * day, 'recorded under the moved clock')
 assert.deepEqual([await owed(), first.remainingCents], [80000, 80000])
})
