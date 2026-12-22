import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { businessLab } from './business-lab.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex'), once = () => ({ idempotency_key: randomUUID() })
const part = (bytes, position = 0, end = bytes.length) => ({ filename: 'files.zip', size: bytes.length, sha256: hash(bytes), position, base64: bytes.subarray(position, end).toString('base64'), ...once() })
const saved = async (h, id) => Buffer.concat((await h.db.prepare('SELECT base64 FROM p_document_upload_chunks WHERE movein_id=? ORDER BY sha256,position').bind(id).all()).results.map(row => Buffer.from(row.base64, 'base64')))
const upload = 'platter.movein.upload', limit = 5 * 1024 * 1024

test('MIG-007 an agent sends the largest file in one call, and a larger one is refused with its limit', async t => {
 const { h, settings, policy, agent } = await businessLab(t)
 await settings()
 await policy([{ id: 'all', class: '*', do: 'autonomous' }])
 const { call, answer } = agent({ scopes: ['movein.read', 'movein.manage'] })

 const whole = randomBytes(limit), sent = await call(upload, { kind: 'documents', ...part(whole) })
 assert.equal(sent.complete, true)
 assert.equal(sent.received, limit)
 assert.ok((await saved(h, sent.id)).equals(whole))

 const long = randomBytes(limit + 3), refusals = [
  [await answer(upload, { kind: 'documents', ...part(long) }), /6,?990,?508/],
  [await answer(upload, { kind: 'documents', ...part(long, 0, 1000) }), /5 MiB/],
  [await answer(upload, { kind: 'documents', ...part(randomBytes(7 * 1024 * 1024)) }), /8,?388,?608/],
 ]
 for (const [refusal, named] of refusals) {
  assert.ok(refusal.code, refusal.text)
  assert.match(refusal.text, named)
 }
})

test('MIG-007 an upload that stopped partway, cut another way, goes on from the saved bytes', async t => {
 const { h, settings, policy, agent } = await businessLab(t)
 await settings()
 await policy([{ id: 'all', class: '*', do: 'autonomous' }])
 const { call, answer } = agent({ scopes: ['movein.read', 'movein.manage'] })
 const file = randomBytes(1_100_000), { id } = await call(upload, { kind: 'documents', ...part(file, 0, 48_000) })
 assert.equal((await call(upload, { id, ...part(file, 48_000, 130_000) })).received, 130_000)
 const changed = Buffer.from(file)
 changed[100_000] ^= 1
 assert.match((await answer(upload, { id, ...part(changed), sha256: hash(file) })).text, /differs from the original bytes/)
 assert.equal((await call(upload, { id, ...part(file) })).complete, true)
 assert.ok((await saved(h, id)).equals(file))
})

test('MIG-007 an upload that waits for a person is limited to what one held call can carry, and is dropped once settled', async t => {
 const { h, settings, policy, agent, decide } = await businessLab(t)
 await settings()
 await policy([{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
 const { answer } = agent({ scopes: ['movein.read', 'movein.manage'] })
 const file = randomBytes(1_400_000), large = await answer(upload, { kind: 'documents', ...part(file) })
 assert.equal(large.code, 'held_call_too_large', large.text)
 assert.match(large.text, /1,?800,?000/)

 const held = await answer(upload, { kind: 'documents', ...part(file, 0, 1_300_000) })
 assert.ok(held.pending, held.text)
 const kept = async () => (await h.db.prepare("SELECT json_type(saved,'$.args') AS args FROM agent_door_approvals").all()).results.map(row => row.args)
 assert.deepEqual(await kept(), ['object'])
 await decide(held.pending.id, 'reject')
 assert.deepEqual(await kept(), [null])
})

test('the scheduled run clears expired calls, and a failure there neither stops the other jobs nor hides', async t => {
 const { h, settings, policy, agent } = await businessLab(t)
 await settings()
 await policy([{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
 const { answer } = agent({ scopes: ['movein.read', 'movein.manage'] })
 const held = await answer(upload, { kind: 'documents', ...part(randomBytes(1000)) })
 assert.ok(held.pending, held.text)
 const worker = await h.mf.getWorker(), tick = days => worker.scheduled({ scheduledTime: new Date(Date.now() + days * 86_400_000), cron: '*/15 * * * *' })
 assert.equal((await tick(1)).outcome, 'ok')
 assert.equal((await h.db.prepare("SELECT json_type(saved,'$.args') AS args FROM agent_door_approvals").first()).args, null)

 const client = await h.cmd('client.save', { name: 'Northstar Coffee', email: 'avery@northstar.example' })
 const proposal = await h.cmd('proposal.prepare', { title: 'Photography', scope: 'A studio shoot.', optionOne: 'Studio', priceOne: '2400', optionTwo: 'Campaign', priceTwo: '4200', depositPercent: '25', clientId: client.id })
 await h.db.prepare("INSERT INTO p_tracking_challenges(id,proposal_id,revision,name,email,code_hash,created_at,expires_at) VALUES('expired',?,1,'A','a@example.test','x',1,2)").bind(proposal.id).run()
 await h.db.prepare('ALTER TABLE agent_door_calls RENAME TO agent_door_calls_away').run()
 await assert.rejects(async () => { const run = await tick(1); if (run.outcome !== 'ok') throw Error(run.outcome) })
 assert.equal((await h.db.prepare('SELECT count(*) AS n FROM p_tracking_challenges').first()).n, 0)
})
