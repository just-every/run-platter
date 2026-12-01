import assert from 'node:assert/strict'
import { harness } from './harness.mjs'

export async function bulkProposalsHttp() {
 let providerCalls = 0
 const h = await harness({ outboundService: () => { providerCalls++; return new Response(null, {status: 502}) } })
 const at = Date.parse('2030-06-01T12:00:00Z'), minute = 60_000
 const tick = async time => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(time), cron: '*/15 * * * *' })
 const form = (path, values, cookie = h.owner) => h.mf.dispatchFetch(h.origin + path, {
  method: 'POST', redirect: 'manual', headers: { host: new URL(h.origin).host, origin: h.origin, cookie, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
 })
 const member = async email => {
  assert.equal((await h.send('/auth/invite', { email, displayName: 'Proposal staff', role: 'member', returnTo: '/app' }, h.owner)).status, 202)
  return h.signIn(email)
 }
 try {
  assert.equal((await form('/setup', {confirm: 'yes'})).status, 303)
  const staff = await member('staff@studio.example'), other = await member('other@studio.example')
  await tick(at)
  const base = await h.cmd('client.save', { name: 'Seed company', email: 'template@client.example' })
  const source = await h.cmd('proposal.prepare', {
   clientId: base.id, title: 'Renewal for {{Client.Company}}',
   scope: 'New term starts in {{Custom.Term}}.',
   optionOne: 'Renewal', priceOne: '{{Custom.Price}}', optionTwo: 'Extended', priceTwo: '5000', depositPercent: '25',
   variableValues: { 'Custom.Term': 'January', 'Custom.Price': '2400' },
   recipientPlan: [
    { id: 'buyer', name: 'Client signer', email: 'template@client.example', role: 'signer', group: 1 },
    { id: 'owner', name: 'Owner', email: h.auth.OWNER_EMAIL, role: 'countersigner', group: 2 },
   ],
  })
  const template = await h.cmd('template.save', { id: source.id, version: source.version, name: 'Annual renewal', shared: true, shareConsent: true })
  await h.cmd('template.delivery', {
   id: template.id, version: template.version, remindersSource: 'override', expirySource: 'override',
   remindersEnabled: true, reminderDays: [2, 5], expiryDays: 21,
  })
  const rows = []
  for (let i = 1; i <= 40; i++) {
   const email = `account-${i}@client.example`
   await h.cmd('client.save', { name: `Client ${i}`, email })
   rows.push([email, i <= 3 ? '' : '"June, next year"', `${1000 + i}.21`, i === 4 || i === 5 ? '' : `signer-${i}@client.example`].join(','))
  }
  const csv = ['client_email,var:Custom.Term,var:Custom.Price,recipient:buyer', ...rows].join('\r\n')
  const prepare = { templateId: template.id, templateVersion: template.version + 1, paceMinutes: 30, csv }
  assert.equal((await h.send('/api/platter/bulk-proposals', undefined)).status, 401)
  await h.cmd('bulk-proposal.prepare', {...prepare, templateVersion: template.version}, staff, 409)
  const choose = await h.send('/app/bulk-proposals?template='+template.id, undefined, staff)
  assert.equal(choose.status, 200, choose.text)
  assert.match(choose.text, /var:Custom.Price/)
  assert.match(choose.text, /recipient:buyer/)
  const submitted = await form('/app/action?name=bulk-proposal.prepare&returnTo=%2Fapp%2Fbulk-proposals', prepare, staff)
  assert.equal(submitted.status, 303, await submitted.text())
  const path = submitted.headers.get('location'), id = new URL(path, h.origin).searchParams.get('id')
  const review = async () => {
   const response = await h.send('/api/platter/bulk-proposals?id=' + id, undefined, h.owner)
   assert.equal(response.status, 200, response.text)
   return response.value.rows
  }
  const results = await review()
  assert.equal(results.length, 40)
  assert.deepEqual(results.slice(0, 5).map(r => [r.status, r.issue]), [
   ...Array.from({length: 3}, () => ['held', 'Fill variables before sending: Custom.Term']),
   ...Array.from({length: 2}, () => ['held', 'Missing recipient: Client signer']),
  ])
  const ready = results.slice(5)
  assert.ok(ready.every(r => r.status === 'ready' && r.proposal_revision === 1))
  assert.equal(new Set(ready.map(r => r.proposal_id)).size, 35)
  assert.equal((await h.send(path, undefined, other)).status, 404)
  await h.cmd('bulk-proposal.approve', { id, consent: true }, staff, 403)
  await h.cmd('bulk-proposal.approve', { id, consent: false }, h.owner, 400)
  await h.cmd('proposal.send', {id: ready[0].proposal_id, version: 1}, h.owner, 409)
  const displayed = await h.send(path, undefined, h.owner)
  assert.match(displayed.text, /Sample drafts/)
  assert.match(displayed.text, /5 held/)
  assert.match(displayed.text, /signer-6@client\.example/)
  assert.match(displayed.text, /Approve batch and schedule sends/)
  const preview = await h.send('/app/preview/client?id=' + ready[0].proposal_id + '&revision=1', undefined, h.owner)
  assert.equal(preview.status, 200, preview.text)
  assert.match(preview.text, /Renewal for Client 6/)
  assert.match(preview.text, /June, next year/)
  assert.match(preview.text, /1,006\.21/)
  const draft = (await h.state()).proposals.find(p => p.id === ready[0].proposal_id)
  assert.equal(draft.expiry.days, 21)
  assert.deepEqual(draft.deliveryDefaults.reminderDays, [2, 5])
  assert.deepEqual(JSON.parse(draft.recipient_plan).map(r => [r.email, r.group]), [
   ['signer-6@client.example', 1], [h.auth.OWNER_EMAIL, 2],
  ])
  const mail = async () => (await h.db.prepare("SELECT proposal_id,recipient,body,status FROM p_mail WHERE requires_approval=1 ORDER BY rowid").all()).results
  await tick(at + 15 * minute)
  assert.deepEqual(await mail(), [])
  const approved = await form('/app/action?name=bulk-proposal.approve&returnTo='+encodeURIComponent(path), {id, consent: 'yes'})
  assert.equal(approved.status, 303, await approved.text())
  await h.cmd('bulk-proposal.approve', {id, consent: true}, h.owner, 409)
  assert.deepEqual(await mail(), [], 'approval schedules delivery for the worker')
  const first = at + 30 * minute
  await Promise.all([tick(first), tick(first)])
  assert.equal((await mail()).length, 2)
  await h.restart()
  await tick(first)
  await tick(first + 15 * minute)
  assert.equal((await mail()).length, 2, 'restart and early ticks cannot duplicate or accelerate invitations')
  const resumed = first + 90 * minute
  for (let i = 1; i < 35; i++) {
   const due = resumed + (i - 1) * 30 * minute
   await tick(due)
   assert.equal((await mail()).length, 2 * (i + 1))
  }
  await h.restart()
  await tick(resumed + 34 * 30 * minute)
  const final = await review(), captured = await mail()
  assert.deepEqual(final.slice(0, 5), results.slice(0, 5))
  for (const [i, row] of final.slice(5).entries()) {
   assert.equal(row.status, 'sent')
   assert.equal(row.sent_at, i === 0 ? first : resumed + (i - 1) * 30 * minute)
   assert.deepEqual(row.deliveries, ['local', 'local'])
   assert.deepEqual(captured.filter(m => m.proposal_id === row.proposal_id).map(m => m.recipient), [
    `signer-${i + 6}@client.example`, h.auth.OWNER_EMAIL,
   ])
  }
  const links = captured.map(m => new URL(m.body.match(/https?:\/\/\S+/)[0]).pathname)
  assert.equal(new Set(links).size, 70)
  assert.equal((await h.send(links[0])).status, 200)
  const sent = await h.send('/app/proposal?id='+ready[0].proposal_id, undefined, h.owner)
  assert.match(sent.text, /Invitation email history/)
  assert.match(sent.text, /signer-6@client.example/)
  assert.equal(providerCalls, 0)
 } finally { await h.close() }
}

