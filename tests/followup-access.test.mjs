import assert from 'node:assert/strict'
import test from 'node:test'
import { endpoint, instant, lab, parity, reference, today, tool } from './followup-agent-lab.mjs'

test('FOLLOW-002 built Worker applies current sales assignment, role and folder access on every page and exact read', async t => {
 const { h, member, owner, retained, native, read, call, conflict } = await lab(t, ['sales','manager'])
 const team = await h.cmd('team.create', { name: 'Private sales' })
 const sales = await member('sales', [team.id]), manager = await member('manager', [team.id])
 await h.cmd('member.zone', { timeZone: 'Pacific/Honolulu' }, sales.cookie)
 await retained('assigned', { ownerId: sales.id, cents: 50000 })
 await retained('other', { ownerId: sales.id })
 const original = await parity(read, await native(manager.cookie), 1)
 const ref = reference(original[0])
 assert.equal(ref.id, 'assigned')
 const page = async () => ({ limit: 1, cursor: (await read({ limit: 1 })).nextCursor })
 const old = await page()
 // There is no staff reassignment command. Simulate a retained change of
 // recorded sales owner, then exercise the real team and folder commands.
 await h.db.prepare("UPDATE p_proposals SET sales_owner_id=? WHERE id='assigned'").bind(owner).run()
 await conflict(old)
 assert.deepEqual((await native(manager.cookie)).rows.map(r => r.id), ['other'])
 assert.deepEqual((await read({ owner: sales.id })).rows.map(r => r.id), ['other'])
 const assigned = (await read({ owner })).rows[0]
 assert.deepEqual([assigned.id, assigned.timeZone, assigned.dueDate], ['assigned','UTC',today])
 assert.equal((await read(ref, 'read_proposal')).sales_owner_id, owner)
 await h.cmd('member.set', { operatorId: manager.id, version: 1, role: 'billing', teams: [] })
 assert.equal((await h.send('/api/platter/followups', undefined, manager.cookie)).status, 403)

 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 const beforeFiling = await page()
 await h.cmd('proposal.folder', { ...ref, folderId: folder.id, shareConsent: true })
 await conflict(beforeFiling)
 const hidden = await read()
 assert.deepEqual(hidden.rows.map(r => r.id), ['other'])
 assert.deepEqual(hidden.totals, [{ currency: 'USD', count: 1, valueCents: 10000 }])
 assert.ok(!JSON.stringify(hidden).includes('assigned'))
 assert.equal((await read({ owner })).count, 0)
 const missing = (await call({ id: 'missing' }, 'read_proposal')).value.result
 assert.match(missing.content[0].text, /404/)
 assert.deepEqual((await call(ref, 'read_proposal')).value.result, missing)
 assert.deepEqual((await call({ ...ref, version: 99 }, 'read_proposal')).value.result, missing)
 assert.equal((await native()).count, 2, 'native owner retains private folder access')
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 await parity(read, await native())
 assert.deepEqual(reference(await read(ref, 'read_proposal')), ref)
 const allowed = await page()
 const outside = await h.cmd('team.create', { name: 'Private separate team' })
 await h.cmd('folder.save', { ...folder, kind: 'proposal', name: 'Private folder', teams: [outside.id], shareConsent: true })
 await conflict(allowed)
 assert.deepEqual((await call(ref, 'read_proposal')).value.result, missing)
})

test('FOLLOW-002 built Worker exposes no reading detail, draft or client data and respects tracking hold and erasure', async t => {
 const { h, retained, read, native, schedule } = await lab(t)
 const id = 'offer'
 await retained(id)
 await schedule(id, today)
 await h.cmd('tracking.settings', { enabled: 'yes', consent: 'yes', alerts: 'no', retentionDays: 30, quietMinutes: 5 })
 await h.db.batch([
  h.db.prepare(`INSERT INTO p_views(id,proposal_id,revision,recipient,verified,viewed_at,device)
   VALUES('view',?,1,'buyer@example.test',1,?,'desktop')`).bind(id, instant),
  h.db.prepare("INSERT INTO p_tracking_reading(view_id,section,milliseconds) VALUES('view','pricing',40000)"),
  h.db.prepare(`INSERT INTO p_followup_drafts(proposal_id,revision,recipient,view_id,section,subject,body,version)
   VALUES(?,1,'buyer@example.test','view','pricing','Private subject','Private body',1)`).bind(id),
 ])
 await h.cmd('tracking.hold', { id, held: 'yes', reason: 'Private hold' })
 const own = (await native()).rows[0]
 assert.deepEqual([own.reason, own.engagementReason], ['viewed','Read Pricing for 40.0 seconds'])
 const before = await read()
 assert.deepEqual(before.rows.map(r => [r.reason, r.engagement]), [['unavailable','unavailable']])
 const drafts = () => h.db.prepare('SELECT count(*) AS n FROM p_followup_drafts').first('n')
 await h.cmd('tracking.erase', { id, confirm: 'erase' }, h.owner, 409)
 assert.equal(await drafts(), 1)
 await h.cmd('tracking.hold', { id, held: 'no' })
 await h.cmd('tracking.erase', { id, confirm: 'erase' })
 assert.equal(await drafts(), 0)
 assert.deepEqual(await read(), before)
 assert.equal(await drafts(), 0)
})

