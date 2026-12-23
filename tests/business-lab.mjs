import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { policyEnvelope, renewalEnvelope, seconds, signJws } from '../src/modules/agent-door/conformance/crypto.mjs'
import { harness } from './harness.mjs'

// The Business at the network edge: its signing key, the settings and policy it sends and the tokens it hands
// its agents. Platter is the real built Worker, with only the public trust a paired deployment is given.
const claims = 'com.runeditrun/'
// What the Business scenarios sell, and what a seller's agent is granted to sell it.
export const selling = ['proposals.read', 'clients.write', 'proposals.write', 'requests.write', 'proposals.deliver', 'payments.record']
export const once = () => ({ idempotency_key: randomUUID() })
export const autonomous = { id: 'all', class: '*', do: 'autonomous' }
/** The company names client sends and lets them go, so no first email of a kind waits for the owner. */
export const letsSendsGo = { id: 'sends', class: 'external', do: 'autonomous' }
export const package_ = [{ id: 'one', label: 'Site', price: '1200.00' }]
export async function businessLab(t, { worker = 'dist/server/index.js', answered = () => true, provider = 'resend', store = {}, payments, edge } = {}) {
 const origin = 'https://studio.example', issuer = 'https://business.example', installation = randomUUID(), business = 'northstar'
 const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']), kid = 'business-1'
 const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey), mail = []
 const h = await harness({ entry: worker, assetsDirectory: 'dist/client', cf: false, origin, ...store,
  auth: { ...store.auth, AUTH_LOCAL: 'false', MAIL_PROVIDER: provider, MAIL_API_KEY: randomUUID(), RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installation,
   RER_OWNER_CLAIM_APP_ORIGIN: origin, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [kid]: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }) },
  outboundService: async request => {
   if (payments && new URL(request.url).hostname === 'api.stripe.com') return payments(request)
   // Another service at the network edge, such as the company's mail relay. It answers what is its own.
   const met = await edge?.(request)
   if (met) return met
   assert.equal(request.url, 'https://api.resend.com/emails')
   mail.push(await request.json())
   // False loses the answer. A response is the mail service's own, such as a refusal.
   const answer = answered(mail.at(-1))
   if (!answer) throw Error('The answer was lost')
   return answer instanceof Response ? answer : Response.json({ id: 'message-' + mail.length })
  } })
 const shut = h.close
 let closing
 h.close = () => closing ??= shut()
 t.after(h.close)
 // `later` moves the Worker's clock and this Business's together; it needs the clock entry in business-clock-worker.mjs.
 let ahead = 0, owner = h.owner, adopted
 const clock = () => Date.now() + ahead
 const sign = (typ, payload) => signJws(pair.privateKey, kid, typ, payload), now = () => seconds(clock)
 const context = { signer: { issuer, installationId: installation, kid, privateKey: pair.privateKey }, origin, business, seq: 0, revision: 0, now: clock }
 let settingsRevision = 0
 const settings = async (values = {}, extra = {}) => h.send('/api/rer/business-settings', { settings: await sign('rer-business-settings+jwt', {
  v: 1, iss: issuer, aud: origin, sub: installation, business, email: h.auth.OWNER_EMAIL, owner_id: 'person-owner', jti: randomUUID(), iat: now(), exp: now() + 300,
  rev: ++settingsRevision, values, logo: null, team: null, ...extra }) })
 const policy = async (rules, options = {}) => {
  await push(await policyEnvelope(context, { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules, spend: { none: true } }, options))
  context.seq = adopted.seq; context.revision = adopted.revision
 }
 const push = async signed => {
  const response = await h.send('/api/rer/agent-policy', { policy: signed.policy })
  assert.equal(response.status, 200, response.text)
  adopted = signed.payload
 }
 /** The same policy in a fresh envelope, as the Business sends it every few minutes. */
 const renew = async () => push(await renewalEnvelope(context, adopted))
 const later = async milliseconds => {
  ahead += milliseconds
  assert.equal((await h.send('/__test/clock', { ahead })).status, 200)
 }
 /** The owner signs in again from their own mailbox, as after days away. */
 const signIn = async () => {
  assert.equal((await h.send('/auth/magic-link', { email: h.auth.OWNER_EMAIL })).status, 202)
  const link = new URL(mail.at(-1).text.match(/https:\/\/\S+/)[0])
  owner = (await h.send('/auth/confirm', { token: link.searchParams.get('token') ?? link.hash.replace(/^#(token=)?/, '') })).cookie
  assert.ok(owner)
  return owner
 }
 const agent = ({ scopes, consent = randomUUID(), id = randomUUID(), name = 'Sales agent', claims: fixed = {} }) => {
  const rpc = async (method, params = {}) => {
   const token = await sign('at+jwt', { iss: issuer, aud: origin + '/mcp', sub: 'person-owner', email: h.auth.OWNER_EMAIL, act: { sub: id, name, specialist: 'sales' }, client_id: 'chat',
    scope: scopes.join(' '), business, consent, jti: randomUUID(), iat: now(), exp: now() + 300, ...fixed })
   return h.send('/mcp', { jsonrpc: '2.0', id: randomUUID(), method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': { elicitation: { url: {} } }, 'io.modelcontextprotocol/clientInfo': { name: 'chat', version: '1' } } } }, '',
    { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}) })
  }
  const answer = async (name, args) => {
   const { status, value, text } = await rpc('tools/call', { name, arguments: args })
   const result = value.result, error = result?._meta?.[claims + 'error'] ?? value.error?.data?._meta?.[claims + 'error'] ?? value.error?.data ?? value
   return { status, text, value: result?.structuredContent, pending: result?._meta?.[claims + 'approval'], code: result && !result.isError ? null : error?.code ?? null }
  }
  const call = async (name, args) => {
   const result = await answer(name, args)
   assert.ok(result.value && !result.code, name + ': ' + result.text)
   return result.value
  }
  const refused = async (code, name, args) => {
   const result = await answer(name, args)
   assert.equal(result.code, code, name + ': ' + result.text)
   return result
  }
  return { id, consent, rpc, answer, call, refused }
 }
 /** The owner's own step, in their own session. A refused answer comes back as `result` with its code. */
 const respond = async (id, action) => {
  const path = '/agents/api/approvals/' + id, { value } = await h.send(path, undefined, owner)
  const response = await h.send(path + '/' + action, { revision: value.approval.revision, summary_sha256: value.approval.summary_sha256 }, owner)
  return { shown: value.approval, status: response.status, result: response.value.approval ?? response.value }
 }
 const decide = async (id, action) => {
  const { shown, status, result } = await respond(id, action)
  assert.equal(status, 200, JSON.stringify(result))
  return { shown, result }
 }
 const pause = paused => h.send('/agents/api/pause', { paused }, owner)
 return { h, origin, mail, context, settings, policy, agent, decide, respond, pause, renew, later, signIn, sign, now }
}
