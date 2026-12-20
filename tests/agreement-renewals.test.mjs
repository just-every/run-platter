import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'

const name = 'read_agreement_renewals'
const endpoint = '/api/platter/agent/mcp'
const period = { renewalFrom: '2096-02-29', renewalTo: '2096-03-01' }
const day = date => ({ renewalFrom: date, renewalTo: date })
const fullYear = { renewalFrom: '2096-01-01', renewalTo: '2096-12-31' }

async function lab(t) {
 let outbound = 0
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 t.after(async () => { await h.close(); assert.equal(outbound, 0) })
 const issue = (scopes = ['proposals.read'], expiresAt = null) =>
  h.cmd('agent.create', { label: 'Renewal lab', scopes, expiresAt })
 const reader = await issue()
 const rpc = (method, params, grant = reader) => h.send(endpoint, { jsonrpc: '2.0', id: 1, method, params }, '',
  { authorization: 'Bearer ' + grant.token, 'mcp-protocol-version': '2025-06-18' })
 const call = (args, grant, tool = name) => rpc('tools/call', { name: tool, arguments: args }, grant)
 const read = async (args = period, tool = name) => {
  const r = await call(args, reader, tool)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.value.error, undefined)
  assert.equal(r.value.result.isError, undefined)
  if (tool === name) {
   assert.ok(!/private|@|client|signer|title|scope|label|amount|cents|invoice|receipt|deposit|share|secret|token|resolution|\/p\//i.test(r.text))
   assert.ok(!r.text.includes(reader.token))
  }
  return JSON.parse(r.value.result.content[0].text)
 }
 return { h, reader, issue, rpc, call, read }
}

const line = (interval, term, startsOn) =>
 ({ name: 'Private line', quantity: '1', unit: 'service', unitPrice: '100', interval, term, startsOn })
const extra = (id, startsOn) => ({ id, label: 'Private extra', min: 1, max: 5, quantity: 1, editable: true,
 unitPrice: '10', interval: 'annual', term: 1, startsOn })
const offer = clientId => ({
 clientId, title: 'Private proposal', scope: 'Private agreement', depositPercent: 25,
 packages: [
  { id: 'other', label: 'Private other', price: '1' },
  { id: 'selected', label: 'Private chosen', price: '1',
   optionalItems: [extra('add', '2095-03-01'), extra('omit', '2095-03-02')] },
 ],
 pricingTables: [
  { optionId: 'other', name: 'Private', lines: [line('weekly', 1, '2096-02-20')] },
  { optionId: 'selected', name: 'Private', lines: [
   line('monthly', 1, '2096-01-31'), line('monthly', 1, '2096-01-31'),
   line('weekly', 1, '2096-02-22'), line('monthly', 2, '2096-01-31'),
  ] },
 ],
})

