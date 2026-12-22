import assert from 'node:assert/strict'
import test from 'node:test'
import { fields, instant, lab, parity, reference, today } from './followup-agent-lab.mjs'

test('FOLLOW-002 built Worker manager finds a missed revision before today and staff resolve it', async t => {
 const { h, client, member, retained, native, schedule, read, call, conflict, tick } = await lab(t, ['manager', 'sales'])
 const team = await h.cmd('team.create', { name: 'Private sales' })
 const manager = await member('manager', [team.id]), seller = await member('sales', [team.id])
 await h.cmd('member.zone', { timeZone: 'Pacific/Honolulu' }, seller.cookie)
 const ownerId = seller.id
 await retained('earlier', { ownerId, created: instant - 86400000, question: true })
 await retained('today', { ownerId, cents: 80000 })
 await retained('later', { ownerId })
 await schedule('today', '2096-03-09', seller.cookie)
 await schedule('later', today, seller.cookie)
 await h.cmd('followup.dismiss', { id: 'earlier', reason: 'Private resolution' }, seller.cookie)
 assert.deepEqual((await read({ period: 'due' })).rows.map(r => r.id), ['today'])
 const changed = await h.cmd('proposal.negotiate', { id: 'earlier', version: 1, ...fields(client) }, seller.cookie)
 assert.deepEqual(reference(changed), { id: 'earlier', revision: 2, version: 2 })

 const queue = await native(manager.cookie)
 await parity(read, queue, 1)
 assert.deepEqual((await read({ period: 'today' })).rows.map(r => r.id), ['today'])
 const first = await read({ period: 'due', limit: 1 })
 assert.equal(first.today, today)
 assert.deepEqual(first.rows, [{ id: 'earlier', revision: 2, version: 2, ownerId, timeZone: 'Pacific/Honolulu',
  ownerToday: '2096-03-09', dueDate: '2096-03-08', period: 'overdue', reason: 'question', scheduled: false,
  engagement: 'unavailable', currency: 'USD', valueCents: 24000,
  reminders: { revision: 1, willSend: false, missing: 'No one authorized reminders for this offer. The buyer’s time zone and a yes are missing.',
   who: 'A person who may send this offer gives both on the proposal, under Email reminders. An agent needs the reminders.schedule permission from the owner.' } }])
 assert.deepEqual(first.totals, [{ currency: 'USD', count: 2, valueCents: 104000 }])
 const next = { period: 'due', limit: 1, cursor: first.nextCursor }
 const second = await read(next)
 assert.deepEqual(second.rows.map(r => [r.id, r.scheduled]), [['today', true]])
 assert.equal(second.nextCursor, null)
 assert.deepEqual(await read(next), second)

 const ref = reference(first.rows[0]), proposal = await read(ref, 'read_proposal')
 assert.deepEqual(reference(proposal), ref)
 assert.deepEqual([proposal.sentRevision, proposal.negotiating, proposal.scope], [1, true, 'Private revised scope'])
 assert.deepEqual(reference((await h.state(manager.cookie)).proposals.find(p => p.id === ref.id)), ref)
 for (const stale of [{ ...ref, revision: 1 }, { ...ref, version: 1 }]) {
  const result = (await call(stale, 'read_proposal')).value.result
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /409/)
 }
 await h.cmd('followup.complete', { id: ref.id, action: 'Private staff log' }, seller.cookie)
 await conflict(next)
 assert.deepEqual((await read({ period: 'due' })).rows.map(r => r.id), ['today'])
 await parity(read, await native(manager.cookie))
 assert.equal((await h.send('/api/platter/questions', undefined, seller.cookie)).value.questions.length, 1)
 const log = (await h.state()).followupActions.find(r => r.kind === 'completed')
 assert.deepEqual([log.actor_id, log.proposal_id, log.revision], [seller.id, 'earlier', 2])
 const beforeMidnight = await read({ owner: ownerId, limit: 1 })
 await tick(instant + 1)
 await conflict({ owner: ownerId, limit: 1, cursor: beforeMidnight.nextCursor })
 const after = await parity(read, await native(manager.cookie), 1)
 assert.deepEqual(after.map(r => [r.id, r.period]), [['today','overdue'],['later','today']])
})

