import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'
import { receiptInput } from './payment-allocation-fixture.mjs'
import { history, start, end, cutoffEnd, observed } from './funded-cohort-history.mjs'

const name = 'read_funded_proposal_cohort'
const grants = ['proposals.read', 'settlements.read']
const february = { firstSentFrom: '2024-02-01', firstSentTo: '2024-02-29' }
const period = { ...february, cutoff: '2024-03-31' }

async function lab(t) {
 let outbound = 0
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 t.after(async () => { await h.close(); assert.equal(outbound, 0) })
 const issue = (scopes = grants, expiresAt = null) => h.cmd('agent.create', { label: 'Local report', scopes, expiresAt })
 const reader = await issue()
 const rpc = (method, params, grant = reader) => h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method, params }, '',
  { authorization: 'Bearer ' + grant.token, 'mcp-protocol-version': '2025-06-18', accept: 'application/json, text/event-stream' })
 const call = (args, grant, tool = name) => rpc('tools/call', { name: tool, arguments: args }, grant)
 const read = async (args = period, tool = name, grant = reader) => {
  const r = await call(args, grant, tool)
  assert.equal(r.status, 200)
  assert.equal(r.value.error, undefined)
  assert.ok(r.value.result && !r.value.result.isError, tool)
  if (tool === name) {
   assert.ok(!/private|@|client|signer|invoice|reference|reasonText|provider_charge|provider_refund|requestId|share|origin|secret|token|internalPricing|\/p\//i.test(r.text))
   assert.ok(!r.text.includes(grant.token))
  }
  return JSON.parse(r.value.result.content[0].text)
 }
 const native = async params => {
  const r = await h.send('/api/platter/pipeline?' + new URLSearchParams({ view: 'recorded-revenue', ...params }), undefined, h.owner)
  assert.equal(r.status, 200)
  return r.value
 }
 return { h, reader, issue, rpc, call, read, native }
}

test('AI-003 built MCP requires both live scopes for discovery and calls, with explicit inclusive UTC dates', async t => {
 const { h, reader, issue, rpc, call, read } = await lab(t)
 const listed = async grant => (await rpc('tools/list', {}, grant)).value.result.tools.find(tool => tool.name === name)
 const unauthenticated = await h.send('/api/platter/agent/mcp', {
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: period },
 })
 assert.equal(unauthenticated.status, 401)
 const tool = await listed(reader)
 assert.equal(tool.annotations.readOnlyHint, true)
 assert.deepEqual(tool._meta['io.runeditrun.platter.registry'].requiredScopes, grants)
 assert.deepEqual(tool.inputSchema.required, Object.keys(period))
 assert.equal(tool.inputSchema.additionalProperties, false)
 for (const key of Object.keys(period)) {
  assert.equal(tool.inputSchema.properties[key].format, 'date')
  const args = { ...period }
  delete args[key]
  assert.equal((await call(args)).value.error.code, -32602)
 }
 for (const patch of [{ firstSentFrom: '2023-02-29' }, { firstSentTo: '2024-01-31' }, { cutoff: '2024-02-28' },
  { cutoff: '2024-03-32' }, { cutoff: '2024-04-31' }, { cutoff: null }, { cutoff: 1 }, { cutoff: '' },
  { cutoff: '2024-4-01' }, { cutoff: '2024-03-31T00:00:00Z' }, { receivedFrom: '2024-02-01' }, { observedAt: 1 }, { id: 'one' }])
  assert.equal((await call({ ...period, ...patch })).value.error.code, -32602)
 for (const scopes of [['proposals.read'], ['settlements.read'], ['proposals.write','settlements.read']]) {
  const other = await issue(scopes)
  assert.equal(await listed(other), undefined)
  const denied = (await call(period, other)).value.result
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /403/)
 }
 for (const tool of ['read_proposal_cohort', 'read_settlements'])
  assert.equal((await call(period, reader, tool)).value.error.code, -32602)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Local REST', scopes: ['proposals.read', 'payments.read'] }, h.owner)
 assert.equal(rest.status, 200)
 assert.equal((await call(period, rest.value)).status, 403)
 const empty = await read({ ...february, cutoff: february.firstSentTo })
 assert.deepEqual([empty.rows, empty.current.totals, empty.throughCutoff.totals], [[], [], []])
 assert.equal(empty.throughCutoff.counts.withReceipt, 0)
 const expiresAt = Date.now() + 60000, temporary = await issue(grants, expiresAt)
 await h.db.prepare('INSERT INTO p_expiry_clock VALUES(1,?)').bind(expiresAt).run()
 assert.equal((await call(period, temporary)).status, 401)
 await h.cmd('agent.revoke', { id: reader.id })
 assert.equal((await call(period)).status, 401)
 const replacement = await issue()
 assert.equal((await call(period, replacement)).value.result.isError, undefined)
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await call(period, replacement)).status, 401)
 assert.equal((await rpc('tools/list', {}, replacement)).status, 401)
 const changed = await issue()
 // Retained owner changes exercise the native last-owner and version triggers.
 const owner = (await h.state()).actor
 await h.db.prepare(`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
  VALUES('successor','successor@example.test','Successor','owner','active',?)`).bind(Date.now()).run()
 for (const role of ['member', 'owner']) {
  await h.db.prepare('UPDATE oa_operators SET role=? WHERE id=?').bind(role, owner.id).run()
  assert.equal((await call(period, changed)).status, 401)
 }
})

