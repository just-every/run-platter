import assert from 'node:assert/strict'
import test from 'node:test'
import { fields, guard, instant, managerLab, privateScopes, reference, tool } from './followup-agent-lab.mjs'

const replyTool = 'platter.questions.answer'
const scopes = [...privateScopes, 'questions.answer']
const question = 'How do I pay in full?'
const answer = 'The signed total is USD 500. This agreement has no full-payment checkout. The studio would need to confirm the method separately.'
const nextDay = Date.parse('2096-03-11T00:00Z')
const draft = clientId => ({ ...fields(clientId), packages: [{ id: 'one', label: 'Consultation', price: '500' }] })

// Exercise the rendered native form, including its own action URL and
// hidden agreement fields. No invitation goes into assertion diagnostics.
async function submitQuestion(h, buyer, page) {
 const form = page.text.match(/<form method="post" action="([^"]*name=question\.create[^"]*)">([\s\S]*?)<\/form>/)
 assert.ok(form && form[2].includes('name="text"') && /<button[^>]*>[^<]+<\/button>/.test(form[2]))
 const action = form[1].replaceAll('&amp;', '&')
 assert.ok(action.startsWith(buyer.path + '/action?'))
 const values = new URLSearchParams()
 for (const [, name, value] of form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))
  values.set(name, value)
 values.set('text', question)
 const response = await h.mf.dispatchFetch(h.origin + action, { method: 'POST', redirect: 'manual', body: values.toString(),
  headers: { origin: h.origin, cookie: buyer.cookie, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(response.status, 200)
 assert.ok((await response.text()).includes(question))
}

async function verify(h, path, id) {
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const mail = await h.db.prepare(`SELECT body FROM p_mail WHERE proposal_id=? AND subject='Your Platter verification code'
  ORDER BY created_at DESC LIMIT 1`).bind(id).first()
 const response = await h.send(path + '/action?name=code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })
 assert.equal(response.status, 200)
 assert.ok(response.cookie)
 return response.cookie
}

async function sign(h, id, path, cookie) {
 const send = (name, data, session = cookie) => h.send(path + '/action?name=' + name, data, session)
 const view = (session = cookie) => h.send(path, undefined, session)
 const accepted = await send('accept', { name: 'Private Signer', optionId: 'one', consent: true })
 assert.equal(accepted.status, 200)
 const data = async () => (await h.send(path + '/data.json', undefined, cookie)).value
 const { revision, acceptedAt, currency, totalCents } = (await data()).acceptance
 assert.deepEqual([revision, currency, totalCents], [1, 'USD', 50000])
 const input = { section: 'pricing', revision, acceptedAt, text: question }
 const ask = (changes = {}, session) => send('question.create', { ...input, ...changes }, session)
 return { id, cookie, path, send, view, data, ask, acceptedAt }
}

async function direct({ h, client }, { staff = h.owner, deadline = false, beforeSigning } = {}) {
 const { id } = await h.cmd('proposal.prepare', draft(client), staff)
 let version = 1
 if (deadline) {
  await h.cmd('expiry.set', { id, version, mode: 'date', date: '2096-03-11' })
  version++
 }
 await h.cmd('proposal.send', { id, version }, staff, 409)
 await h.cmd('proposal.approve', { id, version, revision: 1 })
 const path = new URL((await h.cmd('proposal.send', { id, version: version + 1 }, staff)).shareUrl).pathname
 const cookie = await verify(h, path, id)
 if (beforeSigning) await beforeSigning({ id, path, cookie })
 return sign(h, id, path, cookie)
}

async function desk(lab, grant) {
 const key = grant ?? await lab.issue(scopes)
 const list = (options = {}) => lab.read({ period: 'due', ...options }, tool, key)
 const inspect = row => lab.read(guard(row), 'read_proposal', key)
 const get = async id => {
  const row = (await list()).rows.find(r => r.id === id && r.waitingQuestion)
  assert.ok(row)
  return inspect(row)
 }
 const post = (args, withKey = key) => lab.call(args, replyTool, withKey)
 const refuse = async (args, status = 409, withKey) => {
  const r = await post(args, withKey)
  assert.equal(r.status, 200)
  assert.equal(r.value.result.isError, true)
  assert.ok(r.value.result.content[0].text.endsWith('(' + status + ')'))
  assert.doesNotMatch(r.value.result.content[0].text, /Private|@|pay in full|USD|[a-f0-9]{64}/)
 }
 return { key, list, inspect, get, post, refuse }
}

function reply(detail, text = answer) {
 return { ...guard(detail), acceptedAt: detail.acceptedAt, questionId: detail.questions[0].id, text }
}

// Include the original share, approval, agreement, money and outbound queues.
// Compare privately so even a failure cannot dump a mailbox code or link.
async function unchanged(h) {
 const tables = ['p_proposals','p_revisions','p_approvals','p_approval_decisions','p_acceptances','p_signature_facts',
  'p_recipient_signatures','p_expiry','p_shares','p_invitation_messages','p_public_signing_links','p_public_signing_submissions',
  'p_mail','p_question_reply_keys','p_notification_outbox','p_sms_runs','p_followups','p_followup_actions','p_send_requests',
  'p_agent_deliveries','p_collection_intents','p_payment_records','p_payment_allocations','p_refunds','p_invoices']
 const read = async () => (await h.db.batch(tables.map(t => h.db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid'))))
  .map(r => JSON.stringify(r.results))
 const before = await read()
 return async () => (await read()).forEach((value, i) => assert.ok(value === before[i], tables[i]))
}

test('FOLLOW-004 built Worker answers a verified USD 500 buyer on the signed page after the offer deadline', async t => {
 const lab = await managerLab(t)
 const { h, issue, read, waiting, tick, manager, reader, owner } = lab
 const seller = await desk(lab)
 const finance = await issue(['settlements.read'])
 const delivery = await issue(['proposals.read', 'proposals.deliver'])
 const buyer = await direct(lab, { deadline: true })
 const { id, acceptedAt } = buyer
 await tick(nextDay)
 const initial = await buyer.data()
 const original = await read({ id }, 'read_proposal')
 const settlement = () => read({ id }, 'read_settlements', finance)
 const balances = await settlement()
 const [agreement] = balances.agreements
 assert.deepEqual([original.status, original.acceptance.acceptedAt, agreement.acceptedAt, agreement.netReceivedCents,
  agreement.outstandingCents, agreement.receipts], ['accepted', acceptedAt, acceptedAt, 0, 50000, []])
 assert.deepEqual((await seller.list()).rows, [])
 assert.equal((await buyer.send('expiry.reopen', {})).status, 409)
 assert.equal((await buyer.send('decline', { revision: 1, reason: 'Stale' })).status, 409)
 await h.cmd('expiry.remove', { id, version: original.version }, h.owner, 409)
 await h.cmd('notification.watch', { id, version: 0, email: true, events: ['comment'], consent: true })
 const verifyUnchanged = await unchanged(h)
 const page = await buyer.view()
 assert.equal(page.status, 200)
 assert.ok(page.text.includes('name=question.create') && page.text.includes('name="acceptedAt" value="' + acceptedAt + '"'))
 assert.ok(!/name=accept\b|name=decline|name=expiry.reopen/.test(page.text))
 assert.equal((await buyer.ask({}, '')).status, 401)
 for (const patch of [{ revision: 2 }, { acceptedAt: acceptedAt + 1 }, { acceptedAt: undefined }, { section: 'scope' }])
  assert.equal((await buyer.ask(patch)).status, 409)
 assert.equal((await buyer.ask({ text: ' ' })).status, 400)
 assert.equal((await buyer.ask({ recipient: 'other@example.test' })).status, 400)
 assert.deepEqual((await seller.list()).rows, [])
 await submitQuestion(h, buyer, page)
 await tick(nextDay + 1) // The real scheduled comment watcher must remain silent.
 await verifyUnchanged()

 const due = await seller.list({ owner })
 assert.deepEqual([due.count, due.totals], [1, [{ currency: 'USD', count: 1, valueCents: 0 }]])
 const [row] = due.rows
 assert.deepEqual([row.id, row.reason, row.sentRevision, row.acceptedAt, row.period, row.waitingQuestion],
  [id, 'question', 1, acceptedAt, 'today', true])
 const detail = await seller.inspect(row)
 const [q] = detail.questions
 assert.deepEqual(detail, { ...row, action: null, questions: [{ id: q.id, revision: 1, section: 'pricing', block_id: null,
  block_title: null, text: question, status: 'open', created_at: nextDay, answers: [] }] })
 assert.deepEqual((await waiting()).map(q => q.status), ['open'])
 assert.equal((await lab.inspect((await lab.list()).rows[0])).questions[0].text, question)
 const args = reply(detail)
 for (const key of [manager, reader, finance, delivery]) await seller.refuse(args, 403, key)
 await seller.refuse(reply(detail, 'See https://example.test/'), 400)
 await h.cmd('question.answer', { id, questionId: q.id, text: answer }, h.owner, 409)
 await h.cmd('question.email', { id, questionId: q.id }, h.owner, 409)
 await h.cmd('question.approve-answer', { id, questionId: q.id, version: row.version, text: answer }, h.owner, 409)
 const saved = await read(args, replyTool, seller.key)
 assert.deepEqual(saved, { ...reference(row), acceptedAt, questionId: q.id, answerId: saved.answerId })
 assert.ok(saved.answerId)
 await seller.refuse(args)
 const answered = await seller.get(id)
 assert.deepEqual(answered.questions, [{ ...q, status: 'answered', answers: [
  { id: saved.answerId, text: answer, created_at: nextDay + 1, acknowledged_at: null },
 ] }])
 await seller.refuse(reply(answered, 'Second answer'))
 const visible = await buyer.view()
 assert.ok(['id="question-' + q.id + '"', question, answer, 'name=question.acknowledge', 'name="answerId" value="' + saved.answerId + '"'].every(s => visible.text.includes(s)))
 const anonymous = await buyer.view('')
 assert.ok(anonymous.text.includes('name=code.request') && anonymous.text.includes('name=code.verify'))
 const context = await h.send('/api/platter/agent/context', undefined, '', { authorization: 'Bearer ' + seller.key.token })
 const audit = await h.send('/api/platter/audit', undefined, h.owner)
 assert.equal(context.status, 200)
 assert.ok(!audit.text.includes(row.followupStamp))
 assert.ok(audit.value.rows.some(r => r.actor_id === 'agent:' + seller.key.id && r.action === 'question.answer' && r.subject === q.id))
 for (const surface of [anonymous.text, due, context.value, audit.value, await settlement(), await read({}, 'search_proposals', seller.key),
  await read({ id }, 'read_engagement', seller.key), await read({ id }, 'read_proposal', seller.key)]) {
  const data = JSON.stringify(surface)
  assert.ok(!data.includes(question) && !data.includes(answer))
 }
 assert.deepEqual(await read({ id }, 'read_proposal'), original)
 assert.deepEqual((await read({ period: 'due' })).rows, [])
 assert.deepEqual(await settlement(), balances)
 assert.deepEqual(await buyer.data(), initial)
 assert.equal((await buyer.send('question.acknowledge', { questionId: q.id, answerId: saved.answerId })).status, 200)
 assert.deepEqual((await seller.list()).rows, [])
 assert.deepEqual(await waiting(), [])
 await seller.refuse(reply(answered))
 assert.ok((await buyer.view()).text.includes(answer))
 await tick(nextDay + 2)
 await verifyUnchanged()
})

test('FOLLOW-004 closed public form, expired sessions and competing replies keep the original buyer and one answer', async t => {
 const lab = await managerLab(t)
 const { h, client, tick } = lab
 const seller = await desk(lab)
 const source = await h.cmd('proposal.prepare', draft(client))
 const template = await h.cmd('template.save', { ...reference(source), name: 'Consultation' })
 const review = await h.cmd('template.start', { id: template.id, version: template.version, clientId: client })
 const publish = { id: template.id, version: template.version, reviewId: review.id, expiresOn: '2096-03-11', cap: 3, consent: true }
 await h.cmd('template.public.publish', publish, h.owner, 409)
 await h.cmd('proposal.approve', { id: review.id, version: review.version, revision: 1 })
 const form = await h.cmd('template.public.publish', publish)
 const submit = async email => {
  const response = await h.send(form.path, { name: 'Private Signer', email, company: 'Synthetic studio' })
  assert.equal(response.status, 303)
  const mail = (await h.state()).outbox.find(m => m.recipient === email && m.subject.startsWith('Your proposal:'))
  assert.ok(mail)
  const path = new URL(mail.body.split('\n').at(-1)).pathname
  return sign(h, mail.proposal_id, path, await verify(h, path, mail.proposal_id))
 }
 const buyer = await submit('first@example.test')
 const other = await submit('second@example.test')
 assert.equal((await h.send(form.path)).status, 200)
 await tick(nextDay)
 const closed = async () => {
  assert.equal((await h.send(form.path)).status, 410)
  assert.equal((await h.send(form.path, { name: 'Private Signer', email: 'third@example.test', company: 'Synthetic' })).status, 410)
 }
 await closed()
 const check = await unchanged(h)
 assert.equal((await buyer.ask({}, other.cookie)).status, 401)
 assert.equal((await buyer.ask()).status, 200)
 assert.equal((await other.ask({ text: 'Private second buyer question' })).status, 200)
 const first = await seller.get(buyer.id), second = await seller.get(other.id)
 assert.deepEqual(first.questions.map(q => q.text), [question])
 assert.deepEqual(second.questions.map(q => q.text), ['Private second buyer question'])
 const args = reply(first)
 for (const bad of [{ id: other.id }, { questionId: second.questions[0].id }, { followupStamp: second.followupStamp },
  { revision: 2 }, { version: first.version - 1 }, { acceptedAt: first.acceptedAt + 1 }]) await seller.refuse({ ...args, ...bad })
 const replies = [answer, 'The signed agreement records the total as USD 500.']
 const results = await Promise.all(replies.map(text => seller.post(reply(first, text))))
 assert.ok(results.every(r => r.status === 200 && r.value.result))
 const winner = results.findIndex(r => !r.value.result.isError)
 assert.ok(winner >= 0)
 assert.ok(results[1 - winner].value.result.isError && results[1 - winner].value.result.content[0].text.endsWith('(409)'))
 await seller.refuse(reply(first, replies[winner]))
 const saved = await seller.get(buyer.id)
 assert.deepEqual(saved.questions[0].answers.map(a => a.text), [replies[winner]])
 const visible = await buyer.view()
 assert.ok(visible.text.includes(replies[winner]) && !visible.text.includes(replies[1 - winner]))
 for (const page of [await other.view(), await buyer.view(other.cookie), await buyer.view('')])
  assert.ok(!page.text.includes(question) && !page.text.includes(replies[winner]))
 assert.equal((await other.send('question.acknowledge', { questionId: args.questionId, answerId: saved.questions[0].answers[0].id })).status, 409)
 await closed()
 await check()
 await tick(instant + 86400000)
 assert.equal((await buyer.ask()).status, 401)
 assert.ok(!(await buyer.view()).text.includes(replies[winner]))
 // Explicit buyer verification on the original path, without a new invitation.
 const fresh = await verify(h, buyer.path, buyer.id)
 assert.ok((await buyer.view(fresh)).text.includes(replies[winner]))
 assert.deepEqual(await seller.get(buyer.id), saved)
 await closed()
 await h.cmd('template.public.disable', { id: template.id, token: form.path.split('/').at(-1) })
 await closed()
 const same = reply(await seller.get(other.id))
 const parallel = await Promise.all([seller.post(same), seller.post(same)])
 assert.deepEqual(parallel.map(r => r.value.result.isError ?? false).sort(), [false, true])
 assert.equal((await seller.get(other.id)).questions[0].answers.length, 1)
 await closed()
})

test('FOLLOW-004 signing closes prior discussion even at a clock tie and isolates a verified viewer on the same revision', async t => {
 const lab = await managerLab(t)
 const { h, client } = lab
 const seller = await desk(lab)
 const recipients = [{ id: 'sign', name: 'Buyer', email: 'buyer@example.test', role: 'signer' },
  { id: 'watch', name: 'Viewer', email: 'viewer@example.test', role: 'viewer' }]
 const { id } = await h.cmd('proposal.prepare', { ...draft(client), recipientPlan: recipients })
 await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
 const sent = await h.cmd('proposal.send', { id, version: 2 })
 const path = slot => new URL(sent.recipients.find(r => r.id === slot).shareUrl).pathname
 const signer = await verify(h, path('sign'), id), viewer = await verify(h, path('watch'), id)
 const old = { revision: 1, section: 'pricing', text: 'Old price discussion' }
 assert.equal((await h.send(path('sign') + '/action?name=question.create', old, signer)).status, 200)
 const prior = await seller.get(id)
 await seller.refuse({ ...reply(prior), acceptedAt: instant })
 const buyer = await sign(h, id, path('sign'), signer)
 assert.equal(prior.questions[0].created_at, buyer.acceptedAt)
 assert.deepEqual((await seller.list()).rows, [])
 assert.equal((await h.send(path('watch') + '/action?name=question.create', { ...old, acceptedAt: instant }, viewer)).status, 409)
 assert.equal((await buyer.ask()).status, 200)
 const fresh = await seller.get(id)
 assert.deepEqual(fresh.questions.map(q => q.text), [question])
 await seller.refuse({ ...reply(fresh), questionId: prior.questions[0].id })
 const text = 'The total includes <materials> & labour.'
 const receipt = await lab.read(reply(fresh, text), replyTool, seller.key)
 const other = await h.send(path('watch'), undefined, viewer)
 assert.ok(!other.text.includes(question) && !other.text.includes('materials') && !other.text.includes('name=question.create'))
 const right = await buyer.view()
 assert.ok(right.text.includes('Old price discussion') && right.text.includes('&lt;materials&gt; &amp; labour.'))
 const ack = { questionId: receipt.questionId, answerId: receipt.answerId }
 assert.equal((await h.send(path('watch') + '/action?name=question.acknowledge', ack, viewer)).status, 409)
 assert.equal((await buyer.send('question.acknowledge', ack)).status, 200)
})

test('AI-003 answer scope is elected independently of delivery, drafts, private reads and settlement', async t => {
 const lab = await managerLab(t)
 const { h, issue, rpc, reader, manager } = lab
 const setup = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(setup.status, 303)
 const form = await h.send('/app/access', undefined, h.owner)
 assert.equal(form.status, 200)
 const choices = [...form.text.matchAll(/<input type="checkbox" name="scope:([^"]+)" value="yes">/g)].map(m => m[1])
 for (const scope of scopes) assert.equal(choices.filter(s => s === scope).length, 1)
 const label = 'Payment questions'
 for (const bad of [['questions.answer'], ['proposals.read','questions.answer'], ['followups.private.read','questions.answer']])
  await h.cmd('agent.create', { label, scopes: bad }, h.owner, 400)
 assert.equal((await h.send('/api/platter/v1/keys', { label, scopes }, h.owner)).status, 400)
 const key = await h.cmd('agent.create', { label, ...Object.fromEntries(scopes.map(s => ['scope:' + s, 'yes'])), expiryUtc: '', review: 'required' })
 assert.deepEqual(key.scopes, scopes)
 const discover = async grant => (await rpc('tools/list', {}, grant)).value.result.tools
 const tools = await discover(key)
 const binding = tools.find(t => t.name === replyTool)
 const schema = binding.inputSchema
 const required = ['id','revision','version','acceptedAt','followupStamp','questionId','text']
 assert.deepEqual(schema.required, required)
 assert.deepEqual(Object.keys(schema.properties).sort(), required.slice().sort())
 assert.equal(schema.additionalProperties, false)
 assert.ok(Number.isSafeInteger(schema.properties.text.maxLength) && schema.properties.text.maxLength > 0)
 const registry = JSON.parse((await rpc('resources/read', { uri: 'platter://registry' }, key)).value.result.contents[0].text)
 const mapping = binding._meta['io.runeditrun.platter.registry']
 assert.deepEqual(mapping, registry.compatibilityTools[replyTool])
 assert.deepEqual([mapping.job, mapping.requiredScopes, mapping.coreClauses, mapping.nativeAction, mapping.eventType],
  [replyTool, scopes, ['FOLLOW-004'], 'answerAgreementQuestion', null])
 assert.deepEqual(registry.jobs.find(job => job.name === replyTool).compatibilityTools, [replyTool])
 assert.equal(registry.authority.machineSending, false)
 assert.equal(registry.authority.agreementAnswering, true)
 const privateOnly = await rpc('resources/read', { uri: 'platter://registry' }, manager)
 assert.equal(JSON.parse(privateOnly.value.result.contents[0].text).authority.agreementAnswering, false)
 for (const name of ['inspect_delivery','platter.proposals.send','read_settlements','request_send','prepare_proposal'])
  assert.ok(!tools.some(t => t.name === name))
 const combined = await issue([...scopes, 'proposals.deliver', 'settlements.read'])
 for (const name of [replyTool, 'inspect_delivery','platter.proposals.send','read_settlements'])
  assert.ok((await discover(combined)).some(t => t.name === name))
 const seller = await desk(lab, key)
 const input = { id: 'missing', version: 1, revision: 1, acceptedAt: instant, followupStamp: '0'.repeat(64), questionId: 'absent', text: answer }
 for (const grant of [reader, manager, await h.cmd('agent.create', { label }),
  await issue([...privateScopes,'proposals.deliver','proposals.write','requests.write','settlements.read'])]) {
  assert.ok(!(await discover(grant)).some(t => t.name === replyTool))
  await seller.refuse(input, 403, grant)
 }
 for (const extra of [...required.map(name => ({ [name]: undefined })), { text: '' }, { text: '  ' }, { text: 'x'.repeat(schema.properties.text.maxLength + 1) },
  { acceptedAt: null }, { revision: 0 }, { version: '1' }, { followupStamp: 'z'.repeat(64) },
  { link: 'extra' }, { recipient: 'extra' }, { source: 'email' }, { notify: true }, { instructions: 'extra' }])
  assert.equal((await seller.post({ ...input, ...extra })).value.error.code, -32602)
 for (const name of ['question.answer','question.email','question.approve-answer',replyTool,'proposal.send','payment.record','invoice.export'])
  assert.equal((await h.send('/api/platter/agent/command', { name, input }, '', { authorization: 'Bearer ' + key.token })).status, 403)
})

test('FOLLOW-004 exact open thread, assignment, visibility, revocation, erasure and Stop survive identical timestamps', async t => {
 const lab = await managerLab(t, ['sales'])
 const { h, client, member, issue, tick, call, owner } = lab
 const staff = await member('sales', [])
 await h.cmd('agent.create', { label: 'Staff', scopes }, staff.cookie, 403)
 const seller = await desk(lab)
 const foreign = await direct(lab, { staff: staff.cookie })
 assert.equal((await foreign.ask()).status, 200)
 const assigned = await seller.get(foreign.id)
 assert.equal(assigned.ownerId, staff.id)
 await seller.refuse(reply(assigned), 403)
 const buyer = await direct(lab)
 const { id } = buyer
 await h.cmd('tracking.settings', { enabled: 'yes', consent: 'yes', alerts: 'no', retentionDays: 30, quietMinutes: 5 })
 await buyer.view()
 const views = () => h.db.prepare('SELECT count(*) n FROM p_views WHERE proposal_id=?').bind(id).first('n')
 assert.ok(await views())
 assert.equal((await buyer.ask()).status, 200)
 const page = await seller.list({ limit: 1 })
 assert.ok(page.nextCursor)
 const first = await seller.get(id)
 assert.equal((await buyer.ask({ text: 'Private follow-on question' })).status, 200)
 const second = await seller.get(id)
 assert.deepEqual(reference(first), reference(second))
 assert.equal(first.questions[0].created_at, second.questions[1].created_at)
 assert.notEqual(first.followupStamp, second.followupStamp)
 await seller.refuse(reply(first))
 await lab.conflict({ period: 'due', limit: 1, cursor: page.nextCursor }, seller.key)
 await h.cmd('client.erase', { id: client, confirmName: 'Private buyer' }, h.owner, 409)
 await h.cmd('tracking.hold', { id, held: 'yes', reason: 'Private hold' })
 await h.cmd('tracking.erase', { id, confirm: 'erase' }, h.owner, 409)
 await h.cmd('tracking.hold', { id, held: 'no' })
 await h.cmd('tracking.erase', { id, confirm: 'erase' })
 assert.equal(await views(), 0)
 assert.deepEqual(await seller.get(id), second)
 const another = await desk(lab)
 await another.refuse(reply(second))
 const anotherArgs = reply(await another.get(id))
 await h.cmd('agent.revoke', { id: another.key.id })
 assert.equal((await another.post(anotherArgs)).status, 401)
 const team = await h.cmd('team.create', { name: 'Team only' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Limited', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { ...reference(second), folderId: folder.id, shareConsent: true })
 assert.ok(!(await seller.list()).rows.some(r => r.id === id))
 await seller.refuse(reply(second), 404)
 await lab.refused(guard(second), 404, seller.key)
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 const temporary = await desk(lab, await issue(scopes, instant + 1000))
 const timed = reply(await temporary.get(id))
 await tick(instant + 1000)
 assert.equal((await temporary.post(timed)).status, 401)
 const current = await seller.get(id)
 // Even a retained correction to the exact same row changes the native marker.
 await h.db.prepare('UPDATE p_questions SET text=? WHERE id=?').bind('Private corrected question', current.questions[0].id).run()
 await seller.refuse(reply(current))
 const corrected = await seller.get(id)
 assert.equal(corrected.questions[0].text, 'Private corrected question')
 await h.db.prepare('DELETE FROM p_questions WHERE id=?').bind(corrected.questions[0].id).run()
 await seller.refuse(reply(corrected))
 const last = await seller.get(id)
 assert.equal(last.questions.length, 1)
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await seller.post(reply(last))).status, 401)
 assert.equal((await call(guard(last), 'read_proposal', seller.key)).status, 401)
 assert.equal((await call({}, tool, seller.key)).status, 401)
 assert.equal(await h.db.prepare('SELECT count(*) n FROM p_question_answers').first('n'), 0)
 assert.ok((await buyer.view()).text.includes(last.questions[0].text))
})

test('FOLLOW-004 private agreement questions coexist with renewal reviews and close to replies on a recorded receipt', async t => {
 const lab = await managerLab(t)
 const { h, owner, read } = lab
 const seller = await desk(lab)
 const buyer = await direct(lab)
 const { id } = buyer
 await h.db.prepare(`INSERT INTO p_renewal_followups(proposal_id,term_end,renews_on,due_date,action,actor_id,updated_at)
  VALUES(?,'2096-03-30','2096-03-31','2096-03-09','Private renewal',?,?)`).bind(id, owner, instant).run()
 const original = await read()
 assert.equal((await buyer.ask()).status, 200)
 const { rows } = await seller.list()
 assert.deepEqual(rows.map(r => [r.reason, r.valueCents]), [['renewal',50000], ['question',0]])
 assert.equal(rows[0].followupStamp, undefined)
 const detail = await seller.inspect(rows[1])
 assert.equal(detail.action, null)
 assert.equal(detail.questions[0].text, question)
 assert.deepEqual(await read(), original)
 // Retained evidence only. No payment or provider command.
 await h.db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,reference,received_on,recorded_by,recorded_at)
  VALUES('recorded',?,1,'USD',50000,'check','Private receipt','2096-03-10',?,?)`).bind(id, owner, instant).run()
 await seller.refuse(reply(detail))
 assert.deepEqual((await seller.list()).rows, [rows[0]])
 assert.equal((await buyer.ask()).status, 409)
 const history = await buyer.view()
 assert.ok(history.text.includes(question) && !history.text.includes('name=question.create'))
 assert.equal(await h.db.prepare('SELECT count(*) n FROM p_question_answers').first('n'), 0)
})
