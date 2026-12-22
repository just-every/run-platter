import assert from 'node:assert/strict'
import test from 'node:test'
import { instant, lab } from './followup-agent-lab.mjs'
import { allocationAgreement, completeEventInput } from './payment-allocation-fixture.mjs'
import { configureTaxes, taxRequest } from './taxes-fixture.mjs'

const grants = ['proposals.read', 'settlements.read', 'payments.record']
const day = 86400000
const counts = async h => (await h.db.batch(['p_payment_records', 'p_payment_allocations', 'p_refunds'].map(t => h.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`)))).map(r => r.results[0].n)

async function desk(t) {
 const { h, issue, call, read, tick } = await lab(t), key = await issue(grants)
 const run = (name, args) => read(args, 'platter.' + name, key)
 const refused = async (name, args, message, grant = key) => {
  const before = await counts(h), { value } = await call(args, 'platter.' + name, grant)
  assert.match(value.error?.message ?? value.result.content[0].text, message)
  assert.ok(value.error || value.result.isError)
  assert.deepEqual(await counts(h), before)
 }
 const statuses = async id => (await run('billing.read', { id })).obligations.map(o => [o.amount, o.remainingCents, o.status])
 return { h, issue, call, tick, key, run, refused, statuses }
}

test('PAY-007 / PAY-008 an agent bills exactly what was signed and records received and returned money once', async t => {
 const { h, issue, call, tick, key, run, refused, statuses } = await desk(t)
 const { id } = await allocationAgreement(h, { packages: [{ id: 'main', label: 'Sign', price: '7250.50' }], depositPercent: '30', paymentTerms: { netDays: 15,
  milestones: [{ label: 'Fabrication', date: '2096-03-11', percent: 60 }, { label: 'Fitting', event: 'Sign fitted', percent: 40 }] } })
 const bill = await run('billing.read', { id }), [deposit, fabrication, fitting] = bill.obligations
 assert.deepEqual(bill.obligations.map(o => [o.label, o.amount, o.issueOn, o.dueOn, o.status]), [
  ['Deposit', '2175.15', '2096-03-10', '2096-03-10', 'due'],
  ['Fabrication', '3045.21', '2096-03-11', '2096-03-26', 'upcoming'],
  ['Fitting', '2030.14', null, null, 'waiting_for_event'],
 ])
 assert.equal(bill.obligations.reduce((n, o) => n + o.amountCents, 0), 725050)
 assert.deepEqual([bill.bought.option, bill.tax.includedCents, bill.dueCents], ['Sign', 0, 217515])

 // One day later the unpaid deposit is late and no money has been invented.
 await tick(instant + day)
 assert.deepEqual((await run('billing.read', { show: 'late' })).agreements.map(a => [a.id, a.lateCents, a.dueCents]), [[id, 217515, 304521]])
 const paid = { id, revision: 1, currency: 'USD', paymentId: 'bt-101', amountCents: 217515, method: 'wire', reference: 'WIRE-1', receivedOn: '2096-03-11', obligationRef: deposit.obligationRef }
 await refused('payments.record', { ...paid, revision: 2 }, /revision 1/)
 await refused('payments.record', { ...paid, receivedOn: '2096-03-12' }, /up to today/)
 await refused('payments.record', { ...paid, method: 'card' }, /Invalid method/)
 await refused('payments.record', { ...paid, obligationRef: 'other/1/USD/0' }, /another agreement/)
 await refused('payments.record', paid, /Unknown tool|403/, await issue(['proposals.read', 'settlements.read']))

 // Retries at once, later, and under another key are one receipt.
 const together = await Promise.all([paid, paid, paid].map(args => call(args, 'platter.payments.record', key)))
 assert.ok(together.some(r => !r.value.result.isError))
 const again = await run('payments.record', paid)
 assert.deepEqual([again.alreadyRecorded, again.appliedCents], [true, 217515])
 assert.deepEqual(await counts(h), [1, 1, 0])
 await refused('payments.record', { ...paid, amountCents: 100 }, /different receipt/)
 await refused('payments.record', { ...paid, paymentId: 'bt-102' }, /Already recorded\? bt-101 .*separate: true/)
 assert.equal((await run('billing.read', { show: 'late' })).agreements.length, 0)

 // One payment for two amounts waits for the owner's own statement that the work is done.
 const rest = { ...paid, paymentId: 'bt-103', amountCents: 507535, method: 'ach_credit', reference: 'ACH-2' }
 assert.equal((await run('payments.record', { ...rest, obligationRef: fabrication.obligationRef })).appliedCents, 304521)
 const held = await run('payments.record', { ...rest, obligationRef: fitting.obligationRef })
 assert.equal(held.appliedCents, 0)
 assert.match(held.why, /owner has not recorded “Sign fitted”/)
 const event = (await h.state()).paymentSchedules.find(s => s.proposalId === id).rows.find(r => r.event)
 await h.cmd('payment.milestone-complete', { ...await completeEventInput(h, id), rowIndex: event.index, rowHash: event.rowHash, completedOn: '2096-03-11' })
 assert.equal((await run('payments.record', { ...rest, obligationRef: fitting.obligationRef })).appliedCents, 203014)
 assert.deepEqual((await statuses(id)).map(o => o[2]), ['paid', 'paid', 'paid'])

 // Returned money reopens its own amount. It is never reported as late.
 const back = { id, revision: 1, currency: 'USD', returnId: 'rf-1', paymentId: 'bt-101', amountCents: 217515, reason: 'Job reduced', returnedOn: '2096-03-11' }
 await refused('payments.return', { ...back, paymentId: 'bt-999' }, /Record the payment first/)
 await run('payments.return', back)
 assert.equal((await run('payments.return', back)).alreadyRecorded, true)
 await refused('payments.return', { ...back, returnId: 'rf-2' }, /Already recorded\? Return rf-1/)
 await tick(instant + 40 * day)
 assert.deepEqual(await statuses(id), [['2175.15', 217515, 'returned'], ['3045.21', 0, 'paid'], ['2030.14', 0, 'paid']])
 const closed = await run('billing.read', { id })
 assert.deepEqual([closed.lateCents, closed.returnedOpenCents, closed.payments.length, closed.payments[0].returns.length], [0, 217515, 2, 1])
 // The money page and the settlement read show the same receipts, and the audit names the key.
 const records = (await h.state()).paymentRecords.filter(r => r.proposal_id === id)
 assert.deepEqual(records.map(r => [r.cents, r.reference]), [[217515, 'WIRE-1'], [507535, 'ACH-2']])
 const audit = (await h.db.prepare("SELECT action,COUNT(*) AS n FROM p_audit WHERE actor_id=? AND action IN ('payment.record','payment.reverse') GROUP BY action ORDER BY action").bind('agent:' + key.id).all()).results
 assert.deepEqual(audit.map(r => [r.action, r.n]), [['payment.record', 2], ['payment.reverse', 1]])

 await h.cmd('agent.revoke', { id: key.id })
 assert.equal((await call(paid, 'platter.payments.record', key)).status, 401)
 assert.deepEqual(await counts(h), [2, 3, 1])
})

test('PAY-008 tax and undated balances reach billing without a guessed date or a second tax', async t => {
 const { h, run, statuses } = await desk(t)
 await configureTaxes(h.cmd)
 const { id } = await allocationAgreement(h, { packages: [{ id: 'main', label: 'Sign', price: '0' }], depositPercent: '50', paymentTerms: undefined, tax: taxRequest(),
  pricingTables: [{ optionId: 'main', name: 'Work', lines: [{ name: 'Sign', quantity: '1', unit: 'each', unitPrice: '1000', taxable: true, taxCode: 'service' }] }] })
 const bill = await run('billing.read', { id })
 assert.deepEqual([bill.totalCents, bill.tax.includedCents], [108250, 8250])
 assert.match(bill.tax.note, /Do not add tax again/)
 assert.deepEqual(bill.obligations.map(o => [o.amount, o.status]), [['541.25', 'due'], ['541.25', 'no_agreed_date']])
 const paid = await run('payments.record', { id, revision: 1, currency: 'USD', paymentId: 'bt-1', amountCents: 54125, method: 'check', reference: '1001', receivedOn: '2096-03-10', obligationRef: bill.obligations[0].obligationRef })
 assert.equal(paid.appliedCents, 0)
 assert.match(paid.why, /counts toward the whole agreement/)
 assert.deepEqual(await statuses(id), [['541.25', 0, 'paid'], ['541.25', 54125, 'no_agreed_date']])
 // Paid back and paid again reads as paid, not as another open amount.
 await run('payments.return', { id, revision: 1, currency: 'USD', returnId: 'rf-1', paymentId: 'bt-1', amountCents: 54125, reason: 'Check bounced', returnedOn: '2096-03-10' })
 assert.equal((await statuses(id))[0][2], 'returned')
 await run('payments.record', { id, revision: 1, currency: 'USD', paymentId: 'bt-2', amountCents: 54125, method: 'wire', reference: 'W2', receivedOn: '2096-03-10', separate: true })
 assert.deepEqual((await statuses(id)).map(o => o[2]), ['paid', 'no_agreed_date'])
})