test('FOLLOW-002 built Worker preserves reason precedence, value, send and ID ties across pages', async t => {
 const { h, retained, schedule, read, native, owner } = await lab(t)
 await retained('bounce', { bounce: true, question: true })
 await retained('waiting', { question: true })
 await retained('answered', { question: true, cents: 11000 })
 await retained('acknowledged', { question: true })
 await retained('expiry')
 await retained('highest', { cents: 90000, currency: 'AUD' })
 await retained('alpha', { sent: instant - 5 })
 await retained('zulu', { sent: instant - 5 })
 await retained('first', { sent: instant - 10 })
 await retained('legacy', { ownerId: null })
 await retained('future', { cents: 20000 })
 await schedule('future', '2096-03-11')
 for (const id of ['bounce', 'waiting', 'expiry'])
  await h.cmd('expiry.set', { id, version: 1, mode: 'date', date: '2096-03-13' })
 const answer = (id, proposal, ack) => h.db.prepare(`INSERT INTO p_question_answers
  (id,question_id,text,owner_id,owner_email,source,source_key,created_at,acknowledged_at)
  VALUES(?,?,'Private answer',?,'owner@example.test','app',?,?,?)`).bind(id, 'q-' + proposal, owner, id, instant, ack)
 await h.db.batch([answer('a', 'answered', instant), answer('b', 'answered', null), answer('c', 'acknowledged', instant)])
 const rows = await parity(read, await native(), 3)
 assert.deepEqual(rows.map(r => r.id), ['bounce','answered','waiting','expiry','highest','first','alpha','zulu','acknowledged','legacy','future'])
 assert.deepEqual(rows.map(r => r.reason), ['bounced','question','question','expiring', ...Array(7).fill('unavailable')])
 assert.deepEqual((await read({ period: 'due' })).totals, [
  { currency: 'AUD', count: 1, valueCents: 90000 }, { currency: 'USD', count: 9, valueCents: 91000 },
 ])
 assert.deepEqual((await read({ owner: 'unrecorded' })).rows.map(r => r.id), ['legacy'])
 assert.deepEqual((await read({ period: 'upcoming', owner })).rows.map(r => r.id), ['future'])
 assert.equal((await read({ owner: 'unknown' })).count, 0)
 await h.cmd('followup.complete', { id: 'bounce', action: 'Private call log' })
 assert.ok(!(await read()).rows.some(r => r.id === 'bounce'))
 assert.equal((await h.state()).bounceNotices.find(n => n.proposal_id === 'bounce').closed_at, null)
 await schedule('bounce', today)
 assert.equal((await read()).rows[0].reason, 'bounced')
 await h.cmd('proposal.withdraw', { id: 'bounce', version: 2, notice: false, reason: 'Private withdrawal' })
 assert.ok(!(await read()).rows.some(r => r.id === 'bounce'))
 await parity(read, await native())
})

test('FOLLOW-002 built Worker invalidates paging on earlier work, later edits, withdrawals and a remote midnight', async t => {
 const { h, retained, schedule, read, conflict, native, tick, call, client } = await lab(t)
 await h.cmd('report.time-zone', { timeZone: 'Pacific/Honolulu' })
 await h.cmd('member.zone', { timeZone: 'UTC' })
 for (const id of ['a','b','c']) await retained(id, { ownerId: null, created: instant - 3 * 86400000 })
 await retained('current', { status: 'draft' })
 const options = { limit: 1, period: 'due' }
 const page = async () => ({ ...options, cursor: (await read(options)).nextCursor })
 const before = await page()
 await schedule('c', '2096-03-04')
 await conflict(before)
 assert.deepEqual((await read({ period: 'due' })).rows.map(r => r.id), ['c','a','b','current'])
 const moved = await page()
 await h.cmd('proposal.revise', { id: 'current', version: 1, ...fields(client) })
 await conflict(moved)
 const revised = await page()
 await h.cmd('proposal.withdraw', { id: 'b', version: 1, reason: 'Private withdrawal', notice: false })
 await conflict(revised)
 const stale = (await call({ id: 'b', revision: 1, version: 1 }, 'read_proposal')).value.result
 assert.equal(stale.isError, true)
 assert.match(stale.content[0].text, /409/)
 assert.equal((await read({ id: 'b' }, 'read_proposal')).status, 'withdrawn')
 await retained('tomorrow', { ownerId: null })
 await schedule('tomorrow', today)
 const onlyOverdue = { limit: 1, period: 'overdue' }
 const remote = await read(onlyOverdue), due = await page()
 assert.deepEqual([remote.today, remote.rows[0].ownerToday, remote.count], [today, '2096-03-09', 2])
 assert.deepEqual((await read({ period: 'today' })).rows.map(r => r.id), ['current'])
 await tick(instant + 1)
 await conflict(due)
 // Both old rows are still overdue in the same order and the reader's date
 // is unchanged. The responsible zone alone crossed a day boundary.
 await conflict({ ...onlyOverdue, cursor: remote.nextCursor })
 assert.deepEqual((await read({ period: 'overdue' })).rows.map(r => r.id), ['c','a'])
 const midnight = await parity(read, await native(), 1)
 assert.deepEqual(midnight.map(r => [r.id, r.ownerToday, r.period]), [
  ['c', today, 'overdue'], ['a', today, 'overdue'],
  ['current', today, 'today'], ['tomorrow', today, 'today'],
 ])
 assert.equal(midnight[1].dueDate, '2096-03-06')
 assert.equal(midnight[1].scheduled, false)
})

