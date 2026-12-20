import assert from 'node:assert/strict'
import test from 'node:test'
import { guard, instant, managerLab, privateScopes, reference, today, tool } from './followup-agent-lab.mjs'

test('AI-003 built Worker requires deliberate private access, an exact due row and a live matching grant', async t => {
 const { h, manager, member, issue, rpc, call, read, reader, retained, schedule, list, inspect, refused, tick } =
  await managerLab(t, ['manager'])
 const staff = await member('manager', [])
 const create = { label: 'Private reader', scopes: privateScopes }
 await h.cmd('agent.create', create, staff.cookie, 403)
 await h.cmd('agent.create', { ...create, scopes: ['followups.private.read'] }, h.owner, 400)
 assert.equal((await h.send('/api/platter/v1/keys', create, h.owner)).status, 400)
 const setup = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(setup.status, 303)
 const form = await h.send('/app/access', undefined, h.owner)
 assert.equal(form.status, 200)
 const choices = [...form.text.matchAll(/<label[^>]*>\s*<input type="checkbox" name="scope:([^"]+)" value="yes">([^<]+)<\/label>/g)]
 const formScopes = scopes => Object.fromEntries(scopes.map(scope => {
  const matches = choices.filter(([, name]) => name === scope)
  assert.equal(matches.length, 1, 'Expected one unchecked, enabled choice for ' + scope)
  assert.ok(matches[0][2].trim())
  return ['scope:' + matches[0][1], 'yes']
 }))
 const viaForm = await h.cmd('agent.create', { label: 'Private form', ...formScopes(privateScopes), expiryUtc: '', review: 'required' })
 assert.deepEqual(viaForm.scopes, privateScopes)
 const both = [...privateScopes, 'proposals.deliver']
 const combined = await h.cmd('agent.create', { label: 'Sales desk', ...formScopes(both), expiryUtc: '', review: 'required' })
 assert.deepEqual(combined.scopes, both)
 const id = 'case'
 await retained(id, { question: true })
 await retained('next', { status: 'draft' })
 await retained('future', { question: true })
 await schedule('future', '2096-03-11')
 const discover = async grant => (await rpc('tools/list', {}, grant)).value.result.tools
 const combinedTools = await discover(combined)
 assert.ok(combinedTools.find(t => t.name === 'read_proposal').inputSchema.properties.followupStamp)
 for (const name of ['inspect_delivery', 'platter.proposals.send']) {
  assert.ok(combinedTools.some(t => t.name === name))
  assert.ok(!(await discover(viaForm)).some(t => t.name === name))
 }
 const tools = await discover(manager)
 assert.deepEqual(tools.map(t => t.name), (await discover(reader)).map(t => t.name))
 const selected = tools.find(t => t.name === 'read_proposal')
 assert.deepEqual(selected.inputSchema.dependentRequired.followupStamp, ['revision', 'version'])
 assert.match(tools.find(t => t.name === tool).description, /waitingQuestion/)
 const { rows: [row, draft], nextCursor } = await list()
 assert.equal(nextCursor, null)
 assert.deepEqual([row.id, draft.sentRevision, draft.waitingQuestion], [id, null, false])
 assert.deepEqual(await inspect(draft), { ...draft, action: null, questions: [] })
 const future = (await list({ period: 'upcoming' })).rows[0]
 assert.equal(future.followupStamp, undefined)
 await refused({ ...guard(row), ...reference(future) })
 await refused({ ...guard(row), followupStamp: '0'.repeat(64) })
 await refused(guard(row), 409, viaForm)
 const page = await list({ limit: 1 })
 const args = { ...guard(row) }
 for (const bad of [{ id, followupStamp: args.followupStamp }, { ...args, version: undefined }, { ...args, revision: undefined },
  { ...args, followupStamp: 'x'.repeat(64) }, { ...args, followupStamp: null }, { ...args, owner: 'other' }])
  assert.equal((await call(bad, 'read_proposal', manager)).value.error.code, -32602)
 const standard = await h.cmd('agent.create', { label: 'Private default' })
 for (const grant of [reader, standard, await issue(['requests.write'])]) {
  const advertised = (await discover(grant)).find(t => t.name === 'read_proposal')
  assert.equal(advertised?.inputSchema.properties.followupStamp, undefined)
  await refused(args, 403, grant)
 }
 const rest = (await h.send('/api/platter/v1/keys', { label: 'Private REST', scopes: ['proposals.read'] }, h.owner)).value
 assert.equal((await call(args, 'read_proposal', rest)).status, 403)
 const body = { name: 'followup.complete', input: { id, action: 'Private attempted action' } }
 for (const name of ['followup.complete','followup.schedule','question.answer','question.approve-answer','question.email','agent.create']) {
  const r = await h.send('/api/platter/agent/command', { ...body, name }, '', { authorization: 'Bearer ' + manager.token })
  assert.equal(r.status, 403)
 }
 assert.deepEqual((await read(reference(row), 'read_proposal', manager)).questions, [])
 const temporary = await issue(privateScopes, instant + 1000)
 const [temp] = (await read({ period: 'due' }, tool, temporary)).rows
 assert.equal((await read(guard(temp), 'read_proposal', temporary)).questions.length, 1)
 const ended = async (grant, row) => {
  assert.equal((await call(guard(row), 'read_proposal', grant)).status, 401)
  assert.equal((await call({ limit: 1, period: 'due', cursor: page.nextCursor }, tool, grant)).status, 401)
  assert.equal((await rpc('tools/list', {}, grant)).status, 401)
 }
 await tick(instant + 1000)
 await ended(temporary, temp)
 await h.cmd('agent.revoke', { id: manager.id })
 await ended(manager, row)
 const [active] = (await read({ period: 'due' }, tool, viaForm)).rows
 assert.equal((await read(guard(active), 'read_proposal', viaForm)).questions.length, 1)
 await h.cmd('agent.stop', { confirm: true })
 await ended(viaForm, active)
})

