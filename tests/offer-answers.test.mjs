import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'

const reads = ['proposals.read', 'followups.private.read']
const scopes = [...reads, 'offers.answer']
const terms = 'Payment within 14 days. Either side may cancel with 7 days notice.'

test('FOLLOW-004 a delegated agent answers a buyer before signing, notifies them and stops with its key', async t => {
 const mail = []
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false, origin: 'https://studio.example',
  auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'x'.repeat(20) },
  outboundService: async request => {
   assert.equal(request.url, 'https://api.resend.com/emails')
   mail.push(await request.json())
   return Response.json({ id: 'local-' + mail.length })
  } })
 t.after(() => h.close())
 let sequence = 0
 const call = async (key, name, args) => {
  const { value } = await h.send('/api/platter/agent/mcp', { jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }, '',
   { authorization: 'Bearer ' + key.token, 'mcp-protocol-version': '2025-06-18' })
  if (value.error) return value.error.message
  const text = value.result.content[0].text
  return value.result.isError ? text : JSON.parse(text)
 }
 for (const bad of [['offers.answer'], ['proposals.read', 'offers.answer']])
  await h.cmd('agent.create', { label: 'Incomplete', scopes: bad }, h.owner, 400)
 const key = await h.cmd('agent.create', { label: 'Offer answers', scopes: [...scopes, 'proposals.write'] })
 const signedOnly = await h.cmd('agent.create', { label: 'Signed answers', scopes: [...reads, 'questions.answer'] })

 // The firm's contract wording survives drafting and an unrelated revision.
 const client = await h.cmd('client.save', { name: 'Harbour Bakery', email: 'buyer@example.test' })
 const fields = { clientId: client.id, title: 'Brand refresh', scope: 'Logo and signage.', depositPercent: 25, packages: [{ id: 'one', label: 'Brand refresh', price: '2400.00' }] }
 const draft = await call(key, 'prepare_proposal', { ...fields, terms })
 const revised = await call(key, 'revise_proposal', { ...fields, scope: 'Logo, signage and window lettering.', id: draft.id, version: draft.version })
 assert.equal((await call(key, 'read_proposal', { id: draft.id })).terms, terms)
 await h.cmd('proposal.approve', { id: draft.id, revision: revised.revision, version: revised.version })
 const current = await call(key, 'read_proposal', { id: draft.id })
 const sent = await h.cmd('proposal.send', { id: draft.id, version: current.version })

 const path = new URL(sent.shareUrl).pathname
 await h.send(path + '/action?name=code.request', {})
 const { cookie } = await h.send(path + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })
 assert.ok((await h.send(path, undefined, cookie)).text.includes(terms))
 const buyer = (name, data) => h.send(path + '/action?name=' + name, data, cookie)
 const ask = async text => assert.equal((await buyer('question.create', { revision: revised.revision, section: 'scope', text })).status, 200)
 const due = async (grant = key) => {
  const [row] = (await call(grant, 'platter.followups.list', { period: 'due' })).rows
  const { id, revision, version, followupStamp } = row
  const input = { id, revision, version, followupStamp }
  return { input, questions: (await call(grant, 'read_proposal', input)).questions }
 }
 await ask('Is window lettering included?')
 const first = await due(), text = 'Yes. Window lettering is part of this price.'
 const reply = { ...first.input, questionId: first.questions[0].id, text }

 // Earlier grants gain nothing, and the signed-agreement tool names the way forward.
 assert.equal(await call(signedOnly, 'platter.offers.answer', reply), 'No grant for this tool (403)')
 const other = await due(signedOnly)
 assert.match(await call(signedOnly, 'platter.questions.answer', { ...other.input, acceptedAt: 1, questionId: other.questions[0].id, text }), /unsigned offer.*platter\.offers\.answer.*\(409\)/)
 for (const link of ['https://example.test', 'example.test/window', 'our-prices.com']) assert.match(await call(key, 'platter.offers.answer', { ...reply, text: 'See ' + link }), /without links/)
 assert.match(await call(key, 'platter.offers.answer', { ...reply, followupStamp: '0'.repeat(64) }), /\(409\)/)

 // While approvals are required, a private key's words wait for a person and the buyer sees nothing.
 const before = mail.length, held = await call(key, 'platter.offers.answer', reply)
 assert.partialDeepStrictEqual(held, { kind: 'reply', state: 'waiting', questionId: reply.questionId })
 assert.deepEqual(await call(key, 'platter.offers.answer', reply), held)
 assert.equal(mail.length, before)
 assert.ok(!(await h.send(path, undefined, cookie)).text.includes(text))
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.match((await h.send('/app/proposal?id=' + draft.id, undefined, h.owner)).text, /Suggested reply from an agent · Not sent[\s\S]*Window lettering is part of this price/)
 const { open } = await call(key, 'platter.proposals.overview', {})
 assert.partialDeepStrictEqual(open.find(row => row.id === draft.id).next, { step: 'answer_question', by: 'person' })
 await h.cmd('offer-suggestion.dismiss', { id: draft.id, suggestionId: held.suggestionId })

 // A company that switched approvals off lets the key answer by itself.
 await h.cmd('approval.policy', { version: 0, required: false, defaultRole: 'owner' })

 // Two copies race. The buyer sees and is told once.
 const results = await Promise.all([call(key, 'platter.offers.answer', reply), call(key, 'platter.offers.answer', reply)])
 const [answer] = results.filter(r => r.answerId)
 assert.equal(results.filter(r => /\(409\)/.test(r)).length, 1)
 assert.deepEqual(answer.notice, { status: 'accepted', heldReason: null })
 assert.equal(mail.length, before + 1)
 assert.deepEqual([mail.at(-1).to, mail.at(-1).text.includes(text)], [['buyer@example.test'], true])
 assert.ok((await h.send(path, undefined, cookie)).text.includes(text))
 assert.deepEqual(await h.db.prepare("SELECT actor_id,actor_role FROM p_audit WHERE id=? AND action='question.answer'").bind(answer.answerId).first(),
  { actor_id: 'agent:' + key.id, actor_role: 'agent' })
 const after = await call(key, 'read_proposal', { id: draft.id })
 assert.deepEqual([after.status, after.revision, after.version], ['sent', revised.revision, first.input.version])

 // A notice still waiting when the key ends stays here. Staff mail behind it still leaves.
 await h.db.prepare("UPDATE p_mail SET status='pending' WHERE id=?").bind(answer.answerId).run()
 await ask('Can you start in May?')
 assert.equal((await h.db.prepare('SELECT status FROM p_mail WHERE id=?').bind(answer.answerId).first()).status, 'accepted')
 await h.db.prepare("UPDATE p_mail SET status='pending' WHERE id=?").bind(answer.answerId).run()
 const second = await due()
 await h.cmd('agent.revoke', { id: key.id })
 const sentSoFar = mail.length
 await h.cmd('question.answer', { id: draft.id, questionId: second.questions.find(q => q.status === 'open').id, text: 'Yes, in May.' })
 assert.deepEqual(await h.db.prepare('SELECT status,held_reason FROM p_mail WHERE id=?').bind(answer.answerId).first(),
  { status: 'uncertain', held_reason: 'sender_not_authorized' })
 assert.deepEqual(mail.slice(sentSoFar).map(m => m.text.includes('Yes, in May.')), [true])

 // Signing closes the discussion to this tool.
 const signedKey = await h.cmd('agent.create', { label: 'Offer answers', scopes })
 await ask('One more thing?')
 const last = await due(signedKey)
 assert.equal((await buyer('accept', { optionId: 'one', name: 'Sam Baker', consent: 'yes' })).status, 200)
 assert.match(await call(signedKey, 'platter.offers.answer', { ...last.input, questionId: last.questions.find(q => q.status === 'open').id, text }), /\(409\)/)
})
