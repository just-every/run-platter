import assert from 'node:assert/strict'
import test from 'node:test'
import { fields, instant, lab, tool } from './followup-agent-lab.mjs'
import { allocationAgreement, allocationInput, receiptInput } from './payment-allocation-fixture.mjs'
import { agent } from './settlement-journey.mjs'

const grants = ['proposals.read', 'settlements.read']
const view = 'depositGaps'
const record = (h, id, amount) => h.cmd('payment.record', { ...receiptInput(id, 'wire', amount), receivedOn: '2096-03-10' })
const reverse = (h, id, paymentId, amount) => h.cmd('payment.reverse', {
 id, paymentId, amount, requestId: crypto.randomUUID(), currency: 'USD', revision: 1,
 reversedOn: '2096-03-10', reason: 'Private return', consent: true,
})
async function deposit(h, id, paymentId, amount) {
 const input = await allocationInput(h, id, paymentId, amount)
 const row = (await h.state()).paymentSchedules.find(s => s.proposalId === id).deposit
 await h.cmd('payment.allocate', { ...input, rowIndex: row.index, rowHash: row.rowHash, remainingCents: row.remainingCents })
}

async function signed(h, client) {
 const { id } = await h.cmd('proposal.prepare', { ...fields(client), depositPercent: 30,
  packages: [{ id: 'one', label: 'Private option', price: '600' }],
  paymentTerms: { netDays: 15, milestones: [{ label: 'Private milestone', date: '2099-01-01', percent: 100 }] } })
 await h.cmd('expiry.set', { id, version: 1, mode: 'date', date: '2096-03-11' })
 await h.cmd('proposal.approve', { id, version: 2, revision: 1 })
 const path = new URL((await h.cmd('proposal.send', { id, version: 3 })).shareUrl).pathname
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const mail = await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %'").bind(id).first()
 const verified = await h.send(path + '/action?name=code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })
 assert.equal(verified.status, 200)
 assert.equal((await h.send(path + '/action?name=accept', { name: 'Private signer', optionId: 'one', consent: true }, verified.cookie)).status, 200)
 return id
}

function manager(h, key) {
 const { tool: run, read } = agent(h, key)
 const list = async (args = {}) => {
  const result = await run(tool, { view, ...args })
  assert.doesNotMatch(JSON.stringify(result), /private|synthetic|@|title|client|signer|question|receiptId|note|token|invoice|reference|booking|capacity|hours|dueDate|action/i)
  return result
 }
 const check = async (id, expected) => {
  const row = (await list()).rows.find(r => r.id === id)
  const [exact] = (await read(id)).agreements
  assert.ok(row)
  assert.deepEqual([row.remainingDepositCents, row.depositShortfallCents, row.outstandingCents], expected)
  for (const key of ['id','revision','acceptedAt','currency','totalCents','depositCents','receivedCents','refundedCents',
   'uncertainRefundCents','depositShortfallCents','outstandingCents']) assert.equal(row[key], exact[key])
  assert.deepEqual(row.limits, exact.application.limits)
  assert.equal(row.remainingDepositCents, exact.application.remainingDepositCents)
  assert.equal(row.unappliedCents, exact.application.unappliedCents)
  return row
 }
 return { list, check, accepted: () => run('search_proposals', { status: 'accepted' }) }
}

test('FOLLOW-002 / REPORT-004 signed deposit gaps outlive the offer, track applications and preserve unknowns', async t => {
 const { h, client, issue, tick, owner, conflict } = await lab(t)
 const key = await issue(grants), { list, check, accepted } = manager(h, key)
 const id = await signed(h, client)
 const before = await accepted()
 assert.equal(before.proposalCount, 1)
 const unpaid = await check(id, [18000,18000,60000])
 assert.deepEqual([unpaid.ownerId, unpaid.currency, unpaid.depositCents, unpaid.review], [owner,'USD',18000,false])
 assert.ok(unpaid.sentAt <= unpaid.acceptedAt && unpaid.acceptedAt < unpaid.offerDeadlineAt)
 await tick(instant + 86400000)
 assert.ok((await list()).observedAt > unpaid.offerDeadlineAt)
 assert.deepEqual((await list()).rows, [unpaid])
 const wire = await record(h, id, '180')
 await check(id, [18000,0,42000])
 await deposit(h, id, wire.id, '180')
 assert.deepEqual(await accepted(), before)
 assert.equal((await list()).count, 0)
 const [paid] = (await agent(h, key).read(id)).agreements
 assert.deepEqual([paid.application.remainingDepositCents, paid.depositShortfallCents, paid.outstandingCents], [0,0,42000])
 await reverse(h, id, wire.id, '30')
 await check(id, [3000,3000,45000])
 await reverse(h, id, wire.id, '150')
 await check(id, [18000,18000,60000])

 const { id: other } = await allocationAgreement(h, { depositPercent: '25', packages: [{ id: 'main', label: 'Private', price: '500' }] })
 const partial = await record(h, other, '50')
 const cursor = (await list({ limit: 1 })).nextCursor
 await h.cmd('payment.allocate', await allocationInput(h, other, partial.id, '50'))
 await conflict({ view, limit: 1, cursor }, key)
 await check(other, [12500,7500,45000])
 const split = await record(h, other, '100')
 await deposit(h, other, split.id, '60')
 await h.cmd('payment.allocate', await allocationInput(h, other, split.id, '40'))
 await check(other, [6500,0,35000])
 await reverse(h, other, split.id, '10')
 const uncertain = await check(other, [null,0,36000])
 assert.equal(uncertain.review, true)
 assert.deepEqual(uncertain.limits, ['unattributed_return'])
 // Paid in full needs nobody, though the return and the last receipt belong to no single amount. A cent short or over does.
 await record(h, other, '359.99')
 await check(other, [null,0,1])
 await record(h, other, '0.01')
 assert.deepEqual((await list()).rows.map(r => r.id), [id])
 await record(h, other, '0.01')
 await check(other, [null,0,0])
})

test('FOLLOW-002 / REPORT-004 funding pages bind live visibility, assignment, evidence and both grants', async t => {
 const { h, owner, retained, issue, reader, rpc, call, conflict, tick } = await lab(t)
 const key = await issue(grants), finance = await issue(['settlements.read'])
 const { list, check } = manager(h, key)
 const discovery = async grant => (await rpc('tools/list', {}, grant)).value.result.tools.find(x => x.name === tool)
 assert.equal(await discovery(finance), undefined)
 assert.equal((await discovery(reader)).inputSchema.properties.view, undefined)
 assert.deepEqual((await discovery(key)).inputSchema.properties.view.enum, [view])
 for (const grant of [reader, finance]) {
  const { result } = (await call({ view }, tool, grant)).value
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /403/)
 }
 for (const args of [{ view: 'all' }, { view, period: 'due' }, { view, limit: 101 }, { view, cursor: 'bad' }, { view, offset: 0 }])
  assert.equal((await call(args, tool, key)).value.error.code, -32602)

 await retained('unsigned')
 for (const id of ['one','two','three']) {
  const snapshot = await retained(id, { status: 'accepted', ownerId: id === 'two' ? null : owner, currency: id === 'two' ? 'AUD' : 'USD', question: true })
  await h.db.prepare(`INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
   VALUES(?,1,?,'Private signer','buyer@example.test','one',10000,2500,?,'fixture',?)`)
   .bind(id, JSON.stringify(snapshot), instant, snapshot.currency).run()
 }
 assert.deepEqual(await agent(h, reader).tool(tool, {}), await agent(h, key).tool(tool, {}))
 assert.equal((await agent(h, finance).read()).agreements.length, 3)
 const privateReader = await issue([...grants, 'followups.private.read'])
 assert.deepEqual((await manager(h, privateReader).list()).rows, (await list()).rows)
 const page = async () => ({ view, limit: 1, cursor: (await list({ limit: 1 })).nextCursor })
 const first = await page()
 assert.ok(first.cursor)
 assert.deepEqual((await list()).rows.map(r => r.id), ['one','three','two'])
 const second = await list(first), last = await list({ limit: 1, cursor: second.nextCursor })
 assert.deepEqual([second.rows[0].id, last.rows[0].id, last.rows[0].currency, last.nextCursor], ['three','two','AUD',null])
 await conflict({ ...first, limit: 2 }, key)
 await conflict({ ...first, owner }, key)
 await conflict(first, await issue(grants))
 // Accepted assignments are frozen. Exercise live team assignment below.
 await assert.rejects(h.db.prepare("UPDATE p_proposals SET sales_owner_id=? WHERE id='two'").bind(owner).run(), /frozen/)
 assert.equal((await list({ owner })).count, 2)
 assert.deepEqual((await list({ owner: 'unrecorded' })).rows.map(r => r.id), ['two'])
 const assigned = await page()
 // An older offline receipt has no reliable allocation history.
 const legacy = (id, cents = 2500) => h.db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,reference,received_on,recorded_by,recorded_at)
  SELECT ?,proposal_id,revision,currency,?,'wire','Private reference',NULL,?,? FROM p_acceptances WHERE proposal_id=?`)
  .bind(crypto.randomUUID(), cents, owner, instant, id).run()
 await legacy('two')
 await conflict(assigned, key)
 const unknown = await check('two', [null,0,7500])
 assert.equal(unknown.review, true)
 assert.deepEqual(unknown.limits, ['no_frozen_schedule','unknown_history'])
 const visible = await page()
 const team = await h.cmd('team.create', { name: 'Private team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { id: 'three', version: 1, folderId: folder.id, shareConsent: true })
 await conflict(visible, key)
 const scoped = await page()
 assert.equal((await list()).count, 2)
 assert.deepEqual((await list()).rows.map(r => r.id), ['one','two'])
 await legacy('three')
 assert.deepEqual(await page(), scoped)
 assert.deepEqual((await list(scoped)).rows, [unknown])
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 await conflict(scoped, key)
 assert.equal((await list()).count, 3)
 // Even a bound deposit at zero shortfall needs review during a pending refund.
 await h.db.batch([
  h.db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,provider_charge,reference,received_on,recorded_by,recorded_at)
   VALUES('bound','one',1,'USD',2500,'stripe','synthetic-charge','Private reference','2096-03-10',?,?)`).bind(owner, instant),
  h.db.prepare(`INSERT INTO p_refunds(id,payment_id,cents,reason,status,requested_by,requested_at)
   VALUES('pending','bound',500,'Private reason','pending_provider',?,?)`).bind(owner, instant),
 ])
 const pending = await check('one', [0,0,7500])
 assert.deepEqual([pending.review, pending.uncertainRefundCents, pending.limits], [true,500,['no_frozen_schedule','uncertain_refund']])
 // Once paid in full, old receipts alone list nothing. A refund or dispute still does.
 await legacy('one', 7500)
 await legacy('two', 7500)
 assert.deepEqual((await list()).rows.map(r => r.id), ['one','three'])
 await check('one', [null,0,0])
 const beforeDispute = await page()
 await h.db.prepare(`INSERT INTO p_disputes(id,payment_id,cents,status,deadline,imported_by,imported_at)
  VALUES('synthetic-dispute','bound',2500,'needs_response',?,?,?)`).bind(instant + 10000, owner, instant).run()
 await conflict(beforeDispute, key)
 await h.db.prepare("DELETE FROM p_refunds WHERE id='pending'").run()
 const disputed = await check('one', [null,0,0])
 assert.deepEqual([disputed.uncertainRefundCents, disputed.review], [0,true])
 assert.equal(disputed.disputed, true)
 const temporary = await issue(grants, instant + 1000)
 const expires = await manager(h, temporary).list({ limit: 1 })
 await tick(instant + 1000)
 assert.equal((await call({ view, limit: 1, cursor: expires.nextCursor }, tool, temporary)).status, 401)
 const prior = await page()
 await h.cmd('agent.revoke', { id: key.id })
 assert.equal((await call(prior, tool, key)).status, 401)
 const saved = await manager(h, privateReader).list({ limit: 1 })
 await h.db.prepare(`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
  VALUES('successor','successor@example.test','Successor','owner','active',?)`).bind(instant).run()
 for (const role of ['member','owner']) {
  await h.db.prepare('UPDATE oa_operators SET role=? WHERE id=?').bind(role, owner).run()
  assert.equal((await call({ view, limit: 1, cursor: saved.nextCursor }, tool, privateReader)).status, 401)
 }
})
