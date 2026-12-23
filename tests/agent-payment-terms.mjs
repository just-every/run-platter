import assert from 'node:assert/strict'
import { lab } from './followup-agent-lab.mjs'

const plan = { depositFixed: '450.00', netDays: 15, milestones: [{ label: 'Second half of set-up', percent: 100, event: 'Set-up finished' }] }

/** PRICE-007 AI-001: an agent writes half of a set-up fee now and half when it is finished, and a person approves it before a client can sign. */
export async function splitSetUpFee(t) {
 const { h, client, issue, call, read } = await lab(t), key = await issue(['proposals.read', 'proposals.write', 'settlements.read', 'payments.record'])
 const retainer = { clientId: client, title: 'Social media care', scope: 'Set-up, then monthly care.', packages: [{ id: 'care', label: 'Care' }], pricingTables: [{ optionId: 'care', name: 'Fees', lines: [
  { name: 'Set-up', quantity: '1', unit: 'project', unitPrice: '900.00' }, { name: 'Monthly care', quantity: '1', unit: 'month', unitPrice: '450.00', recurrence: { interval: 'monthly', term: 6, startsOn: '2096-04-01' } }] }] }
 const draft = await read({ ...retainer, paymentTerms: plan }, 'prepare_proposal', key)
 const saved = async () => { const row = (await h.state()).proposals.find(p => p.id === draft.id); return { ...row, payment_terms: JSON.parse(row.payment_terms) } }
 assert.deepEqual((await saved()).payment_terms, { netDays: 15, depositFixedCents: 45000, milestones: [{ label: 'Second half of set-up', bps: 10000, event: 'Set-up finished' }], retainer: null })
 assert.equal((await saved()).approval.complete, false)
 const refused = async args => JSON.stringify((await call(args, 'prepare_proposal', key)).value)
 assert.match(await refused({ ...retainer, paymentTerms: { ...plan, milestones: [{ ...plan.milestones[0], percent: 60 }] } }), /100% of the balance/)
 assert.match(await refused({ ...retainer, paymentTerms: { ...plan, depositFixed: '4000.00' } }), /Fixed deposit must fit/)
 assert.match(await refused(retainer), /Deposit must be/)
 // A yearly fee is an annual one, whichever word the agent was given.
 const fee = interval => ({ ...retainer, depositPercent: 0, pricingTables: [{ ...retainer.pricingTables[0], lines: [{ name: 'Hosting', quantity: '1', unit: 'each', unitPrice: '240.00', recurrence: { interval, term: 2, startsOn: '2096-04-01' } }] }] })
 const yearly = await read(fee('yearly'), 'prepare_proposal', key)
 assert.equal((await h.state()).proposals.find(p => p.id === yearly.id).options[0].tables[0].lines[0].recurrence.interval, 'annual')
 assert.match(await refused(fee('fortnightly')), /weekly, monthly, quarterly or annual/)

 // A revision that says nothing about payment keeps the plan the person looked at.
 const row = await saved()
 await read({ ...retainer, id: draft.id, version: row.version, scope: 'Set-up, then monthly care and a report.' }, 'revise_proposal', key)
 const now = await saved()
 assert.deepEqual([now.revision, now.payment_terms.depositFixedCents, now.approval.complete], [2, 45000, false])
 await h.cmd('proposal.approve', { id: draft.id, revision: 2, version: now.version })
 // The page shows the owner the fixed deposit, and no percentage that nobody gave.
 assert.doesNotMatch((await h.send('/app/proposal?id=' + draft.id, undefined, h.owner)).text, /name="depositPercent" value="100"/)
 const path = new URL((await h.cmd('proposal.send', { id: draft.id, version: (await saved()).version })).shareUrl).pathname
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const { body } = await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %'").bind(draft.id).first()
 const verified = await h.send(path + '/action?name=code.verify', { code: body.match(/\b\d{6}\b/)[0] })
 assert.equal((await h.send(path + '/action?name=accept', { name: 'Private buyer', optionId: 'care', consent: true }, verified.cookie)).status, 200)
 const { obligations } = await read({ id: draft.id }, 'platter.billing.read', key)
 assert.deepEqual(obligations.slice(0, 3).map(o => [o.label, o.amount, o.issueOn, o.dueOn, o.status]), [
  ['Deposit', '450.00', '2096-03-10', '2096-03-10', 'due'], ['Second half of set-up', '450.00', null, null, 'waiting_for_event'], ['Monthly care', '450.00', '2096-04-01', '2096-04-16', 'upcoming']])
}
