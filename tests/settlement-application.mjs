import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { agent, persistentWorker } from './settlement-journey.mjs'
import { allocationAgreement, receiptInput } from './payment-allocation-fixture.mjs'

const offer = {
 packages: [{ id: 'main', label: 'Delivery', price: '2400' }], depositPercent: '25',
 paymentTerms: { netDays: 15, milestones: [{ label: 'Synthetic private wording', percent: 100, date: '2099-01-01' }] },
}
const record = (id, amount = '600') => ({ ...receiptInput(id, 'wire', amount), receivedOn: '2020-01-01' })
const reversal = (id, paymentId, amount) => ({
 id, paymentId, requestId: crypto.randomUUID(), currency: 'USD', revision: 1, amount,
 reversedOn: '2020-01-02', reason: 'Synthetic private return note', consent: true,
})
const issue = (h, scope = 'settlements.read') => h.cmd('agent.create', { label: 'Lab reader', scopes: [scope] })
const amounts = x => [x.appliedCents, x.reversedCents, x.netCents]
const balances = row => [row.depositShortfallCents, row.application.remainingDepositCents, row.application.unappliedCents]
const exact = async (h, grant, id) => {
 const { agreements } = await agent(h, grant).read(id)
 assert.deepEqual(agreements.map(a => a.id), [id])
 return agreements[0]
}

async function allocation(h, id, paymentId, amount, kind) {
 const native = await h.state(), schedule = native.paymentSchedules.find(s => s.proposalId === id)
 const row = kind === 'deposit' ? schedule.deposit : schedule.rows[0]
 assert.equal(row.kind, kind)
 return {
  id, paymentId, amount, revision: schedule.revision, currency: schedule.currency, consent: true,
  requestId: 'private_request_' + crypto.randomUUID(), agreementHash: schedule.agreementHash,
  rowIndex: row.index, rowHash: row.rowHash, remainingCents: row.remainingCents,
  paymentVersion: native.paymentRecords.find(r => r.id === paymentId).version,
 }
}

async function nativeMatch(h, grant, id, cookie) {
 const row = await exact(h, grant, id), { application } = row
 assert.equal(application.currency, row.currency)
 const native = await h.state(cookie), schedule = native.paymentSchedules.find(r => r.proposalId === id)
 const allocations = native.paymentAllocations.filter(x => x.proposal_id === id)
 const projected = allocations.map(x => ({
  allocationRef: x.allocationRef, obligationRef: x.obligationRef, receiptId: x.payment_id,
  appliedCents: x.cents, reversedCents: x.reversedCents, netCents: x.netCents,
 }))
 assert.deepEqual(application.allocations, projected)
 assert.equal(new Set(projected.map(x => x.allocationRef)).size, allocations.length)
 assert.deepEqual(application.obligations, [schedule.deposit, ...schedule.rows].map(x => ({
  kind: x.kind, amountCents: x.amountCents, rowIndex: x.index, obligationRef: x.obligationRef,
  appliedCents: x.allocatedCents, reversedCents: x.reversedCents, netCents: x.netCents, remainingCents: x.netRemainingCents,
 })))
 for (const x of allocations) {
  assert.ok(x.allocationRef && x.allocationRef !== x.id)
  assert.equal(application.obligations[x.row_index].obligationRef, x.obligationRef)
  assert.ok(row.receipts.some(r => r.id === x.payment_id))
  assert.ok(!JSON.stringify(row).includes(x.id))
 }
 assert.doesNotMatch(JSON.stringify(row), /row_hash|rowHash|row_json|request_json|agreementHash|allocated_by|private_request|snapshot|note/i)
 return row
}

