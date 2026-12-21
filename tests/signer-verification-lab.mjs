import assert from 'node:assert/strict'
import { rpc } from './proposal-delivery-lab.mjs'

export { tool, scope, scopes, reference, decision, mailbox, invited, verified, evidence }

const tool = 'read_signer_verification'
const scope = 'signers.verification.read'
const scopes = [scope]
const reference = ({ id, revision }) => ({ id, revision })
const decision = { name: 'Private signature', optionId: 'one', consent: true }
const mailbox = {
 role: 'signer', nameStatus: 'claimed', signingMethod: 'electronic',
 verificationStatus: 'channel_verified', verificationMethod: 'mailbox code', identityStatus: 'unproven',
}

async function invited(l, approved) {
 const sent = await l.h.cmd('proposal.send', approved)
 return { ...reference(approved), version: approved.version + 1, path: new URL(sent.shareUrl).pathname }
}

async function verified(l, path) {
 const action = (name, input, cookie) => l.h.send(path + '/action?name=' + name, input, cookie, { 'user-agent': 'Private device' })
 assert.equal((await action('code.request', {})).status, 200)
 const code = l.mail.at(-1).text.match(/\b\d{6}\b/)?.[0]
 assert.ok(code)
 const { status, cookie } = await action('code.verify', { code })
 assert.equal(status, 200)
 assert.ok(cookie)
 assert.equal((await l.h.send(path, undefined, cookie)).status, 200)
 return async (input = decision) => {
  const response = await action('accept', input, cookie)
  assert.equal(response.status, 200)
 }
}

async function evidence(l, key, offer, error) {
 const r = await l.transport(rpc(tool, reference(offer)), key)
 assert.equal(r.status, 200)
 assert.equal(r.headers.get('cache-control'), 'no-store')
 assert.ok(!/Private|@|\+1202|\/p\/|consent|cookie|iVBORw0KGgo|signatureMark|verifiedAt|verified_at|fieldValues|session|token|hostedBy|userAgent|location|slotId|[a-f0-9]{64}/i.test(r.text))
 const { result } = r.value
 if (error) {
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, error)
  return result
 }
 assert.ok(result && !result.isError)
 return JSON.parse(result.content[0].text)
}
