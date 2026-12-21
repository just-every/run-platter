import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'
import { signatureImage } from './pdf-document.mjs'
import { lab, headers, endpoint } from './proposal-delivery-lab.mjs'
import { scopes, reference, decision, mailbox, invited, verified, evidence } from './signer-verification-lab.mjs'

test('AI-003 built Worker keeps a native acceptance private and delegates only its exact channel evidence across restart', async t => {
 const l = await lab(t, { persistent: true })
 const reader = await l.issue({ scopes: ['proposals.read'] })
 const finance = await l.issue({ scopes: ['settlements.read'] })
 const document = { version: 1, blocks: [
  { id: 'ref', type: 'field', title: 'Reference', fieldKind: 'text', recipientRole: 'client', required: true },
 ] }
 const offer = await invited(l, await l.approved({ document }))
 const ref = reference(offer)
 const accept = await verified(l, offer.path)
 await accept({ ...decision, 'field:ref': 'Private field', signatureMethod: 'uploaded', signatureImage, signatureAdoption: 'yes' })
 const saved = await l.h.db.prepare(`SELECT snapshot FROM p_acceptances WHERE proposal_id=? AND revision=?`)
  .bind(ref.id, ref.revision).first('snapshot')
 assert.ok(saved.includes(signatureImage.split(',')[1]) && saved.includes('Private field'))
 const read = () => l.call('read_proposal', ref, reader)
 const signed = await read()
 assert.ok(!/Private field|Private signature|signatureMark|iVBORw0KGgo/.test(JSON.stringify(signed)))
 const { acceptedAt } = signed.acceptance
 assert.deepEqual(signed.acceptance, {
  revision: ref.revision, acceptedAt, optionId: 'one', currency: 'USD', totalCents: 10000, depositCents: 2500,
 })
 const settlement = await l.call('read_settlements', { id: ref.id }, finance)
 assert.equal(settlement.agreements[0].acceptedAt, acceptedAt)
 assert.equal(settlement.agreements[0].netReceivedCents, 0)
 assert.equal((await l.h.state()).proposals[0].acceptance.verificationMethod, 'mailbox code')
 const key = await l.issue({ scopes })
 const before = l.mail.length
 const expected = { ...ref, status: 'accepted', acceptedAt, participants: [mailbox] }
 assert.deepEqual(await evidence(l, key, ref), expected)
 await accept({ ...decision, name: 'Private replay' })
 await l.restart()
 assert.deepEqual(await evidence(l, key, ref), expected)
 assert.deepEqual((await read()).acceptance, signed.acceptance)
 assert.deepEqual((await read()).approval, signed.approval)
 assert.deepEqual((await l.call('read_settlements', { id: ref.id }, finance)).agreements, settlement.agreements)
 assert.equal(l.mail.length, before)
 assert.equal(await l.count('p_acceptances'), 1)
 assert.ok(await l.h.db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(ref.id).first('snapshot') === saved)
})

const plan = [
 { id: 'PrivateSlotA', name: 'Private first', email: 'first@example.test', role: 'signer', group: 1 },
 { id: 'PrivateSlotB', name: 'Private second', email: 'second@example.test', role: 'signer', group: 2 },
 { id: 'PrivateViewer', name: 'Private watcher', email: 'viewer@example.test', role: 'viewer', group: 1 },
]
async function configured(l, recipientPlan = plan) {
 const approved = await l.approved({ recipientPlan })
 const { recipients } = await l.h.cmd('proposal.send', approved)
 return { ...reference(approved), version: approved.version + 1, path: new URL(recipients[0].shareUrl).pathname }
}