export async function applicationJourney(t) {
 const mail = []
 const restart = await persistentWorker(t, async request => {
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  mail.push(await request.json())
  return Response.json({ id: 'synthetic-mail-' + mail.length })
 }, { origin: 'https://platter.example', cf: false,
  auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID() } })
 let h = await restart()
 const email = 'billing@example.test'
 assert.equal((await h.send('/auth/invite', { email, displayName: 'Billing', role: 'member' }, h.owner)).status, 202)
 assert.equal((await h.send('/auth/magic-link', { email })).status, 202)
 const link = mail.findLast(m => m.to.includes(email)).text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
 const signedIn = await h.send('/auth/confirm', { token: new URL(link).searchParams.get('token') })
 assert.equal(signedIn.status, 303)
 const billing = signedIn.cookie, operatorId = (await h.state(billing)).actor.id
 await h.cmd('member.set', { operatorId, version: 0, role: 'billing', teams: [] })
 const { id, clientId, path, cookie } = await allocationAgreement(h, offer)
 const sibling = await allocationAgreement(h, { ...offer, clientId })
 const finance = await issue(h), reader = await issue(h, 'proposals.read')
 const sent = mail.length
 const receipt = await h.cmd('payment.record', record(id), billing)
 const check = () => nativeMatch(h, finance, id, billing)
 const unassigned = await check()
 assert.deepEqual(balances(unassigned), [0,60000,60000])
 const milestone = await allocation(h, id, receipt.id, '600', 'milestone')
 await h.cmd('payment.allocate', milestone, billing)
 const first = await check()
 assert.deepEqual([first.currency, first.totalCents, first.depositCents, first.netReceivedCents, first.outstandingCents],
  ['USD',240000,60000,60000,180000])
 assert.deepEqual(balances(first), [0,60000,0])
 assert.deepEqual(first.application.obligations.map(amounts), [[0,0,0],[60000,0,60000]])
 assert.deepEqual(first.application.limits, [])
 const [entry] = first.application.allocations
 assert.equal(entry.receiptId, receipt.id)
 assert.equal(entry.obligationRef, first.application.obligations[1].obligationRef)
 const other = await h.cmd('payment.record', record(sibling.id), billing)
 const deposit = await allocation(h, sibling.id, other.id, '600', 'deposit')
 const refuse = (changes, status = 409) => h.cmd('payment.allocate', { ...deposit, ...changes }, billing, status)
 await refuse({ consent: false }, 400)
 for (const change of [{ amount: '600.01' }, { paymentId: receipt.id }, { agreementHash: milestone.agreementHash },
  { rowHash: milestone.rowHash }, { paymentVersion: 2 }, { currency: 'AUD' }, { rowIndex: null }]) await refuse(change)
 const denied = await h.send('/api/platter/agent/command', { name: 'payment.allocate', input: deposit }, '',
  { authorization: 'Bearer ' + finance.token })
 assert.equal(denied.status, 403)
 const recorded = await h.cmd('payment.allocate', deposit, billing)
 assert.deepEqual(await h.cmd('payment.allocate', deposit, billing), recorded)
 await refuse({ amount: '599' })
 const second = await nativeMatch(h, finance, sibling.id, billing)
 assert.deepEqual(balances(second), [0,0,0])
 assert.deepEqual(second.application.obligations.map(amounts), [[60000,0,60000],[0,0,0]])
 assert.equal(second.netReceivedCents, first.netReceivedCents)
 assert.notEqual(second.application.obligations[0].obligationRef, first.application.obligations[0].obligationRef)
 assert.deepEqual(await check(), first)

 const { call, tool, read } = agent(h, finance)
 const previous = async () => Promise.all(['p_payment_records','p_payment_allocations','p_refunds','p_acceptances',
  'p_proposals','p_invoices'].map(async table => (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
 const before = await previous()
 const bulk = await read()
 assert.ok(bulk.agreements.every(a => !('application' in a)))
 assert.deepEqual(bulk.totals.map(t => [t.count, t.netReceivedCents, t.depositShortfallCents]), [[2,120000,0]])
 const period = await tool('read_settlements', { id, receivedFrom: '2020-01-02' })
 assert.deepEqual(period.agreements, [first])
 assert.equal(period.period.totals[0].netReceivedCents, 0)
 assert.match((await call('read_settlements', { id }, reader)).value.result.content[0].text, /403/)
 const context = await h.send('/api/platter/agent/context', undefined, '', { authorization: 'Bearer ' + reader.token })
 const client = await h.send(path + '/data.json', undefined, cookie)
 assert.deepEqual([context.status, client.status], [200,200])
 for (const r of [bulk, await agent(h, reader).tool('read_proposal', { id }), context.value, client.value]) {
  assert.doesNotMatch(JSON.stringify(r), /allocationRef|obligationRef|remainingDepositCents|private_request/)
 }
 assert.deepEqual(await previous(), before)
 h = await restart()
 assert.deepEqual(await check(), first)
 assert.deepEqual(await h.cmd('payment.allocate', deposit, billing), recorded)
 const returned = reversal(sibling.id, other.id, '100')
 await h.cmd('payment.reverse', returned, billing)
 await h.cmd('payment.reverse', returned, billing)
 const after = await nativeMatch(h, finance, sibling.id, billing)
 assert.deepEqual(balances(after), [10000,10000,0])
 assert.deepEqual(after.application.allocations.map(amounts), [[60000,10000,50000]])
 assert.equal(after.application.allocations[0].allocationRef, second.application.allocations[0].allocationRef)
 assert.deepEqual(await check(), first)

 // Same ID, revision, currency and net receipts. Only the surviving
 // application changes. A return does not delete the milestone allocation.
 await h.cmd('payment.reverse', reversal(id, receipt.id, '600'), billing)
 const replacementReceipt = await h.cmd('payment.record', record(id), billing)
 await h.cmd('payment.allocate', await allocation(h, id, replacementReceipt.id, '600', 'deposit'), billing)
 const replaced = await check()
 for (const field of ['id','revision','currency','acceptedAt','depositShortfallCents','netReceivedCents','outstandingCents'])
  assert.equal(replaced[field], first[field], field)
 assert.deepEqual(balances(replaced), [0,0,0])
 assert.deepEqual(replaced.application.obligations.map(amounts), [[60000,0,60000],[60000,60000,0]])
 assert.equal(replaced.application.allocations[0].allocationRef, entry.allocationRef)
 assert.deepEqual(replaced.application.obligations.map(x => x.obligationRef), first.application.obligations.map(x => x.obligationRef))

 await h.cmd('member.set', { operatorId, version: 1, role: 'sales', teams: [] })
 const reduced = await h.state(billing)
 assert.deepEqual([reduced.paymentSchedules, reduced.paymentAllocations], [[],[]])
 await h.cmd('payment.allocate', deposit, billing, 403)
 const team = await h.cmd('team.create', { name: 'Separate team' })
 const folder = await h.cmd('folder.save', { kind: 'proposal', name: 'Restricted', teams: [team.id], shareConsent: true })
 const { version } = (await h.state()).proposals.find(p => p.id === id)
 await h.cmd('proposal.folder', { id, folderId: folder.id, version, shareConsent: true })
 const rpc = (id, grant = finance) => agent(h, grant).call('read_settlements', { id })
 const hidden = (await rpc(id)).value.result
 assert.equal(hidden.isError, true)
 assert.deepEqual(hidden, (await rpc(crypto.randomUUID())).value.result)
 assert.deepEqual(await exact(h, finance, sibling.id), after)
 await h.cmd('agent.revoke', { id: finance.id })
 assert.equal((await rpc(sibling.id)).status, 401)
 const replacement = await issue(h)
 await h.cmd('agent.stop', { confirm: true })
 assert.equal((await rpc(sibling.id, replacement)).status, 401)
 assert.equal(mail.length, sent)
}

export async function splitReturns(t) {
 const h = await harness({ entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false,
  outboundService: () => assert.fail('Unexpected outbound request') })
 t.after(() => h.close())
 const finance = await issue(h), { id } = await allocationAgreement(h, offer)
 const check = () => nativeMatch(h, finance, id)
 const first = await h.cmd('payment.record', record(id, '200.01'))
 const second = await h.cmd('payment.record', record(id, '599.99'))
 // Submit the signed-in deposit form using its real hidden fields.
 const setup = await h.mf.dispatchFetch(h.origin + '/setup', {
  method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
 })
 assert.equal(setup.status, 303)
 const page = await h.send('/app/proposal?id=' + id, undefined, h.owner)
 assert.equal(page.status, 200)
 const article = page.text.match(/<article data-payment-deposit="0">.*?<\/article>/s)[0]
 assert.doesNotMatch(article, /payment\.invoice|payment\.accounting|milestone-complete/)
 const form = article.match(/<form [^>]*name=payment\.allocate[^>]*>.*?<\/form>/s)[0]
 const fields = Object.fromEntries([...form.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(([, k, v]) => [k, v]))
 const saved = await h.mf.dispatchFetch(h.origin + form.match(/action="([^"]+)"/)[1].replaceAll('&amp;', '&'), {
  method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ ...fields, paymentId: first.id, amount: '200.01', consent: 'yes' }),
 })
 assert.equal(saved.status, 200)
 assert.ok((await saved.text()).includes('Deposit · partially paid'))
 assert.deepEqual(balances(await check()), [0,39999,59999])
 const deposit = await allocation(h, id, second.id, '399.99', 'deposit')
 await h.cmd('payment.allocate', deposit)
 assert.deepEqual(balances(await check()), [0,0,20000])
 await h.cmd('payment.allocate', await allocation(h, id, second.id, '200', 'milestone'))
 const split = await check()
 assert.deepEqual(balances(split), [0,0,0])
 assert.deepEqual(split.application.obligations.map(amounts), [[60000,0,60000],[20000,0,20000]])
 assert.deepEqual(split.application.allocations.map(amounts), [[20001,0,20001],[39999,0,39999],[20000,0,20000]])
 await h.cmd('payment.reverse', reversal(id, first.id, '100'))
 const partial = await check()
 assert.deepEqual(balances(partial), [0,10000,0])
 assert.deepEqual(partial.application.obligations.map(amounts), [[60000,10000,50000],[20000,0,20000]])
 await h.cmd('payment.reverse', reversal(id, second.id, '99.99'))
 const ambiguous = await check()
 assert.deepEqual(balances(ambiguous), [0,null,0])
 assert.deepEqual(ambiguous.application.limits, ['unattributed_return'])
 assert.deepEqual(ambiguous.application.obligations.map(amounts), [[60000,null,null],[20000,null,null]])
 assert.deepEqual(ambiguous.application.allocations.map(amounts), [[20001,10000,10001],[39999,null,null],[20000,null,null]])
 assert.deepEqual(amounts(ambiguous.application.receipts.find(r => r.receiptId === second.id)), [59999,9999,50000])
 await h.cmd('payment.reverse', reversal(id, second.id, '500'))
 const full = await check()
 assert.equal(full.netReceivedCents, 10001)
 assert.deepEqual(balances(full), [49999,49999,0])
 assert.deepEqual(full.application.limits, [])
 assert.deepEqual(full.application.obligations.map(amounts), [[60000,49999,10001],[20000,20000,0]])
 assert.deepEqual(full.application.allocations.map(amounts), [[20001,10000,10001],[39999,39999,0],[20000,20000,0]])
 assert.deepEqual(full.application.allocations.map(x => x.allocationRef), split.application.allocations.map(x => x.allocationRef))
}
