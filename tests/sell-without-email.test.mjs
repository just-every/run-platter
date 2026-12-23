import assert from 'node:assert/strict'
import test from 'node:test'
import { autonomous, businessLab, once, selling } from './business-lab.mjs'
import { harness } from './harness.mjs'
import { pdfPages } from './pdf-document.mjs'

const day = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
const page = { accept: 'text/html' }
/** The owner's pages open once they finish set-up. */
const finishSetup = h => h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', body: 'confirm=yes', redirect: 'manual',
 headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })

test('PROP-002 / SIGN-001 / SIGN-006 / FOLLOW-002 with email off the client accepts in person, with a text code or with a code from the owner, and the agent sees the deposit due', { timeout: 180000 }, async t => {
 const { h, mail, settings, policy, agent } = await businessLab(t, { provider: 'none' })
 await settings()
 await policy([autonomous])
 await finishSetup(h)
 const seller = agent({ scopes: [...selling, 'settlements.read'] })
 const client = await seller.call('platter.clients.create', { name: 'Robin Reed', email: 'robin@reed.example', ...once() })
 const recurrence = { interval: 'monthly', term: 3, startsOn: day(30) }
 const draft = await seller.call('platter.drafts.prepare', { clientId: client.id, title: 'Garden care', scope: 'One visit a month.', depositPercent: 25,
  packages: [{ id: 'basic', label: 'Basic care' }, { id: 'full', label: 'Full care' }],
  pricingTables: [['basic', '200.00'], ['full', '350.00']].map(([optionId, unitPrice]) => ({ optionId, name: 'Monthly care', lines: [{ name: 'Visit', quantity: '1', unit: 'month', unitPrice, recurrence }] })), ...once() })
 await seller.refused('approval_needed', 'platter.deliveries.inspect', draft)
 await h.cmd('proposal.approve', draft)

 // The refusal names its own cause and hands on a step a person can take.
 const refused = await seller.refused('mail_off', 'platter.deliveries.inspect', { id: draft.id, revision: 1, version: 2 })
 assert.match(refused.text, /Nothing changed, so do not read or call again\..*In-person signing/)
 const { accept } = await seller.call('platter.buyers.options', { id: draft.id })
 assert.equal(accept.byLink, false)
 assert.deepEqual(accept.ways.map(way => way.split(':')[0]), ['With a code from the owner', 'In person', 'On a copy'])
 const step = async () => (await seller.call('platter.proposals.overview', {})).open.find(row => row.id === draft.id)
 assert.deepEqual((({ step, by }) => [step, by])((await step()).next), ['send_offer', 'person'])

 // The owner's Send makes the link and says that nothing was emailed.
 const sent = await h.send('/app/action?name=proposal.send&returnTo=' + encodeURIComponent('/app/proposal?id=' + draft.id), { id: draft.id, version: 2 }, h.owner, page)
 assert.match(sent.text, /No email was sent, because email is off for this company\. Pass this link on to the client yourself\./)
 const link = sent.text.match(/https:\/\/studio\.example(\/p\/[a-f0-9]{64})/)[1]
 assert.equal((await step()).next.step, 'hand_over_link')
 assert.deepEqual(await h.db.prepare('SELECT status,provider,held_reason FROM p_mail WHERE proposal_id=?').bind(draft.id).first(), { status: 'uncertain', provider: 'none', held_reason: 'mail_off' })
 assert.equal((await h.send('/auth/magic-link', { email: h.auth.OWNER_EMAIL })).status, 503)
 // The copy handed over is signed by hand and kept, so no page of it may say that it is not signed.
 const paper = await pdfPages(await (await h.mf.dispatchFetch(h.origin + '/api/platter/document-export?format=pdf&id=' + draft.id, { headers: { cookie: h.owner } })).arrayBuffer())
 assert.match(paper.join(' '), /Sign to accept this offer/)
 assert.doesNotMatch(paper.join(' '), /not signed/i)
 assert.ok(paper.every(sheet => sheet.includes('For signature, revision 1')))

 // The client reads how to accept before the options, meets no code button, and cannot accept without proof.
 const opened = (await h.send(link, undefined, '', page)).text
 assert.ok(opened.indexOf('How to accept this offer') > 0 && opened.indexOf('How to accept this offer') < opened.indexOf('Basic care'))
 assert.doesNotMatch(opened, /name=code\.request/)
 assert.equal((await h.send(link + '/action?name=code.request', {}, '')).status, 409)
 assert.equal((await h.send(link + '/action?name=accept', { optionId: 'full', name: 'Robin Reed', consent: 'yes' }, '')).status, 401)
 assert.equal((await step()).status, 'sent')

 // The owner asks for a report by email while still signed in.
 await h.cmd('report.schedule', { cadence: 'daily', hour: 8, recipients: [h.auth.OWNER_EMAIL] })
 // Reminders can be saved, but with email off nothing calls that schedule on.
 await h.cmd('reminder.configure', { id: draft.id, version: 3, enabled: true, consent: true, timeZone: 'America/Los_Angeles' })
 const reminders = (await h.send('/app/proposal?id=' + draft.id, undefined, h.owner, page)).text
 assert.match(reminders, /No reminder email will go\. Email is turned off for this installation\.[\s\S]*Schedule: Saved, not sending/)
 assert.doesNotMatch(reminders, /Schedule: On/)
 const { version } = (await h.state()).proposals.find(row => row.id === draft.id)

 // A code nobody can receive is refused before the owner's session ends.
 assert.match((await h.send('/hosted-signing/start', { id: draft.id, version, requireMailbox: 'yes' }, h.owner)).text, /signers cannot get an emailed code/)
 const device = (await h.send('/hosted-signing/start', { id: draft.id, version, signerName: 'Robin Reed' }, h.owner)).cookie
 await h.send('/hosted-signing/next', {}, device)
 const signing = (await h.send('/hosted-signing', undefined, device, page)).text.match(/name="step" value="([^"]+)"/)[1]
 await h.send('/hosted-signing/action?name=accept&optionId=full', { step: signing, optionId: 'full', name: 'Robin Reed', consent: 'yes' }, device)
 const signed = (await h.send('/hosted-signing', undefined, device, page)).text
 assert.match(signed, /Full care[\s\S]*\$1,050\.00[\s\S]*\$262\.50[\s\S]*No copy was emailed to you\./)
 const copy = await h.mf.dispatchFetch(h.origin + '/hosted-signing/agreement.pdf', { headers: { cookie: device } })
 assert.deepEqual([copy.status, new TextDecoder().decode((await copy.arrayBuffer()).slice(0, 4))], [200, '%PDF'])
 assert.equal((await h.send('/api/platter/state', undefined, device)).status, 423)

 const sale = await step()
 assert.deepEqual([sale.status, sale.next.step, sale.money.dueCents, sale.signedCopy.sent], ['accepted', 'due_payment', 26250, false])
 assert.equal((await seller.call('platter.proposals.engagement', { id: draft.id })).acceptance.totalCents, 105000)

 // Mail the company's own switch stops is never left as a send that may have happened.
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(Date.now() + 2 * 86400000), cron: '*/15 * * * *' })
 const rows = async sql => (await h.db.prepare(sql).all()).results
 assert.deepEqual(await rows("SELECT status FROM p_report_mail WHERE status='uncertain'"), [])
 assert.deepEqual((await rows('SELECT skipped FROM p_report_runs')).map(run => JSON.parse(run.skipped)), [['email is off for this company, so nothing was sent']])
 assert.equal(mail.length, 0)

 await byTextCode(t)
 await byOwnerCode(t)
})

