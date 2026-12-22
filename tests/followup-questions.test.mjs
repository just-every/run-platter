import assert from 'node:assert/strict'
import test from 'node:test'
import { fields, guard, instant, managerLab, reference, today } from './followup-agent-lab.mjs'

test('FOLLOW-002 built Worker manager finds all 52 waiting proposals across 50 + 6, including a bounce', async t => {
 const { h, client, retained, member, native, read, list, inspect, stale, waiting } = await managerLab(t, ['manager', 'sales'])
 const team = await h.cmd('team.create', { name: 'Private sales' })
 const sales = await member('sales', [team.id]), staff = await member('manager', [team.id])
 const ids = Array.from({ length: 56 }, (_, i) => 'case-' + String(i).padStart(2, '0'))
 for (const [i, id] of ids.entries())
  await retained(id, { ownerId: sales.id, bounce: i < 2, question: i !== 1 && i < 53 })
 const id = ids[1]
 const schedule = action => h.cmd('followup.schedule', { id, action, dueDate: today }, sales.cookie)
 await schedule('Private first action')
 const first = await list(), next = { cursor: first.nextCursor }, second = await list(next)
 assert.deepEqual([first.count, first.rows.length, second.rows.length, second.nextCursor], [56, 50, 6, null])
 assert.deepEqual(await list(next), second)
 const rows = [...first.rows, ...second.rows]
 const queue = await native(staff.cookie)
 assert.deepEqual(rows.map(r => r.id), queue.rows.map(r => r.id))
 assert.deepEqual(first.totals, queue.totals)
 assert.deepEqual(second.totals, first.totals)
 assert.equal(new Set(rows.map(r => r.id)).size, 56)
 const inbox = await waiting(staff.cookie)
 assert.equal(inbox.length, 52)
 assert.equal(rows.filter(r => r.reason === 'question').length, 51)
 assert.deepEqual(rows.filter(r => r.waitingQuestion).map(r => r.id).sort(), inbox.map(q => q.proposal_id).sort())
 assert.deepEqual(rows.slice(0, 2).map(r => [r.id, r.reason, r.waitingQuestion]), [
  ['case-00', 'bounced', true], ['case-01', 'bounced', false],
 ])
 for (const row of rows) {
  assert.equal(row.sentRevision, 1)
  assert.match(row.followupStamp, /^[a-f0-9]{64}$/)
 }
 assert.equal((await inspect(rows[0])).questions[0].text, 'Private question')
 const row = rows[1]
 // limits is said only to an agent that reads one proposal. This key may not answer, so it learns of no floor.
 const { limits, ...read1 } = await inspect(row)
 assert.deepEqual(read1, { ...row, action: 'Private first action', questions: [] })
 assert.deepEqual(limits.packages.map(p => [p.floor.cents, p.lastTold]), [[null, null]])
 const ordinary = await read({ period: 'due' })
 assert.deepEqual(ordinary.rows, first.rows.map(({ waitingQuestion, sentRevision, followupStamp, ...original }) => original))

 // Retain a new question without running the mail-producing question command.
 await h.db.prepare(`INSERT INTO p_questions(id,proposal_id,revision,client_id,client_email,section,text,created_at)
  VALUES('q-new',?,1,?,'buyer@example.test','pricing','Private new question',?)`).bind(id, client, instant).run()
 await stale(first, row)
 const asked = await list(), changed = asked.rows[1]
 assert.equal((await waiting(staff.cookie)).length, 53)
 assert.deepEqual([changed.reason, changed.waitingQuestion, reference(changed)], ['bounced', true, reference(row)])
 assert.equal((await inspect(changed)).questions[0].text, 'Private new question')

 // Same owner, due date, revision, version and millisecond. Only the saved action changed.
 await schedule('Private final action')
 await stale(asked, changed)
 const refreshed = await list(), current = refreshed.rows[1]
 assert.deepEqual({ ...current, followupStamp: changed.followupStamp }, changed)
 assert.equal((await inspect(current)).action, 'Private final action')
 assert.equal((await native(staff.cookie)).rows.find(r => r.id === id).action, 'Private final action')
 assert.equal(await h.db.prepare('SELECT count(DISTINCT occurred_at) AS n FROM p_followup_actions').first('n'), 1)

 // A later-page edit must also invalidate the first continuation. It does
 // not change an unrelated proposal's detail stamp.
 const later = (await list({ cursor: refreshed.nextCursor })).rows[0]
 assert.equal(later.waitingQuestion, true)
 await h.db.prepare("UPDATE p_questions SET text='Private correction' WHERE proposal_id=?").bind(later.id).run()
 await stale(refreshed, later)
 assert.equal((await inspect(current)).action, 'Private final action')
})

