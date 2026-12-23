import assert from 'node:assert/strict'

/** While a changed offer waits, the client can still sign the one they have. Whoever changed it knows, and one act ends it. */
export async function stoppedSigning(s, waits) {
 const { h, agent, owner, mail } = s, scoped = await s.grant(['proposals.read', 'revisions.deliver', 'offers.suggest', 'proposals.deliver'])
 s.use(scoped)
 const page = async id => (await h.send('/app/proposal?id=' + id, undefined, h.owner)).text
 const linkOf = email => mail.findLast(m => m.to.includes(email) && /\/p\/[a-f0-9]{64}/.test(m.text)).text.match(/\/p\/[a-f0-9]{64}/)[0]
 const read = id => agent('read_proposal', { id })
 const signed = id => h.db.prepare('SELECT revision FROM p_acceptances WHERE proposal_id=?').bind(id).first('revision')
 const offer = async (number, clientId, email) => {
  const client = clientId ?? (await h.cmd('client.save', { name: 'Client ' + number, email })).id
  const work = { clientId: client, title: 'Offer ' + number, scope: 'One sign.', depositPercent: 10, packages: [{ id: 'one', label: 'Sign', price: '6000.00' }] }
  const { id } = await owner('proposal.prepare', work)
  await owner('proposal.approve', { id, revision: 1, version: 1 })
  await owner('proposal.send', { id, version: 2 })
  const change = async () => owner('proposal.negotiate', { ...work, id, version: (await read(id)).version, packages: [{ ...work.packages[0], price: '7500.00' }] })
  return { id, email, client, change }
 }
 const accept = (email, revision) => s.buyer({ email }, 'accept', { optionId: 'one', name: 'Dana Reed', consent: 'yes', revision })

 const first = await offer(1, null, 'one@example.test'), old = linkOf(first.email)
 // Nothing waits, so there is nothing to say and nothing to stop.
 assert.equal((await read(first.id)).clientHas, undefined)
 await h.cmd('proposal.hold', { id: first.id, version: 3 }, h.owner, 409)
 await first.change()
 let has = (await read(first.id)).clientHas
 assert.deepEqual([has.revision, has.canSign, has.state], [1, true, 'open'])
 assert.match(has.says, /the client can still sign revision 1 at its price: Sign: USD 6,000\.00/)
 assert.match(has.howToStop, /a person stops signing on the proposal page/)
 const waiting = (await agent('platter.proposals.overview')).open.find(row => row.id === first.id)
 assert.match(waiting.next.why, /can still sign revision 1 at its price: Sign: USD 6,000\.00/)
 const before = await page(first.id)
 for (const text of ['the client can still sign revision 1 at its price: Sign: USD 6,000.00', 'Stop signing until the new version is sent']) assert.ok(before.includes(text), text)
 // The default stands: they sign what they have, and the draft can no longer be sent.
 assert.equal((await h.send(old)).status, 200)

 const count = mail.length, version = (await read(first.id)).version
 await h.cmd('proposal.hold', { id: first.id, version: version - 1 }, h.owner, 409)
 await owner('proposal.hold', { id: first.id, version })
 const closed = await h.send(old)
 assert.equal(closed.status, 410)
 assert.match(closed.text, /A new version is coming/); assert.match(closed.text, /can no longer be signed/); assert.doesNotMatch(closed.text, /withdrawn|replaced/i)
 assert.equal(mail.length, count, 'stopping writes to nobody')
 await h.cmd('proposal.hold', { id: first.id, version: version + 1 }, h.owner, 409)
 has = (await read(first.id)).clientHas
 assert.deepEqual([has.canSign, has.state, has.howToStop], [false, 'stopped', undefined])
 const after = await page(first.id)
 assert.ok(after.includes('Signing is stopped.') && !after.includes('Stop signing until the new version is sent') && !after.includes('/p/undefined'))
 assert.match((await agent('platter.buyers.options', { id: first.id })).options.find(option => option.act === 'send_link_again').reason, /Signing is stopped/)
 // Nothing that opens a link or a signature on the old revision gets round it.
 await h.cmd('proposal.send', { id: first.id, version: version + 1 }, h.owner, 409)
 // The new revision reaches the same person and is the only one they can sign.
 await owner('proposal.approve', { id: first.id, revision: 2, version: version + 1 })
 const at = { id: first.id, revision: 2, version: version + 2 }, { digest, clientHas } = await agent('inspect_delivery', at)
 assert.equal(clientHas.state, 'stopped')
 assert.equal((await agent('platter.proposals.send', { ...at, digest, operationKey: 'after-stop' })).currentRevision, 2)
 assert.notEqual(linkOf(first.email), old)
 assert.ok((await h.send(linkOf(first.email))).text.includes('7,500.00'))
 assert.match((await h.send(old)).text, /invitation was replaced/)
 assert.equal(await accept(first.email, 2), 200)

 // Stopped and then taken back for good: the client is told that, at the address the offer went to.
 const second = await offer(2, null, 'two@example.test'), link = linkOf(second.email)
 await second.change()
 const held = await owner('proposal.hold', { id: second.id, version: (await read(second.id)).version })
 await owner('proposal.withdraw', { id: second.id, version: held.version, reason: 'We are fully booked', notice: 'yes' })
 assert.deepEqual([mail.at(-1).to, /has withdrawn this proposal/.test(mail.at(-1).text)], [[second.email], true])
 assert.match((await h.send(link)).text, /This proposal has been withdrawn/)

 // Stopped, and then the waiting change is dropped: a person is told, and a fresh link opens the offer they had again.
 const dropped = await offer(9, null, 'nine@example.test'), sent = await read(dropped.id)
 const idea = await agent('platter.offers.suggest', { id: dropped.id, revision: sent.revision, version: sent.version, optionId: 'one', price: '7000.00' })
 const ended = await owner('proposal.hold', { id: dropped.id, version: idea.version })
 const { version: alone } = (await owner('offer-suggestion.dismiss', { id: dropped.id, version: ended.version, suggestionId: idea.suggestionId }), await read(dropped.id))
 assert.match((await read(dropped.id)).clientHas.says, /no new version is waiting\. The client can sign nothing until a person sends a fresh client link/)
 const step = (await agent('platter.proposals.overview')).open.find(row => row.id === dropped.id).next
 assert.deepEqual([step.step, step.by], ['fix_delivery', 'person'])
 await owner('proposal.send', { id: dropped.id, version: alone })
 assert.equal((await read(dropped.id)).clientHas, undefined)
 assert.equal(await accept(dropped.email, 1), 200)

 // Signing and stopping in the same moment. Whichever comes first, there is one outcome and both sides read the same.
 const outcomes = new Set()
 for (let number = 3; number < 3 + waits.length; number++) {
  const race = await offer(number, null, `client${number}@example.test`)
  assert.equal(await s.buyer({ email: race.email }, 'question.create', { revision: 1, section: 'scope', text: 'When?' }), 200)
  await race.change()
  const stop = { id: race.id, version: (await read(race.id)).version }, wait = waits[number - 3], later = ms => new Promise(resolve => setTimeout(resolve, ms))
  const [sign, hold] = await Promise.all([later(Math.max(0, wait)).then(() => accept(race.email, 1)),
   later(Math.max(0, -wait)).then(() => h.send('/api/platter/command', { name: 'proposal.hold', input: stop }, h.owner))])
  const agreement = await signed(race.id)
  assert.equal((sign === 200) + (hold.status === 200), 1, `sign ${sign}, stop ${hold.status}`)
  assert.equal(agreement, sign === 200 ? 1 : null)
  if (sign !== 200) assert.match((await h.send(linkOf(race.email))).text, /A new version is coming/)
  outcomes.add(sign === 200 ? 'signed' : 'stopped')
 }
 return outcomes
}