export async function bulkApprovalChanges() {
 const h = await harness()
 try {
  const client = await h.cmd('client.save', {name: 'First', email: 'first@client.example'})
  await h.cmd('client.save', {name: 'Second', email: 'second@client.example'})
  const fields = {clientId: client.id, title: 'Retainer', scope: 'Six months', optionOne: 'Base', priceOne: '1200', optionTwo: 'Plus', priceTwo: '2300', depositPercent: '25'}
  const source = await h.cmd('proposal.prepare', fields)
  const template = await h.cmd('template.save', {id: source.id, version: source.version, name: 'Retainer'})
  const at = Date.parse('2030-06-01T12:00:00Z')
  const tick = async time => (await h.mf.getWorker()).scheduled({scheduledTime: new Date(time), cron: '*/15 * * * *'})
  const review = async id => (await h.send('/api/platter/bulk-proposals?id='+id, undefined, h.owner)).value.rows
  const prepare = () => h.cmd('bulk-proposal.prepare', {templateId: template.id, templateVersion: 1, paceMinutes: 15, csv: 'client_email\nfirst@client.example\nsecond@client.example'})
  await tick(at)
  const first = await prepare(), rows = await review(first.id)
  await h.cmd('bulk-proposal.approve', {id: first.id, consent: true})
  await h.cmd('proposal.revise', {...fields, id: rows[0].proposal_id, version: 1, title: 'Changed retainer'})
  await tick(at + 15 * 60_000)
  let current = await review(first.id)
  assert.equal(current[0].status, 'held')
  assert.match(current[0].issue, /Draft changed/)
  await tick(at + 30 * 60_000)
  current = await review(first.id)
  assert.equal(current[1].status, 'sent')
  assert.deepEqual(current[1].deliveries, ['local'])
  assert.deepEqual((await h.state()).outbox.map(mail => mail.recipient), ['second@client.example'])
  const later = await prepare()
  await h.cmd('bulk-proposal.approve', {id: later.id, consent: true})
  await h.cmd('approval.policy', {version: 0, required: false, defaultRole: 'owner'})
  await tick(at + 45 * 60_000)
  assert.ok((await review(later.id)).every(row => row.status === 'held' && /approval policy changed/.test(row.issue)))
  assert.equal((await h.state()).outbox.length, 1)
 } finally { await h.close() }
}
