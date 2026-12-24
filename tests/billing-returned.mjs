import assert from 'node:assert/strict'
import { instant, lab } from './followup-agent-lab.mjs'
import { allocationAgreement } from './payment-allocation-fixture.mjs'

/** PAY-008: a payment made twice and sent back does not stop the next monthly bill. */
export async function returnedPayment(t) {
 const { h, issue, call, read, tick } = await lab(t), key = await issue(['proposals.read', 'settlements.read', 'payments.record'])
 const { id } = await allocationAgreement(h, { depositPercent: '10', paymentTerms: { depositFixed: '550.00', netDays: 15, milestones: [{ label: 'Set-up done', event: 'Set-up finished', percent: 100 }] },
  packages: [{ id: 'main', label: 'Retainer', price: '1' }], pricingTables: [{ optionId: 'main', name: 'Fees', lines: [{ name: 'Set-up', quantity: '1', unit: 'project', unitPrice: '1100' }, { name: 'Monthly care', quantity: '1', unit: 'month', unitPrice: '550', interval: 'monthly', term: 2, startsOn: '2096-04-01' }] }] })
 const deposit = (await read({ id }, 'platter.billing.read', key)).obligations.find(o => o.kind === 'deposit').obligationRef, base = { id, revision: 1, currency: 'USD', amountCents: 55000 }
 const pay = (paymentId, extra = {}) => read({ ...base, paymentId, method: 'wire', reference: paymentId, receivedOn: '2096-03-10', ...extra }, 'platter.payments.record', key)
 const giveBack = (returnId, paymentId, extra = {}) => read({ ...base, returnId, paymentId, reason: 'Paid twice', returnedOn: '2096-03-10', ...extra }, 'platter.payments.return', key)
 const state = async () => { const agreement = await read({ id }, 'platter.billing.read', key); return { agreement, rows: agreement.obligations.map(o => [o.kind, o.issueOn, o.remainingCents, o.returnedCents, o.status]) } }
 const agreed = [['deposit', '2096-03-10', 0, 0, 'paid'], ['milestone', null, 55000, 0, 'waiting_for_event'], ['recurring', '2096-04-01', 55000, 0, 'upcoming'], ['recurring', '2096-05-01', 55000, 0, 'upcoming']]
 const sort = rows => [...rows].sort((a, b) => a[0].localeCompare(b[0]) || String(a[1]).localeCompare(String(b[1])))
 await pay('bt-1', { obligationRef: deposit })
 await pay('bt-2', { separate: true })
 await giveBack('rf-1', 'bt-2')
 let now = await state()
 assert.deepEqual(sort(now.rows), sort(agreed))
 assert.equal(now.agreement.returnedOpenCents, 0)
 const months = await read({ show: 'by_month' }, 'platter.billing.read', key)
 assert.deepEqual([months.months.map(m => [m.month, m.openCents]), months.notInAMonth[0].returnedCents], [[['2096-04', 55000], ['2096-05', 55000]], 0])

 // Its day comes, and the bill is ready like any other.
 await tick(instant + 23 * 86400000)
 now = await state()
 assert.equal(now.rows.find(row => row[1] === '2096-04-01')[4], 'due')

 // Money that had paid the deposit and went back is still a person's decision.
 await giveBack('rf-2', 'bt-1', { separate: true, reason: 'Check bounced' })
 now = await state()
 assert.deepEqual(now.rows.find(row => row[0] === 'deposit').slice(2), [55000, 55000, 'returned'])
 assert.equal(now.rows.find(row => row[1] === '2096-04-01')[4], 'due')

 // What came in between two days is one sum made here: every payment on its day, and what went back beside it.
 const came = args => read({ show: 'received', ...args }, 'platter.billing.read', key)
 await pay('bt-3', { separate: true, amountCents: 7, receivedOn: '2096-03-14' }); await pay('bt-4', { separate: true, amountCents: 12345, receivedOn: '2096-03-15' })
 const week = await came({ from: '2096-03-11', to: '2096-03-14' }), all = await came({ from: '2096-03-10' })
 assert.deepEqual([week.totals, week.payments.map(p => [p.on, p.customer.name, p.amountCents])], [[{ currency: 'USD', payments: 1, receivedCents: 7, givenBackCents: 0, netCents: 7 }], [['2096-03-14', all.payments[0].customer.name, 7]]])
 assert.deepEqual([all.to, all.totals, all.givenBack.map(p => [p.on, p.amountCents])], [all.today, [{ currency: 'USD', payments: 4, receivedCents: 122352, givenBackCents: 110000, netCents: 12352 }], [['2096-03-10', 55000], ['2096-03-10', 55000]]])
 assert.match(all.note, /signed elsewhere/)
 for (const [args, why] of [[{}, /needs from/], [{ from: '2096-03-15', to: '2096-03-14' }, /from is after to/], [{ show: 'open', from: '2096-03-10' }, /go with show received/]]) assert.match(JSON.stringify((await call({ show: 'received', ...args }, 'platter.billing.read', key)).value), why)
}