test('SIGN-004 built Worker separates each completed role, hosted name and mailbox check in a mixed agreement', async t => {
 const l = await lab(t, { persistent: true })
 const { h } = l
 const key = await l.issue({ scopes })
 const offer = await configured(l, [...plan,
  { id: 'PrivateReview', name: 'Private reviewer', email: 'review@example.test', role: 'approver', group: 3 },
  { id: 'PrivateCounter', name: 'Private counter', email: h.auth.OWNER_EMAIL, role: 'countersigner', group: 4 },
 ])
 const first = await verified(l, offer.path)
 await first()
 await evidence(l, key, offer, /No completed acceptance.*409/)
 const path = '/hosted-signing'
 const start = await h.send(path + '/start', { id: offer.id, version: offer.version + 1 }, h.owner)
 assert.equal(start.status, 303)
 const next = async () => {
  assert.equal((await h.send(path + '/next', {}, start.cookie)).status, 303)
  const page = await h.send(path, undefined, start.cookie)
  const step = page.text.match(/name="step" value="([^"]+)"/)?.[1]
  assert.ok(step)
  return (action, input = {}) => h.send(path + '/action?name=' + action, { step, ...input }, start.cookie)
 }
 const second = await next()
 assert.equal((await second('accept', { ...decision, name: plan[1].name })).status, 303)
 const review = await next()
 assert.equal((await review('recipient.approve', { ...decision, name: 'Private reviewer' })).status, 303)
 const counter = await next()
 assert.equal((await counter('code.request')).status, 200)
 const code = l.mail.at(-1).text.match(/\b\d{6}\b/)?.[0]
 assert.ok(code)
 assert.equal((await counter('code.verify', { code })).status, 200)
 await evidence(l, key, offer, /No completed acceptance.*409/)
 assert.equal((await counter('accept', { ...decision, name: 'Private counter' })).status, 303)
 const hosted = { ...mailbox, signingMethod: 'in person', verificationMethod: null, verificationStatus: 'unverified' }
 const acceptedAt = await h.db.prepare('SELECT accepted_at FROM p_acceptances WHERE proposal_id=?').bind(offer.id).first('accepted_at')
 const expected = { ...reference(offer), status: 'accepted', acceptedAt, participants: [
  mailbox, hosted, { ...hosted, role: 'approver' }, { ...mailbox, role: 'countersigner', signingMethod: 'in person' },
 ] }
 const before = l.mail.length
 assert.deepEqual(await evidence(l, key, offer), expected)
 await l.restart()
 assert.deepEqual(await evidence(l, key, offer), expected)
 // Retained agreement with a missing independent signer row. Neither the
 // first signer's summary nor the embedded signatures can fill the gap.
 await l.h.db.prepare('DELETE FROM p_recipient_signatures WHERE proposal_id=? AND slot_id=?')
  .bind(offer.id, plan[1].id).run()
 const incomplete = structuredClone(expected)
 incomplete.participants[1] = { ...hosted, nameStatus: 'unknown', verificationStatus: 'unknown', signingMethod: null }
 assert.deepEqual(await evidence(l, key, offer), incomplete)
 assert.equal(l.mail.length, before)
})

test('SIGN-001 built Worker refuses later, replaced, open and withdrawn revisions without recycling proof', async t => {
 const l = await lab(t)
 const key = await l.issue({ scopes })
 const offer = await invited(l, await l.approved())
 await verified(l, offer.path)
 await evidence(l, key, offer, /No completed acceptance.*409/)
 const next = await l.h.cmd('proposal.negotiate', { ...l.fields, id: offer.id, version: offer.version, scope: 'Private new terms' })
 assert.equal(next.revision, offer.revision + 1)
 const live = await invited(l, await l.approve(next))
 await evidence(l, key, offer, /revision changed.*409/)
 await evidence(l, key, live, /No completed acceptance.*409/)
 const accept = await verified(l, live.path)
 await accept()
 assert.deepEqual((await evidence(l, key, live)).participants, [mailbox])
 await evidence(l, key, offer, /revision changed.*409/)
 await evidence(l, key, { ...live, revision: live.revision + 1 }, /revision changed.*409/)
 const partial = await configured(l)
 const first = await verified(l, partial.path)
 await first()
 await evidence(l, key, partial, /No completed acceptance.*409/)
 await l.h.cmd('proposal.withdraw', { id: partial.id, version: partial.version + 1, reason: 'Private withdrawal', notice: false })
 assert.equal(await l.count('p_void_signatures'), 1)
 await evidence(l, key, partial, /withdrawn.*409/)
 assert.equal(await l.count('p_acceptances'), 1)
})

test('SIGN-008 built Worker distinguishes owner-recorded paper from channel proof at the same client address', async t => {
 const l = await lab(t)
 const { h } = l
 const ready = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes',
  headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })
 assert.equal(ready.status, 303)
 const key = await l.issue({ scopes })
 const other = await invited(l, await l.approved())
 const accept = await verified(l, other.path)
 await accept()
 const paper = await invited(l, await l.approved())
 await verified(l, paper.path)
 const form = new FormData()
 for (const [name, value] of Object.entries({ id: paper.id, version: paper.version, optionId: 'one',
  signer: decision.name, signedOn: '2020-01-01', attest: 'yes' })) form.set(name, String(value))
 form.set('file', new File(['%PDF-1.7 Private copy\n'], 'Private-copy.pdf', { type: 'application/pdf' }))
 const upload = new Request(h.origin + '/app/paper-acceptance', { method: 'POST', headers: { origin: h.origin, cookie: h.owner }, body: form })
 const result = await h.mf.dispatchFetch(upload.url, { method: 'POST', headers: upload.headers, body: await upload.arrayBuffer() })
 assert.equal(result.status, 200)
 await result.body.cancel()
 assert.deepEqual((await evidence(l, key, paper)).participants, [{
  role: 'signer', nameStatus: 'owner_recorded', signingMethod: 'upload', verificationStatus: 'unverified',
  verificationMethod: null, identityStatus: 'unproven',
 }])
 assert.deepEqual((await evidence(l, key, other)).participants, [mailbox])
})

