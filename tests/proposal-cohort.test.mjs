import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'
import { packageFixture, packageSelection } from './packages-fixture.mjs'

const name = 'read_proposal_cohort'
const february = { firstSentFrom: '2024-02-01', firstSentTo: '2024-02-29' }
const start = Date.parse('2024-02-01T00:00:00Z'), end = Date.parse('2024-03-01T00:00:00Z')

async function lab(t) {
 let outbound = 0
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 t.after(async () => { await h.close(); assert.equal(outbound, 0) })
 const issue = (scope = 'proposals.read') => h.cmd('agent.create', { label: 'Cohort lab', scopes: [scope] })
 const reader = await issue()
 const rpc = (method, params, grant = reader) => h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method, params },
  '', { authorization: 'Bearer ' + grant.token, 'mcp-protocol-version': '2025-06-18' })
 const call = (args, grant, tool = name) => rpc('tools/call', { name: tool, arguments: args }, grant)
 const read = async (args, tool = name) => {
  const r = await call(args, reader, tool)
  assert.equal(r.status, 200)
  assert.equal(r.value.error, undefined)
  assert.ok(r.value.result && !r.value.result.isError, tool)
  if (tool === name) {
   assert.ok(!/private|@|client|signer|deposit|invoice|payment|receipt|refund|share|provider|secret|token|reasonText|internalPricing|\/p\//i.test(r.text))
   assert.ok(!r.text.includes(reader.token))
  }
  return JSON.parse(r.value.result.content[0].text)
 }
 const pipeline = async () => {
  const r = await h.send('/api/platter/pipeline', undefined, h.owner)
  assert.equal(r.status, 200)
  return r.value
 }
 return { h, reader, issue, rpc, call, read, pipeline }
}

test('REPORT-001 built MCP validates explicit UTC bounds and live proposal grants', async t => {
 const { h, reader, issue, rpc, call, read } = await lab(t)
 const list = async grant => (await rpc('tools/list', {}, grant)).value.result.tools.find(tool => tool.name === name)
 const tool = await list(reader)
 assert.ok(tool, 'proposal readers can discover the cohort')
 assert.equal(tool.annotations.readOnlyHint, true)
 assert.equal(tool._meta['io.runeditrun.platter.registry'].scope, 'proposals.read')
 assert.deepEqual(tool.inputSchema.required, Object.keys(february))
 for (const key of Object.keys(february)) assert.equal(tool.inputSchema.properties[key].format, 'date')
 for (const args of [{}, { firstSentFrom: february.firstSentFrom }, { firstSentTo: february.firstSentTo },
  { ...february, firstSentFrom: '2024-02-30' }, { ...february, firstSentTo: '2023-02-29' },
  { ...february, firstSentFrom: '02/01/2024' }, { ...february, firstSentFrom: '2024-2-01' },
  { ...february, firstSentTo: '2024-02-29T12:00:00Z' }, { ...february, firstSentTo: '2024-02-29-08:00' },
  { ...february, firstSentTo: null }, { ...february, firstSentFrom: start }, { ...february, firstSentTo: '' },
  { ...february, firstSentFrom: '2024-03-01' }, { ...february, asOf: end }, { ...february, timeZone: 'UTC' }]) {
  assert.equal((await call(args)).value.error.code, -32602)
 }
 assert.deepEqual((await read(february)).rows, [])
 for (const scope of ['settlements.read', 'proposals.write']) {
  const other = await issue(scope)
  assert.equal(await list(other), undefined)
  assert.match((await call(february, other)).value.result.content[0].text, /403/)
 }
 assert.match((await call({}, reader, 'read_settlements')).value.result.content[0].text, /403/)
 const expired = await h.cmd('agent.create', { label: 'Temporary', scopes: ['proposals.read'], expiresAt: Date.now() + 60000 })
 await h.db.prepare('INSERT INTO p_expiry_clock VALUES(1,?)').bind(expired.expiresAt).run()
 assert.equal((await call(february, expired)).status, 401)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Cohort lab', scopes: ['proposals.read'] }, h.owner)
 assert.equal(rest.status, 200)
 assert.equal((await call(february, rest.value)).status, 403)
 await h.cmd('agent.revoke', { id: reader.id })
 assert.equal((await call(february)).status, 401)
 assert.equal((await rpc('tools/list', {})).status, 401)
 const replacement = await issue()
 assert.equal((await call(february, replacement)).value.result.isError, undefined)
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await call(february, replacement)).status, 401)
})

