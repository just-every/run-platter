import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { businessLab } from './business-lab.mjs'
import { pdfPages } from './pdf-document.mjs'

const once = () => ({ idempotency_key: randomUUID() }), dana = 'dana@buyer.example'
const packages = [{ id: 'one', label: 'Site', price: '1200.00' }]

test('FOLLOW-012 nothing a person or an agent sends reaches someone who said stop, and their own codes and answers do', { timeout: 120000 }, async t => {
 const { h, mail, settings, policy, agent } = await businessLab(t)
 await settings()
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', body: 'confirm=yes', redirect: 'manual', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 await policy([{ id: 'all', class: '*', do: 'autonomous' }])
 const seller = agent({ scopes: ['proposals.read', 'clients.write', 'proposals.write', 'proposals.deliver', 'revisions.deliver', 'offers.suggest'] })
 const clientId = (await h.cmd('client.save', { name: 'Dana Reed', email: dana })).id
 const version = async id => (await seller.call('platter.proposals.read', { id })).version
 const act = (name, input) => h.send('/api/platter/command', { name, input }, h.owner)
 const prepare = async title => {
  const { id } = await h.cmd('proposal.prepare', { clientId, title, scope: 'New site', depositPercent: 25, packages })
  await h.cmd('proposal.approve', { id, revision: 1, version: 1 })
  return id
 }
 const send = async title => { const id = await prepare(title); return { id, path: new URL((await h.cmd('proposal.send', { id, version: await version(id) })).shareUrl).pathname } }
 const signed = await send('Site'), revised = await send('App'), withdrawn = await send('Logo'), bounced = await send('Care')
 const verify = async path => {
  assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
  return (await h.send(path + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })).cookie
 }
 const cookie = await verify(revised.path)
 assert.equal((await h.send(revised.path + '/action?name=question.create', { revision: 1, section: 'pricing', text: 'Could it be 1,100?' }, cookie)).status, 200)
 const questionId = await h.db.prepare('SELECT id FROM p_questions').first('id')
 await seller.call('platter.offers.suggest', { id: revised.id, revision: 1, version: await version(revised.id), optionId: 'one', price: '1100.00', ...once() })
 await h.cmd('proposal.approve', { id: revised.id, revision: 2, version: await version(revised.id) })
 await seller.call('platter.revisions.inspect', { id: revised.id, revision: 2, version: await version(revised.id) })

 await seller.call('platter.clients.stop', { emails: ['Dana@Buyer.example'], reason: 'Said so on the phone', ...once() })
 const since = mail.length, toDana = () => mail.slice(since).filter(message => message.to.includes(dana)).map(message => message.subject)

 // The revised offer, a fresh invitation, a corrected address, a new signer and a request for items are refused before anything changes.
 const waiting = { id: revised.id, version: await version(revised.id) }
 assert.match((await seller.answer('platter.revisions.inspect', { ...waiting, revision: 2 })).text, /asked not to be emailed/)
 const share = () => h.db.prepare('SELECT token,revision FROM p_shares WHERE proposal_id=?').bind(revised.id).first(), before = await share()
 const refused = async (name, input) => { const answer = await act(name, input); assert.equal(answer.status, 409, name + ': ' + answer.text); assert.match(answer.text, /asked not to be emailed/) }
 await refused('proposal.send', waiting)
 await refused('proposal.send', { id: await prepare('Next'), version: 2 })
 await refused('proposal.send', { id: signed.id, version: await version(signed.id) })
 assert.deepEqual(await share(), before)

 // A person can still make the client link and pass it on. No email is written, and an agent cannot do it for them.
 const next = (await h.state()).proposals.find(proposal => proposal.title === 'Next'), nextPage = await h.send('/app/proposal?id=' + next.id, undefined, h.owner, { accept: 'text/html' })
 assert.match(nextPage.text, /asked not to be emailed on/); assert.match(nextPage.text, /Make the client link without email/); assert.doesNotMatch(nextPage.text, /Review invitation email/)
 const told = (await seller.call('platter.buyers.options', { id: next.id })).options.find(option => option.act === 'send_first_offer')
 assert.equal(told.by, 'person'); assert.match(told.note, /asked not to be emailed/); assert.match(told.note, /Make the client link without email/)
 const step = (await seller.call('platter.proposals.overview', {})).open.find(row => row.id === next.id).next
 assert.deepEqual([step.step, step.by], ['send_offer', 'person']); assert.match(step.how, /platter\.buyers\.options/)
 const queued = () => h.db.prepare('SELECT COUNT(*) FROM p_mail').first('COUNT(*)'), waitingMail = await queued()
 const handed = await h.cmd('proposal.send', { id: next.id, version: await version(next.id), delivery: 'by_hand' })
 assert.match(handed.notMailed, /Pass this link on to the client yourself/)
 assert.equal((await h.send(new URL(handed.shareUrl).pathname)).status, 200)
 assert.equal(await queued(), waitingMail)
 const paperOf = async id => (await pdfPages(await (await h.mf.dispatchFetch(h.origin + '/api/platter/document-export?format=pdf&id=' + id, { headers: { cookie: h.owner } })).arrayBuffer())).join(' ')
 assert.match(await paperOf(next.id), /Sign to accept this offer/)
 await h.cmd('client.stop', { email: 'new@buyer.example' })
 await refused('signer.replace', { id: withdrawn.id, version: await version(withdrawn.id), recipient: 'new@buyer.example', reason: 'Left' })
 await h.db.prepare("INSERT INTO p_bounce_notices(id,proposal_id,sender_id,recipient,created_at) SELECT 'bounce',proposal_id,sender_id,recipient,1 FROM p_mail WHERE proposal_id=? AND sender_id IS NOT NULL").bind(bounced.id).run()
 await refused('delivery.correct', { noticeId: 'bounce', email: 'new@buyer.example' })

 // A withdrawal is still made. Its notice is held with the reason, and with when and where the person said stop.
 await h.cmd('proposal.withdraw', { id: withdrawn.id, version: await version(withdrawn.id), reason: 'No longer offered' })
 const held = await h.db.prepare("SELECT held_reason FROM p_mail WHERE proposal_id=? ORDER BY rowid DESC").bind(withdrawn.id).first('held_reason')
 const { at } = (await h.state()).stops.find(stop => stop.email === dana)
 assert.equal(held, `refused:recipient_stopped:${at}:Platter, recorded by an agent: Said so on the phone`)

 // The buyer's own code arrives, they sign, and only the company gets its copy by email.
 const signer = await verify(signed.path)
 assert.equal((await h.send(signed.path + '/action?name=accept', { optionId: 'one', name: 'Dana Reed', consent: true, revision: 1 }, signer)).status, 200)
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(), cron: '*/15 * * * *' })
 const copies = (await seller.call('platter.proposals.engagement', { id: signed.id })).signedCopies, copy = copies.find(entry => entry.to === 'buyer')
 assert.deepEqual([copy.status, copies.find(entry => entry.to === 'firm').status], ['rejected', 'accepted'])
 assert.match(copy.reason, /asked not to be emailed/); assert.match(copy.next, /A person downloads the signed agreement/)
 assert.equal((await h.mf.dispatchFetch(h.origin + signed.path + '/agreement.pdf', { headers: { cookie: signer } })).status, 200)

 // Their question gets its answer.
 await h.cmd('question.answer', { id: revised.id, questionId, text: 'We can talk about it.' })
 assert.deepEqual(toDana().map(subject => subject.split(':')[0].replace(/^.*verification code.*$/i, 'code')), ['code', 'Answer to your question'])

 // Only the owner lifts it. Then the same revised offer goes out once.
 assert.equal((await act('client.unstop', { email: dana })).status, 400)
 await h.cmd('client.unstop', { email: dana, confirm: 'yes' })
 await h.cmd('proposal.send', { id: revised.id, version: await version(revised.id) })
 assert.equal(toDana().length, 3)
 // Stopping again works on a record that was lifted.
 await h.cmd('client.stop', { email: dana, reason: 'Changed their mind' })
 assert.deepEqual((await h.state()).stops.map(stop => [stop.email, stop.reason]), [[dana, 'Changed their mind'], ['new@buyer.example', 'Asked not to be emailed']])
 // The offer passed on by hand can be signed on the sender's own device. That signs the sender out, so it comes last.
 assert.ok((await h.send('/hosted-signing/start', { id: next.id, version: await version(next.id), signerName: 'Dana Reed' }, h.owner)).cookie)
 assert.equal(toDana().length, 3)
})