/** The owner tells a client who is not in the room a code, and the client accepts at the link. */
async function byOwnerCode(t) {
 const { h, mail, settings, policy, agent, later, renew } = await businessLab(t, { provider: 'none', worker: 'tests/business-clock-worker.mjs' })
 await settings()
 await policy([autonomous])
 await finishSetup(h)
 const seller = agent({ scopes: selling })
 const client = await h.cmd('client.save', { name: 'Ash Field', email: 'ash@field.example' })
 const terms = { clientId: client.id, title: 'Pond care', scope: 'One visit.', depositPercent: '25', packages: [{ id: 'one', label: 'Visit', price: '100.00' }] }
 const now = async id => (({ version, revision }) => ({ id, version, revision }))((await h.state()).proposals.find(row => row.id === id))
 const send = async id => {
  await h.cmd('proposal.approve', await now(id))
  const sent = await h.cmd('proposal.send', await now(id))
  assert.match(sent.notMailed, /because email is off for this company\. Pass this link on/)
  return new URL(sent.shareUrl).pathname
 }
 const make = async (id, status = 200) => h.cmd('signer.owner-code', await now(id), h.owner, status)
 const enter = (link, code) => h.send(link + '/action?name=code.verify', { code }, '')
 const spent = async (link, code) => {
  const answer = await enter(link, code)
  assert.equal(answer.status, 401, answer.text)
  assert.match(answer.text, /Code expired, was used, or reached its attempt limit\. Ask the person who gave you this link for a new code\./)
 }
 const share = id => h.db.prepare('SELECT * FROM p_shares WHERE proposal_id=?').bind(id).first()
 const { id } = await h.cmd('proposal.prepare', terms)
 assert.match((await make(id, 409)).error, /Send the offer first/)
 let link = await send(id)

 // The page asks for a code whether or not one was made, and says nothing about an email check.
 const opened = (await h.send(link, undefined, '', page)).text
 assert.match(opened, /ask the person who gave you this link for the code[\s\S]*name=code\.verify[\s\S]*Code from the firm/)
 assert.doesNotMatch(opened, /name=code\.request|Verify your email/)
 await spent(link, '123456')

 // The owner's button shows the code once. Only its hash is kept.
 const made = (await h.send('/app/action?name=signer.owner-code&returnTo=' + encodeURIComponent('/app/proposal?id=' + id), await now(id), h.owner, page)).text
 const first = made.match(/Code for the client: <code>(\d{6})<\/code>/)[1]
 const again = (await h.send('/app/proposal?id=' + id, undefined, h.owner, page)).text
 assert.match(again, /Make an acceptance code<\/button>/)
 assert.doesNotMatch(again, new RegExp('>' + first + '<'))
 assert.ok(!JSON.stringify(await share(id)).includes('"' + first + '"'))
 assert.match((await share(id)).code_hash, /^[a-f0-9]{64}$/)

 // No agent makes one, and no tool offers it.
 const key = await h.cmd('agent.create', { label: 'Local agent', scopes: ['proposals.read', 'proposals.write', 'proposals.deliver'] })
 assert.equal((await h.send('/api/platter/agent/command', { name: 'signer.owner-code', input: await now(id) }, '', { authorization: 'Bearer ' + key.token })).status, 403)
 assert.ok((await seller.rpc('tools/list')).value.result.tools.every(tool => !/owner.?code|acceptance.?code/i.test(tool.name)))

 // A new code ends the old one. Five wrong tries end a code, also for the right one after them.
 let { clientCode: code } = await make(id)
 for (const wrong of [first, first, first, first, first]) assert.match((await enter(link, wrong)).text, /Incorrect verification code/)
 await spent(link, code)
 // One day ends it.
 code = (await make(id)).clientCode
 await later(86400000 + 60000)
 await spent(link, code)
 // A fresh link and a changed offer end it, on the old link and on the new one.
 const replaced = async next => {
  code = (await make(id)).clientCode
  const old = link
  link = await next()
  assert.ok((await enter(old, code)).status >= 404)
  await spent(link, code)
 }
 await replaced(async () => new URL((await h.cmd('proposal.send', await now(id))).shareUrl).pathname)
 await replaced(async () => {
  await h.cmd('proposal.negotiate', { ...await now(id), ...terms, title: 'Pond and lawn care' })
  assert.match((await make(id, 409)).error, /A changed offer is waiting/)
  return send(id)
 })
 // A person who asked for no email still gets a link and a code by hand, because neither is a letter.
 await h.cmd('client.stop', { email: 'ash@field.example' })
 await renew()
 const { buyer, options: [, fresh] } = await seller.call('platter.buyers.options', { id })
 assert.deepEqual([buyer.emailStopped, fresh.act, fresh.can], [true, 'send_link_again', true])
 link = new URL((await h.cmd('proposal.send', await now(id))).shareUrl).pathname
 code = (await make(id)).clientCode

 // The client uses the code once and accepts in the same browser.
 const accept = cookie => h.send(link + '/action?name=accept', { optionId: 'one', name: 'Ash Field', consent: 'yes' }, cookie)
 assert.equal((await accept('')).status, 401)
 const used = await enter(link, code)
 assert.equal(used.status, 200, used.text)
 await spent(link, code)
 const ready = (await h.send(link, undefined, used.cookie, page)).text
 assert.match(ready, /Your code from the firm was accepted\./)
 assert.doesNotMatch(ready, /email is verified/)
 // A newer code closes what the earlier one opened.
 code = (await make(id)).clientCode
 assert.equal((await accept(used.cookie)).status, 401)
 const { cookie } = await enter(link, code), accepted = await accept(cookie)
 assert.equal(accepted.status, 200, accepted.text)

 // The page, the certificate and the company's record all say who gave the code and what it did not prove.
 const plain = /owner of the firm gave the signer[\s\S]*No email address was proved\./
 const kept = (await h.send(link, undefined, cookie, page)).text
 assert.match(kept, plain)
 assert.match(kept, /No copy was emailed to you\. Open these files and keep them now\./)
 const [signer] = (await h.send(link + '/certificate.json', undefined, cookie)).value.signers
 assert.equal(signer.method, 'owner code')
 assert.match(signer.methodNote, /^The owner of the firm gave the signer a one-time code directly\. No email address was proved\.$/)
 for (const file of ['certificate.pdf', 'agreement.pdf']) {
  const bytes = new Uint8Array(await (await h.mf.dispatchFetch(h.origin + link + '/' + file, { headers: { cookie } })).arrayBuffer())
  assert.match((await pdfPages(bytes)).join(' ').replace(/\s+/g, ' '), /owner code\. The owner of the firm gave the signer a one-time code directly\. No email address was proved\./)
 }
 const record = (await h.send('/app/proposal?id=' + id, undefined, h.owner, page)).text
 assert.match(record, plain)
 assert.match(record, /The client was not emailed their signed copy\./)
 assert.doesNotMatch(record, /Make an acceptance code/)
 assert.equal((await h.db.prepare('SELECT COUNT(*) AS seen FROM p_views WHERE verified=1').first()).seen, 0)
 await renew()
 const sale = (await seller.call('platter.proposals.overview', {})).open.find(row => row.id === id)
 assert.equal(sale.signedCopy.sent, false)

 // A withdrawn offer ends its code.
 const other = await h.cmd('proposal.prepare', { ...terms, title: 'Path care' }), gone = await send(other.id), late = (await make(other.id)).clientCode
 await h.cmd('proposal.withdraw', { ...await now(other.id), reason: 'Season over' })
 assert.ok((await enter(gone, late)).status >= 404)
 assert.equal(mail.length, 0)

 // With email on there is no such code, and one that was left over opens nothing.
 const on = await harness()
 t.after(() => on.close())
 const reader = await on.cmd('client.save', { name: 'Ash Field', email: 'ash@field.example' }), offer = await on.cmd('proposal.prepare', { ...terms, clientId: reader.id })
 await on.cmd('proposal.approve', { id: offer.id, version: 1, revision: 1 })
 const path = new URL((await on.cmd('proposal.send', { id: offer.id, version: 2 })).shareUrl).pathname
 assert.match((await on.cmd('signer.owner-code', { id: offer.id, version: 3 }, on.owner, 409)).error, /Email is on/)
 await on.send('/auth/invite', { email: 'admin@studio.example', displayName: 'Admin', role: 'admin', returnTo: '/app' }, on.owner)
 assert.match((await on.cmd('signer.owner-code', { id: offer.id, version: 3 }, await on.confirmMail('admin@studio.example'), 403)).error, /Only the owner makes an acceptance code/)
 assert.equal((await on.send(path + '/action?name=code.request', {}, '')).status, 200)
 const emailed = (await on.db.prepare("SELECT body FROM p_mail WHERE body LIKE '%verification code is%'").first('body')).match(/\b\d{6}\b/)[0]
 await on.db.prepare("UPDATE p_shares SET code_method='owner code'").run()
 assert.equal((await on.send(path + '/action?name=code.verify', { code: emailed }, '')).status, 401)
 await on.db.prepare("UPDATE p_shares SET code_method='mailbox code'").run()
 assert.equal((await on.send(path + '/action?name=code.verify', { code: emailed }, '')).status, 200)
}