test('REPORT-001 built Worker follows one proposal through rehearsal, resend, withdrawal, reissue and acceptance replay', async t => {
 const { h, reader, read, pipeline } = await lab(t)
 const client = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const offer = { clientId: client.id, title: 'Private title', scope: 'Private scope', depositPercent: 25, packages: packageFixture() }
 const { id } = await h.cmd('proposal.prepare', offer)
 const send = version => h.send('/api/platter/command', { name: 'proposal.send', input: { id, version } }, h.owner)
 const all = { firstSentFrom: '2000-01-01', firstSentTo: '2099-12-31' }
 const engagement = () => read({ id }, 'read_engagement')
 await h.cmd('proposal.test-mail', { id, version: 1, subject: 'Private rehearsal', message: 'Private copy' })
 assert.equal((await send(1)).status, 409)
 await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
 assert.equal((await read({ status: 'approved' }, 'search_proposals')).proposalCount, 1)
 assert.deepEqual((await read(all)).rows, [])
 assert.equal((await send(2)).status, 200)
 assert.equal((await send(2)).status, 409)
 const first = await h.db.prepare("SELECT id AS eventId, revision, occurred_at AS occurredAt FROM p_webhook_events WHERE proposal_id=? AND type='proposal.sent'").bind(id).first()
 const day = new Date(first.occurredAt).toISOString().slice(0,10)
 const report = () => read({ firstSentFrom: day, firstSentTo: day })
 const initial = await report()
 assert.equal(initial.counts.open, 1)
 assert.deepEqual(initial.rows, [{ id, revision: 1, status: 'open', firstSend: first, invitationsQueued: 1,
  deadlineAt: (await h.state()).proposals[0].expiry.deadlineAt, withdrawnAt: null, recordedOutcome: null, acceptance: null }])
 assert.deepEqual(initial.acceptedTotals, [])
 assert.equal((await pipeline()).rows[0].valueCents, 300000)
 assert.equal((await engagement()).delivery, 'local')
 assert.equal((await send(3)).status, 200)
 const resent = await report()
 assert.deepEqual(resent.rows, [{ ...initial.rows[0], invitationsQueued: 2 }])
 assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM p_webhook_events WHERE proposal_id=? AND type='proposal.sent'").bind(id).first()).n, 1)
 await h.cmd('proposal.withdraw', { id, version: 4, notice: false, reason: 'Private correction' })
 const withdrawn = await report()
 assert.equal(withdrawn.counts.withdrawn, 1)
 assert.equal(withdrawn.counts.open, 0)
 assert.equal(withdrawn.rows[0].recordedOutcome, null)
 assert.equal(withdrawn.rows[0].withdrawnAt, (await h.state()).proposals[0].withdrawals[0].withdrawn_at)
 assert.equal((await pipeline()).rows[0].status, 'withdrawn')
 await h.cmd('proposal.negotiate', { ...offer, id, version: 5, scope: 'Private amendment' })
 assert.deepEqual((await report()).rows, withdrawn.rows, 'pending draft does not reopen the withdrawn revision')
 assert.equal((await send(6)).status, 409)
 await h.cmd('proposal.approve', { id, revision: 2, version: 6 })
 const replacement = await send(7)
 assert.equal(replacement.status, 200)
 const path = new URL(replacement.value.shareUrl).pathname
 const deadlineAt = (await h.state()).proposals[0].expiry.deadlineAt
 assert.deepEqual((await report()).rows, [{ ...initial.rows[0], deadlineAt, revision: 2, invitationsQueued: 3 }])
 const action = (method, payload, cookie) => h.send(path + '/action?name=' + method, payload, cookie)
 assert.equal((await action('code.request', {})).status, 200)
 const mail = (await h.state()).outbox.find(m => m.subject.includes('verification code'))
 const code = mail.body.match(/\b\d{6}\b/)[0]
 const { cookie } = await action('code.verify', { code })
 assert.ok(cookie)
 const accept = { name: 'Private signer', consent: true, optionId: 'two', items: packageSelection }
 for (let i = 0; i < 2; i++) assert.equal((await action('accept', accept, cookie)).status, 200)
 const { acceptance } = await engagement()
 assert.equal(acceptance.totalCents, 230100) // 2,000.00 + 4 x 75.25
 const native = await pipeline()
 assert.deepEqual(native.totals, [{ currency: 'USD', count: 1, valueCents: 230100 }])
 const retained = async () => Promise.all(['p_proposals', 'p_webhook_events', 'p_acceptances', 'p_approvals',
  'p_invitation_messages', 'p_mail', 'p_payment_records', 'p_invoices'].map(async table =>
   (await h.db.prepare('SELECT COUNT(*) AS n FROM ' + table).first()).n))
 await h.cmd('client.erase', { id: client.id, confirmName: 'Private buyer' }, h.owner, 409)
 const before = await retained(), signed = await report()
 assert.deepEqual(signed.counts, { proposals: 1, open: 0, accepted: 1, withdrawn: 0, expired: 0, unknown: 0 })
 assert.deepEqual(signed.acceptedTotals, [{ currency: 'USD', count: 1, totalCents: 230100 }])
 assert.deepEqual(signed.rows, [{ ...initial.rows[0], deadlineAt, revision: 2, invitationsQueued: 3, status: 'accepted',
  acceptance: { revision: 2, optionId: 'two', currency: 'USD', acceptedAt: acceptance.acceptedAt, totalCents: 230100 } }])
 assert.deepEqual((await report()).rows, signed.rows)
 assert.deepEqual(await retained(), before)
 const audit = await h.send('/api/platter/audit?action=mcp.read_proposal_cohort', undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(r => [r.actor_id, r.subject]), Array(8).fill(['agent:' + reader.id, 'proposals']))
})