test('FOLLOW-004 guarded detail follows sent threads through negotiation, answer ties, edits and acknowledgement', async t => {
 const { h, owner, client, retained, list, inspect, refused, stale, waiting, schedule } = await managerLab(t)
 const id = 'offer'
 await retained(id, { question: true, bounce: true })
 await retained('other')
 await schedule(id, today)
 const page = () => list({ limit: 1 })
 let prior = await page()
 const change = async write => {
  await write()
  await stale(prior, prior.rows[0], 1)
  prior = await page()
  assert.equal(prior.rows[0].id, id)
  return inspect(prior.rows[0])
 }
 const negotiated = await change(() => h.cmd('proposal.negotiate', { id, version: 1, ...fields(client) }))
 assert.deepEqual([negotiated.revision, negotiated.version, negotiated.sentRevision, negotiated.questions[0].revision],
  [2, 2, 1, 1])
 assert.deepEqual([negotiated.scheduled, negotiated.action], [false, null], 'revision 1 action does not carry over')
 for (const mismatch of [{ revision: 1 }, { version: 1 }, { id: 'other' }])
  await refused({ ...guard(negotiated), ...mismatch })
 const current = await change(() => schedule(id, today))
 assert.deepEqual([current.scheduled, current.action], [true, 'Private action'])
 const answer = (key, text, ack) => h.db.prepare(`INSERT INTO p_question_answers
  (id,question_id,text,owner_id,owner_email,source,source_key,created_at,acknowledged_at)
  VALUES(?,'q-offer',?,?,'owner@example.test','app',?,?,?)`).bind(key, text, owner, 'internal-' + key, instant, ack)
 const answered = await change(() => h.db.batch([
  answer('b', 'Private reply B', null), answer('a', 'Private reply A', instant),
 ]))
 assert.deepEqual(answered.questions, [{
  id: 'q-offer', revision: 1, section: 'scope', block_id: null, block_title: null, text: 'Private question',
  created_at: instant, status: 'answered', answers: [
   { id: 'a', text: 'Private reply A', created_at: instant, acknowledged_at: instant },
   { id: 'b', text: 'Private reply B', created_at: instant, acknowledged_at: null },
  ],
 }])
 assert.deepEqual([answered.reason, answered.waitingQuestion], ['bounced', true])
 assert.deepEqual((await waiting()).map(q => q.status), ['answered'])
 // Text-only changes on retained rows leave IDs, counts, timestamps and state unchanged.
 const edited = await change(() => h.db.prepare("UPDATE p_question_answers SET text='Private reply C' WHERE id='b'").run())
 assert.equal(edited.questions[0].answers[1].text, 'Private reply C')
 const corrected = await change(() => h.db.prepare("UPDATE p_questions SET text='Private revision' WHERE id='q-offer'").run())
 assert.equal(corrected.questions[0].text, 'Private revision')
 const two = await change(() => h.db.prepare(`INSERT INTO p_questions
  (id,proposal_id,revision,client_id,client_email,section,text,created_at,block_id,block_title)
  VALUES('q-block',?,1,?,'buyer@example.test','scope','Private block question',?,'part','Private section')`)
  .bind(id, client, instant).run())
 assert.deepEqual(two.questions.map(q => [q.id, q.status, q.block_id, q.block_title]), [
  ['q-block', 'open', 'part', 'Private section'], ['q-offer', 'answered', null, null],
 ])
 const acknowledged = await change(() => h.db.prepare("UPDATE p_question_answers SET acknowledged_at=? WHERE id='b'").bind(instant).run())
 assert.deepEqual(acknowledged.questions, [two.questions[0]])
 assert.equal(acknowledged.waitingQuestion, true)
 assert.deepEqual((await waiting()).map(q => q.id), ['q-block'])
 const removed = await change(() => h.db.prepare("DELETE FROM p_questions WHERE id='q-block'").run())
 assert.deepEqual([removed.waitingQuestion, removed.questions], [false, []])
 assert.deepEqual(await waiting(), [])
 await h.cmd('followup.complete', { id, action: 'Private completion' })
 await stale(prior, prior.rows[0], 1)
 assert.deepEqual((await list()).rows.map(r => r.id), ['other'])
})

