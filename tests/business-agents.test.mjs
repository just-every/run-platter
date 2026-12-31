import assert from 'node:assert/strict'
import test from 'node:test'
import { businessLab, autonomous, letsSendsGo, once, package_, selling } from './business-lab.mjs'
import { waitingApprovals } from './business-waits.mjs'
import { namedSignersThroughDoor } from './named-signers.mjs'
import { pdfPages } from './pdf-document.mjs'

const held = { id: 'offers', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }

test('A pending Business send can replay its saved receipt while lookup reads the current offer', async t => {
 const { h, settings, policy, agent, mail } = await businessLab(t, { provider: 'development' })
 await settings()
 await policy([letsSendsGo, autonomous])
 const seller = agent({ scopes: selling })
 const { id: clientId } = await h.cmd('client.save', { name: 'Avery Buyer', email: 'avery@buyer.example' })
 const draft = await h.cmd('proposal.prepare', { clientId, title: 'Site', scope: 'Site refresh', depositPercent: 25, packages: package_ })
 await h.cmd('proposal.approve', draft)
 const offer = { id: draft.id, revision: 1, version: 2 }
 const { digest } = await seller.call('platter.deliveries.inspect', offer)
 const submission = { ...offer, digest, ...once() }
 const sent = await seller.call('platter.proposals.send', submission)
 assert.equal(sent.submission, 'pending')
 await h.cmd('proposal.withdraw', { id: draft.id, version: sent.sentVersion, reason: 'Dates taken', notice: false })
 const replay = await seller.call('platter.proposals.send', submission)
 const current = await seller.call('platter.deliveries.lookup', { originalKey: submission.idempotency_key })
 assert.deepEqual([sent.withdrawn, replay.withdrawn, current.withdrawn], [false, false, true])
 assert.equal(mail.length, 0)
 for (const receipt of [sent, replay, current]) {
  assert.equal(receipt.mailId, sent.mailId)
  assert.match(receipt.next, /platter\.deliveries\.lookup/)
  assert.match(receipt.next, /original connection/)
  assert.match(receipt.next, /originalKey/)
  assert.match(receipt.next, /do not resend/i)
  assert.doesNotMatch(receipt.next, /retry|resume/i)
 }
})