// Retained synthetic history for UTC boundaries, legacy gaps and currencies.
// The live journey above exercises the real transitions without changing their clocks.
async function month(h) {
 const db = h.db, owner = (await h.state()).actor.id
 const { id: client } = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const clock = Date.parse('2099-01-01T00:00:00Z')
 const writes = [db.prepare('INSERT INTO p_expiry_clock VALUES(1,?)').bind(clock)]
 function offer(id, first, { next, acceptedAt, amount, currency = 'USD', withdrawn, expires, missingDecision } = {}) {
  const revision = next ? 2 : 1, created = start - 86400000
  const options = amount === null ? [] : [{ id: 'one', label: 'Private option', cents: amount ?? 50000 }]
  const snapshot = r => JSON.stringify({ id, revision: r, options, currency, title: 'Private title', scope: 'Private scope', deposit_bps: 2500 })
  writes.push(db.prepare(`INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,previous_sent_revision)
   VALUES(?,?,'Private title','Private scope',1,?,?,2500,?,'Private',?,?,?)`)
   .bind(id, client, revision, acceptedAt || missingDecision ? 'accepted' : 'sent', JSON.stringify(options), created, currency, next ? 1 : null))
  for (let r = 1; r <= revision; r++) {
   writes.push(db.prepare("INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,?,?,'Private',?,?)")
    .bind(id, r, snapshot(r), created, currency))
   const sentAt = r === 1 ? first : next
   if (sentAt !== null) writes.push(db.prepare("INSERT INTO p_webhook_events VALUES(?,'proposal.sent',?,?,'sent',?)")
    .bind(id + '-send-' + r, id, r, sentAt))
  }
  if (acceptedAt) writes.push(db.prepare(`INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
   VALUES(?,?,?,'Private signer','buyer@example.test',?,?,?,?,'Private consent',?)`)
   .bind(id, revision, snapshot(revision), options.length ? 'one' : '', amount ?? 0, Math.round(amount / 4), acceptedAt, currency))
  if (expires) writes.push(db.prepare("INSERT INTO p_expiry(proposal_id,mode,expires_on,sent_at,deadline_at) VALUES(?,'date','2099-01-01',?,?)").bind(id, first, clock))
  if (withdrawn) {
   writes.push(db.prepare("INSERT INTO p_withdrawals VALUES(?,?,1,?,'owner@example.test',?,'Private reason',0)").bind(crypto.randomUUID(), id, owner, end))
   if (withdrawn !== 'withdrawn') writes.push(db.prepare("INSERT INTO p_outcome_records VALUES(?,1,?,?,'owner','owner@example.test',?,'Private reason')").bind(id, withdrawn, owner, end))
  }
 }
 offer('late', start, { next: end + 1, acceptedAt: end + 2, amount: 12525 })
 offer('second', start + 1, { acceptedAt: end - 1, amount: 9999 })
 offer('aud', start + 1, { acceptedAt: end, amount: 7001, currency: 'AUD' })
 offer('unpriced', start + 2, { acceptedAt: end, amount: null })
 offer('withdrawn', start + 3, { withdrawn: 'withdrawn' })
 offer('override', start + 4, { withdrawn: 'won' })
 offer('decline', start + 5, { withdrawn: 'declined' })
 offer('expired', start + 6, { expires: true })
 offer('missing-decision', start + 7, { missingDecision: true })
 offer('last', end - 1)
 offer('outside', start - 1, { next: start, acceptedAt: start + 1, amount: 11111 })
 offer('march', end)
 offer('legacy', null, { acceptedAt: end, amount: 88888 })
 offer('partial', null, { next: start + 1 })
 // An accepted mail submission on the open offer is a transport fact only.
 writes.push(db.prepare(`INSERT INTO p_mail(id,proposal_id,recipient,subject,body,status,created_at,sender_id,proposal_revision,requires_approval)
  VALUES(?,'last','buyer@example.test','Private subject','Private body','accepted',?,?,1,1)`).bind(crypto.randomUUID(), end, owner))
 writes.push(db.prepare("INSERT INTO p_invitation_messages VALUES(?,'last',1,'buyer@example.test','Private subject','Private note',?,?)").bind(crypto.randomUUID(), end - 1, owner))
 // Queue history on its own cannot date a send, even with a matching audit.
 writes.push(db.prepare("INSERT INTO p_invitation_messages VALUES(?,'legacy',1,'buyer@example.test','Private subject','Private note',?,?)").bind(crypto.randomUUID(), start, owner))
 writes.push(db.prepare("INSERT INTO p_audit VALUES(?,?,'owner','proposal.send','legacy',?)").bind(crypto.randomUUID(), owner, start))
 await db.batch(writes)
 return { owner, clock }
}

