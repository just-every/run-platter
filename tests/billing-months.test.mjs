import assert from 'node:assert/strict'
import test from 'node:test'
import { instant, lab } from './followup-agent-lab.mjs'
import { allocationAgreement } from './payment-allocation-fixture.mjs'

const day = 86400000

test('PAY-007 PRICE-003 an agent says what signed retainers still bring in each month, and never counts late or undated money as coming', async t => {
 const { h, issue, call, read, tick } = await lab(t), key = await issue(['proposals.read', 'settlements.read', 'payments.record'])
 const months = async () => read({ show: 'by_month' }, 'platter.billing.read', key)
 assert.deepEqual([(await months()).months, (await months()).repeating], [[], []])
 const retainer = (setup, monthly, term, startsOn) => allocationAgreement(h, { depositPercent: '10', paymentTerms: { netDays: 15, milestones: [{ label: 'Set-up done', event: 'Set-up finished', percent: 100 }] },
  packages: [{ id: 'main', label: 'Retainer', price: '1' }], pricingTables: [{ optionId: 'main', name: 'Fees', lines: [{ name: 'Set-up', quantity: '1', unit: 'project', unitPrice: setup }, { name: 'Monthly care', quantity: '1', unit: 'month', unitPrice: monthly, interval: 'monthly', term, startsOn }] }] })
 const short = await retainer('900', '450', 2, '2096-04-01'), long = await retainer('1400', '700', 3, '2096-04-01')
 const now = await months()
 assert.deepEqual(now.months.map(m => [m.month, m.currency, m.openCents, m.repeatingCents, m.agreements.length]), [
  ['2096-03', 'USD', 53000, 0, 2], ['2096-04', 'USD', 115000, 115000, 2], ['2096-05', 'USD', 115000, 115000, 2], ['2096-06', 'USD', 70000, 70000, 1]])
 // Agreements are listed by id, which is random here.
 assert.deepEqual([...now.repeating].sort((a, b) => a.signedCents - b.signedCents).map(fee => [fee.id, fee.signedCents, fee.payments, fee.from, fee.endsBefore]), [[short.id, 45000, 2, '2096-04-01', '2096-06-01'], [long.id, 70000, 3, '2096-04-01', '2096-07-01']])
 // The rest of each set-up waits for the owner to say it is finished, so no month may promise it.
 assert.deepEqual([now.notInAMonth[0].noDateCents, now.notInAMonth[0].lateCents], [177000, 0])

 await read({ id: short.id, revision: 1, currency: 'USD', paymentId: 'bt-1', amountCents: 18000, method: 'wire', reference: 'WIRE-1', receivedOn: '2096-03-10', obligationRef: short.id + '/1/USD/0' }, 'platter.payments.record', key)
 await tick(instant + day)
 const later = await months()
 assert.deepEqual([later.months[0].month, later.notInAMonth[0].lateCents], ['2096-04', 35000])
 const refused = (await call({ show: 'by_month', after: short.id }, 'platter.billing.read', key)).value
 assert.match(JSON.stringify(refused), /leave after out/)
})