async function accept(h, id) {
 await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
 const path = new URL((await h.cmd('proposal.send', { id, version: 2 })).shareUrl).pathname
 const action = (method, input, cookie) => h.send(path + '/action?name=' + method, input, cookie)
 assert.equal((await action('code.request', {})).status, 200)
 const mail = (await h.state()).outbox.find(m => m.subject.includes('verification code'))
 const verified = await action('code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })
 assert.equal(verified.status, 200)
 const selection = { name: 'Private signer', consent: true, optionId: 'selected', items: [{ id: 'add', quantity: 3 }] }
 for (let attempt = 0; attempt < 2; attempt++) assert.equal((await action('accept', selection, verified.cookie)).status, 200)
}

async function businessState(db) {
 const tables = ['p_proposals', 'p_revisions', 'p_approvals', 'p_acceptances', 'p_personal_templates', 'p_send_requests',
  'p_followups', 'p_followup_actions', 'p_followup_drafts', 'p_renewal_followups', 'p_sender_notice_runs',
  'p_sender_notice_events', 'p_renewal_notice_authority', 'p_renewal_notice_settings', 'p_reminder_settings',
  'p_reminder_runs', 'p_notification_outbox', 'p_webhook_events', 'p_invitation_messages', 'p_mail',
  'p_invoices', 'p_payment_records', 'p_report_schedules', 'rer_mail_development_outbox']
 const queries = ['SELECT ' + tables.map(table => '(SELECT count(*) FROM ' + table + ') AS ' + table).join(','),
  'SELECT id,version,revision,status FROM p_proposals ORDER BY id',
  'SELECT proposal_id,snapshot FROM p_acceptances ORDER BY proposal_id',
  'SELECT * FROM p_renewal_followups ORDER BY proposal_id,term_end',
  'SELECT * FROM p_renewal_notice_settings ORDER BY proposal_id',
  'SELECT * FROM p_reminder_settings ORDER BY proposal_id',
  'SELECT * FROM p_followups ORDER BY proposal_id',
  'SELECT id,status FROM p_mail ORDER BY id']
 const [counts, ...state] = await db.batch(queries.map(sql => db.prepare(sql)))
 return { counts: counts.results[0], state: state.map(r => r.results) }
}

test('RENEW-002 built Worker finds frozen terms after acceptance closes the queue with notices disabled', async t => {
 const { h, reader, read } = await lab(t)
 const defaults = (await h.state()).expiryNoticeDefaults
 await h.cmd('notification.defaults', { version: defaults.version, enabled: false, leadDays: 3, renewalEnabled: false, renewalDays: 30 })
 const client = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const source = await h.cmd('proposal.prepare', offer(client.id))
 const template = await h.cmd('template.save', { id: source.id, version: 1, name: 'Private template' })
 const { id } = await h.cmd('template.start', { id: template.id, version: 1, clientId: client.id })
 const queue = async () => (await read({}, 'platter.followups.list')).rows.filter(row => row.id === id)
 assert.equal((await queue()).length, 1)
 await accept(h, id)
 assert.deepEqual(await queue(), [])
 await h.cmd('client.erase', { id: client.id, confirmName: 'Private buyer' }, h.owner, 409)
 const native = (await h.state()).renewalNotices
 assert.equal(native.settings.find(r => r.proposal_id === id).enabled, 0)
 assert.deepEqual(native.active, [])
 assert.deepEqual(native.terms, [
  { proposal_id: id, termEnd: '2096-02-28', renewsOn: '2096-02-29' },
  { proposal_id: id, termEnd: '2096-02-29', renewsOn: '2096-03-01' },
  { proposal_id: id, termEnd: '2096-03-30', renewsOn: '2096-03-31' },
 ])
 const changed = offer(client.id)
 changed.pricingTables[1].lines = [line('annual', 1, '2095-07-01')]
 await h.cmd('proposal.revise', { id: source.id, version: 1, ...changed })
 await h.cmd('template.save', { id: source.id, version: 2, templateId: template.id, templateVersion: 1, name: 'Private later template' })

 const before = await businessState(h.db)
 for (const table of ['p_sender_notice_runs', 'p_renewal_notice_authority', 'p_renewal_followups', 'p_notification_outbox'])
  assert.equal(before.counts[table], 0, table)
 const report = await read()
 const terms = [
  { termEnd: '2096-02-28', renewsOn: '2096-02-29', recurrences: [
   { interval: 'monthly', term: 1, startsOn: '2096-01-31' }, { interval: 'weekly', term: 1, startsOn: '2096-02-22' },
  ], followup: { status: 'not_recorded' } },
  { termEnd: '2096-02-29', renewsOn: '2096-03-01', recurrences: [
   { interval: 'annual', term: 1, startsOn: '2095-03-01' },
  ], followup: { status: 'not_recorded' } },
 ]
 assert.deepEqual(report.period, period)
 assert.deepEqual(report.counts, { agreements: 1, terms: 2 })
 assert.deepEqual(report.rows, [{ id, revision: 1, optionId: 'selected', terms }])
 assert.deepEqual(report.unresolved, [])
 assert.equal(report.renewalProposal, 'unknown')
 assert.deepEqual(await read(), report)
 for (const term of terms) assert.deepEqual((await read(day(term.renewsOn))).rows[0].terms, [term])
 const year = await read(fullYear)
 assert.deepEqual(year.counts, { agreements: 1, terms: 3 })
 assert.deepEqual(year.rows[0].terms.map(t => t.renewsOn), native.terms.map(t => t.renewsOn))
 for (const date of ['2096-02-27', '2096-02-28', '2096-03-02', '2096-07-01'])
  assert.deepEqual((await read(day(date))).rows, [], date)
 assert.deepEqual(await businessState(h.db), before)
 const audit = await h.send('/api/platter/audit?action=mcp.' + name, undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(row => [row.actor_id, row.subject]), Array(9).fill(['agent:' + reader.id, 'proposals']))
})

test('AI-003 built MCP requires proposal access, checks dates and ends discovery and calls on expiry, revocation and Stop', async t => {
 const { h, reader, issue, rpc, call } = await lab(t)
 const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: period } }
 assert.equal((await h.send(endpoint, request)).status, 401)
 assert.equal((await h.send(endpoint, request, h.owner)).status, 401)
 assert.equal((await h.send(endpoint, request, '', { authorization: 'Bearer ' + reader.token, origin: 'https://foreign.example' })).status, 403)
 const rest = await h.send('/api/platter/v1/keys', { label: 'Local REST', scopes: ['proposals.read'] }, h.owner)
 assert.equal(rest.status, 200)
 assert.equal((await call(period, rest.value)).status, 403)
 const list = async grant => (await rpc('tools/list', {}, grant)).value.result.tools
 const tool = (await list(reader)).find(tool => tool.name === name)
 assert.equal(tool.annotations.readOnlyHint, true)
 assert.equal(tool.inputSchema.additionalProperties, false)
 assert.deepEqual(tool.inputSchema.required, ['renewalFrom', 'renewalTo'])
 for (const key of tool.inputSchema.required) assert.equal(tool.inputSchema.properties[key].format, 'date')
 const registry = JSON.parse((await rpc('resources/read', { uri: 'platter://registry' })).value.result.contents[0].text)
 assert.deepEqual(tool._meta['io.runeditrun.platter.registry'], registry.compatibilityTools[name])
 assert.equal(registry.compatibilityTools[name].scope, 'proposals.read')
 assert.equal(registry.authority.policyConformance, 'held')
 for (const args of [{}, { renewalFrom: period.renewalFrom }, { renewalTo: period.renewalTo },
  { ...period, renewalFrom: '2095-02-29' }, { ...period, renewalFrom: '2096-02-30' },
  { ...period, renewalFrom: '2096-03-02' }, { ...period, renewalTo: '2096-3-01' },
  { ...period, renewalTo: '2096-03-01T00:00:00Z' }, { ...period, renewalFrom: null },
  { ...period, renewalTo: 1 }, { ...period, renewalTo: '' }, { ...period, id: 'another' },
  { ...period, termEnd: '2096-02-29' }, { ...period, createDraft: true }])
  assert.equal((await call(args)).value.error.code, -32602)
 const funded = 'read_funded_proposal_cohort'
 const cutoff = { firstSentFrom: '2096-02-29', firstSentTo: '2096-03-01', cutoff: '2096-03-01' }
 const settlement = await issue(['settlements.read'])
 const denied = async (grant, tool, args) => {
  assert.ok(!(await list(grant)).some(t => t.name === tool))
  const result = (await call(args, grant, tool)).value.result
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /403/)
 }
 await denied(settlement, name, period)
 await denied(await issue(['proposals.write']), name, period)
 await denied(reader, 'read_settlements', {})
 await denied(reader, 'prepare_proposal', offer('unknown'))
 for (const action of ['notification.renewal', 'notification.renewal.complete', 'proposal.send']) {
  const r = await h.send('/api/platter/agent/command', { name: action, input: {} }, '', { authorization: 'Bearer ' + reader.token })
  assert.equal(r.status, 403)
 }
 for (const grant of [reader, settlement]) await denied(grant, funded, cutoff)
 const both = await issue(['proposals.read', 'settlements.read'])
 assert.ok((await list(both)).some(t => t.name === funded))
 assert.equal((await call(cutoff, both, funded)).value.result.isError, undefined)
 const ended = async grant => {
  assert.equal((await call(period, grant)).status, 401)
  assert.equal((await rpc('tools/list', {}, grant)).status, 401)
 }
 const temporary = await issue(['proposals.read'], Date.now() + 86400000)
 const tick = async at => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(at), cron: '*/15 * * * *' })
 await tick(temporary.expiresAt - 1)
 assert.equal((await call(period, temporary)).value.result.isError, undefined)
 await tick(temporary.expiresAt)
 await ended(temporary)
 await h.cmd('agent.revoke', { id: reader.id })
 await ended(reader)
 assert.equal((await call(period, both)).value.result.isError, undefined)
 await h.cmd('agent.stop', { confirm: true })
 await ended(both)
 assert.equal((await call(cutoff, both, funded)).status, 401)
})