async function correctedAgreement(h) {
 const client = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const offer = price => ({ clientId: client.id, title: 'Private title', scope: 'Private scope', depositPercent: 25,
  packages: [{ id: 'one', label: 'Private option', price }] })
 const { id } = await h.cmd('proposal.prepare', offer('1800'))
 await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
 await h.cmd('proposal.send', { id, version: 2 })
 await h.cmd('proposal.withdraw', { id, version: 3, notice: false, reason: 'Private correction' })
 await h.cmd('proposal.negotiate', { ...offer('2400'), id, version: 4 })
 await h.cmd('proposal.approve', { id, version: 5, revision: 2 })
 const path = new URL((await h.cmd('proposal.send', { id, version: 6 })).shareUrl).pathname
 const action = (method, args, cookie) => h.send(path + '/action?name=' + method, args, cookie)
 assert.equal((await action('code.request', {})).status, 200)
 const mail = (await h.state()).outbox.find(m => m.subject.includes('verification code'))
 const verified = await action('code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })
 assert.equal(verified.status, 200)
 for (let i = 0; i < 2; i++) {
  const accepted = await action('accept', { name: 'Private signer', consent: true, optionId: 'one' }, verified.cookie)
  assert.equal(accepted.status, 200)
 }
 await h.cmd('client.erase', { id: client.id, confirmName: 'Private buyer' }, h.owner, 409)
 return id
}

const money = row => [row.receivedCents, row.refundedCents, row.netReceivedCents]

test('REPORT-001 / REPORT-004 built Worker counts a corrected agreement once across split receipts, replay and returns', async t => {
 const { h, read, reader, issue, call, native } = await lab(t)
 const id = await correctedAgreement(h)
 const clock = Date.parse('2099-04-01T12:00:00Z')
 await h.db.prepare('INSERT INTO p_expiry_clock VALUES(1,?)').bind(clock).run()
 const dates = { firstSentFrom: '2000-01-01', firstSentTo: '2099-01-31' }
 const args = { ...dates, cutoff: '2099-02-28' }
 await h.cmd('invoice.export', { id })
 const initial = await read(args)
 assert.equal(initial.current.counts.proposals, 1)
 assert.equal(initial.rows[0].firstSend.revision, 1)
 assert.equal(initial.rows[0].acceptance.revision, 2)
 assert.equal(initial.throughCutoff.totals[0].totalCents, 240000)
 assert.equal(initial.throughCutoff.counts.withReceipt, 0)
 assert.equal(initial.rows[0].funding.firstDatedReceipt, null)
 const record = async (amount, receivedOn, method) => {
  const input = { ...receiptInput(id, method, amount), revision: 2, receivedOn }
  const receipt = await h.cmd('payment.record', input)
  assert.equal((await h.cmd('payment.record', input)).id, receipt.id)
  return receipt.id
 }
 const last = await record('400', args.cutoff, 'check')
 const first = await record('200', '2099-01-31', 'wire')
 const reverse = async (paymentId, amount, reversedOn) => {
  const input = { id, revision: 2, currency: 'USD', paymentId, amount, reversedOn, reason: 'Private return',
   requestId: crypto.randomUUID(), consent: true }
  for (let i = 0; i < 2; i++) assert.equal((await h.cmd('payment.reverse', input)).id, input.requestId)
 }
 await reverse(last, '100', args.cutoff)
 const partial = await read(args)
 assert.deepEqual(partial.rows[0].funding.firstDatedReceipt, { id: first, receivedOn: '2099-01-31', amountCents: 20000 })
 assert.deepEqual(partial.throughCutoff.counts, { pricedAccepted: 1, unpricedAccepted: 0, withReceipt: 1,
  positiveNet: 1, partiallyReturned: 1, fullyReturned: 0 })
 assert.deepEqual(money(partial.throughCutoff.totals[0]), [60000,10000,50000])
 await reverse(first, '200', '2099-03-01')
 await reverse(last, '300', '2099-03-01')
 const retained = async () => Promise.all(['p_proposals','p_webhook_events','p_acceptances','p_approvals','p_invitation_messages',
  'p_mail','p_invoices','p_payment_records','p_refunds'].map(async table =>
   (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
 const before = await retained(), report = await read(args)
 assert.deepEqual(report.throughCutoff, partial.throughCutoff)
 assert.deepEqual(report.rows[0].funding.receipts.map(r => r.id).sort(), [first,last].sort())
 assert.deepEqual(money(report.current.totals[0]), [60000,60000,0])
 assert.equal(report.current.counts.withReceipt, 1)
 assert.equal(report.current.counts.positiveNet, 0)
 assert.equal(report.current.counts.fullyReturned, 1)
 const march = await read({ ...args, cutoff: '2099-03-01' })
 assert.deepEqual(march.throughCutoff.counts, { ...partial.throughCutoff.counts, positiveNet: 0, partiallyReturned: 0, fullyReturned: 1 })
 const settlements = await read({ id, receivedTo: args.cutoff }, 'read_settlements')
 assert.deepEqual(money(settlements.agreements[0]), money(report.current.totals[0]))
 assert.deepEqual(money(settlements.period.totals[0]), money(report.throughCutoff.totals[0]))
 assert.deepEqual(money((await native({ receivedTo: args.cutoff })).totals[0]), [60000,10000,50000])
 assert.deepEqual(money((await native({})).totals[0]), [60000,60000,0])
 const proposals = await issue(['proposals.read'])
 const cohort = await read(dates, 'read_proposal_cohort', proposals)
 assert.deepEqual(cohort.rows[0].acceptance, report.rows[0].acceptance)
 assert.ok(!/receipt|funding|refund|dispute|payment|settlement/i.test(JSON.stringify(cohort)))
 assert.match((await call(args, proposals)).value.result.content[0].text, /403/)
 const context = await h.send('/api/platter/agent/context', undefined, '', { authorization: 'Bearer ' + proposals.token })
 assert.equal(context.status, 200)
 assert.deepEqual(context.value.paymentRecords, [])
 assert.deepEqual(context.value.disputes, [])
 assert.ok(!context.text.includes(first) && !context.text.includes(last))
 const proposal = await read({ id }, 'read_proposal', proposals)
 assert.ok(!('funding' in proposal || 'recordedRevenue' in proposal))
 assert.deepEqual(await read(args), report)
 assert.deepEqual(await retained(), before)
 const audit = await h.send('/api/platter/audit?action=mcp.read_funded_proposal_cohort', undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(r => [r.actor_id, r.subject]), Array(5).fill(['agent:' + reader.id, 'proposals']))
})

test('REPORT-001 / REPORT-004 built MCP separates current evidence from a dated reconstruction by accepted revision', async t => {
 const { h, read, native } = await lab(t)
 await history(h)
 const result = await read()
 assert.deepEqual(result.period, { ...period, startAt: start, endBefore: end, timeZone: 'UTC', cutoffEndBefore: cutoffEnd })
 assert.equal(result.observedAt, observed)
 assert.equal(result.cutoffComplete, true)
 assert.equal(result.datedThrough, period.cutoff)
 assert.match(result.basis, /later entries/)
 assert.deepEqual(result.rows.map(r => r.id), ['reissue','partial','review','no-date','unpriced','later','late-receipt','open'])
 assert.deepEqual(result.undated, { count: 1, rows: [{ id: 'legacy', revision: 1, reason: 'missing_send_event' }] })
 assert.ok(!JSON.stringify(result).includes('excluded-'))
 assert.deepEqual(result.current.counts, { proposals: 8, open: 1, expired: 0, withdrawn: 0, unknown: 0, accepted: 7,
  pricedAccepted: 6, unpricedAccepted: 1, withReceipt: 6, positiveNet: 5, fullyReturned: 1, partiallyReturned: 3,
  withUndatedCash: 2, withUncertainRefund: 1, withDispute: 1 })
 assert.deepEqual(result.throughCutoff.counts, { pricedAccepted: 5, unpricedAccepted: 1, withReceipt: 3, positiveNet: 3,
  fullyReturned: 0, partiallyReturned: 2 })
 const aud = { currency: 'AUD', pricedAccepted: 1, totalCents: 7001, withReceipt: 1, positiveNet: 1, fullyReturned: 0,
  partiallyReturned: 1, receivedCents: 3500, refundedCents: 500, netReceivedCents: 3000 }
 assert.deepEqual(result.throughCutoff.totals, [aud, { currency: 'USD', pricedAccepted: 4, totalCents: 34025,
  withReceipt: 2, positiveNet: 2, fullyReturned: 0, partiallyReturned: 1, receivedCents: 9000, refundedCents: 850, netReceivedCents: 8150 }])
 assert.deepEqual(result.current.totals, [
  { ...aud, uncertainRefundCents: 0, disputeCents: 0, undatedReceivedCents: 0, undatedRefundedCents: 0 },
  { currency: 'USD', pricedAccepted: 5, totalCents: 42025, withReceipt: 5, positiveNet: 4, fullyReturned: 1, partiallyReturned: 2,
   receivedCents: 15500, refundedCents: 6150, netReceivedCents: 9350, uncertainRefundCents: 1100, disputeCents: 800,
   undatedReceivedCents: 2000, undatedRefundedCents: 300 },
 ])
 const [split, , review, undated, unpriced, later, lateReceipt, open] = result.rows
 assert.deepEqual(split.firstSend, { eventId: 'reissue-event-1', revision: 1, occurredAt: start })
 assert.deepEqual([split.acceptance.revision, split.acceptance.acceptedAt, split.acceptedByCutoff], [2, cutoffEnd - 1, true])
 assert.equal(split.funding.firstDatedReceipt.id, 'split-a')
 assert.deepEqual(money(split.funding.throughCutoff), [5000,0,5000])
 assert.deepEqual(money(split.funding.current), [5000,5000,0])
 assert.equal(open.firstSend.occurredAt, end - 1)
 assert.deepEqual([open.currentStatus, open.funding], ['open', null])
 assert.deepEqual([unpriced.acceptance.totalCents, unpriced.acceptedByCutoff, unpriced.funding], [null,true,null])
 assert.deepEqual([later.acceptance.acceptedAt, later.acceptedByCutoff, later.funding.throughCutoff], [cutoffEnd,false,null])
 assert.equal(later.funding.current.netReceivedCents, 2000)
 assert.equal(lateReceipt.funding.throughCutoff.withReceipt, false)
 assert.equal(lateReceipt.funding.firstDatedReceipt.receivedOn, '2024-04-01')
 assert.equal(undated.funding.firstDatedReceipt, null)
 assert.deepEqual(money(undated.funding.throughCutoff), [0,250,-250])
 assert.deepEqual(money(undated.funding.current), [2000,250,1750])
 const [card] = review.funding.receipts
 assert.ok(card.recordedAt >= cutoffEnd)
 assert.deepEqual(card.disputes, [{ status: 'under_review', amountCents: 700 }, { status: 'won', amountCents: 100 }])
 assert.deepEqual(card.refunds.map(r => [r.status, r.refundedOn]), [
  ['succeeded','2024-03-02'], ['needs_review',null], ['pending_provider',null], ['succeeded',null],
 ])
 assert.ok(card.refunds.every(r => r.completedAt >= cutoffEnd))
 assert.deepEqual(money(review.funding.throughCutoff), [4000,600,3400])
 assert.deepEqual(money(review.funding.current), [4000,900,3100])

 const cohort = await read(february, 'read_proposal_cohort')
 assert.deepEqual(cohort.rows.map(r => [r.id,r.firstSend,r.acceptance]), result.rows.map(r => [r.id,r.firstSend,r.acceptance]))
 const settlements = await read({}, 'read_settlements')
 assert.ok(!/completedAt|recordedAt|dispute/i.test(JSON.stringify(settlements)))
 const pipeline = await native({ receivedTo: period.cutoff })
 for (const row of result.rows.filter(r => r.funding)) {
  const agreement = settlements.agreements.find(a => a.id === row.id)
  assert.deepEqual(money(row.funding.current), money(agreement))
  if (row.acceptedByCutoff) assert.deepEqual(money(row.funding.throughCutoff), money(pipeline.rows.find(r => r.id === row.id).recordedRevenue))
 }
 const leapDay = await read({ ...period, firstSentFrom: '2024-02-29', cutoff: '2024-02-29' })
 assert.deepEqual(leapDay.rows, [open])
 assert.deepEqual(leapDay.throughCutoff.totals, [])
 const nextDay = await read({ ...period, cutoff: '2024-04-01' })
 assert.deepEqual(nextDay.throughCutoff.counts, { pricedAccepted: 6, unpricedAccepted: 1, withReceipt: 5, positiveNet: 4,
  fullyReturned: 1, partiallyReturned: 2 })
 assert.deepEqual(nextDay.throughCutoff.totals.map(r => [r.currency, ...money(r)]),
  [['AUD',3500,500,3000], ['USD',13500,5850,7650]])
 assert.deepEqual(nextDay.current, result.current)
 assert.deepEqual(await read(), result)
})

test('REPORT-001 / REPORT-004 built MCP applies current folders to decisions, balances, disputes and missing dates', async t => {
 const { h, read, native, call } = await lab(t)
 const owner = await history(h)
 const all = await read()
 const team = await h.cmd('team.create', { name: 'Private team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 const hide = id => h.cmd('proposal.folder', { id, version: 1, folderId: folder.id, shareConsent: true })
 for (const id of ['review','reissue','legacy','partial','no-date','unpriced']) await hide(id)
 const visible = await read()
 assert.deepEqual(visible.rows, all.rows.slice(5))
 assert.deepEqual(visible.undated, { count: 0, rows: [] })
 assert.deepEqual(visible.throughCutoff.totals, [{ currency: 'USD', pricedAccepted: 1, totalCents: 6500, withReceipt: 0,
  positiveNet: 0, fullyReturned: 0, partiallyReturned: 0, receivedCents: 0, refundedCents: 0, netReceivedCents: 0 }])
 assert.deepEqual(visible.current.totals, [{ currency: 'USD', pricedAccepted: 2, totalCents: 14500, withReceipt: 2,
  positiveNet: 2, fullyReturned: 0, partiallyReturned: 0, receivedCents: 4500, refundedCents: 0, netReceivedCents: 4500,
  uncertainRefundCents: 0, disputeCents: 0, undatedReceivedCents: 0, undatedRefundedCents: 0 }])
 assert.equal(visible.current.counts.proposals, 3)
 assert.deepEqual([visible.current.counts.withDispute, visible.current.counts.withUncertainRefund, visible.current.counts.withUndatedCash], [0,0,0])
 assert.match((await call({ id: 'review' }, undefined, 'read_settlements')).value.result.content[0].text, /404/)
 assert.ok((await native({})).rows.some(row => row.id === 'review'), 'owner can still reconcile the restricted agreement')
 for (const { id } of visible.rows) await hide(id)
 const empty = await read()
 assert.deepEqual([empty.rows, empty.current.totals, empty.throughCutoff.totals], [[],[],[]])
 assert.ok(Object.values(empty.current.counts).every(n => n === 0))
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 assert.deepEqual(await read(), all)
})

test('REPORT-004 later entries can change an earlier reconstruction without moving first sends', async t => {
 const { h, read } = await lab(t)
 await history(h)
 const before = await read()
 const receipt = { ...receiptInput('late-receipt', 'wire', '12.34'), receivedOn: '2024-03-31' }
 const { id } = await h.cmd('payment.record', receipt)
 const after = await read()
 assert.deepEqual(after.rows.map(r => r.firstSend), before.rows.map(r => r.firstSend))
 const funding = after.rows.find(row => row.id === 'late-receipt').funding
 assert.deepEqual(funding.firstDatedReceipt, { id, amountCents: 1234, receivedOn: receipt.receivedOn })
 assert.ok(funding.receipts.find(r => r.id === id).recordedAt >= cutoffEnd)
 assert.deepEqual(money(funding.throughCutoff), [1234,0,1234])
 assert.deepEqual(money(funding.current), [3734,0,3734])
 assert.equal(after.throughCutoff.counts.withReceipt, 4)
 assert.equal(after.throughCutoff.counts.positiveNet, 4)
 assert.deepEqual(money(after.throughCutoff.totals[1]), [10234,850,9384])
 const future = await read({ ...period, cutoff: '2099-01-31' })
 assert.equal(future.cutoffComplete, false)
 assert.equal(future.datedThrough, '2099-01-01')
 assert.deepEqual(future.throughCutoff, (await read({ ...period, cutoff: '2099-01-01' })).throughCutoff)
})
