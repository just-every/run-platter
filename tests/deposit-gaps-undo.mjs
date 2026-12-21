// Run explicitly with the pre-change dist directory as the only argument.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'
import { allocationAgreement, allocationInput, receiptInput } from './payment-allocation-fixture.mjs'
import { agent } from './settlement-journey.mjs'
import { guard, privateScopes, reference } from './followup-agent-lab.mjs'

const base = process.argv[2]
assert.ok(base, 'Provide the pre-change dist directory')
// Exercise 0129 evidence written by each build and consumed by the other.
for (const initial of [base, 'dist']) await roundTrip(initial)

async function roundTrip(initial) {
 const root = await mkdtemp(join(tmpdir(), 'deposit-undo-'))
 let outbound = 0
 const open = (dist, session) => harness({ root, cf: false, ...session,
  entry: join(dist, 'server/index.js'), assetsDirectory: join(dist, 'client'),
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 const tool = 'platter.followups.list', args = { view: 'depositGaps' }
 let h
 try {
  h = await open(initial, { unclaimed: true })
  await applyMigrations(h.db)
  await h.close()
  h = await open(initial)
  const session = { origin: h.origin, auth: h.auth, owner: h.owner }
  const grant = await h.cmd('agent.create', { label: 'Synthetic manager', scopes: ['proposals.read','settlements.read'] })
  const { id, path, cookie } = await allocationAgreement(h, { packages: [{ id: 'main', label: 'Private', price: '500' }], depositPercent: '25' })
  const privateGrant = await h.cmd('agent.create', { label: 'Synthetic owner', scopes: privateScopes })
  const seller = () => agent(h, privateGrant)
  const { acceptance } = await seller().tool('read_proposal', { id })
  const ask = async text => {
   const response = await h.send(path + '/action?name=question.create',
    { revision: 1, section: 'pricing', acceptedAt: acceptance.acceptedAt, text }, cookie)
   assert.equal(response.status, 200)
  }
  const inspect = async () => {
   const [row] = (await seller().tool(tool, { period: 'due' })).rows
   return seller().tool('read_proposal', guard(row))
  }
  await ask('Before receipt')
  const old = await inspect()
  const receipt = await h.cmd('payment.record', { ...receiptInput(id, 'wire', '50'), receivedOn: '2020-01-01' })
  await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
  await ask('After allocation')
  const detail = await inspect()
  assert.deepEqual(detail.questions.map(q => q.text), ['After allocation'])
  const input = { ...reference(detail), closedQuestions: true }
  const original = agent(h, grant)
  const accepted = await original.tool('search_proposals', { status: 'accepted' })
  const exact = await original.read(id), due = await original.tool(tool, { period: 'due' })
  const records = async () => Promise.all(['p_proposals','p_acceptances','p_payment_records','p_payment_allocations',
   'p_refunds','p_followups','p_mail','p_questions','p_agreement_question_basis','p_question_answers',
   'p_followup_changes','p_agent_keys','p_signature_facts','p_shares','p_notification_outbox'].map(async table => (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
  const before = JSON.stringify(await records())
  let projected
  for (const dist of initial === base ? ['dist', base, 'dist'] : ['dist', base, 'dist', base]) {
   await h.close()
   h = await open(dist, session)
   const api = agent(h, grant)
   assert.deepEqual(await api.read(id), exact)
   assert.deepEqual(await api.tool('search_proposals', { status: 'accepted' }), accepted)
   assert.deepEqual(await api.tool(tool, { period: 'due' }), due)
   assert.deepEqual(await inspect(), detail)
   const page = await h.send(path, undefined, cookie)
   assert.equal(page.status, 200)
   assert.ok(page.text.includes('Before receipt') && page.text.includes('After allocation'))
   if (dist === base) {
    assert.equal((await seller().call('read_proposal', input)).value.error.code, -32602)
    assert.equal((await api.call(tool, args)).value.error.code, -32602)
   } else {
    const { id: questionId, text, created_at } = old.questions[0]
    assert.deepEqual(await seller().tool('read_proposal', input), {
     ...reference(detail), closedQuestions: [{ id: questionId, text, created_at }], count: 1, nextCursor: null,
    })
    const { rows } = await api.tool(tool, args)
    assert.deepEqual(rows.map(r => [r.id,r.remainingDepositCents,r.depositShortfallCents,r.outstandingCents]), [[id,12500,7500,45000]])
    if (projected) assert.deepEqual(rows, projected)
    projected = rows
   }
   assert.ok(JSON.stringify(await records()) === before)
  }
  await h.cmd('agent.stop', { confirm: true })
  const stopped = JSON.stringify(await records())
  for (const dist of [base, 'dist']) {
   await h.close()
   h = await open(dist, session)
   assert.equal((await seller().call('read_proposal', input)).status, 401)
   assert.equal((await agent(h, grant).call(tool, args)).status, 401)
   assert.ok(JSON.stringify(await records()) === stopped)
  }
  assert.equal(outbound, 0)
  console.log('Same-store upgrade, undo and reapplication passed')
 } finally {
  try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) }
 }
}