test('FOLLOW-002 / RENEW-002 built Worker pages distinct reviews of one agreement without reopening sales work', async t => {
 const { h, owner, read, native, retained, conflict } = await lab(t)
 const id = 'agreement'
 const snapshot = await retained(id, { status: 'accepted', cents: 240000 })
 const recurring = ['03-31','04-01'].map(date => ({
  interval: 'monthly', term: 24, startsOn: '2094-' + date, renewalOn: '2096-' + date, label: 'Private fee',
 }))
 snapshot.selection = { optionId: 'one', fees: { firstYearCents: 120000, recurring } }
 await h.db.prepare(`INSERT INTO p_acceptances
  (proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
  VALUES(?,1,?,'Private signer','buyer@example.test','one',240000,60000,?,'Private consent','USD')`)
  .bind(id, JSON.stringify(snapshot), instant).run()
 const terms = async () => (await read({ renewalFrom: '2096-03-31', renewalTo: '2096-04-01' }, 'read_agreement_renewals')).rows[0].terms
 assert.deepEqual((await read()).rows, [])
 assert.deepEqual((await terms()).map(t => t.followup.status), ['not_recorded','not_recorded'])
 const review = (end, renewal) => h.db.prepare(`INSERT INTO p_renewal_followups
  (proposal_id,term_end,renews_on,due_date,action,actor_id,updated_at) VALUES(?,?,?,?,'Private review',?,?)`)
  .bind(id, end, renewal, today, owner, instant)
 await h.db.batch([review('2096-03-31','2096-04-01'), review('2096-03-30','2096-03-31')])
 const reviews = await parity(read, await native(), 1)
 assert.deepEqual(reviews.map(r => [r.id, r.termEnd, r.reason, r.scheduled, r.valueCents]), [
  [id,'2096-03-30','renewal',true,120000], [id,'2096-03-31','renewal',true,120000],
 ])
 assert.deepEqual((await terms()).map(t => t.followup.status), ['open','open'])
 const first = await read({ limit: 1 })
 await h.cmd('notification.renewal.complete', { id, termEnd: reviews[0].termEnd, resolution: 'Private decision' })
 await conflict({ limit: 1, cursor: first.nextCursor })
 assert.deepEqual((await read()).rows, [reviews[1]])
 assert.deepEqual((await terms()).map(t => t.followup.status), ['closed','open'])
})

test('FOLLOW-002 built Worker pages more than a hundred equal cases and binds continuations to filters and grant', async t => {
 const { h, owner, client, read, conflict, issue } = await lab(t)
 const ids = Array.from({ length: 103 }, (_, n) => 'case-' + String(n).padStart(3, '0'))
 const prepared = h.db.prepare(`INSERT INTO p_proposals
  (id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,sales_owner_id)
  VALUES(?,?,'Private title','Private scope',1,1,'draft',2500,?,'Private staff',?,'USD',?)`)
 for (let i = 0; i < ids.length; i += 40)
  await h.db.batch(ids.slice(i,i+40).reverse().map(id => prepared.bind(id, client, JSON.stringify([{ id: 'one', cents: 100, label: 'Private package' }]), instant, owner)))
 const first = await read()
 const second = await read({ cursor: first.nextCursor })
 const last = await read({ cursor: second.nextCursor })
 assert.deepEqual([first.rows.length, second.rows.length, last.rows.length, last.nextCursor], [50,50,3,null])
 assert.deepEqual([first, second, last].flatMap(p => p.rows.map(r => r.id)), ids)
 assert.deepEqual(last.totals, [{ currency: 'USD', count: 103, valueCents: 10300 }])
 assert.deepEqual(await read({ cursor: first.nextCursor }), second)
 const cursor = first.nextCursor
 for (const changed of [{ limit: 100 }, { owner }, { period: 'due' }, { cursor: cursor.replace(/^\d+/, '12') }])
  await conflict({ cursor, ...changed })
 await conflict({ cursor }, await issue())
})
