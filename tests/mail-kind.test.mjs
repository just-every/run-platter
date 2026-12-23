import assert from 'node:assert/strict'
import test from 'node:test'
import { operatorMail } from '../src/mail.server.mjs'
import { harness } from './harness.mjs'

const relay = 'https://mail.synthetic-platter.example/send'
const message = { from: 'studio@platter.example', to: ['avery@northstar.example'], deliveryId: 'kind-1', subject: 'Signed', text: 'Your copy', html: '<p>Your copy</p>', headers: {} }

test('MAIL-001 what a message is for reaches the relay and no other service, and only a sign-in link says the person asked for it', async t => {
 const bodies = []
 const relayed = t.mock.method(globalThis, 'fetch', async (url, init) => { bodies.push([String(url), JSON.parse(init.body)]); return String(url) === relay ? Response.json({ messageId: '<kind-1@relay.example>' }, { status: 202 }) : Response.json({ id: 'kind-1' }) })
 const hosted = operatorMail({ MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay, MAIL_API_KEY: 'synthetic' }), direct = operatorMail({ MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic' })
 for (const sent of [await hosted.send({ ...message, kind: 'transactional' }), await hosted.send(message), await direct.send({ ...message, kind: 'transactional' })]) assert.equal(sent.status, 'accepted')
 assert.deepEqual(bodies.map(([, body]) => body.kind), ['transactional', undefined, undefined])
 relayed.mock.restore()

 // A sign-in link says the person asked for it. An invitation does not.
 const h = await harness()
 t.after(() => h.close())
 const email = 'member@studio.example'
 assert.equal((await h.send('/auth/invite', { email, displayName: 'Sam Member', role: 'member', returnTo: '/app' }, h.owner)).status, 202)
 await h.confirmMail(email)
 assert.equal((await h.send('/auth/magic-link', { email })).status, 202)
 const sent = (await h.db.prepare('SELECT message FROM rer_mail_development_outbox ORDER BY sequence').all()).results.map(row => JSON.parse(row.message))
 assert.deepEqual(sent.map(message => [message.to[0], message.kind]), [[email, undefined], [email, 'auth']])
})
