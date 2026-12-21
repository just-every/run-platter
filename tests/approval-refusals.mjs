import assert from 'node:assert/strict'
import { harness } from './harness.mjs'

const tables = [
 'p_approval_policy', 'p_approval_rules', 'p_proposals', 'p_revisions', 'p_approvals', 'p_approval_decisions',
 'p_mail', 'p_audit', 'p_collaborators', 'p_personal_templates', 'p_agent_keys', 'p_expiry', 'p_workspace_defaults',
]

async function snapshot(h) {
 const stored = await Promise.all(tables.map(async table =>
  (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
 const { approvalSettings, proposals, revisions, followups } = await h.state()
 // The Worker derives followups.today and every preview from the same logicalNow.
 // This fixture keeps the owner and installation in UTC, even when sellers move zones.
 assert.equal(followups.timeZone, 'UTC')
 return { stored, today: followups.today, visible: { approvalSettings, proposals, revisions } }
}

function plusDays(day, days) {
 const date = new Date(day + 'T00:00:00Z')
 date.setUTCDate(date.getUTCDate() + days)
 return date.toISOString().slice(0, 10)
}

function assertVisibleUnchanged(before, after) {
 assert.ok(after.today === before.today || after.today === plusDays(before.today, 1))
 const proposals = before.visible.proposals.map(p => {
  const { deliveryPreview: preview, expiry } = p
  assert.equal(preview.provisional, ['draft', 'approved'].includes(p.status) || Boolean(p.negotiating))
  if (!preview.provisional || expiry.mode !== 'days') return p
  assert.equal(preview.timeZone, 'UTC')
  assert.ok(Number.isInteger(expiry.days) && expiry.days > 0)
  assert.equal(preview.expiryDate, plusDays(before.today, expiry.days))
  if (after.today === before.today) return p
  // Only the assumed send day advances. Keep the original proposal's copied policy.
  return { ...p, deliveryPreview: { ...preview, expiryDate: plusDays(after.today, expiry.days) } }
 })
 assert.deepEqual(after.visible, { ...before.visible, proposals },
  'the complete owner-visible policy, proposals and decisions are unchanged')
}

export async function unchangedApprovalState(h, fn) {
 const before = await snapshot(h)
 await fn()
 const after = await snapshot(h)
 assert.deepEqual(after.stored, before.stored, 'refusal writes neither business state nor audit or mail')
 assertVisibleUnchanged(before, after)
 return { before, after }
}

export async function approvalMidnight(t) {
 let outbound = 0
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => { outbound++; assert.fail('Unexpected outbound request') } })
 t.after(async () => { await h.close(); assert.equal(outbound, 0) })
 const tick = async iso => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(iso), cron: '*/15 * * * *' })
 const { id: clientId } = await h.cmd('client.save', { name: 'Synthetic buyer', email: 'buyer@example.test' })
 await h.cmd('workspace.defaults', { version: 0, expiryDays: 30 })
 const grant = await h.cmd('agent.create', { label: 'Synthetic assistant', scopes: ['proposals.read', 'proposals.write'] })
 const agent = (name, input) => h.send('/api/platter/agent/command', { name, input }, '', { authorization: 'Bearer ' + grant.token })
 const draft = await agent('proposal.prepare', { clientId, title: 'Synthetic draft', scope: 'One hour',
  optionOne: 'Single', priceOne: '100', optionTwo: 'Double', priceTwo: '200', depositPercent: 25 })
 assert.equal(draft.status, 200)
 const { id, version, revision } = draft.value
 await tick('2098-12-20T23:59:59Z')
 const { before, after } = await unchangedApprovalState(h, async () => {
  assert.equal((await agent('proposal.approve', { id, version, revision })).status, 403)
  await h.cmd('proposal.send', { id, version }, h.owner, 409)
  await tick('2098-12-21T00:00:01Z')
 })
 for (const [read, day, expiry] of [[before, '2098-12-20', '2099-01-19'], [after, '2098-12-21', '2099-01-20']]) {
  const p = read.visible.proposals.find(row => row.id === id)
  assert.deepEqual([read.today, p.expiry.mode, p.expiry.days, p.expiry.date], [day, 'days', 30, null])
  assert.deepEqual(p.deliveryPreview, { provisional: true, timeZone: 'UTC', expiryDate: expiry, reminders: [] })
 }

 // A stale preview and a genuine owner decision must each trip the refusal guard.
 assert.throws(() => assertVisibleUnchanged(before, { ...after, visible: before.visible }), /owner-visible/)
 await assert.rejects(() => unchangedApprovalState(h, () => h.cmd('proposal.approve', { id, version, revision })),
  /refusal writes neither business state nor audit or mail/)
 const approved = await snapshot(h)
 assert.equal(approved.visible.proposals.find(p => p.id === id).approval.complete, true)
 assert.throws(() => assertVisibleUnchanged(before, approved), /owner-visible/)
}
