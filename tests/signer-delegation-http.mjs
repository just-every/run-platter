import assert from 'node:assert/strict'
import { pdfPages } from './pdf-document.mjs'
import { decision, recipientFixture, roles, verifyRecipient } from './recipients-http.mjs'

const delegate = { name: 'Casey Operations', recipient: 'operations@example.test' }
const pathOf = url => new URL(url).pathname
const action = (h, path, data, cookie) => h.send(path + '/action?name=signer.delegate', data, cookie)
const row = async (h, id) => (await h.state()).proposals.find(p => p.id === id)

async function formPost(h, path, input, cookie) {
 const response = await h.mf.dispatchFetch(h.origin + path, {
  method: 'POST', redirect: 'manual',
  headers: { origin: h.origin, cookie, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(input),
 })
 return { status: response.status, text: await response.text() }
}

async function assertRevoked(h, path, cookie, scope) {
 for (const suffix of ['', '/data.json', '/download.pdf', '/certificate.json', '/certificate.pdf', '/agreement.pdf', '/attachments/synthetic-platter-1', '/media/synthetic-platter-1']) {
  const response = await h.send(path + suffix, undefined, cookie)
  assert.equal(response.status, 410, suffix)
  assert.equal(response.text.includes(scope), false)
 }
 assert.equal((await decision(h, path, cookie)).status, 410)
}

async function assertFresh(h, path, staleCookie, scope) {
 const page = await h.send(path, undefined, staleCookie)
 assert.equal(page.status, 200)
 assert.equal(page.text.includes('Send verification code'), true)
 assert.equal(page.text.includes(scope), false)
 for (const suffix of ['/data.json', '/attachments/synthetic-platter-1', '/media/synthetic-platter-1']) {
  assert.equal((await h.send(path + suffix, undefined, staleCookie)).status, 401, suffix)
 }
 assert.equal((await decision(h, path, staleCookie)).status, 401)
}

async function invitation(h, id, recipient) {
 const outbox = (await h.state()).outbox
 const mail = outbox.find(m => m.proposal_id === id && m.recipient === recipient && m.body.includes('/p/'))
 assert.ok(mail, 'the active mailbox receives the invitation')
 return pathOf(mail.body.trim().split('\n').at(-1))
}

export async function delegationHttp(h) {
 const setup = await formPost(h, '/setup', { confirm: 'yes' }, h.owner)
 assert.equal(setup.status, 303)
 const recipients = roles(h.auth.OWNER_EMAIL)
 const p = await recipientFixture(h, 'Delegated leadership agreement', recipients)
 const { ceo, cfo, owner } = p.links
 const scope = p.offer.scope
 const cfoCookie = await verifyRecipient(h, cfo)
 const ceoCookie = await verifyRecipient(h, ceo)
 const ownerCookie = await verifyRecipient(h, owner)
 const ownerPage = '/app/proposal?id=' + p.id
 const ownerAction = name => '/app/action?name=' + name + '&returnTo=/app/proposal'
 const current = await row(h, p.id)
 assert.equal((await h.send(ownerPage, undefined, h.owner)).text.includes('Allow signer delegation'), true)
 assert.equal((await h.send(cfo, undefined, cfoCookie)).text.includes('Send delegation invitation'), false)
 assert.equal((await action(h, cfo, delegate, cfoCookie)).status, 409)
 assert.equal((await row(h, p.id)).signerReplacements.length, 0)

 const enabled = await formPost(h, ownerAction('signer.delegation.set'), { id: p.id, version: current.version, enabled: 'yes' }, h.owner)
 assert.equal(enabled.status, 200)
 assert.equal(enabled.text.includes('Turn off signer delegation'), true)
 assert.equal((await action(h, cfo, delegate)).status, 401)
 assert.equal((await action(h, owner, delegate, ownerCookie)).status, 403)
 assert.equal((await action(h, cfo, { ...delegate, recipient: recipients[0].email }, cfoCookie)).status, 400)
 assert.equal((await decision(h, ceo, ceoCookie)).status, 200)
 assert.equal((await action(h, ceo, delegate, ceoCookie)).status, 409, 'a signed slot cannot delegate even before completion')
 const before = await row(h, p.id)
 const clientPage = await h.send(cfo, undefined, cfoCookie)
 assert.equal(clientPage.text.includes('Send delegation invitation'), true)

 const response = await formPost(h, cfo + '/action?name=signer.delegate', delegate, cfoCookie)
 assert.equal(response.status, 200)
 assert.equal(response.text.includes('Signing delegated'), true)
 assert.equal(response.text.includes(scope), false)
 const delegatePath = await invitation(h, p.id, delegate.recipient)
 assert.equal(response.text.includes(delegatePath), false)
 const notice = (await h.state()).outbox.find(m => m.proposal_id === p.id && m.subject === 'Proposal signature delegated')
 assert.equal(notice?.recipient, h.auth.OWNER_EMAIL)
 assert.equal(notice.body.includes(delegate.name), true)
 assert.equal(notice.body.includes(delegatePath), false)
 const after = await row(h, p.id)
 const history = after.signerReplacements[0]
 const undo = { id: p.id, version: after.version, delegationId: history.id }
 assert.equal(history.delegate_name, delegate.name)
 assert.deepEqual(JSON.parse(after.recipient_plan), recipients.map(r => r.id === 'cfo' ? { ...r, email: delegate.recipient } : r))
 for (const field of ['revision', 'approved_at', 'approved_by', 'scope', 'options', 'terms', 'recipientSignatures']) {
  assert.deepEqual(after[field], before[field], field)
 }
 assert.equal((await h.send(ownerPage, undefined, h.owner)).text.includes('Undo delegation'), true)
 await assertRevoked(h, cfo, cfoCookie, scope)
 await assertFresh(h, delegatePath, cfoCookie, scope)
 assert.equal((await h.send(ceo + '/data.json', undefined, ceoCookie)).status, 200, 'other slots keep their sessions')
 assert.equal((await decision(h, owner, ownerCookie)).status, 409, 'the countersigner still waits for position two')

 const memberEmail = 'other-sender@example.test'
 await h.send('/auth/invite', { email: memberEmail, displayName: 'Other sender', role: 'member', returnTo: '/app' }, h.owner)
 const member = await h.signIn(memberEmail)
 await h.cmd('signer.delegation.undo', undo, member, 403)
 const other = await h.cmd('proposal.prepare', p.offer)
 await h.cmd('signer.delegation.undo', { ...undo, id: other.id, version: 1 }, h.owner, 409)

 const delegateCookie = await verifyRecipient(h, delegatePath)
 const reviewed = await h.send(delegatePath + '/data.json', undefined, delegateCookie)
 assert.equal(reviewed.value.revision, before.revision)
 assert.equal(reviewed.value.scope, scope)
 assert.equal((await decision(h, delegatePath, delegateCookie, 'one', 'accept', { name: delegate.name })).status, 200)
 const partlySigned = await row(h, p.id)
 await h.cmd('signer.delegation.undo', { ...undo, version: partlySigned.version }, h.owner, 409)
 assert.equal((await h.send(ownerPage, undefined, h.owner)).text.includes('Undo delegation'), false)
 assert.equal((await decision(h, owner, ownerCookie)).status, 200)
 const certificate = await h.send(delegatePath + '/certificate.json', undefined, delegateCookie)
 assert.equal(certificate.status, 200)
 assert.equal(certificate.value.revision, before.revision)
 assert.deepEqual(certificate.value.signers.map(s => [s.slotId, s.email]), [
  ['ceo', recipients[0].email], ['cfo', delegate.recipient], ['owner', h.auth.OWNER_EMAIL],
 ])
 assert.deepEqual(certificate.value.delegations.map(s => [s.kind, s.slot_id, s.signing_position, s.old_recipient, s.new_recipient, s.delegate_name, s.replaced_at]), [
  ['delegation', 'cfo', 2, recipients[1].email, delegate.recipient, delegate.name, history.replaced_at],
 ])
 const pdf = await h.mf.dispatchFetch(h.origin + delegatePath + '/certificate.pdf', { headers: { cookie: delegateCookie } })
 assert.equal(pdf.status, 200)
 const certificateText = (await pdfPages(new Uint8Array(await pdf.arrayBuffer()))).join(' ')
 for (const value of ['Signer delegation', delegate.name, delegate.recipient, new Date(history.replaced_at).toISOString()]) {
  assert.ok(certificateText.includes(value), value)
 }
}

export async function delegationUndoHttp(h) {
 assert.equal((await formPost(h, '/setup', { confirm: 'yes' }, h.owner)).status, 303)
 const client = await h.cmd('client.save', { name: 'Leadership team', email: 'ceo@example.test' })
 const source = await h.cmd('proposal.prepare', {
  clientId: client.id, title: 'Signing handoff to undo', scope: 'Confidential leadership offer.',
  optionOne: 'Studio', priceOne: '2400', optionTwo: 'Campaign', priceTwo: '4200', depositPercent: '25',
 })
 const template = await h.cmd('template.save', { id: source.id, version: 1, name: 'Leadership agreements' })
 const off = await h.cmd('template.start', { id: template.id, version: 1, clientId: client.id })
 const defaults = await formPost(h, '/app/action?name=template.delivery&returnTo=/app',
  { id: template.id, version: 1, signerDelegation: 'yes' }, h.owner)
 assert.equal(defaults.status, 200)
 assert.equal(defaults.text.includes('Allow signer delegation on new proposals'), true)
 const p = await h.cmd('template.start', { id: template.id, version: 2, clientId: client.id })
 assert.equal((await row(h, p.id)).signer_delegation, 1)
 assert.equal((await row(h, off.id)).signer_delegation, 0)
 await h.cmd('template.delivery', { id: template.id, version: 2, signerDelegation: 'no' })
 assert.equal((await row(h, p.id)).signer_delegation, 1)
 await h.cmd('proposal.approve', { id: p.id, version: 1, revision: 1 })
 const sent = await h.cmd('proposal.send', { id: p.id, version: 2 })
 const originalPath = pathOf(sent.shareUrl)
 async function verify(path, recipient) {
  assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
  const mail = (await h.state()).outbox.find(m => m.proposal_id === p.id && m.recipient === recipient && m.subject === 'Your Platter verification code')
  const verified = await h.send(path + '/action?name=code.verify', { code: mail.body.match(/\b\d{6}\b/)[0] })
  assert.equal(verified.status, 200)
  assert.ok(verified.cookie)
  return verified.cookie
 }
 const originalCookie = await verify(originalPath, 'ceo@example.test')
 assert.equal((await action(h, originalPath, delegate, originalCookie)).status, 200)
 const delegatePath = await invitation(h, p.id, delegate.recipient)
 const delegateCookie = await verify(delegatePath, delegate.recipient)
 const delegated = await row(h, p.id)
 await h.cmd('proposal.negotiate', {
  id:p.id, version:delegated.version, clientId:client.id, title:'Pending separate negotiation', scope:'Proposed scope',
  optionOne:'Studio', priceOne:'2600', optionTwo:'Campaign', priceTwo:'4400', depositPercent:'25',
 })
 assert.equal((await h.send('/app/proposal?id='+p.id,undefined,h.owner)).text.includes('Undo delegation'),true)
 const undo = { id: p.id, version: delegated.version+1, delegationId: delegated.signerReplacements[0].id }
 const response = await formPost(h, '/app/action?name=signer.delegation.undo&returnTo=/app/proposal', undo, h.owner)
 assert.equal(response.status, 200)
 assert.equal(response.text.includes('Delegation undone'), true)
 const restored = await row(h, p.id)
 assert.equal(restored.negotiating,true)
 assert.equal(restored.sentRevision,1)
 const restoredPath = '/p/' + restored.shareToken
 assert.ok(restoredPath !== originalPath && restoredPath !== delegatePath)
 await h.cmd('signer.delegation.undo', { ...undo, version: restored.version }, h.owner, 409)
 for (const [path, cookie] of [[originalPath, originalCookie], [delegatePath, delegateCookie]]) {
  await assertRevoked(h, path, cookie, 'Confidential leadership offer.')
  await assertFresh(h, restoredPath, cookie, 'Confidential leadership offer.')
 }
 const restoredCookie = await verify(restoredPath, 'ceo@example.test')
 assert.equal((await decision(h, restoredPath, restoredCookie)).status, 200)
 assert.equal((await action(h, restoredPath, delegate, restoredCookie)).status, 409)
 const certificate = await h.send(restoredPath + '/certificate.json', undefined, restoredCookie)
 assert.equal(certificate.status, 200)
 assert.deepEqual(certificate.value.delegations.map(s => [s.kind, s.slot_id, s.new_recipient]), [
  ['delegation', 'client', delegate.recipient], ['delegation_undo', 'client', 'ceo@example.test'],
 ])
 assert.equal(certificate.value.signers[0].email, 'ceo@example.test')
}
