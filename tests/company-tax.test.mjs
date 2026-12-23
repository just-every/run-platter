import assert from 'node:assert/strict'
import test from 'node:test'
import { autonomous, businessLab, letsSendsGo, once, selling } from './business-lab.mjs'
import { depositEdge } from './collection-journey.mjs'
import { pdfPages } from './pdf-document.mjs'
import { configureTaxes, taxRequest } from './taxes-fixture.mjs'

const abroad = 'Business client outside the UK: outside the scope of UK VAT'
const text = html => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const line = (name, unitPrice, more = {}) => ({ name, quantity: '1', unit: 'project', unitPrice, ...more })
const priced = (lines, more = {}) => ({ packages: [{ id: 'main', label: 'Main', price: '0', ...more }], pricingTables: [{ optionId: 'main', name: 'Work', lines }] })
const split = o => [o.kind, o.amountCents, o.netCents, o.taxCents]

async function company(t, currency, tax) {
 const { h, settings, policy, agent } = await businessLab(t)
 await settings(); await policy([letsSendsGo, autonomous])
 await h.cmd('workspace.currency', { currency })
 await h.cmd('tax.company', { version: 0, startsOn: '2020-01-01', ...tax })
 const a = agent({ scopes: [...selling, 'billing.read'] }), { id: clientId } = await a.call('platter.clients.create', { name: 'Harbour Cafe', email: 'cafe@example.test', ...once() })
 const draft = input => a.call('platter.drafts.prepare', { clientId, scope: 'The work', ...input, ...once() })
 // The agent sends; the owner approves; the client verifies the mailbox, signs, and pays the deposit to the bank.
 async function agree(id, items = []) {
  const row = async () => (await h.state()).proposals.find(p => p.id === id), before = await row()
  if (!before.approval.complete) await h.cmd('proposal.approve', { id, version: before.version, revision: 1 })
  const { version } = await a.call('platter.proposals.read', { id }), { digest } = await a.call('platter.deliveries.inspect', { id, revision: 1, version })
  await a.call('platter.proposals.send', { id, revision: 1, version, digest, ...once() })
  const path = '/p/' + (await row()).shareToken
  await h.send(path + '/action?name=code.request', {})
  const mail = await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %'").bind(id).first()
  const { cookie } = await h.send(path + '/action?name=code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })
  assert.equal((await h.send(path + '/action?name=accept', { name: 'The client', optionId: 'main', items, consent: true }, cookie)).status, 200)
  const pdf = await h.mf.dispatchFetch(h.origin + path + '/agreement.pdf', { headers: { cookie, host: new URL(h.origin).host } })
  const pages = (await pdfPages(await pdf.arrayBuffer())).map(p => p.text ?? p).join(' '), page = text((await h.send(path, undefined, cookie)).text)
  for (const copy of [pages, page]) assert.doesNotMatch(copy, /sales tax|\bZIP\b|\bstate\b/i)
  const signed = await h.db.prepare('SELECT total_cents, deposit_cents FROM p_acceptances WHERE proposal_id=?').bind(id).first()
  const { obligations, tax } = await a.call('platter.billing.read', { id }), [deposit] = obligations
  await a.call('platter.payments.record', { id, revision: 1, currency, paymentId: 'bank-' + id, amountCents: deposit.amountCents, method: 'wire', reference: 'BANK-1', receivedOn: new Date().toISOString().slice(0, 10), obligationRef: deposit.obligationRef, ...once() })
  assert.equal((await a.call('platter.billing.read', { id })).obligations[0].status, 'paid')
  return { copies: [pages, page], signed: Object.values(signed), obligations, tax }
 }
 return { h, a, policy, clientId, draft, agree }
}
const shows = (copies, ...words) => { for (const copy of copies) for (const word of words) assert.ok(copy.includes(word), `${word} is missing from: ${copy.slice(0, 2500)}`) }

test('PRICE-005 a UK studio charges VAT by line and an Australian agency enters prices with GST, and every copy shows the signed figures', { timeout: 180_000 }, async t => {
 await australian(t)
 await american(t)
 const { h, a, policy, clientId, draft, agree } = await company(t, 'GBP', { country: 'GB', registration: 'GB 123 4567 89', standardRate: '20', reasons: abroad })
 const site = { title: 'Site', depositPercent: 50, ...priced([line('Design', '1000'), line('Printed guide', '333.33', { tax: 'zero' })], { optionalItems: [{ id: 'host', label: 'Hosting', unitPrice: '99.99', min: 1, max: 1, quantity: 1, editable: false, tax: 'standard' }] }) }
 // Before the option: 1000.00 + 200.00 VAT + 333.33. With it the 20% applies to 1099.99, which is 220.00.
 const { id, tax } = await draft(site)
 assert.deepEqual([tax.packages[0].netCents, tax.packages[0].taxCents, tax.packages[0].totalCents, tax.packages[0].depositCents], [133333, 20000, 153333, 76667])
 const uk = await agree(id, [{ id: 'host', quantity: 1 }])
 assert.deepEqual(uk.signed, [165332, 82666])
 shows(uk.copies, '1,433.32', '220.00', '1,653.32', '826.66', 'GB 123 4567 89')
 assert.deepEqual(uk.obligations.map(split), [['deposit', 82666, 71666, 11000], ['balance', 82666, 71666, 11000]])
 // One more window after signing. The price list and the agreement are both in pounds, and the client signs for 495.00 with its VAT.
 const extra = await h.cmd('catalog.save', { sku: 'WIN', name: 'Extra window', unit: 'each', unitPrice: '495.00' }), offers = async () => (await h.state()).proposals
 const change = await h.cmd('proposal.change-order', { id, version: (await offers()).find(p => p.id === id).version, catalogItem: extra.id + ':' + extra.version, request: 'One more window', quantity: '1' })
 const order = (await offers()).find(p => p.id === change.id)
 assert.deepEqual([order.currency, (await a.call('platter.proposals.read', { id: change.id })).tax.packages[0].totalCents], ['GBP', 59400])
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 const page = text((await h.send('/app/proposal?id=' + id, undefined, h.owner)).text)
 assert.ok(page.includes('Extra window · £495.00 / each'), page.slice(page.indexOf('Change orders'), page.indexOf('Change orders') + 300))
 // Only the owner writes a reason; the agent uses a saved one.
 assert.match((await a.answer('platter.drafts.prepare', { clientId, scope: 'The work', ...site, tax: { charge: 'none', reason: 'Because I say so' }, ...once() })).text, /Only the owner writes a new reason/)
 const none = await agree((await draft({ ...site, title: 'Abroad', tax: { charge: 'none', reason: abroad } })).id)
 assert.deepEqual([none.signed, none.tax.charged, none.tax.reason], [[133333, 66667], false, abroad])
 shows(none.copies, abroad)
 // The bill carries that reason to the billing tool, whose answer may list bills of other sales first.
 const ready = (await a.call('platter.billing.read', { show: 'to_bill' })).agreements.flatMap(g => g.bills), bill = ready.find(b => b.source.title === 'Abroad')
 assert.deepEqual([bill.tax, bill.tax_note, bill.total], [undefined, 'No VAT is charged: ' + abroad, '666.66'])
 assert.equal(ready.find(b => b.source.title === 'Site').tax_note, undefined)
 const issued = { status: 'issued', currency: 'GBP', tax_cents: 0, as_of: 1, invoice: { id: 'inv-1', number: 'A-1', issue_date: '2026-12-01', due_date: '2026-12-15' }, payments: [], refunds: [], credits: [] }
 const synced = await a.call('platter.billing.sync', { billed: [{ ...issued, reference: 'crm-9', total_cents: 100, balance_cents: 100 }, { ...issued, reference: bill.reference, total_cents: 66666, balance_cents: 66666 }], ...once() })
 assert.deepEqual([synced.recorded.bills, synced.notFromPlatter, synced.unresolved], [1, 1, []])
 // 617.28 + 617.29 = 1,234.57, and 20% of that is 246.91. The person who approves the send reads the total the client signs.
 const { id: held } = await draft({ title: 'Card', depositPercent: 50, ...priced([line('Design', '617.28'), line('Build', '617.29')]) }), { version: drafted, approval } = (await h.state()).proposals.find(p => p.id === held)
 if (!approval.complete) await h.cmd('proposal.approve', { id: held, version: drafted, revision: 1 })
 const { version } = await a.call('platter.proposals.read', { id: held }), { digest } = await a.call('platter.deliveries.inspect', { id: held, revision: 1, version })
 await policy([{ id: 'hold', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'P30D' }, autonomous])
 const { pending } = await a.answer('platter.proposals.send', { id: held, revision: 1, version, digest, ...once() })
 assert.deepEqual((await h.send('/agents/api/approvals/' + pending.id, undefined, h.owner)).value.approval.summary.amount, { value: 148148, currency: 'GBP' })
 await policy([letsSendsGo, autonomous])
 // Twelve months at 500.00 + 100.00. The 10% deposit of 720.00 covers the first month and 120.00 of the second.
 const care = await agree((await draft({ title: 'Care', depositPercent: 10, ...priced([line('Care', '500', { unit: 'month', interval: 'monthly', term: 12, startsOn: '2099-02-01' })]) })).id)
 assert.deepEqual(care.signed, [720000, 72000])
 assert.deepEqual(care.obligations.slice(0, 3).map(split), [['deposit', 72000, 60000, 12000], ['recurring', 48000, 40000, 8000], ['recurring', 60000, 50000, 10000]])
 // A later rate leaves what was signed alone.
 const signed = (await h.db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(id).first()).snapshot
 await h.cmd('tax.company', { version: 1, country: 'GB', registration: 'GB 123 4567 89', standardRate: '25', startsOn: '2021-01-01' })
 assert.equal((await draft({ ...site, title: 'Next' })).tax.packages[0].taxCents, 25000)
 assert.equal((await h.db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(id).first()).snapshot, signed)
})

/** A US studio’s agent and owner see before an offer goes out that it has no sales tax and no way to pay the deposit. */
async function american(t) {
 const { h, settings, policy, agent } = await businessLab(t, { payments: depositEdge().outboundService })
 await settings(); await policy([letsSendsGo, autonomous])
 const a = agent({ scopes: selling }), { id: clientId } = await a.call('platter.clients.create', { name: 'Harbor Books', email: 'books@example.test', ...once() })
 const job = { clientId, title: 'Brand', scope: 'The work', depositPercent: 50, packages: [{ id: 'main', label: 'Brand', price: '6000' }] }
 const bare = await a.call('platter.drafts.prepare', { ...job, ...once() })
 assert.deepEqual([bare.tax.charged, bare.tax.ratesSavedFor, bare.depositPayment.online, bare.depositPayment.stripeConnected], [false, [], false, false])
 await configureTaxes(h.cmd)
 await h.cmd('provider.connect', { provider: 'stripe', version: 0, token: 'synthetic-key', publishableKey: 'synthetic-publishable', consent: true })
 // The approval request names both while they can still be put right.
 const send = async id => {
  const { version, revision } = await a.call('platter.proposals.read', { id })
  await h.cmd('proposal.approve', { id, version, revision })
  const offer = await a.call('platter.proposals.read', { id }), inspected = await a.call('platter.deliveries.inspect', { id, revision, version: offer.version })
  await policy([{ id: 'hold', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'P30D' }, autonomous])
  const { pending } = await a.answer('platter.proposals.send', { id, revision, version: offer.version, digest: inspected.digest, ...once() })
  await policy([letsSendsGo, autonomous])
  const { items, amount } = (await h.send('/agents/api/approvals/' + pending.id, undefined, h.owner)).value.approval.summary
  return { inspected, items, amount }
 }
 const missing = await send(bare.id)
 assert.match(missing.inspected.tax.note, /Austin, TX.*only the owner adds it/)
 assert.match(missing.inspected.depositPayment.note, /before it is sent/)
 assert.deepEqual(missing.items.slice(0, 2), ['No sales tax is on this offer', 'The client cannot pay the deposit online: Deposit collection is off'])
 // The owner adds both. The agent then reads the same cents the client signs: 8.25% of 6,000.00.
 const drafted = await a.call('platter.drafts.prepare', { ...job, title: 'Brand with tax', ...once() })
 const taxed = await h.cmd('proposal.revise', { ...job, id: drafted.id, version: 1, title: 'Brand with tax', packages: [{ ...job.packages[0], taxable: true, taxCode: 'synthetic-platter-service' }], tax: taxRequest() })
 await h.cmd('payment.collection', { id: taxed.id, version: taxed.version, completion: 'due', paymentMethods: ['card'] })
 const whole = await send(taxed.id), [main] = whole.inspected.tax.packages
 assert.deepEqual([main.netCents, main.taxCents, main.totalCents, main.depositCents, whole.inspected.depositPayment], [600000, 49500, 649500, 324750, { online: true, completion: 'due', methods: ['card'] }])
 assert.ok(!whole.items.some(item => /sales tax|deposit/i.test(item)))
 assert.deepEqual([missing.amount.value, whole.amount.value], [600000, 649500], 'The owner is asked about the amount the client signs, and limits count it')
 // The owner decides once for all new offers. Earlier drafts keep their choice, and the owner still changes one offer.
 const before = await a.call('platter.drafts.prepare', { ...job, title: 'Before', ...once() })
 await h.cmd('workspace.defaults', { version: 0, depositCollection: 'due', paymentMethods: [] }, h.owner, 400)
 await h.cmd('workspace.defaults', { version: 0, depositCollection: 'due' })
 await h.cmd('workspace.defaults', { version: 1, expiryDays: 14 })
 const next = await a.call('platter.drafts.prepare', { ...job, title: 'Next', ...once() }), online = { online: true, completion: 'due', methods: ['card'] }
 assert.deepEqual([next.depositPayment, (await a.call('platter.proposals.read', { id: before.id })).depositPayment.online], [online, false])
 const saved = await h.cmd('template.save', { id: next.id, version: next.version, name: 'Brand' }), started = await h.cmd('template.start', { id: saved.id, version: saved.version ?? 1, clientId, title: 'From a template' })
 assert.deepEqual((await a.call('platter.proposals.read', { id: started.id })).depositPayment, online)
 await h.cmd('payment.collection', { id: next.id, version: next.version, completion: 'off' })
 assert.equal((await a.call('platter.proposals.read', { id: next.id })).depositPayment.online, false)
}

/** Prices entered with GST: the client pays exactly those. */
async function australian(t) {
 const { draft, agree } = await company(t, 'AUD', { country: 'AU', registration: '51 824 753 556', standardRate: '10', pricesIncludeTax: true })
 // 1349.99 with GST holds 122.73 (one eleventh); 80.00 is GST-free.
 const au = await agree((await draft({ title: 'Launch', depositPercent: 30, ...priced([line('Campaign', '1100'), line('Photos', '249.99'), line('First aid course', '80', { tax: 'zero' })]) })).id)
 assert.deepEqual(au.signed, [142999, 42900])
 shows(au.copies, '1,307.26', '122.73', '1,429.99', '429.00', 'GST-free', '51 824 753 556')
 assert.equal(au.obligations.reduce((sum, o) => sum + o.taxCents, 0), 12273)
 assert.equal(au.obligations.reduce((sum, o) => sum + o.netCents, 0), 130726)
 // Seven visits at 366.69 with GST, nothing up front and 14 days to pay: no deposit is shown or owed, and each visit is billed on its own.
 const visits = await agree((await draft({ title: 'Visits', depositPercent: 0, paymentDays: 14, ...priced([line('Visit', '366.69', { unit: 'month', interval: 'monthly', term: 7, startsOn: '2099-02-01' })]) })).id)
 assert.equal(visits.signed[1], 0)
 for (const copy of visits.copies) assert.doesNotMatch(copy, /deposit/i)
 assert.deepEqual(visits.obligations.map(o => [o.kind, o.amountCents, o.issueOn, o.dueOn])[0], ['recurring', 36669, '2099-02-01', '2099-02-15'])
 assert.deepEqual([visits.obligations.length, visits.obligations.reduce((sum, o) => sum + o.amountCents, 0)], [7, visits.signed[0]])
}