test('FOLLOW-004 private text stays off context, search, logs and pages, and tracking erasure stays independent', async t => {
 const { h, manager, retained, schedule, list, inspect, read, stale } = await managerLab(t)
 const id = 'offer'
 await retained(id, { question: true })
 await retained('other')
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
 const page = await list({ limit: 1 }), row = page.rows[0]
 const detail = await inspect(row)
 assert.deepEqual([detail.action, detail.questions[0].text, detail.engagement], ['Private action','Private question','unavailable'])
 assert.doesNotMatch(JSON.stringify(detail), /@|subject|draft|client|tracking|viewed|hold|body|source_key|owner_email|reply_key/i)
 const headers = { authorization: 'Bearer ' + manager.token }
 const context = await h.send('/api/platter/agent/context', undefined, '', headers)
 assert.equal(context.status, 200)
 const audit = await h.send('/api/platter/audit?actor=agent:' + manager.id, undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.deepEqual(audit.value.rows.map(r => [r.action,r.subject]).sort(), [['mcp.' + tool,'proposals'], ['mcp.read_proposal',id]])
 for (const output of [page, context.value, audit.value, await read({}, 'search_proposals', manager),
  await read(reference(row), 'read_proposal', manager)])
  assert.doesNotMatch(JSON.stringify(output), /Private (action|question|hold|body|subject)/)
 assert.ok(!audit.text.includes(row.followupStamp) && !audit.text.includes(page.nextCursor))
 await h.cmd('tracking.erase', { id, confirm: 'erase' }, h.owner, 409)
 const drafts = () => h.db.prepare('SELECT count(*) AS n FROM p_followup_drafts').first('n')
 assert.equal(await drafts(), 1)
 await h.cmd('tracking.hold', { id, held: 'no' })
 await h.cmd('tracking.erase', { id, confirm: 'erase' })
 assert.equal(await drafts(), 0)
 assert.deepEqual(await inspect(row), detail)
 assert.deepEqual(await list({ limit: 1 }), page)
 assert.equal(await drafts(), 0)
 await h.db.prepare("DELETE FROM p_followups WHERE proposal_id=?").bind(id).run()
 await stale(page, row, 1)
 assert.equal((await inspect((await list()).rows[0])).action, null)
 for (const table of ['p_mail','p_notification_outbox','p_send_requests','p_invitation_messages','p_question_answers','p_approvals'])
  assert.equal(await h.db.prepare('SELECT count(*) AS n FROM ' + table).first('n'), 0, table)
})