/** A client who agreed to texts proves who signs with a text code and accepts by link. */
async function byTextCode(t) {
 const texts = [], recipient = 'kim@vale.example'
 const h = await harness({ origin: 'https://studio.example', auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'none', TWILIO_ACCOUNT_SID: 'synthetic-9801', TWILIO_AUTH_TOKEN: 'synthetic-9802', TWILIO_FROM: '+15005550006' },
  outboundService: async request => {
   assert.equal(new URL(request.url).hostname, 'api.twilio.com')
   texts.push(Object.fromEntries(new URLSearchParams(await request.text())))
   return Response.json({ sid: 'synthetic-' + texts.length }, { status: 201 })
  } })
 t.after(() => h.close())
 await finishSetup(h)
 // Midday, so no quiet hours hold the code.
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date('2030-03-09T12:00:00Z'), cron: '*/15 * * * *' })
 const client = await h.cmd('client.save', { name: 'Kim Vale', email: recipient })
 const offer = await h.cmd('proposal.prepare', { clientId: client.id, title: 'Hedge care', scope: 'One visit.', depositPercent: '25', packages: [{ id: 'one', label: 'Visit', price: '100.00' }] })
 await h.cmd('proposal.approve', { id: offer.id, version: 1, revision: 1 })
 const link = new URL((await h.cmd('proposal.send', { id: offer.id, version: 2 })).shareUrl).pathname
 const settings = async () => (await h.send('/app/proposal?id=' + offer.id, undefined, h.owner, page)).text
 const button = /Require a text code to accept by link<\/button>/
 assert.doesNotMatch(await settings(), button)
 await h.cmd('sms.configure', { id: offer.id, version: 3, consent: true, recipient, phone: '+12025550140', firm: 'Studio', purposes: ['identity'], disclosure: 'Verification codes from Studio. Reply STOP to stop all texts.',
  assentedAt: '2030-03-09T11:00:00Z', method: 'Recipient spoke to the owner', evidence: 'Recorded in person', timeZone: 'UTC' })
 assert.match(await settings(), button)
 assert.match((await h.send(link, undefined, '', page)).text, /How to accept this offer/)
 await h.cmd('signer.method', { id: offer.id, version: 3, method: 'SMS code' })
 assert.doesNotMatch(await settings(), button)
 const opened = (await h.send(link, undefined, '', page)).text
 assert.match(opened, /name=code\.request/)
 assert.doesNotMatch(opened, /How to accept this offer/)
 const asked = await h.send(link + '/action?name=code.request', {}, '')
 assert.equal(asked.status, 200, asked.text)
 const verified = await h.send(link + '/action?name=code.verify', { code: texts.at(-1).Body.match(/\b\d{6}\b/)[0] }, '')
 const accepted = await h.send(link + '/action?name=accept', { optionId: 'one', name: 'Kim Vale', consent: true }, verified.cookie)
 assert.equal(accepted.status, 200, accepted.text)
 assert.equal((await h.db.prepare('SELECT method FROM p_signature_facts WHERE proposal_id=?').bind(offer.id).first('method')), 'SMS code')
}
