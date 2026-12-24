import assert from 'node:assert/strict'
import { autonomous, businessLab, letsSendsGo, once } from './business-lab.mjs'

const day = 86400000, linked = /\/p\/[a-f0-9]{64}/
const extra = (id, label, unitPrice, more = {}) => ({ id, label, unitPrice, min: 1, max: 5, quantity: 1, editable: true, ...more })

/** The first weeks after a move: who the client reads the letter is from, a wrong address put right, a no, more time, and extras. */
export async function firstWeeks(t) {
 const lab = await businessLab(t, { worker: 'tests/business-clock-worker.mjs' }), { h, mail, agent } = lab
 await lab.settings({ display_name: 'Slaney & Daughters', timezone: 'Europe/Dublin' }); await lab.policy([letsSendsGo, autonomous])
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 let owner = h.owner
 const command = (name, input, status, who = owner) => h.cmd(name, input, who, status)
 const row = async id => (await h.state(owner)).proposals.find(p => p.id === id)
 const exact = async id => { const { version, revision } = await row(id); return { id, version, revision } }
 const packages = [{ id: 'one', label: 'Shaker', price: '1200.00' }]
 const client = async (name, email) => (await command('client.save', { name, email })).id
 const offer = async (clientId, title, more = {}) => {
  const { id } = await command('proposal.prepare', { clientId, title, scope: 'A kitchen.', depositPercent: 25, packages, ...more })
  await command('proposal.approve', await exact(id))
  return id
 }
 const send = async (id, more = {}) => new URL((await command('proposal.send', { ...await exact(id), ...more })).shareUrl).pathname
 const to = address => mail.filter(m => m.to.includes(address))
 const verified = async (path, address) => {
  assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
  assert.deepEqual(mail.at(-1).to, [address], 'the code goes where the link went')
  return (await h.send(path + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })).cookie
 }
 const opened = async (path, cookie) => (await h.send(path, undefined, cookie)).text

 // The invitation names the company first, whoever sends it, and the page's top line and tab do too.
 const scopes = ['proposals.read', 'clients.write', 'proposals.write', 'proposals.deliver'], s = agent({ scopes })
 const nolan = await client('Nolan', 'nolan@old.example'), first = await offer(nolan, 'Nolan kitchen')
 const at = await exact(first), { digest, message } = await s.call('platter.deliveries.inspect', at)
 assert.match(message, /^Slaney & Daughters\n\nReview your proposal/)
 await s.call('platter.proposals.send', { ...at, digest, ...once() })
 assert.match(mail.at(-1).text, /^Slaney & Daughters\n\nReview your proposal/)
 const path = mail.at(-1).text.match(linked)[0], page = await opened(path)
 assert.match(page, /<title>[^<]* · Slaney &amp; Daughters<\/title>/)
 // The composer's own text is the same, so what a person leaves alone is what goes.
 assert.match((await h.send('/app/proposal?id=' + first, undefined, owner)).text, /<textarea[^>]*name="mailMessage"[^>]*>Slaney &amp; Daughters\n\nReview/)

 // A wrong address is put right by the owner or an admin. The offer that went out stays with the address it went to.
 const draft = (await command('proposal.prepare', { clientId: nolan, title: 'Nolan pantry', scope: 'Shelves.', depositPercent: 0, packages })).id
 const correct = { id: nolan, from: 'nolan@old.example', email: 'Nolan@new.example' }
 const colleague = async (email, role) => {
  await h.send('/auth/invite', { email, displayName: email, role: 'member', returnTo: '/app' }, owner)
  const cookie = await joined(email), person = (await h.state(owner)).teamPeople.find(p => p.email === email)
  await command('member.set', { operatorId: person.id, version: person.version ?? 0, role, teams: [] })
  return cookie
 }
 const joined = async email => {
  const link = new URL(to(email).at(-1).text.match(/https:\/\/\S+/)[0])
  return (await h.send('/auth/confirm', { token: link.searchParams.get('token') ?? link.hash.replace(/^#(token=)?/, '') })).cookie
 }
 const sales = await colleague('sales@slaney.example', 'sales'), admin = await colleague('admin@slaney.example', 'admin')
 await command('client.correct', correct, 403, sales)
 const before = await exact(draft)
 await command('client.correct', { ...correct, from: 'someone@else.example' }, 409, admin)
 await command('client.correct', correct, 200, admin)
 assert.equal((await row(draft)).version, before.version + 1, 'whoever was about to send reads the draft again')
 const clients = (await h.send('/app/clients', undefined, admin)).text
 assert.ok(clients.includes('nolan@new.example') && clients.includes('Save the correct address') && !clients.includes('Do not email this person') && !clients.includes('people.csv'))
 const cookie = await verified(path, 'nolan@old.example')
 assert.equal((await h.send(path + '/action?name=accept', { optionId: 'one', name: 'Mary Nolan', consent: 'yes', revision: 1 }, cookie)).status, 200)
 assert.equal(await h.db.prepare('SELECT email FROM p_acceptances WHERE proposal_id=?').bind(first).first('email'), 'nolan@old.example')
 await command('proposal.approve', await exact(draft)); await send(draft)
 assert.deepEqual(mail.at(-1).to, ['nolan@new.example'])
 const taken = await client('Other', 'other@new.example')
 await command('client.correct', { id: taken, from: 'other@new.example', email: 'nolan@new.example' }, 409)
 // An offer still open shows where its next link goes.
 await command('client.correct', { id: nolan, from: 'nolan@new.example', email: 'nolan@third.example' })
 assert.match((await h.send('/app/proposal?id=' + draft, undefined, owner)).text, /Recipient <strong>nolan@new\.example<\/strong>, where the last link went/)
 // Said for either address, a stop holds for both, so the offer that is out stops writing too.
 const stops = async () => (await h.state(owner)).stops.map(stop => stop.email).sort()
 await command('client.stop', { email: 'nolan@third.example' })
 assert.deepEqual(await stops(), ['nolan@new.example', 'nolan@old.example', 'nolan@third.example'])
 for (const email of await stops()) await command('client.unstop', { email, confirm: 'yes' })
 assert.deepEqual(await stops(), [])
 await command('client.stop', { email: 'nolan@new.example' }); assert.ok((await stops()).includes('nolan@third.example'))
 // Signers named on an offer that is not sent keep their own address, so the correction says where to change it first.
 const pair = await client('Pair', 'ann@pair.example'), both = (await command('proposal.prepare', { clientId: pair, title: 'Pair kitchen', scope: 'A kitchen.', depositPercent: 0, packages })).id
 const plan = [{ id: 'client', name: 'Ann', email: 'ann@pair.example', role: 'signer', group: 1 }, { id: 'bo', name: 'Bo', email: 'bo@pair.example', role: 'signer', group: 2 }]
 await command('recipient.save', { ...await exact(both), recipients: plan })
 const refused = await command('client.correct', { id: pair, from: 'ann@pair.example', email: 'ann@home.example' }, 409)
 assert.match(refused.error, /still name the old address.*Pair kitchen/)
 // Whoever said stop still gets none under the corrected address.
 await command('client.stop', { email: 'other@new.example' })
 await command('client.correct', { id: taken, from: 'other@new.example', email: 'other@third.example' })
 const quiet = await offer(taken, 'Quiet kitchen'), sentSoFar = mail.length
 await command('proposal.send', await exact(quiet), 409)
 assert.equal(mail.length, sentSoFar)

 // A client's own no: the page still says so when they open the link again.
 const byrne = await client('Byrne', 'byrne@home.example'), no = await send(await offer(byrne, 'Byrne kitchen'))
 const said = await verified(no, 'byrne@home.example')
 assert.equal((await h.send(no + '/action?name=decline', { revision: 1, reason: 'Too dear' }, said)).status, 410)
 const again = await h.send(no)
 assert.equal(again.status, 410); assert.match(again.text, /You declined this proposal/); assert.doesNotMatch(again.text, /withdrawn/i); assert.match(again.text, / · Slaney &amp; Daughters<\/title>/)
 assert.equal((await h.send(no + '/data.json')).value.error, 'You declined this proposal')
 // What the firm takes back is still called withdrawn.
 const back = await offer(byrne, 'Byrne pantry'), taking = await send(back)
 await command('proposal.withdraw', { ...await exact(back), reason: 'Fully booked', notice: 'no' })
 assert.match(await opened(taking), /This proposal has been withdrawn/)

 // A changed package keeps the extras it also offers at the same price, and drops the rest.
 const monthly = { interval: 'monthly', term: 12, startsOn: '2099-01-31' }
 const choice = await send(await offer(byrne, 'Byrne choice', { packages: [
  { id: 'one', label: 'Shaker', price: '1200.00', optionalItems: [extra('taps', 'Brass taps', '100.00'), extra('oil', 'Oil finish', '50.00'), extra('care', 'Care', '10.00', monthly)] },
  { id: 'two', label: 'Oak', price: '2000.00', optionalItems: [extra('tap-2', 'Brass taps', '100.00'), extra('oil', 'Oil finish', '75.00')] }] }))
 const kept = await opened(choice + '?optionId=two&itemsOptionId=one&add.taps=yes&qty.taps=3&add.oil=yes&qty.oil=1&add.care=yes&qty.care=1')
 assert.match(kept, /Brass taps · 3 × \$100\.00 USD = \$300\.00 USD/); assert.match(kept, /aria-label="Selected total">\$2,300\.00/)
 assert.doesNotMatch(kept, /<li>(Oil finish|Care) ·/)
 // Platter renews no fee, so the client reads the day it ends before.
 const fee = await opened(choice + '?optionId=one&add.care=yes&qty.care=1')
 assert.match(fee, /ends before 2100-01-31/); assert.doesNotMatch(fee, /renewal date/i)

 // The tax form opens on what is saved, its first day included.
 await command('tax.company', { version: (await h.state(owner)).taxSettings.version, country: 'IE', registration: ['IE', '1234567X'].join(''), standardRate: '23', reducedRate: '13.5', startsOn: '2020-01-01', pricesIncludeTax: 'no' })
 assert.match((await h.send('/app/settings', undefined, owner)).text, /name="startsOn"[^>]*value="2020-01-01"/)

 // More time: one mail to the owner when the client asks, one to the client when the offer is open again, and no other letter that day.
 const walsh = await client('Walsh', 'walsh@home.example'), late = await offer(walsh, 'Walsh kitchen')
 await command('expiry.set', { ...await exact(late), mode: 'days', days: 2 })
 await command('reminder.configure', { ...await exact(late), enabled: 'yes', consent: 'yes', timeZone: 'Europe/Dublin', afterDays: '1, 4', beforeDays: '1', cap: 5, subject: 'Your kitchen', message: 'Have a look.' })
 const door = await send(late)
 // The second signer of a public form is invited after the first has signed, so their link does not go out early.
 await command('expiry.set', { ...await exact(both), mode: 'days', days: 2 }); await command('proposal.approve', await exact(both))
 await command('proposal.send', await exact(both))
 await h.db.batch([h.db.prepare('INSERT INTO p_public_signing_submissions(proposal_id,review_id,name,company) VALUES(?1,?1,?2,?2)').bind(both, 'Pair'), h.db.prepare('DELETE FROM p_invitation_messages WHERE proposal_id=? AND recipient=?').bind(both, 'bo@pair.example')])
 await lab.later(3 * day); await lab.renew(); owner = await lab.signIn()
 // Noon two days after it closed, so quiet hours hold nothing back.
 const noon = (await row(late)).expiry.deadlineAt + 2.5 * day, cron = async at => (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(at), cron: '*/15 * * * *' })
 await cron(noon)
 assert.equal((await row(late)).status, 'expired')
 const mary = await verified(door, 'walsh@home.example'), asks = () => mail.filter(m => m.subject === 'Client asks for more time: Walsh kitchen')
 for (const press of [1, 2]) assert.equal((await h.send(door + '/action?name=expiry.reopen', {}, mary)).status, 200, 'press ' + press)
 assert.deepEqual(asks().map(m => m.to), [[h.auth.OWNER_EMAIL]]); assert.match(asks()[0].text, /walsh@home\.example asks to reopen revision 1/)
 const letters = () => to('walsh@home.example').filter(m => !/code/i.test(m.subject)).map(m => m.subject), had = letters().length
 await h.db.prepare('INSERT INTO p_reopen_requests(id,proposal_id,revision,deadline_at,requested_at) SELECT ?,p.id,p.revision,e.deadline_at,e.deadline_at FROM p_proposals p JOIN p_expiry e ON e.proposal_id=p.id WHERE p.id=?').bind('pair-asks', both).run()
 await command('expiry.set', { ...await exact(both), mode: 'days', days: 60 })
 assert.deepEqual(mail.filter(m => m.subject === 'Your proposal is open again: Pair kitchen').map(m => m.to), [['ann@pair.example']])
 const reopened = new Date(Date.now() + 9 * day).toISOString().slice(0, 10)
 await command('expiry.set', { ...await exact(late), mode: 'date', date: reopened })
 assert.deepEqual(letters().slice(had), ['Your proposal is open again: Walsh kitchen'])
 assert.ok(mail.at(-1).text.includes(reopened) && mail.at(-1).text.includes(door), mail.at(-1).text)
 await cron(noon + 3600000)
 assert.equal(letters().length, had + 1, 'no reminder follows on the day of that mail')
 await cron(noon + day)
 assert.deepEqual(letters().slice(had + 1), ['Your kitchen'], 'it goes the next day')
 // Changing the day once more grants nothing new, so nobody hears of it.
 await command('expiry.set', { ...await exact(late), mode: 'days', days: 30 })
 assert.equal(letters().length, had + 2)

 // An email that came back is told to whoever sent it while they may send the offer. After that the owner hears it.
 const former = (await h.state(owner)).teamPeople.find(p => p.email === 'sales@slaney.example').id, told = noon + day + 3600000
 await h.db.prepare('INSERT INTO p_bounce_notices(id,proposal_id,recipient,sender_id,created_at) VALUES(?,?,?,?,?)').bind('came-back', late, 'walsh@home.example', former, told).run()
 await cron(told)
 assert.deepEqual(mail.filter(m => m.subject === 'Email returned: Walsh kitchen').map(m => m.to), [[h.auth.OWNER_EMAIL]])
 assert.deepEqual((await h.state(owner)).bounceNotices.map(notice => notice.id), ['came-back'], 'and finds it on the proposal')
 await command('delivery.dismiss', { noticeId: 'came-back', reason: 'Called them' })
}
