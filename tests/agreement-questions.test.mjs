import assert from 'node:assert/strict'
import test from 'node:test'
import { agent } from './settlement-journey.mjs'
import { allocationInput, receiptInput } from './payment-allocation-fixture.mjs'
import { endpoint, fields, guard, instant, managerLab, privateScopes, reference, tool } from './followup-agent-lab.mjs'

const replyTool = 'platter.questions.answer'
const scopes = [...privateScopes, 'questions.answer']
const question = 'How do I pay in full?'
const answer = 'The signed total is USD 500. This agreement has no full-payment checkout. The studio would need to confirm the method separately.'
const nextDay = Date.parse('2096-03-11T00:00Z')
const draft = clientId => ({ ...fields(clientId), packages: [{ id: 'one', label: 'Consultation', price: '500' }] })

// Exercise the rendered native form, including its own action URL and
// hidden agreement fields. No invitation goes into assertion diagnostics.
async function submitQuestion(h, buyer, page, body = question) {
 const form = page.text.match(/<form method="post" action="([^"]*name=question\.create[^"]*)">([\s\S]*?)<\/form>/)
 assert.ok(form && form[2].includes('name="text"') && /<button[^>]*>[^<]+<\/button>/.test(form[2]))
 const action = form[1].replaceAll('&amp;', '&')
 assert.ok(action.startsWith(buyer.path + '/action?'))
 const values = new URLSearchParams()
 for (const [, name, value] of form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))
  values.set(name, value)
 values.set('text', body)
 const response = await h.mf.dispatchFetch(h.origin + action, { method: 'POST', redirect: 'manual', body: values.toString(),
  headers: { origin: h.origin, cookie: buyer.cookie, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(response.status, 200)
 assert.ok((await response.text()).includes(body))
}

async function verify(h, path, id) {
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const mail = await h.db.prepare(`SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %'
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

async function direct({ h, client }, { staff = h.owner, deadline = false, paymentTerms, beforeSigning } = {}) {
 const { id } = await h.cmd('proposal.prepare', { ...draft(client), paymentTerms }, staff)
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
  'p_mail','p_question_reply_keys','p_watchers','p_watcher_authority','p_notification_outbox','p_sms_runs','p_followups','p_followup_actions','p_send_requests',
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
 const { id } = await h.cmd('proposal.prepare', { ...draft(client), recipientPlan: recipients,
  paymentTerms: { netDays: 14, milestones: [{ label: 'The rest', event: 'Site finished', percent: 100 }] } })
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
 // With several people on the offer money pays the agreement as a whole. The bill says so and gives nobody work.
 const books = await lab.issue(['proposals.read', 'settlements.read', 'payments.record'])
 const record = { id, revision: 1, currency: 'USD', paymentId: 'wire-1', amountCents: 12500, method: 'wire', reference: 'W1', receivedOn: new Date(instant).toISOString().slice(0, 10) }
 const gaps = async () => (await agent(h, books).tool('platter.followups.list', { view: 'depositGaps' })).rows.map(row => row.id)
 assert.deepEqual(await gaps(), [id])
 const { deposit, ...told } = await lab.read(record, 'platter.payments.record', books)
 assert.match(JSON.stringify([deposit, told]), /because several people signed it\. The money counts toward the whole agreement/)
 const bill = async () => (await lab.read({ id }, 'platter.billing.read', books)).obligations
 const [first, rest] = await bill()
 assert.equal(first.unallottedCents, 12500)
 assert.match(first.note, /pays the agreement as a whole.*nobody has to do that/)
 assert.deepEqual(await gaps(), [])
 assert.deepEqual((await lab.read({ id }, 'read_settlements', books)).agreements[0].application.limits, ['several_signers'])
 // A deposit that was given back is missing again, until the client pays it again.
 await lab.read({ id, revision: 1, paymentId: 'wire-1', returnId: 'back-1', amountCents: 12500, currency: 'USD', reason: 'Sent back', returnedOn: record.receivedOn }, 'platter.payments.return', books)
 assert.deepEqual(await gaps(), [id])
 await lab.read({ ...record, paymentId: 'wire-2', reference: 'W2', separate: true }, 'platter.payments.record', books)
 assert.deepEqual(await gaps(), [])
 // Nothing dated is left. After a week the overview says that the rest waits for finished work, not before.
 const daily = async () => (await lab.read({}, 'platter.proposals.overview', books)).open.find(row => row.id === id)
 assert.notEqual((await daily())?.next.step, 'confirm_finished')
 await lab.tick(instant + 8 * 86400000)
 const { next } = await daily()
 assert.deepEqual([next.step, next.by], ['confirm_finished', 'person'])
 assert.match(next.why, /375\.00.*once the owner records that its work is finished/)
 // The owner records that the work is done, and the rest falls due.
 assert.deepEqual([rest.amountCents, rest.status], [37500, 'waiting_for_event'])
 await h.db.prepare("INSERT OR IGNORE INTO oa_first_run (singleton,completed_by,completed_at) SELECT 1,id,0 FROM oa_operators WHERE role='owner' LIMIT 1").run()
 assert.match((await h.send('/app/proposal?id=' + id, undefined, h.owner)).text, /Site finished · \$375\.00 USD<\/p>.*Record milestone completion/)
 const waits = (await h.state()).taxedSchedules.find(s => s.proposalId === id), stage = waits.rows[0]
 await h.cmd('payment.milestone-complete', { id, rowIndex: stage.index, rowHash: stage.rowHash, agreementHash: waits.agreementHash,
  requestId: crypto.randomUUID(), completedOn: record.receivedOn, note: 'Finished', consent: true })
 assert.equal((await bill())[1].status, 'due')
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
 assert.deepEqual(registry.jobs.find(job => job.name === replyTool).compatibilityTools, [replyTool, 'platter.offers.answer'])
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

const milestone = { netDays: 15, milestones: [{ label: 'Delivery', date: '2099-06-01', percent: 100 }] }
const balanceQuestion = 'How much of my deposit remains after the milestone payment?'
const balanceAnswer = 'Platter records USD 50 against the milestone. USD 450 remains on the agreement. The deposit still has USD 125 unallocated. The cash shortfall against the deposit is USD 75.'

test('FOLLOW-004 partial payment closes old stamps and only a fresh verified question gets one current answer after expiry', async t => {
 const lab = await managerLab(t)
 const { h, issue, read, waiting, tick, refused, manager } = lab
 const seller = await desk(lab)
 const finance = await issue(['settlements.read'])
 const buyer = await direct(lab, { deadline: true, paymentTerms: milestone })
 const { id, acceptedAt } = buyer
 const balance = async () => (await read({ id }, 'read_settlements', finance)).agreements[0]
 const closed = async detail => {
  await seller.refuse(reply(detail))
  await refused(guard(detail), 409, seller.key)
  assert.deepEqual((await seller.list()).rows, [])
  assert.deepEqual(await waiting(), [])
 }
 assert.equal((await buyer.ask()).status, 200)
 const before = await seller.get(id)
 const receipt = await h.cmd('payment.record', receiptInput(id, 'wire', '50'))
 await closed(before)
 assert.equal((await buyer.ask({ text: 'Is that wire applied yet?' })).status, 200)
 const unallocated = await seller.get(id)
 assert.deepEqual(unallocated.questions.map(q => q.text), ['Is that wire applied yet?'])
 assert.equal(unallocated.questions[0].created_at, before.questions[0].created_at)
 assert.equal((await balance()).application.unappliedCents, 5000)
 await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
 await closed(unallocated)
 await tick(nextDay)
 const record = await balance()
 assert.deepEqual([record.currency, record.totalCents, record.depositCents, record.receivedCents, record.netReceivedCents,
  record.outstandingCents, record.application.unappliedCents, record.application.remainingDepositCents,
  record.depositShortfallCents, record.application.limits], ['USD', 50000, 12500, 5000, 5000, 45000, 0, 12500, 7500, []])
 assert.deepEqual(record.application.obligations.map(o => [o.kind, o.netCents, o.remainingCents]),
  [['deposit', 0, 12500], ['milestone', 5000, 32500]])
 await h.cmd('notification.watch', { id, version: 0, email: true, events: ['comment'], consent: true })
 const check = await unchanged(h)
 const page = await buyer.view()
 assert.ok(page.text.includes(question) && page.text.includes('Is that wire applied yet?'))
 assert.ok(!/name=accept\b|name=decline|name=expiry.reopen/.test(page.text))
 assert.equal((await buyer.ask({}, '')).status, 401)
 assert.equal((await buyer.ask({ acceptedAt: acceptedAt - 1 })).status, 409)
 assert.equal((await buyer.ask({ revision: 2 })).status, 409)
 await submitQuestion(h, buyer, page, balanceQuestion)
 const current = await seller.get(id)
 assert.deepEqual(reference(current), reference(before))
 assert.deepEqual(current.questions.map(q => [q.text, q.status, q.answers]), [[balanceQuestion, 'open', []]])
 assert.deepEqual((await waiting()).map(q => q.text), [balanceQuestion])
 assert.deepEqual((await seller.list()).totals, [{ currency: 'USD', count: 1, valueCents: 0 }])
 assert.deepEqual((await read({ period: 'due' })).rows, [])
 const args = reply(current, balanceAnswer)
 for (const prior of [before, unallocated]) {
  await seller.refuse(reply(prior))
  await seller.refuse({ ...args, questionId: prior.questions[0].id })
 }
 for (const key of [manager, finance, lab.reader]) await seller.refuse(args, 403, key)
 assert.deepEqual((await lab.inspect((await lab.list()).rows[0])).questions, current.questions)
 const replies = await Promise.all([seller.post(args), seller.post(args)])
 assert.deepEqual(replies.map(r => r.value.result.isError ?? false).sort(), [false, true])
 assert.ok(replies.some(r => r.value.result.isError && r.value.result.content[0].text.endsWith('(409)')))
 const answered = await seller.get(id)
 assert.deepEqual(answered.questions[0].answers.map(a => a.text), [balanceAnswer])
 assert.deepEqual((await waiting()).map(q => q.status), ['answered'])
 await seller.refuse(reply(answered))
 const answerId = answered.questions[0].answers[0].id
 const history = await buyer.view()
 assert.ok(history.text.includes(balanceAnswer) && history.text.includes(balanceQuestion))
 for (const surface of [(await buyer.view('')).text, await buyer.data(), await seller.list(), await balance(),
  await read({ id }, 'read_proposal', seller.key), (await h.send('/api/platter/audit', undefined, h.owner)).value]) {
  const data = JSON.stringify(surface)
  assert.ok(!data.includes(balanceQuestion) && !data.includes(balanceAnswer))
 }
 assert.ok(!JSON.stringify(answered).includes(receipt.id))
 assert.doesNotMatch(JSON.stringify(answered), /synthetic-platter|@|reference|payment_id|remainingDepositCents|depositShortfallCents/)
 const ack = { questionId: args.questionId, answerId }
 assert.equal((await buyer.send('question.acknowledge', ack)).status, 200)
 assert.deepEqual(await waiting(), [])
 assert.deepEqual((await seller.list()).rows, [])
 assert.deepEqual(await balance(), record)
 await tick(nextDay + 1)
 await check()

 assert.equal((await buyer.ask({ text: 'What is left?' })).status, 200)
 const pending = await seller.get(id)
 await h.cmd('payment.record', receiptInput(id, 'check', '450'))
 assert.equal((await balance()).outstandingCents, 0)
 await closed(pending)
 assert.equal((await buyer.ask()).status, 409)
 const paid = await buyer.view()
 assert.ok(paid.text.includes(balanceAnswer) && paid.text.includes('What is left?') && !paid.text.includes('name=question.create'))
 assert.equal(await h.db.prepare('SELECT count(*) n FROM p_question_answers').first('n'), 1)
})

test('FOLLOW-004 partial balance respects the replaced invitation, erasure and loss of answer authority', async t => {
 const lab = await managerLab(t)
 const { h, client, read, waiting, tick } = lab
 const { id } = await h.cmd('proposal.prepare', draft(client))
 await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
 const oldPath = new URL((await h.cmd('proposal.send', { id, version: 2 })).shareUrl).pathname
 const oldSession = await verify(h, oldPath, id)
 const replaced = await h.cmd('signer.replace', { id, version: 3, recipient: 'current@example.test', reason: 'Correct mailbox' })
 const path = new URL(replaced.shareUrl).pathname
 await tick(instant + 60001)
 const buyer = await sign(h, id, path, await verify(h, path, id))
 await h.cmd('payment.record', receiptInput(id, 'check', '125'))
 await h.cmd('tracking.settings', { enabled: 'yes', consent: 'yes', alerts: 'no', retentionDays: 30, quietMinutes: 5 })
 await buyer.view()
 const views = () => h.db.prepare('SELECT count(*) n FROM p_views WHERE proposal_id=?').bind(id).first('n')
 assert.ok(await views())
 assert.equal((await buyer.ask({}, oldSession)).status, 401)
 const questionInput = { revision: 1, acceptedAt: buyer.acceptedAt, section: 'pricing', text: question }
 assert.equal((await h.send(oldPath + '/action?name=question.create', questionInput, oldSession)).status, 410)
 assert.equal((await buyer.ask()).status, 200)
 const seller = await desk(lab)
 const first = await seller.get(id)
 await h.cmd('client.erase', { id: client, confirmName: 'Private buyer' }, h.owner, 409)
 await h.cmd('tracking.erase', { id, confirm: 'erase' })
 assert.equal(await views(), 0)
 assert.deepEqual(await seller.get(id), first)
 await h.cmd('agent.revoke', { id: seller.key.id })
 assert.equal((await seller.post(reply(first))).status, 401)
 const active = await desk(lab)
 await active.refuse(reply(first))
 const detail = await active.get(id)
 const response = 'Your agreement still has a recorded balance.'
 const saved = await read(reply(detail, response), replyTool, active.key)
 const ack = { questionId: saved.questionId, answerId: saved.answerId }
 assert.equal((await h.send(oldPath + '/action?name=question.acknowledge', ack, oldSession)).status, 410)
 for (const page of [await h.send(oldPath, undefined, oldSession), await buyer.view(oldSession)])
  assert.ok(!page.text.includes(question) && !page.text.includes(response))
 assert.equal((await buyer.ask({ text: 'A further private question' })).status, 200)
 const pending = await active.get(id)
 const open = pending.questions.find(q => q.status === 'open')
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await active.post({ ...reply(pending), questionId: open.id })).status, 401)
 assert.equal(await h.db.prepare('SELECT count(*) n FROM p_question_answers').first('n'), 1)
 await h.cmd('payment.record', receiptInput(id, 'wire', '1'))
 assert.equal((await buyer.send('question.acknowledge', ack)).status, 409)
 assert.deepEqual(await waiting(), [])
 assert.ok((await buyer.view()).text.includes(response))
})

test('FOLLOW-004 current balance follows recorded credit excluding fees, duplicate returns and uncertain refunds', async t => {
 const lab = await managerLab(t)
 const { h, owner, read, issue, waiting } = lab
 const seller = await desk(lab)
 const finance = await issue(['settlements.read'])
 const buyer = await direct(lab)
 const { id } = buyer
 // Retained local records only. No provider operation or checkout.
 const payment = (key, cents, revision = 1, currency = 'USD') => h.db.prepare(`
  INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,reference,recorded_by,recorded_at)
  VALUES(?,?,?,?,?,'stripe','Synthetic receipt',?,?)`).bind(key, id, revision, currency, cents, owner, instant)
 const refund = (key, status, providerId) => h.db.prepare(`
  INSERT INTO p_refunds(id,payment_id,cents,reason,status,provider_refund,requested_by,requested_at)
  VALUES(?,'card',500,'Synthetic return',?,?,?,?)`).bind(key, status, providerId, owner, instant)
 const check = async (due, uncertain) => {
  const [row] = (await read({ id }, 'read_settlements', finance)).agreements
  assert.deepEqual([row.outstandingCents, row.uncertainRefundCents], [due, uncertain])
  assert.equal((await buyer.view()).text.includes('name=question.create'), due > 0)
 }
 await h.db.batch([
  payment('different-revision', 50000, 2), payment('different-currency', 50000, 1, 'AUD'),
  payment('card', 12800),
  h.db.prepare(`INSERT INTO p_collection_intents(id,proposal_id,revision,account_id,cents,deposit_cents,fee_cents,
   currency,method,status,authorization,created_at,updated_at)
   VALUES('card',?,1,'synthetic',12800,12500,300,'USD','card','succeeded','synthetic',?,?)`).bind(id, instant, instant),
 ])
 await h.cmd('payment.record', receiptInput(id, 'wire', '374'))
 await check(100, 0)
 assert.equal((await buyer.ask()).status, 200)
 const one = await seller.get(id)
 await h.db.batch([refund('first', 'succeeded', 'same'), refund('second', 'succeeded', 'same'), refund('held', 'reserved', null)])
 await check(600, 1000)
 await seller.refuse(reply(one))
 assert.deepEqual(await waiting(), [])
 assert.equal((await buyer.ask({ text: 'Has the return settled?' })).status, 200)
 const two = await seller.get(id)
 assert.equal(two.questions.length, 1)
 await h.db.prepare("UPDATE p_refunds SET status='needs_review' WHERE id='held'").run()
 await check(600, 1000)
 await seller.refuse(reply(two))
 await h.cmd('payment.record', receiptInput(id, 'check', '7'))
 await check(0, 1000)
 assert.equal((await buyer.ask()).status, 409)
 await h.db.prepare("UPDATE p_refunds SET status='succeeded' WHERE id='held'").run()
 await check(400, 500)
 assert.deepEqual((await seller.list()).rows, [])
 assert.equal((await buyer.ask({ text: 'Please confirm the updated balance.' })).status, 200)
 const current = await seller.get(id)
 assert.deepEqual(current.questions.map(q => q.text), ['Please confirm the updated balance.'])
 await seller.refuse({ ...reply(current), questionId: two.questions[0].id })
})

test('FOLLOW-004 a concurrent recorded return fences replies and leaves only questions asked after the change waiting', async t => {
 const lab = await managerLab(t)
 const { h, waiting } = lab
 const seller = await desk(lab)
 const buyer = await direct(lab)
 const { id } = buyer
 const receipt = await h.cmd('payment.record', receiptInput(id, 'wire', '50'))
 assert.equal((await buyer.ask()).status, 200)
 const first = await seller.get(id)
 const change = { id, paymentId: receipt.id, requestId: crypto.randomUUID(), currency: 'USD', revision: 1,
  amount: '10', reversedOn: '2030-01-16', reason: 'Synthetic return', consent: true }
 const extra = 'Which payment is on record?'
 const [returned, posted, asked] = await Promise.all([
  h.cmd('payment.reverse', change), seller.post(reply(first)), buyer.ask({ text: extra }),
 ])
 assert.equal(returned.status, 'succeeded')
 assert.equal(asked.status, 200)
 assert.equal(posted.status, 200)
 // Each of these events commits with its own write. Row order distinguishes
 // both legal serializations without assuming request order or clock precision.
 const events = (await h.db.prepare(`SELECT action,subject FROM p_audit
  WHERE action IN ('payment.reverse','question.answer','question.agreement') ORDER BY rowid`).all()).results
 const index = action => events.findIndex(e => e.action === action)
 const reversal = index('payment.reverse'), answerAt = index('question.answer')
 const asks = events.filter(e => e.action === 'question.agreement')
 assert.equal(asks.length, 2)
 assert.ok(reversal > 0)
 const saved = !posted.value.result.isError
 if (saved) assert.ok(answerAt > 0 && answerAt < reversal)
 else {
  assert.ok(posted.value.result.content[0].text.endsWith('(409)'))
  assert.equal(answerAt, -1)
 }
 assert.equal(await h.db.prepare('SELECT count(*) n FROM p_question_answers').first('n'), Number(saved))
 const after = events.indexOf(asks[1]) > reversal
 assert.deepEqual((await waiting()).map(q => q.id), after ? [asks[1].subject] : [])
 if (after) assert.deepEqual((await seller.get(id)).questions.map(q => q.text), [extra])
 else assert.deepEqual((await seller.list()).rows, [])
 await seller.refuse(reply(first))
})

const historyInput = row => ({ ...reference(row), closedQuestions: true })
const history = (lab, row, options = {}, grant = lab.manager) =>
 lab.read({ ...historyInput(row), ...options }, 'read_proposal', grant)
const historical = ({ id, created_at, text }) => ({ id, created_at, text })

test('FOLLOW-004 closed questions reconcile the signed buyer separately from milestone allocation and fresh answers', async t => {
 const lab = await managerLab(t)
 const { h, read, issue, waiting, manager, tick } = lab
 const seller = await desk(lab)
 const finance = await issue(['settlements.read'])
 const buyer = await direct(lab, { paymentTerms: milestone, beforeSigning: async ({ path, cookie }) => {
  assert.equal((await h.send(path + '/action?name=question.create',
   { revision: 1, section: 'pricing', text: 'Pre-signing price discussion' }, cookie)).status, 200)
 } })
 const { id } = buyer
 assert.equal((await buyer.ask()).status, 200)
 const old = await seller.get(id)
 const closed = () => history(lab, old)
 const expectHistory = async questions => {
  assert.deepEqual(await closed(), { ...reference(old), closedQuestions: questions.map(historical),
   count: questions.length, nextCursor: null })
 }
 await expectHistory([])
 const receipt = await h.cmd('payment.record', receiptInput(id, 'wire', '50'))
 await expectHistory(old.questions)
 await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
 const [balance] = (await read({ id }, 'read_settlements', finance)).agreements
 assert.deepEqual([balance.currency, balance.totalCents, balance.depositCents, balance.outstandingCents,
  balance.application.remainingDepositCents, balance.application.unappliedCents], ['USD', 50000, 12500, 45000, 12500, 0])
 assert.deepEqual(balance.application.obligations.map(o => [o.kind, o.netCents]), [['deposit', 0], ['milestone', 5000]])
 await seller.refuse(reply(old))
 assert.deepEqual((await seller.list()).rows, [])
 assert.deepEqual(await waiting(), [])
 await h.cmd('notification.watch', { id, version: 0, email: true, events: ['comment'], consent: true })
 const check = await unchanged(h)
 await expectHistory(old.questions)
 assert.equal((await buyer.ask({ text: balanceQuestion })).status, 200)
 const fresh = await seller.get(id)
 assert.deepEqual(fresh.questions.map(q => [q.text, q.status]), [[balanceQuestion, 'open']])
 await seller.refuse({ ...reply(fresh), questionId: old.questions[0].id })
 await expectHistory(old.questions)
 for (const surface of [(await buyer.view('')).text, await seller.list(), await read({ id }, 'read_proposal', manager),
  await read({}, 'search_proposals', manager), (await h.send('/api/platter/agent/context', undefined, '',
   { authorization: 'Bearer ' + manager.token })).value, (await h.send('/api/platter/audit', undefined, h.owner)).value]) {
  assert.ok(!JSON.stringify(surface).includes(question))
 }
 const saved = await read(reply(fresh, balanceAnswer), replyTool, seller.key)
 await expectHistory(old.questions)
 assert.equal((await buyer.send('question.acknowledge', { questionId: saved.questionId, answerId: saved.answerId })).status, 200)
 await tick(instant + 1)
 await check()

 assert.equal((await buyer.ask({ text: 'Another question' })).status, 200)
 const answered = await seller.get(id)
 await read(reply(answered), replyTool, seller.key)
 await tick(instant + 2)
 assert.equal((await buyer.ask({ text: 'Still outstanding?' })).status, 200)
 const pending = await seller.get(id)
 const open = pending.questions.find(q => q.status === 'open')
 await h.cmd('payment.record', receiptInput(id, 'check', '450'))
 await seller.refuse({ ...reply(pending), questionId: open.id })
 assert.equal((await buyer.ask()).status, 409)
 assert.deepEqual((await seller.list()).rows, [])
 await expectHistory([...old.questions, open])
 assert.equal(await h.db.prepare('SELECT COUNT(*) AS n FROM p_question_answers').first('n'), 2)
})

test('FOLLOW-004 closed questions stay closed when the recorded deposit is returned and a new question becomes due', async t => {
 const lab = await managerLab(t)
 const { h, issue, read, tick } = lab
 const seller = await desk(lab)
 const buyer = await direct(lab)
 const { id } = buyer
 assert.equal((await buyer.ask()).status, 200)
 const first = await seller.get(id)
 const deposit = await h.cmd('payment.record', receiptInput(id, 'check', '125'))
 await tick(instant + 1)
 assert.equal((await buyer.ask({ text: 'Was my deposit received?' })).status, 200)
 const second = await seller.get(id)
 assert.deepEqual(second.questions.map(q => q.text), ['Was my deposit received?'])
 const returned = await h.cmd('payment.reverse', { id, paymentId: deposit.id, requestId: crypto.randomUUID(),
  revision: 1, currency: 'USD', amount: '125', reversedOn: '2030-01-16', reason: 'Synthetic return', consent: true })
 assert.equal(returned.status, 'succeeded')
 const [balance] = (await read({ id }, 'read_settlements', await issue(['settlements.read']))).agreements
 assert.deepEqual([balance.netReceivedCents, balance.outstandingCents], [0, 50000])
 const stale = [...first.questions, ...second.questions]
 assert.deepEqual((await history(lab, first)).closedQuestions, stale.map(historical))
 assert.deepEqual((await seller.list()).rows, [])
 await seller.refuse(reply(first))
 await seller.refuse(reply(second))
 assert.equal((await buyer.ask({ text: 'What is recorded now?' })).status, 200)
 const fresh = await seller.get(id)
 assert.deepEqual(fresh.questions.map(q => q.text), ['What is recorded now?'])
 for (const q of stale) await seller.refuse({ ...reply(fresh), questionId: q.id })
 assert.deepEqual((await history(lab, fresh)).closedQuestions, stale.map(historical))
 assert.equal(await h.db.prepare('SELECT COUNT(*) AS n FROM p_question_answers').first('n'), 0)
})

test('FOLLOW-004 closed questions page across clock ties and reject changed evidence even with identical results', async t => {
 const lab = await managerLab(t)
 const { h, issue, refused, conflict } = lab
 const buyer = await direct(lab, { paymentTerms: milestone })
 const { id } = buyer
 for (const text of ['First private question', 'Second private question', 'Third private question'])
  assert.equal((await buyer.ask({ text })).status, 200)
 const row = await lab.inspect((await lab.list()).rows[0])
 const expected = row.questions.map(historical)
 assert.equal(new Set(expected.map(q => q.created_at)).size, 1)
 assert.deepEqual(expected.map(q => q.id), expected.map(q => q.id).sort())
 const receipt = await h.cmd('payment.record', receiptInput(id, 'wire', '50'))
 const page = cursor => history(lab, row, { limit: 1, cursor })
 const next = cursor => ({ ...historyInput(row), limit: 1, cursor })
 const first = await page()
 const second = await page(first.nextCursor)
 const last = await page(second.nextCursor)
 assert.deepEqual(await page(first.nextCursor), second)
 assert.deepEqual([first.count, second.count, last.count, last.nextCursor], [3, 3, 3, null])
 assert.deepEqual([first, second, last].flatMap(r => r.closedQuestions), expected)
 const continuation = next(first.nextCursor)
 await refused(continuation, 409, await issue(privateScopes))
 await refused({ ...continuation, limit: 2 })
 await refused(next(first.nextCursor.replace(/^1\./, '2.')))
 await conflict({ limit: 1, cursor: first.nextCursor }, lab.manager)
 await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
 await refused(continuation)
 assert.deepEqual((await history(lab, row)).closedQuestions, expected)
 const allocated = next((await page()).nextCursor)
 // Retained pending evidence changes without a cash change or a receipt version bump.
 await h.db.prepare(`INSERT INTO p_refunds(id,payment_id,cents,reason,status,requested_by,requested_at)
  VALUES('pending',?,100,'Internal reason','reserved',?,?)`).bind(receipt.id, lab.owner, instant).run()
 await refused(allocated)
 const pending = next((await page()).nextCursor)
 await h.db.prepare("UPDATE p_refunds SET status='needs_review' WHERE id='pending'").run()
 await refused(pending)
 const corrected = next((await page()).nextCursor)
 await h.db.prepare("UPDATE p_questions SET text='Corrected private text' WHERE id=?").bind(expected[2].id).run()
 await refused(corrected)
 const erased = next((await page()).nextCursor)
 await h.db.prepare('DELETE FROM p_questions WHERE id=?').bind(expected[2].id).run()
 await refused(erased)
 assert.deepEqual((await history(lab, row)).closedQuestions, expected.slice(0, 2))
 assert.equal(await h.db.prepare('SELECT count(*) AS n FROM p_agreement_question_basis WHERE question_id=?')
  .bind(expected[2].id).first('n'), 0)
 const audit = await h.send('/api/platter/audit?actor=agent:' + lab.manager.id, undefined, h.owner)
 assert.equal(audit.status, 200)
 assert.ok(!audit.text.includes(first.nextCursor) && !audit.text.includes('private question'))
})

test('AI-003 closed questions require both private read scopes, current folder, assignment and live owner', async t => {
 const lab = await managerLab(t, ['sales'])
 const { h, call, reader, manager, rpc, issue, refused, member, owner, tick } = lab
 const staff = await member('sales', [])
 const prepare = async options => {
  const buyer = await direct(lab, options)
  assert.equal((await buyer.ask()).status, 200)
  assert.equal((await buyer.ask({ text: 'Private history' })).status, 200)
  const row = (await lab.list()).rows.find(r => r.id === buyer.id)
  await h.cmd('payment.record', receiptInput(buyer.id, 'wire', '50'))
  return row
 }
 const foreign = await prepare({ staff: staff.cookie })
 await refused(historyInput(foreign), 403)
 const row = await prepare()
 const args = historyInput(row)
 const discover = async grant => (await rpc('tools/list', {}, grant)).value.result.tools.find(t => t.name === 'read_proposal')
 const schema = (await discover(manager)).inputSchema
 assert.deepEqual(schema.properties.closedQuestions.enum, [true])
 assert.deepEqual(schema.dependentRequired.closedQuestions, ['revision', 'version'])
 assert.deepEqual(schema.not.required, ['followupStamp', 'closedQuestions'])
 const ask = (input, grant = manager) => call(input, 'read_proposal', grant)
 const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_proposal', arguments: args } }
 assert.equal((await h.send(endpoint, request)).status, 401)
 assert.equal((await h.send(endpoint, request, h.owner)).status, 401)
 for (const change of [{ revision: undefined }, { version: undefined }, { closedQuestions: false },
  { closedQuestions: 'true' }, { followupStamp: row.followupStamp }, { limit: 101 }, { limit: 0 }, { cursor: 'bad' },
  { closedQuestions: undefined, limit: 1 }, { closedQuestions: undefined, cursor: '1.' + '0'.repeat(64) }, { owner }])
  assert.equal((await ask({ ...args, ...change })).value.error.code, -32602)
 for (const grant of [reader, await issue(['settlements.read']), await issue(['proposals.read', 'settlements.read']),
  await h.cmd('agent.create', { label: 'Default' })]) {
  assert.equal((await discover(grant))?.inputSchema.properties.closedQuestions, undefined)
  await refused(args, 403, grant)
 }
 const rest = await h.send('/api/platter/v1/keys', { label: 'Ordinary', scopes: ['proposals.read'] }, h.owner)
 assert.equal((await ask(args, rest.value)).status, 403)
 await refused({ ...args, revision: row.revision + 1 })
 await refused({ ...args, version: row.version + 1 })
 const first = await history(lab, row, { limit: 1 })
 const next = { ...args, limit: 1, cursor: first.nextCursor }
 assert.equal(first.count, 2)
 const team = await h.cmd('team.create', { name: 'Restricted' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Limited', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { ...reference(row), folderId: folder.id, shareConsent: true })
 await refused(args, 404)
 await refused(next, 404)
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 assert.deepEqual(await history(lab, row, { limit: 1 }), first)
 const temporary = await issue(privateScopes, instant + 1000)
 assert.equal((await history(lab, row, {}, temporary)).count, 2)
 await tick(instant + 1000)
 assert.equal((await ask(args, temporary)).status, 401)
 await h.cmd('agent.revoke', { id: manager.id })
 assert.equal((await ask(next)).status, 401)
 const active = await issue(privateScopes)
 assert.equal((await history(lab, row, {}, active)).count, 2)
 await h.db.prepare('UPDATE oa_operators SET version=version+1 WHERE id=?').bind(owner).run()
 assert.equal((await ask(args, active)).status, 401)
})

test('FOLLOW-004 closed questions require retained buyer, creation and basis evidence after tracking erasure', async t => {
 const lab = await managerLab(t)
 const { h, client } = lab
 const buyer = await direct(lab)
 const { id } = buyer
 await h.cmd('tracking.settings', { enabled: 'yes', consent: 'yes', alerts: 'no', retentionDays: 30, quietMinutes: 5 })
 await buyer.view()
 const views = () => h.db.prepare('SELECT count(*) n FROM p_views WHERE proposal_id=?').bind(id).first('n')
 assert.ok(await views())
 for (const text of ['Kept', 'No basis', 'Invalid basis', 'Malformed receipt', 'Different buyer', 'Wrong event', 'Earlier question'])
  assert.equal((await buyer.ask({ text })).status, 200)
 const row = await lab.inspect((await lab.list()).rows[0])
 const byText = text => row.questions.find(q => q.text === text)
 await h.cmd('payment.record', receiptInput(id, 'check', '125'))
 const before = await history(lab, row)
 assert.equal(before.count, 7)
 await h.cmd('client.erase', { id: client, confirmName: 'Private buyer' }, h.owner, 409)
 await h.cmd('tracking.erase', { id, confirm: 'erase' })
 assert.equal(await views(), 0)
 assert.deepEqual(await history(lab, row), before)
 // Retained records missing proof must never acquire history by exclusion from the queue.
 await h.db.batch([
  h.db.prepare('DELETE FROM p_agreement_question_basis WHERE question_id=?').bind(byText('No basis').id),
  h.db.prepare("UPDATE p_agreement_question_basis SET receipts='invalid' WHERE question_id=?").bind(byText('Invalid basis').id),
  h.db.prepare("UPDATE p_agreement_question_basis SET receipts='[null]' WHERE question_id=?").bind(byText('Malformed receipt').id),
  h.db.prepare("UPDATE p_questions SET client_email='other@example.test' WHERE id=?").bind(byText('Different buyer').id),
  h.db.prepare("UPDATE p_audit SET actor_role='agent' WHERE id=?").bind(byText('Wrong event').id),
  h.db.prepare('UPDATE p_questions SET created_at=? WHERE id=?').bind(buyer.acceptedAt - 1, byText('Earlier question').id),
 ])
 assert.deepEqual((await history(lab, row)).closedQuestions, [historical(byText('Kept'))])
 await h.db.prepare("UPDATE p_shares SET recipient='other@example.test' WHERE proposal_id=?").bind(id).run()
 assert.deepEqual((await history(lab, row)).closedQuestions, [])
 assert.equal(await views(), 0)
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await lab.call(historyInput(row), 'read_proposal', lab.manager)).status, 401)
})

test('FOLLOW-004 / REPORT-004 assigned agent separates closed history, actionable detail and a signed deposit gap', async t => {
 const lab = await managerLab(t)
 const { h, owner, issue, reader, manager, tick, refused } = lab
 const finance = agent(h, await issue(['settlements.read']))
 const funding = await issue(['proposals.read', 'settlements.read'])
 const combined = await issue([...privateScopes, 'settlements.read'])
 const discovery = async grant => {
  const tools = (await lab.rpc('tools/list', {}, grant)).value.result.tools
  const fields = name => tools.find(t => t.name === name).inputSchema.properties
  return [Boolean(fields('read_proposal').closedQuestions), Boolean(fields(tool).view)]
 }
 assert.deepEqual(await discovery(manager), [true, false])
 assert.deepEqual(await discovery(funding), [false, true])
 assert.deepEqual(await discovery(combined), [true, true])
 const denied = (await lab.call({ view: 'depositGaps' }, tool, manager)).value.result
 assert.equal(denied.isError, true)
 assert.match(denied.content[0].text, /403/)
 const seller = await desk(lab, combined)
 const writer = await desk(lab)
 const buyer = await direct(lab, { deadline: true, paymentTerms: milestone })
 const { id } = buyer
 await direct(lab, { paymentTerms: milestone }) // Force a real funding continuation.
 for (const offer of ['later', 'last']) {
  await lab.retained(offer)
  await lab.schedule(offer, '2096-03-15')
 }
 const pages = async (grant, view) => {
  const list = cursor => agent(h, grant).tool(tool, { view, limit: 1, cursor })
  const first = await list()
  assert.ok(first.nextCursor)
  const last = await list(first.nextCursor)
  assert.deepEqual([first.count, last.count, last.nextCursor], [2, 2, null])
  return [first, last]
 }
 const ordinary = async () => {
  const sales = agent(h, reader)
  return [
   await sales.tool('read_proposal', { id }), await sales.tool('search_proposals', { status: 'accepted' }),
   await pages(reader), await pages(funding), await finance.read(id),
   await pages(funding, 'depositGaps'), await pages(combined, 'depositGaps'),
  ]
 }
 const before = await ordinary()
 assert.equal((await buyer.ask()).status, 200)
 assert.deepEqual(await ordinary(), before)
 const old = await writer.get(id)
 const receipt = await h.cmd('payment.record', receiptInput(id, 'wire', '50'))
 await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
 await tick(nextDay + 1)
 assert.deepEqual((await seller.list()).rows, [])
 const applied = await ordinary()
 assert.equal((await buyer.ask({ text: balanceQuestion })).status, 200)
 const current = await seller.get(id)
 assert.deepEqual(current.questions.map(q => [q.text, q.status]), [[balanceQuestion, 'open']])
 const closed = await history(lab, current, {}, combined)
 assert.deepEqual(closed, { ...reference(current), closedQuestions: old.questions.map(historical), count: 1, nextCursor: null })
 assert.deepEqual(await history(lab, current, {}, manager), closed)
 await refused(historyInput(current), 403, funding)
 await writer.refuse(reply(old))
 const fresh = await writer.get(id)
 await writer.refuse({ ...reply(fresh), questionId: old.questions[0].id })
 const results = await pages(combined, 'depositGaps')
 const gap = results.flatMap(p => p.rows).find(r => r.id === id)
 assert.ok(gap.offerDeadlineAt > gap.acceptedAt && results[0].observedAt > gap.offerDeadlineAt)
 assert.deepEqual([gap.ownerId, gap.revision, gap.acceptedAt], [owner, current.revision, current.acceptedAt])
 assert.deepEqual([gap.currency, gap.totalCents, gap.receivedCents, gap.remainingDepositCents,
  gap.depositShortfallCents, gap.outstandingCents], ['USD', 50000, 5000, 12500, 7500, 45000])
 const exact = await finance.read(id)
 assert.deepEqual(await agent(h, funding).read(id), exact)
 assert.deepEqual(exact.agreements[0].application.obligations.map(o => [o.kind, o.netCents]), [['deposit', 0], ['milestone', 5000]])
 assert.deepEqual(await ordinary(), applied)
})