test('AI-003 / ACCESS-001 a paired Business sells through its own policy, approval, Pause and Stop without a key, and a held send waits days for a person', async t => {
 const { h, origin, mail, settings, policy, agent, decide, pause } = await businessLab(t)

 // The owner's own key works before pairing and is untouched by everything after it.
 const key = await h.cmd('agent.create', { label: 'Existing key', scopes: ['proposals.read'] })
 const keyed = async (path = '/api/platter/agent/mcp') => (await h.send(path, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, '', { authorization: 'Bearer ' + key.token, 'mcp-protocol-version': '2025-06-18' }))
 const before = (await keyed()).text

 // Discovery and pairing. The company's time zone arrives with its settings; one the owner chose here is kept.
 assert.deepEqual((await h.send('/.well-known/oauth-protected-resource/mcp')).value.resource, origin + '/mcp')
 assert.equal((await h.state()).timeZone, 'UTC')
 assert.deepEqual((await settings({ display_name: 'Northstar', timezone: 'Australia/Brisbane' })).value.applied, ['display_name', 'timezone'])
 assert.equal((await h.state()).timeZone, 'Australia/Brisbane')
 await h.cmd('report.time-zone', { timeZone: 'Europe/Paris' })
 await settings({ display_name: 'Northstar', timezone: 'Australia/Perth' })
 assert.equal((await h.state()).timeZone, 'Europe/Paris')

 // No policy, no work.
 const seller = agent({ scopes: selling })
 assert.equal((await seller.answer('platter.proposals.overview', {})).status, 401)
 await policy([autonomous, held, { id: 'money', class: 'money', do: 'blocked' }])
 assert.equal((await keyed('/mcp')).status, 401)

 // Prepare. The overview says who acts next, and nothing can be sent before Platter's own approval.
 const { id: clientId } = await seller.call('platter.clients.create', { name: 'Avery Buyer', email: 'avery@buyer.example', ...once() })
 const draft = await seller.call('platter.drafts.prepare', { clientId, title: 'Site refresh', scope: 'New site', depositPercent: 25, packages: package_, ...once() })
 assert.equal(draft.depositPayment.online, false)
 assert.match(draft.depositPayment.note, /no way to pay it on the offer/)
 assert.deepEqual((await seller.call('platter.proposals.overview', {})).open.map(row => [row.id, row.next.by]), [[draft.id, 'person']])
 await seller.refused('approval_needed', 'platter.deliveries.inspect', draft)
 await seller.call('platter.proposals.request_review', { id: draft.id, revision: 1, ...once() })
 await h.cmd('proposal.approve', draft)

 // Send. Company policy holds the exact offer, and only the decision sends it, once.
 const offer = { id: draft.id, revision: 1, version: 2 }, { digest, recipient } = await seller.call('platter.deliveries.inspect', offer)
 assert.equal(recipient, 'avery@buyer.example')
 const submission = { ...offer, digest, ...once() }, lookup = { originalKey: submission.idempotency_key }
 const rejected = await seller.answer('platter.proposals.send', { ...submission, ...once() })
 assert.equal((await decide(rejected.pending.id, 'reject')).result.state, 'rejected')
 const waiting = await seller.answer('platter.proposals.send', submission)
 assert.ok(waiting.pending)
 assert.equal((await seller.call('platter.deliveries.lookup', lookup)).found, false)
 assert.equal(mail.length, 0)
 const { shown, result } = await decide(waiting.pending.id, 'approve')
 assert.deepEqual([shown.summary.target.email, shown.summary.amount], ['avery@buyer.example', { value: 120000, currency: 'USD' }])
 assert.equal(result.state, 'executed')
 const sent = await seller.call('platter.proposals.send', submission), found = await seller.call('platter.deliveries.lookup', lookup)
 assert.deepEqual([sent.mailId, found.found, found.submission, found.deliveryEvent, found.clientResponse], [found.mailId, true, 'accepted', null, 'none_recorded'])
 assert.deepEqual(mail.map(message => message.to), [['avery@buyer.example']])
 // The client reads the company's name at the top of the offer, not the product's.
 const page = (await h.send(new URL(mail[0].text.match(/https?:\S+\/p\/\S+/)[0]).pathname, undefined, '')).text
 assert.match(page, /<title>Site refresh · Northstar<\/title>/)
 assert.match(page, /data-rer-name>Northstar</)
 assert.equal((await seller.call('platter.proposals.engagement', { id: draft.id })).status, 'sent')
 const { value: audit } = await h.send('/agents/api/audit', undefined, h.owner)
 assert.ok(audit.rows.some(row => row.tool === 'platter.proposals.send' && row.agent.id === seller.id && row.outcome === 'done' && row.decision_id))

 // Refused: by policy, by permission, and by an offer that changed after it was inspected.
 await seller.refused('policy_blocked', 'platter.payments.record', { id: draft.id, revision: 1, currency: 'USD', paymentId: 'bt-1', amountCents: 30000, method: 'wire', reference: 'W1', receivedOn: '2026-01-01', ...once() })
 await agent({ scopes: ['proposals.read'] }).refused('insufficient_scope', 'platter.proposals.send', { ...submission, ...once() })
 const second = await seller.call('platter.drafts.prepare', { clientId, title: 'Care plan', scope: 'Care', depositPercent: 25, packages: package_, ...once() })
 await h.cmd('proposal.approve', second)
 const stale = { id: second.id, revision: 1, version: 2 }, preview = await seller.call('platter.deliveries.inspect', stale)
 const pending = await seller.answer('platter.proposals.send', { ...stale, digest: preview.digest, ...once() })
 await seller.call('platter.drafts.revise', { id: second.id, version: 2, clientId, title: 'Care plan', scope: 'More care', depositPercent: 25, packages: package_, ...once() })
 assert.equal((await decide(pending.pending.id, 'approve')).result.state, 'refused')
 assert.equal(mail.length, 1)

 // The signed agreement and its certificate name the company too.
 const client = new URL(mail[0].text.match(/https?:\S+\/p\/\S+/)[0]).pathname
 await h.send(client + '/action?name=code.request', {}, '')
 const { cookie } = await h.send(client + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] }, '')
 assert.equal((await h.send(client + '/action?name=accept', { name: 'Avery Buyer', optionId: package_[0].id, consent: true }, cookie)).status, 200)
 for (const kind of ['agreement', 'certificate'])
  assert.match((await pdfPages(new Uint8Array(await (await h.mf.dispatchFetch(h.origin + client + `/${kind}.pdf`, { headers: { cookie } })).arrayBuffer()))).join(' '), /From: Northstar/)

 // Pause refuses reads and writes, and resuming restores them.
 await pause(true)
 await seller.refused('agents_paused', 'platter.proposals.read', { id: draft.id })
 await pause(false)
 await seller.call('platter.proposals.read', { id: draft.id })
 await namedSignersThroughDoor({ h, mail, seller, finance: agent({ scopes: ['proposals.read', 'billing.read'] }), clientId })

 // Withdrawing one permission ends that connection only. Stop agent access ends the rest and every issued key.
 const other = agent({ scopes: ['proposals.read'] })
 await other.call('platter.proposals.search', {})
 assert.equal((await keyed()).text, before)
 await policy([autonomous], { revoked: { agents: [], consents: [seller.consent] } })
 assert.equal((await seller.answer('platter.proposals.read', { id: draft.id })).status, 401)
 await other.call('platter.proposals.search', {})
 await h.cmd('agent.stop', { confirm: 'yes' })
 assert.ok((await other.answer('platter.proposals.search', {})).code)
 assert.equal((await keyed()).status, 401)
 const again = agent({ scopes: ['proposals.read'] })
 await again.call('platter.proposals.search', {})

 // Stopping the Business ends the whole connection, and an old document cannot bring it back.
 // The owner confirms the stop from their own mailbox first.
 const stop = () => h.send('/auth/settings/business', {}, h.owner)
 assert.equal((await stop()).status, 403)
 assert.ok((await h.send('/auth/step-up', { action: 'business:stop', returnTo: '/auth/settings/identity' }, h.owner)).status < 300)
 const link = new URL(mail.at(-1).text.match(/https:\/\/\S+/)[0])
 await h.send('/auth/confirm', { token: link.searchParams.get('token') ?? link.hash.replace(/^#(token=)?/, '') }, h.owner)
 assert.equal((await stop()).status, 200)
 assert.ok((await again.answer('platter.proposals.search', {})).code)
 assert.equal((await settings({ display_name: 'Northstar' })).status, 404)
 assert.equal((await h.cmd('client.save', { name: 'Still working', email: 'works@example.test' })).id.length > 0, true)

 await waitingApprovals(t)
})

test('NEG-001 / PROP-002 / FOLLOW-005 through the Business an agent suggests, a person decides, and an approved revision goes out once under its own permission', async t => {
 let lost = false
 const { h, mail, settings, policy, agent, decide } = await businessLab(t, { answered: () => !lost })
 await settings()
 await policy([autonomous, held])
 const scopes = [...selling, 'followups.private.read', 'offers.suggest', 'revisions.deliver', 'changes.read'], seller = agent({ scopes })
 // Everything an agent is told here, to check that no invitation or code is in it.
 const told = [], watch = who => ({ ...who, answer: async (...args) => { const result = await who.answer(...args); told.push(result.text); return result },
  call: async (...args) => { const value = await who.call(...args); told.push(JSON.stringify(value)); return value }, refused: async (...args) => { const result = await who.refused(...args); told.push(result.text); return result } })
 const s = watch(seller), page = async () => (await h.send(link())).text
 const link = () => mail.findLast(m => /\/p\/[a-f0-9]{64}/.test(m.text)).text.match(/\/p\/[a-f0-9]{64}/)[0]
 const exact = async id => { const { revision, version } = await s.call('platter.proposals.read', { id }); return { id, revision, version } }
 const approve = async id => h.cmd('proposal.approve', await exact(id))
 // Company policy holds the send, the owner decides, and the identical call returns the receipt.
 const send = async (tool, input) => {
  const waiting = await s.answer(tool, input)
  assert.ok(waiting.pending, waiting.text)
  const { shown, result } = await decide(waiting.pending.id, 'approve')
  return { shown, result, receipt: await s.answer(tool, input) }
 }

 const { id: clientId } = await s.call('platter.clients.create', { name: 'Dana Reed', email: 'dana@buyer.example', ...once() })
 // Only an agent that may look clients up learns which one it is.
 assert.ok((await s.refused('record_changed', 'platter.clients.create', { name: 'Dana', email: 'dana@buyer.example', ...once() })).text.includes(clientId))
 const blind = await watch(agent({ scopes: ['clients.write'] })).refused('record_changed', 'platter.clients.create', { name: 'Dana', email: 'dana@buyer.example', ...once() })
 assert.ok(!blind.text.includes(clientId) && !blind.text.includes('dana@'))
 const fields = { clientId, title: 'Member app', scope: 'Booking', depositPercent: 25, packages: package_ }, key = once()
 const { id } = await s.call('platter.drafts.prepare', { ...fields, ...key })
 assert.equal((await s.call('platter.drafts.prepare', { ...fields, ...key })).id, id)
 await approve(id)
 const first = await exact(id)
 // The permission for revised offers never opens a first invitation.
 assert.match((await s.refused('record_changed', 'platter.revisions.inspect', first)).text, /platter\.deliveries\.inspect/)
 const { digest } = await s.call('platter.deliveries.inspect', first)
 await s.refused('record_changed', 'platter.revisions.send', { ...first, digest, ...once() })
 assert.equal((await send('platter.proposals.send', { ...first, digest, ...once() })).result.state, 'executed')

 const buyer = async (action, body) => {
  if (!buyer.cookie) {
   assert.equal((await h.send(link() + '/action?name=code.request', {})).status, 200)
   buyer.code = mail.at(-1).text.match(/\b\d{6}\b/)[0]
   buyer.path = link()
   buyer.cookie = (await h.send(buyer.path + '/action?name=code.verify', { code: buyer.code })).cookie
  }
  return h.send(buyer.path + '/action?name=' + action, body, buyer.cookie)
 }
 assert.equal((await buyer('question.create', { revision: 1, section: 'pricing', text: 'Could it be 1,100?' })).status, 200)
 const questionId = await h.db.prepare('SELECT id FROM p_questions').first('id'), original = await page(), count = mail.length
 const frozen = (await s.refused('record_changed', 'platter.drafts.revise', { ...fields, id, version: first.version + 1, ...once() })).text
 assert.match(frozen, /platter\.offers\.suggest/); assert.match(frozen, /Do not call this again for the same offer/); assert.doesNotMatch(frozen, /current identifiers/)

 // A permission nobody granted stays ungranted, whatever the shared identity row holds.
 const plain = watch(agent({ scopes: selling })), narrow = watch(agent({ scopes: ['proposals.read', 'offers.suggest'] }))
 const reply = { ...await exact(id), questionId, reply: 'We can, without reminders.' }, price = { ...await exact(id), optionId: 'one', price: '1100.00', note: 'They asked twice.' }
 for (const [tool, input] of [['platter.offers.suggest', { ...price, ...once() }], ['platter.offers.suggestions', { id }], ['platter.proposals.changes', {}], ['platter.revisions.inspect', first]]) await plain.refused('insufficient_scope', tool, input)
 assert.match((await narrow.refused('not_permitted', 'platter.offers.suggest', { ...reply, ...once() })).text, /followups\.private\.read/)
 await s.refused('invalid_request', 'platter.offers.suggest', { ...price, questionId, reply: 'Both', ...once() })

 await s.call('platter.offers.suggest', { ...reply, ...once() })
 const suggested = await s.call('platter.offers.suggest', { ...price, ...await exact(id), ...once() })
 assert.deepEqual([suggested.revision, suggested.sentRevision, suggested.state], [2, 1, 'waiting'])
 assert.deepEqual((await s.call('platter.offers.suggestions', { id })).suggestions.map(x => [x.kind, x.state]), [['price', 'waiting'], ['reply', 'waiting']])
 assert.deepEqual((await narrow.call('platter.offers.suggestions', { id })).suggestions.map(x => x.kind), ['price'])
 // A suggested price is no offer. The buyer sees the same page, and neither send accepts it.
 assert.ok(original.includes('1,200.00') && !(await page()).includes('1,100.00') && !(await page()).includes('without reminders'))
 await s.refused('approval_needed', 'platter.revisions.inspect', await exact(id))
 await approve(id)
 const next = await exact(id), step = (await s.call('platter.proposals.overview', {})).open.find(row => row.id === id).next
 // The buyer's open question comes first, and is what the overview names.
 assert.equal(step.step, 'answer_question')
 assert.match((await s.refused('not_permitted', 'platter.deliveries.inspect', next)).text, /platter\.revisions\.send, which need the revisions\.deliver permission/)
 const preview = await s.call('platter.revisions.inspect', next)
 assert.deepEqual([preview.replacesRevision, preview.recipient, preview.approval], [1, 'dana@buyer.example', 'approved'])
 assert.equal(mail.length, count)

 // The provider's answer is lost. The offer is held as uncertain and no repeat mails it again.
 lost = true
 const revised = { ...next, digest: preview.digest, ...once() }, { shown, receipt } = await send('platter.revisions.send', revised)
 lost = false
 assert.deepEqual(shown.summary.amount, { value: 110000, currency: 'USD' })
 // The owner reads what the buyer can sign until they say yes.
 assert.ok(shown.summary.items.some(item => /the client can still sign revision 1/.test(item)) && shown.summary.items.some(item => /^Revision 1, .*USD 1,200\.00$/.test(item)), JSON.stringify(shown.summary.items))
 assert.deepEqual([receipt.value.submission, mail.length], ['uncertain', count + 1])
 await s.answer('platter.revisions.send', revised)
 await s.refused('record_changed', 'platter.revisions.send', { ...revised, ...once() })
 const found = await s.call('platter.deliveries.lookup', { originalKey: revised.idempotency_key })
 assert.deepEqual([found.found, found.submission, found.revision], [true, 'uncertain', 2])
 assert.match(found.next, /platter\.deliveries\.lookup on the original connection/)
 assert.match(found.next, /Do not resend/)
 // Once the offer is another seller's, the agent hears that it may have been sent, never that no send or offer is on record.
 const heldBy = await h.db.prepare('SELECT sales_owner_id FROM p_proposals WHERE id=?').bind(id).first('sales_owner_id'), give = to => h.db.prepare('UPDATE p_proposals SET sales_owner_id=? WHERE id=?').bind(to, id).run()
 await h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES('second','second@studio.example','Second','member','active',?)").bind(Date.now()).run()
 await give('second')
 assert.match((await s.refused('send_not_readable', 'platter.deliveries.lookup', { originalKey: revised.idempotency_key })).text, /"uncertain":true/)
 await give(heldBy)
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(), cron: '*/15 * * * *' })
 assert.equal(mail.length, count + 1)
 assert.ok((await page()).includes('1,100.00'))

 const { changes, more } = await s.call('platter.proposals.changes', {})
 assert.equal(more, false)
 assert.deepEqual(changes.map(c => c.change).sort(), ['approved', 'approved', 'asked', 'revised', 'sent', 'sent'])
 await s.refused('invalid_request', 'platter.proposals.changes', { since: '2026-01-01', cursor: 'c1.0.0.0.0' })

 // The buyer signs, and each signed copy is reported by party.
 buyer.cookie = undefined
 assert.equal((await buyer('accept', { optionId: 'one', name: 'Dana Reed', consent: true, revision: 2 })).status, 200)
 const copies = (await s.call('platter.proposals.engagement', { id })).signedCopies
 assert.deepEqual(copies.map(c => [c.to, c.status, c.form]).sort(), [['buyer', 'accepted', 'attached'], ['firm', 'accepted', 'attached']])

 // Stop holds a revised offer that is already waiting for the company's decision.
 const { id: other } = await s.call('platter.drafts.prepare', { ...fields, title: 'Care plan', ...once() })
 await approve(other)
 const at = await exact(other), sent = await s.call('platter.deliveries.inspect', at)
 await send('platter.proposals.send', { ...at, digest: sent.digest, ...once() })
 const lower = await s.call('platter.offers.suggest', { ...await exact(other), optionId: 'one', price: '900.00', ...once() })
 // The agent hears what the buyer can still sign. Ending that needs a permission of its own, and then nobody can.
 assert.match(lower.clientHas.says, /can still sign revision 1 at its price: .*USD 1,200\.00/); assert.match(lower.clientHas.howToStop, /a person stops signing on the proposal page/)
 await s.refused('insufficient_scope', 'platter.offers.hold', { ...await exact(other), ...once() })
 const holder = watch(agent({ scopes: ['proposals.read', 'offers.hold'] })), stop = { ...await exact(other), ...once() }
 assert.match((await holder.call('platter.proposals.read', { id: other })).clientHas.howToStop, /platter\.offers\.hold/)
 const stopped = await holder.call('platter.offers.hold', stop)
 assert.deepEqual([stopped.stopped, stopped.clientHas.state, (await h.send(link())).status], [true, 'stopped', 410])
 assert.deepEqual(await holder.call('platter.offers.hold', stop), stopped)
 await holder.refused('record_changed', 'platter.offers.hold', { ...await exact(other), ...once() })
 await approve(other)
 const ready = await exact(other), go = (await s.call('platter.proposals.overview', {})).open.find(row => row.id === other).next
 assert.deepEqual([go.step, go.by, go.how], ['send_revision', 'agent', 'Use platter.revisions.inspect, then platter.revisions.send. Where tools/list says the owner’s yes is needed, the send waits for it.'])
 const waiting = await s.answer('platter.revisions.send', { ...ready, digest: (await s.call('platter.revisions.inspect', ready)).digest, ...once() }), before = mail.length
 assert.ok(waiting.pending)
 await h.cmd('agent.stop', { confirm: 'yes' })
 assert.notEqual((await decide(waiting.pending.id, 'approve')).result.state, 'executed')
 assert.ok((await s.answer('platter.offers.suggestions', { id: other })).code)
 assert.equal(mail.length, before)

 for (const text of told) assert.ok(!/\/p\/(copy\/)?[a-f0-9]/.test(text) && !text.includes(buyer.code), 'no private link or code reaches an agent')
})
