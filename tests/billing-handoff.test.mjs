import assert from 'node:assert/strict'
import test from 'node:test'
import { splitSetUpFee } from './agent-payment-terms.mjs'
import { agreedMoneyPage } from './agreed-money.mjs'
import { comingMonths } from './billing-months.mjs'
import { returnedPayment } from './billing-returned.mjs'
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
 // The billing tool refuses a line that does not say whether it is taxable, also when nothing signed holds tax.
 const [ready] = (await run('billing.read', { show: 'to_bill' })).agreements[0].bills
 assert.deepEqual([ready.lines.map(line => [line.amount, line.taxable]), ready.tax], [[['2175.15', false]], undefined])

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
 await splitSetUpFee(t)
 await comingMonths(t)
 await agreedMoneyPage(t)
})

test('PAY-008 bills made in another tool, with their payments, credits and refunds, keep what is still to come true', async t => {
 const { h, issue, tick, key, run, refused } = await desk(t)
 await h.cmd('workspace.currency', { currency: 'GBP' })
 const offer = { packages: [{ id: 'main', label: 'Brand', price: '8765.43', discountPercent: '10', taxable: true, taxCode: 'standard' }], depositPercent: '25', tax: { method: 'owner', country: 'GB' },
  paymentTerms: { netDays: 15, milestones: [{ label: 'Concept', date: '2096-03-11', percent: 50 }, { label: 'Artwork', event: 'Artwork approved', percent: 50 }] } }
 await assert.rejects(allocationAgreement(h, offer), /has not saved a tax rate for GB/)
 await h.cmd('tax.rate', { level: 'country', region: 'GB', jurisdiction: 'VAT', percent: '20', startsOn: '2026-01-01', version: 0 })
 const { id } = await allocationAgreement(h, offer), bills = async () => (await run('billing.read', { show: 'to_bill' })).agreements.flatMap(a => a.bills)

 // 8,765.43 less 10% is 7,888.89, plus 20% VAT is 9,466.67. Each stage carries its share and nothing is lost to rounding.
 const [deposit] = await bills(), fact = bill => [bill.source.stage, bill.lines[0].amount, bill.tax.label, bill.tax.rate, bill.tax.amount, bill.total, bill.currency]
 assert.deepEqual(fact(deposit), ['Deposit', '1972.22', 'VAT', '20.00', '394.45', '2366.67', 'GBP'])
 await tick(instant + day)
 const event = (await h.state()).taxedSchedules.find(s => s.proposalId === id).rows.find(r => r.event)
 await h.cmd('payment.milestone-complete', { id, rowIndex: event.index, rowHash: event.rowHash, agreementHash: (await h.state()).taxedSchedules[0].agreementHash, requestId: crypto.randomUUID(), completedOn: '2096-03-11', note: 'Approved', consent: true })
 const all = await bills(), pence = text => Math.round(Number(text) * 100)
 assert.deepEqual([all.length, all.reduce((n, b) => n + pence(b.total), 0), all.reduce((n, b) => n + pence(b.tax.amount), 0)], [3, 946667, 157778])

 const record = (bill, changes) => ({ reference: bill.reference, status: 'issued', currency: 'GBP', total_cents: pence(bill.total), tax_cents: pence(bill.tax.amount), balance_cents: pence(bill.total), as_of: 1,
  invoice: { id: 'inv-' + bill.source.stage, number: 'A-' + bill.source.stage, issue_date: '2096-03-11', due_date: '2096-03-26' }, payments: [], refunds: [], credits: [], ...changes })
 const paid = { id: 'al-1', payment: 'pay-1', method: 'bank_transfer', reference: 'BACS-1', received_on: '2096-03-11', amount_cents: 236667 }
 const issued = await run('billing.sync', { billed: all.map(b => record(b)) })
 assert.deepEqual([issued.recorded.bills, issued.unresolved, issued.agreements[0].remainingCents], [3, [], 946667])
 assert.deepEqual(await bills(), [], 'A stage with a bill is never offered again')

 // The deposit was already recorded by hand. A person's eye decides whether it is the same money.
 await run('payments.record', { id, revision: 1, currency: 'GBP', paymentId: 'typed-1', amountCents: 236667, method: 'wire', reference: 'BACS-1', receivedOn: '2096-03-11' })
 const settled = record(deposit, { as_of: 2, balance_cents: 0, payments: [paid] }), asked = await run('billing.sync', { billed: [settled] })
 assert.match(asked.unresolved[0].why, /decisions/)
 const decided = { billed: [settled], decisions: [{ payment: 'al-1', recordedAs: 'typed-1' }] }
 assert.equal((await run('billing.sync', decided)).agreements[0].remainingCents, 710000)
 assert.equal((await run('billing.sync', { billed: [settled] })).unchanged, 1)

 // A 120.00 credit, a part payment and a 60.00 refund with its credit arrive in one call. Repeats and old answers change nothing.
 const later = [record(all[1], { as_of: 5, balance_cents: pence(all[1].total) - 12000, credits: [{ id: 'cn-1', number: 'CN-1', on: '2096-03-11', reason: 'Dropped layout', amount_cents: 12000, tax_cents: 2000 }] }),
  record(all[2], { as_of: 6, balance_cents: pence(all[2].total) - 50000, payments: [{ ...paid, id: 'al-2', payment: 'pay-2', reference: 'BACS-2', amount_cents: 50000 }] }),
  { ...settled, as_of: 7, refunds: [{ id: 'rf-1', payment: 'pay-1', reference: 'BACK-1', returned_on: '2096-03-11', amount_cents: 6000 }], credits: [{ id: 'cn-2', number: 'CN-2', on: '2096-03-11', reason: 'Goodwill', amount_cents: 6000, tax_cents: 1000 }] }]
 const books = await run('billing.sync', { billed: later }), figures = a => [a.receivedCents, a.returnedCents, a.creditedCents, a.remainingCents]
 assert.deepEqual([books.unresolved, books.recorded, figures(books.agreements[0])], [[], { bills: 3, payments: 1, returns: 1 }, [286667, 6000, 18000, 648000]])
 const before = await counts(h)
 for (const repeat of [later, [settled], later]) assert.deepEqual(figures((await run('billing.sync', { billed: repeat })).agreements[0]), [286667, 6000, 18000, 648000])
 assert.deepEqual(await counts(h), before)
 assert.equal((await run('billing.read', {})).syncedUpTo, 7)

 // What does not fit is listed and never forced, and one misfit does not hold back the rest.
 const odd = await run('billing.sync', { billed: [record(all[1], { as_of: 9, currency: 'EUR' }), { ...later[2], as_of: 9 }, { reference: 'crm-9', status: 'issued', currency: 'GBP', total_cents: 1 }] })
 assert.deepEqual([odd.unresolved.map(u => u.reference), odd.notFromPlatter], [[all[1].reference], 1])
 await refused('billing.sync', { billed: later }, /Unknown tool|403/, await issue(['proposals.read', 'settlements.read']))
 await h.cmd('agent.revoke', { id: key.id })
 await assert.rejects(run('billing.sync', { billed: later }))
 await returnedPayment(t)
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