// Retained reviews can exist without any live transport authority. Seed only
// history here, since running the notice scheduler would create outbound work.
test('RENEW-002 built MCP verifies each review by agreement and both dates, then applies the current folder scope', async t => {
 const { h, read } = await lab(t)
 const owner = (await h.state()).actor.id
 const client = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const { id } = await h.cmd('proposal.prepare', offer(client.id))
 await h.cmd('followup.schedule', { id, action: 'Review renewal proposal', dueDate: '2096-01-30' })
 await accept(h, id)
 assert.deepEqual((await read()).rows[0].terms.map(t => t.followup.status), ['not_recorded', 'not_recorded'])
 const review = (end, renewal) => h.db.prepare(`INSERT INTO p_renewal_followups
  (proposal_id,term_end,renews_on,due_date,action,actor_id,updated_at) VALUES(?,?,?,'2096-01-30','Private review',?,?)`)
  .bind(id, end, renewal, owner, Date.now())
 await h.db.batch([review('2096-02-28', '2096-02-29'), review('2096-02-29', '2096-03-02')])
 const native = async () => (await h.send('/api/platter/followups', undefined, h.owner)).value.rows
 assert.ok((await native()).some(row => row.id === id && row.termEnd === '2096-02-28'))
 const before = await businessState(h.db)
 assert.deepEqual((await read(fullYear)).rows[0].terms.map(t => t.followup), [
  { status: 'open', dueDate: '2096-01-30' }, { status: 'ambiguous' }, { status: 'not_recorded' },
 ])
 assert.deepEqual(await businessState(h.db), before)
 await h.cmd('notification.renewal.complete', { id, termEnd: '2096-02-28', resolution: 'Private claim of renewal' })
 assert.ok(!(await native()).some(row => row.id === id && row.termEnd === '2096-02-28'))
 const closed = await read()
 assert.deepEqual(closed.rows[0].terms[0].followup, { status: 'closed', dueDate: '2096-01-30' })
 assert.equal(closed.renewalProposal, 'unknown')
 const team = await h.cmd('team.create', { name: 'Private team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 const version = (await h.state()).proposals.find(p => p.id === id).version
 await h.cmd('proposal.folder', { id, version, folderId: folder.id, shareConsent: true })
 assert.ok((await h.state()).renewalNotices.terms.some(t => t.proposal_id === id))
 const hidden = await read()
 assert.deepEqual(hidden.counts, { agreements: 0, terms: 0 })
 assert.deepEqual([hidden.rows, hidden.unresolved], [[], []])
 assert.ok(!JSON.stringify(hidden).includes(id))
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 assert.deepEqual(await read(), closed)
})

// Immutable retained records that cannot be authored through today's signer.
// No settings, notice runs, template, send transition or live invitation.
test('RENEW-002 built MCP separates missing or conflicting history without projecting dates', async t => {
 const { h, read } = await lab(t)
 const { id: client } = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const monthly = { interval: 'monthly', term: 1, startsOn: '2096-01-31' }
 const fee = { ...monthly, renewalOn: '2096-02-29', label: 'Private fee' }
 const options = [{ id: 'one', label: 'Private package', tables: [{ lines: [{ recurrence: monthly }] }] },
  { id: 'other', label: 'Private other' }]
 const writes = []
 function retained(id, { recurring = [fee], selected = 'one', frozen = {}, revision = 2, status = 'accepted', broken = false } = {}) {
  const snapshot = { id, revision, options, selection: { optionId: selected, fees: { recurring } }, ...frozen }
  writes.push(h.db.prepare(`INSERT INTO p_proposals
   (id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at)
   VALUES(?,?,'Private title','Private scope',1,2,?,2500,?,'Private',1)`).bind(id, client, status, JSON.stringify(options)))
  writes.push(h.db.prepare(`INSERT INTO p_acceptances
   (proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent)
   VALUES(?,?,?,'Private signer','buyer@example.test',?,10000,2500,2,'Private consent')`)
   .bind(id, revision, broken ? '{' : JSON.stringify(snapshot), snapshot.options.length ? 'one' : ''))
 }
 retained('legacy', { frozen: { selection: undefined } })
 retained('undated', { recurring: [monthly] })
 retained('conflict', { selected: 'other' })
 retained('wrong-document', { frozen: { id: 'other' } })
 retained('bad-json', { broken: true })
 retained('old-revision', { revision: 1 })
 retained('unpriced', { frozen: { options: [], selection: undefined } })
 retained('unsigned', { status: 'sent' })
 retained('outside', { recurring: [{ ...fee, startsOn: '2095-01-31', renewalOn: '2095-02-28' }] })
 retained('joint', { recurring: [fee, fee] })
 retained('mixed', { recurring: [null, fee, { ...fee, renewalOn: '2096-02-30' }, { ...fee, renewalOn: '2096-03-01' },
  { ...fee, interval: 'daily' }, { ...fee, term: '1' }] })
 await h.db.batch(writes)
 const before = await businessState(h.db)
 const report = await read()
 assert.deepEqual(report.counts, { agreements: 2, terms: 2 })
 assert.deepEqual(report.rows, ['joint', 'mixed'].map(id => ({ id, revision: 2, optionId: 'one',
  terms: [{ termEnd: '2096-02-28', renewsOn: '2096-02-29', recurrences: [monthly], followup: { status: 'not_recorded' } }] })))
 assert.deepEqual(report.unresolved, [
  ['bad-json', 'invalid_snapshot'], ['conflict', 'selection_mismatch'], ['legacy', 'no_recurring_evidence'],
  ['mixed', 'invalid_term'], ['old-revision', 'missing_acceptance'], ['undated', 'invalid_term'], ['wrong-document', 'invalid_snapshot'],
 ].map(([id, reason]) => ({ id, revision: 2, reason })))
 assert.deepEqual((await read(day('2096-03-01'))).rows, [])
 assert.deepEqual(await businessState(h.db), before)
 const team = await h.cmd('team.create', { name: 'Private team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 for (const id of ['legacy', 'mixed']) await h.cmd('proposal.folder', { id, version: 1, folderId: folder.id, shareConsent: true })
 const restricted = await read()
 assert.deepEqual(restricted.counts, { agreements: 1, terms: 1 })
 assert.deepEqual(restricted.rows, [report.rows[0]])
 assert.deepEqual(restricted.unresolved, report.unresolved.filter(r => !['legacy', 'mixed'].includes(r.id)))
})