test('FOLLOW-002 / FOLLOW-004 a guarded row goes stale after Honolulu midnight, reassignment, folder permissions or a corrected sent revision', async t => {
 await correctedRevision(t)
 const { h, member, owner, retained, schedule, tick, manager, list, inspect, refused, stale, waiting, conflict } = await managerLab(t, ['sales','manager'])
 const team = await h.cmd('team.create', { name: 'Private sales' })
 const sales = await member('sales', [team.id]), staff = await member('manager', [team.id])
 await h.cmd('member.zone', { timeZone: 'Pacific/Honolulu' }, sales.cookie)
 const id = 'assigned'
 await retained(id, { ownerId: sales.id, question: true })
 await retained('extra', { ownerId: sales.id })
 await schedule(id, '2096-03-07', sales.cookie)
 const page = () => list({ limit: 1 })
 const before = await page(), row = before.rows[0]
 assert.deepEqual([row.id, row.ownerToday, row.period, row.timeZone], [id, '2096-03-09', 'overdue', 'Pacific/Honolulu'])
 await tick(instant + 1)
 await stale(before, row, 1)
 const midnight = await page(), later = midnight.rows[0]
 assert.deepEqual([midnight.today, later.ownerToday, later.period], [before.today, today, 'overdue'])
 assert.equal((await inspect(later)).questions.length, 1)
 assert.deepEqual((await waiting(staff.cookie)).map(q => q.proposal_id), [id])
 // No native reassignment command. Retain a new owner without bumping the revision or version.
 await h.db.prepare('UPDATE p_proposals SET sales_owner_id=? WHERE id=?').bind(owner, id).run()
 await stale(midnight, later, 1)
 assert.deepEqual(await waiting(staff.cookie), [])
 assert.equal((await list({ owner: sales.id })).count, 1)
 const reassigned = await page(), current = reassigned.rows[0]
 assert.deepEqual([(await inspect(current)).ownerId, reference(current)], [owner, reference(row)])
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Private folder', teams: [team.id], shareConsent: true })
 await h.cmd('proposal.folder', { ...reference(current), folderId: folder.id, shareConsent: true })
 await conflict({ period: 'due', limit: 1, cursor: reassigned.nextCursor }, manager)
 await h.cmd('followup.schedule', { id, action: 'Private hidden change', dueDate: today })
 const missing = await refused({ ...guard(current), id: 'missing' }, 404)
 assert.deepEqual(await refused(guard(current), 404), missing)
 assert.deepEqual(await refused({ ...guard(current), version: 99 }, 404), missing)
 assert.deepEqual((await list()).rows.map(r => r.id), ['extra'])
 assert.equal((await waiting()).length, 1, 'native owner can still see this question')
 const denied = await h.send('/api/platter/questions', undefined, '', { authorization: 'Bearer ' + manager.token })
 assert.equal(denied.status, 401)
 await h.cmd('team.member', { teamId: team.id, operatorId: owner })
 const visible = (await list()).rows.find(r => r.id === id)
 assert.equal((await inspect(visible)).action, 'Private hidden change')
 await h.cmd('member.set', { operatorId: staff.id, version: 1, role: 'billing', teams: [] })
 assert.equal((await h.send('/api/platter/questions', undefined, staff.cookie)).status, 403)
 await h.cmd('proposal.withdraw', { id, version: 1, reason: 'Private closure', notice: false })
 await refused(guard(visible))
 assert.deepEqual(await waiting(), [])
})

/** A corrected sent revision invalidates the same working revision without relabelling an older question. */
async function correctedRevision(t) {
 const { h, client, retained, list, stale, inspect, waiting } = await managerLab(t)
 const id = 'revised'
 const snapshot = await retained(id, { question: true })
 await retained('other')
 await h.db.prepare(`INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency)
  VALUES(?,2,?,'Private staff',?,'USD')`).bind(id, JSON.stringify({ ...snapshot, revision: 2 }), instant).run()
 await h.cmd('proposal.negotiate', { id, version: 1, ...fields(client) })
 const first = await list({ limit: 1 }), prior = first.rows[0]
 assert.deepEqual([prior.revision, prior.sentRevision, prior.version], [3, 1, 2])
 // Correct only the retained reference to an existing revision. No invitations or mail.
 await h.db.prepare('UPDATE p_proposals SET revision=2,previous_sent_revision=1 WHERE id=?').bind(id).run()
 await stale(first, prior, 1)
 const current = (await list()).rows[0], detail = await inspect(current)
 assert.deepEqual({ ...current, followupStamp: prior.followupStamp, sentRevision: 1, reminders: { ...current.reminders, revision: 1 } }, prior)
 assert.deepEqual([detail.revision, detail.sentRevision, detail.questions[0].revision], [3, 2, 1])
 const native = (await h.state()).proposals.find(p => p.id === id)
 assert.deepEqual([native.revision, native.sentRevision, (await waiting())[0].revision], [3, 2, 1])
}