async function effects(db) {
 const tables = ['p_proposals','p_revisions','p_approvals','p_approval_decisions','p_send_requests','p_acceptances',
  'p_followups','p_followup_actions','p_followup_drafts','p_renewal_followups','p_reminder_settings','p_reminder_runs',
  'p_sender_notice_runs','p_notification_outbox','p_sms_runs','p_mail','p_invitation_messages','p_webhook_events',
  'p_collection_intents','p_payment_records','p_refunds','p_invoices']
 const results = await db.batch(tables.map(table => db.prepare('SELECT * FROM ' + table)))
 return Object.fromEntries(tables.map((table, i) => [table, results[i].results]))
}

test('FOLLOW-002 built MCP checks scopes, refuses decisions and charges, keeps owner review pending through revocation, expiry and Stop', async t => {
 const { h, retained, issue, reader, read, rpc, call, tick, schedule } = await lab(t)
 const id = 'held', ref = { id, version: 1, revision: 1 }
 await retained(id, { status: 'draft' })
 await retained('next')
 await schedule(id, today)
 const requester = await issue(['requests.write'])
 const request = () => call({ id, revision: 1 }, 'request_send', requester)
 const pending = JSON.parse((await request()).value.result.content[0].text).request
 assert.equal(pending.status, 'pending')
 assert.deepEqual(JSON.parse((await request()).value.result.content[0].text).request, pending)
 const before = await effects(h.db)
 assert.deepEqual(before.p_send_requests, [pending])
 for (const table of ['p_collection_intents','p_payment_records','p_refunds','p_mail','p_notification_outbox','p_approval_decisions'])
  assert.equal(before[table].length, 0)
 const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }
 assert.equal((await h.send(endpoint, body)).status, 401)
 assert.equal((await h.send(endpoint, body, h.owner)).status, 401)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Private REST', scopes: ['proposals.read'] }, h.owner)
 assert.equal(rest.status, 200)
 assert.equal((await call({}, tool, rest.value)).status, 403)
 const list = async grant => (await rpc('tools/list', {}, grant)).value.result.tools
 const tools = await list(reader)
 assert.ok(tools.some(t => t.name === 'read_agreement_renewals'))
 const advertised = tools.find(t => t.name === tool)
 assert.equal(advertised.annotations.readOnlyHint, true)
 assert.equal(advertised.inputSchema.additionalProperties, false)
 const registry = JSON.parse((await rpc('resources/read', { uri: 'platter://registry' })).value.result.contents[0].text)
 assert.deepEqual(advertised._meta['io.runeditrun.platter.registry'], registry.compatibilityTools[tool])
 assert.equal(registry.compatibilityTools[tool].scope, 'proposals.read')
 assert.equal(registry.authority.policyConformance, 'held')
 for (const grant of [requester, await issue(['settlements.read']), await issue(['proposals.write'])]) {
  assert.ok(!(await list(grant)).some(t => t.name === tool))
  const result = (await call({}, tool, grant)).value.result
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /403/)
 }
 for (const args of [{ limit: 0 }, { limit: 101 }, { limit: 1.1 }, { limit: '1' }, { cursor: '' }, { cursor: 'bad' },
  { owner: ' ' }, { period: 'all' }, { now: instant }, { offset: 1 }, { id }, { schedule: true }, { charge: true }])
  assert.equal((await call(args)).value.error.code, -32602)
 for (const name of ['proposal.approve','proposal.send','proposal.sign','payment.refund','request_send','read_settlements']) {
  const result = (await call(name === 'request_send' ? { id, revision: 1 } : {}, name)).value.result
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /403/)
 }
 for (const name of ['payment.charge','platter.followups.resolve','followup.schedule','followup.notify'])
  assert.equal((await call(ref, name)).value.error.code, -32602)
 for (const name of ['proposal.prepare','proposal.approve','proposal.send','proposal.withdraw','question.answer','tracking.erase',
  'followup.draft.save','followup.complete','followup.schedule','followup.notify','reminder.send','notification.renewal.complete',
  'payment.collection','payment.charge','payment.record','payment.refund','invoice.export','send-request.resolve']) {
  const response = await h.send('/api/platter/agent/command', { name, input: ref }, '', { authorization: 'Bearer ' + reader.token })
  assert.equal(response.status, 403, name)
 }
 const page = await read({ limit: 1 })
 assert.deepEqual(reference(page.rows[0]), ref)
 assert.deepEqual(await read({ limit: 1 }), page)
 const offer = await read(ref, 'read_proposal')
 assert.deepEqual([offer.approval.required, offer.approval.complete, offer.canApprove, offer.canSend], [true,false,false,false])
 const audit = await h.send('/api/platter/audit?action=mcp.' + tool, undefined, h.owner)
 assert.deepEqual(audit.value.rows.map(r => [r.actor_id,r.subject]), Array(2).fill(['agent:' + reader.id,'proposals']))
 const ended = async grant => {
  assert.equal((await rpc('tools/list', {}, grant)).status, 401)
  assert.equal((await call({}, tool, grant)).status, 401)
  assert.equal((await call({ limit: 1, cursor: page.nextCursor }, tool, grant)).status, 401)
  assert.equal((await call(ref, 'read_proposal', grant)).status, 401)
 }
 const temporary = await issue(['proposals.read'], instant + 1000)
 await tick(instant + 999)
 assert.equal((await call({}, tool, temporary)).value.result.isError, undefined)
 await tick(instant + 1000)
 await ended(temporary)
 await h.cmd('agent.revoke', { id: reader.id })
 await ended(reader)
 const replacement = await issue()
 assert.equal((await call({}, tool, replacement)).value.result.isError, undefined)
 await h.cmd('agent.stop', { confirm: true })
 await ended(replacement)
 await ended(requester)
 assert.deepEqual(await effects(h.db), before)
 assert.equal((await h.state()).sendRequests[0].status, 'pending')
})