test('SIGN-006 built Worker reports the actual SMS check without disclosing the number, code or assent', async t => {
 const texts = []
 let mails = 0, unexpected = 0
 const h = await harness({
  entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false, origin: 'https://studio.example',
  auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID(),
   TWILIO_ACCOUNT_SID: crypto.randomUUID(), TWILIO_AUTH_TOKEN: crypto.randomUUID(), TWILIO_FROM: '+12025550111' },
  outboundService: async request => {
   if (request.url === 'https://api.resend.com/emails') return Response.json({ id: 'local-' + ++mails })
   if (new URL(request.url).hostname === 'api.twilio.com') {
    texts.push(new URLSearchParams(await request.text()).get('Body'))
    return Response.json({ sid: 'local-' + texts.length }, { status: 201 })
   }
   unexpected++
   return new Response(null, { status: 503 })
  },
 })
 t.after(async () => { await h.close(); assert.equal(unexpected, 0) })
 const l = { h, transport: (input, key) => h.send(endpoint, input, '', headers(key)) }
 await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date('2096-03-10T14:00:00Z'), cron: '*/15 * * * *' })
 const key = await h.cmd('agent.create', { label: 'Verification reader', scopes })
 const recipient = 'buyer@example.test'
 const { id: clientId } = await h.cmd('client.save', { name: 'Private buyer', email: recipient })
 const draft = await h.cmd('proposal.prepare', { clientId, title: 'Private offer', scope: 'Private scope', depositPercent: 25,
  packages: [{ id: 'one', label: 'Private choice', price: '100.00' }] })
 await h.cmd('proposal.approve', draft)
 const offer = await invited(l, { ...draft, version: draft.version + 1 })
 const { id, version } = offer
 await h.cmd('sms.configure', { id, version, recipient, phone: '+12025550128', firm: 'Private lab', purposes: ['identity'],
  consent: true, timeZone: 'Etc/UTC', method: 'Private instruction', disclosure: 'Private code assent. Reply STOP.',
  assentedAt: '2096-03-10T13:00:00Z', evidence: 'Private assent' })
 await h.cmd('signer.method', { id, version, method: 'SMS code' })
 const action = (name, input, cookie) => h.send(offer.path + '/action?name=' + name, input, cookie)
 assert.equal((await action('code.request', {})).status, 200)
 assert.equal(texts.length, 1)
 const code = texts[0].match(/\b\d{6}\b/)?.[0]
 assert.ok(code)
 const verified = await action('code.verify', { code })
 assert.equal(verified.status, 200)
 assert.equal((await action('accept', decision, verified.cookie)).status, 200)
 const before = mails
 assert.deepEqual((await evidence(l, key, offer)).participants, [{ ...mailbox, verificationMethod: 'SMS code' }])
 assert.equal(mails, before)
 assert.equal(texts.length, 1)
})

test('SIGN-001 built Worker leaves missing or unrelated retained facts unknown even with a live verified invitation', async t => {
 const l = await lab(t)
 const { h } = l
 const key = await l.issue({ scopes })
 const offer = await invited(l, await l.approved())
 const accept = await verified(l, offer.path)
 await accept()
 assert.deepEqual((await evidence(l, key, offer)).participants, [mailbox])
 // In this disposable store model an older agreement without the later facts row.
 // Keep the acceptance, invitation, client and audit intact throughout.
 const unknown = { ...mailbox, signingMethod: null, verificationStatus: 'unknown', verificationMethod: null }
 const original = await h.db.prepare('SELECT accepted_at FROM p_acceptances WHERE proposal_id=?').bind(offer.id).first('accepted_at')
 for (const [revision, at] of [[null, null], [2, original], [1, null], [1, original + 1]]) {
  await h.db.prepare('DELETE FROM p_signature_facts WHERE proposal_id=?').bind(offer.id).run()
  if (revision) await h.db.prepare(`INSERT INTO p_signature_facts(proposal_id,revision,method,verified_at)
   VALUES(?,?,'mailbox code',?)`).bind(offer.id, revision, at).run()
  assert.deepEqual(await evidence(l, key, offer), {
   ...reference(offer), status: 'accepted', acceptedAt: original, participants: [unknown],
  })
 }
 assert.equal(await l.count('p_acceptances'), 1)
})