test('REPORT-001 built MCP reconciles leap-month evidence, missing history and changing folder rights', async t => {
 const { h, read, pipeline, call } = await lab(t)
 const { owner, clock } = await month(h)
 const report = await read(february)
 assert.deepEqual(report.period, { ...february, timeZone: 'UTC', startAt: start, endBefore: end })
 assert.equal(report.observedAt, clock)
 assert.deepEqual(report.counts, { proposals: 10, open: 1, accepted: 4, withdrawn: 3, expired: 1, unknown: 1 })
 assert.deepEqual(report.rows.map(r => [r.id, r.status]), [
  ['late','accepted'], ['aud','accepted'], ['second','accepted'], ['unpriced','accepted'],
  ['withdrawn','withdrawn'], ['override','withdrawn'], ['decline','withdrawn'], ['expired','expired'],
  ['missing-decision','unknown'], ['last','open'],
 ])
 assert.deepEqual(report.rows.filter(r => r.status === 'withdrawn').map(r => r.recordedOutcome), [null,'won','declined'])
 const search = await read({ status: 'accepted' }, 'search_proposals')
 assert.deepEqual(search.proposals.map(p => p.id).sort(), ['aud','late','legacy','missing-decision','outside','second','unpriced'])
 const mail = await read({ id: 'last' }, 'read_engagement')
 assert.deepEqual([mail.delivery, mail.acceptance], ['accepted', null])
 assert.equal(report.rows.at(-1).invitationsQueued, 1)
 const [late,,,unpriced] = report.rows
 assert.deepEqual(late.firstSend, { eventId: 'late-send-1', revision: 1, occurredAt: start })
 assert.deepEqual(late.acceptance, { revision: 2, optionId: 'one', totalCents: 12525, currency: 'USD', acceptedAt: end + 2 })
 assert.equal(report.unpricedAcceptedCount, 1)
 assert.equal(unpriced.acceptance.totalCents, null)
 assert.deepEqual(report.acceptedTotals, [
  { currency: 'AUD', count: 1, totalCents: 7001 }, { currency: 'USD', count: 2, totalCents: 22524 },
 ])
 assert.deepEqual(report.undated, { count: 2, rows: [
  { id: 'legacy', revision: 1, reason: 'missing_send_event' }, { id: 'partial', revision: 2, reason: 'incomplete_send_history' },
 ] })
 const native = await pipeline()
 for (const { id, status, recordedOutcome, acceptance } of report.rows) {
  const row = native.rows.find(r => r.id === id)
  assert.equal(row.status, recordedOutcome ?? (status === 'open' ? 'sent' : status === 'unknown' ? 'accepted' : status))
  if (acceptance?.totalCents != null) assert.deepEqual([row.valueCents, row.currency], [acceptance.totalCents, acceptance.currency])
 }
 assert.deepEqual((await read({ ...february, firstSentFrom: '2024-02-29' })).rows.map(r => r.id), ['last'])
 assert.deepEqual((await read({ firstSentFrom: '2024-03-01', firstSentTo: '2024-03-31' })).rows.map(r => r.id), ['march'])
 assert.deepEqual((await read({ firstSentFrom: '2024-01-31', firstSentTo: '2024-01-31' })).rows.map(r => r.id), ['outside'])
 assert.deepEqual(await read(february), report)

 const team = await h.cmd('team.create', { name: 'Private team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 const hidden = ['late', 'aud', 'legacy', 'last', 'unpriced', 'override']
 for (const id of hidden) await h.cmd('proposal.folder', { id, version: 1, folderId: folder.id, shareConsent: true })
 const filtered = await read(february)
 assert.deepEqual(filtered.rows, report.rows.filter(r => !hidden.includes(r.id)))
 assert.deepEqual(filtered.undated, { count: 1, rows: [report.undated.rows[1]] })
 assert.deepEqual(filtered.counts, { proposals: 5, open: 0, accepted: 1, withdrawn: 2, expired: 1, unknown: 1 })
 assert.equal(filtered.unpricedAcceptedCount, 0)
 assert.deepEqual(filtered.acceptedTotals, [{ currency: 'USD', count: 1, totalCents: 9999 }])
 assert.deepEqual((await read({ ...february, firstSentFrom: '2024-02-29' })).rows, [])
 assert.ok((await read({}, 'search_proposals')).proposals.every(p => !hidden.includes(p.id)))
 assert.match((await call({ id: 'late' }, undefined, 'read_engagement')).value.result.content[0].text, /404/)
 assert.deepEqual((await pipeline()).rows, native.rows.map(r => hidden.includes(r.id) ? { ...r, folderId: folder.id } : r),
  'owner retains the full native pipeline with the updated filing')
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 assert.deepEqual(await read(february), report)
})

test('REPORT-001 built MCP counts distinct IDs beyond a search page and resolves tied send evidence', async t => {
 const { h, read } = await lab(t)
 const { id } = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 // Each proposal first went out on revision 2. Keep duplicate evidence at
 // the same millisecond, inserting the later-sorting event ID first.
 await h.db.batch([
  h.db.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<101)
   INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency)
   SELECT printf('offer-%03d',n),?,'Private title','Private scope',4,2,'sent',2500,'[]','Private',?,'USD' FROM numbers`).bind(id, start - 1),
  h.db.prepare(`INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency)
   SELECT p.id,r,json_object('id',p.id,'revision',r,'currency',p.currency,'options',json(p.options)),p.prepared_by,p.created_at,p.currency
   FROM p_proposals p CROSS JOIN (SELECT 1 AS r UNION ALL SELECT 2)`),
  ...['b','a'].map(suffix => h.db.prepare(`INSERT INTO p_webhook_events
   SELECT id||?,'proposal.sent',id,revision,status,? FROM p_proposals`).bind(suffix, start)),
 ])
 const report = await read(february)
 assert.deepEqual(report.counts, { proposals: 101, open: 101, accepted: 0, withdrawn: 0, expired: 0, unknown: 0 })
 assert.deepEqual(report.rows.map(row => row.id), Array.from({ length: 101 }, (_, i) => 'offer-' + String(i + 1).padStart(3, '0')))
 for (const row of report.rows) assert.deepEqual(row.firstSend, { eventId: row.id + 'a', revision: 2, occurredAt: start })
 assert.deepEqual(report.undated, { count: 0, rows: [] })
})
