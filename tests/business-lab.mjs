import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { policyEnvelope, seconds, signJws } from '../src/modules/agent-door/conformance/crypto.mjs'
import { harness } from './harness.mjs'

// The Business at the network edge: its signing key, the settings and policy it sends and the tokens it hands
// its agents. Platter is the real built Worker, with only the public trust a paired deployment is given.
const claims = 'com.runeditrun/'
export async function businessLab(t, { worker = 'dist/server/index.js', answered = () => true, store = {} } = {}) {
 const origin = 'https://studio.example', issuer = 'https://business.example', installation = randomUUID(), business = 'northstar'
 const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']), kid = 'business-1'
 const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey), mail = []
 const h = await harness({ entry: worker, assetsDirectory: 'dist/client', cf: false, origin, ...store,
  auth: { ...store.auth, AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: randomUUID(), RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installation,
   RER_OWNER_CLAIM_APP_ORIGIN: origin, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [kid]: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }) },
  outboundService: async request => {
   assert.equal(request.url, 'https://api.resend.com/emails')
   mail.push(await request.json())
   if (!answered(mail.at(-1))) throw Error('The answer was lost')
   return Response.json({ id: 'message-' + mail.length })
  } })
 const shut = h.close
 let closing
 h.close = () => closing ??= shut()
 t.after(h.close)
 const sign = (typ, payload) => signJws(pair.privateKey, kid, typ, payload), now = () => seconds()
 const context = { signer: { issuer, installationId: installation, kid, privateKey: pair.privateKey }, origin, business, seq: 0, revision: 0 }
 let settingsRevision = 0
 const settings = async (values = {}, extra = {}) => h.send('/api/rer/business-settings', { settings: await sign('rer-business-settings+jwt', {
  v: 1, iss: issuer, aud: origin, sub: installation, business, email: h.auth.OWNER_EMAIL, owner_id: 'person-owner', jti: randomUUID(), iat: now(), exp: now() + 300,
  rev: ++settingsRevision, values, logo: null, team: null, ...extra }) })
 const policy = async (rules, options = {}) => {
  const signed = await policyEnvelope(context, { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules, spend: { none: true } }, options)
  const response = await h.send('/api/rer/agent-policy', { policy: signed.policy })
  assert.equal(response.status, 200, response.text)
  context.seq = signed.payload.seq; context.revision = signed.payload.revision
 }
 const agent = ({ scopes, consent = randomUUID(), id = randomUUID(), name = 'Sales agent' }) => {
  const rpc = async (method, params = {}) => {
   const token = await sign('at+jwt', { iss: issuer, aud: origin + '/mcp', sub: 'person-owner', email: h.auth.OWNER_EMAIL, act: { sub: id, name, specialist: 'sales' }, client_id: 'chat',
    scope: scopes.join(' '), business, consent, jti: randomUUID(), iat: now(), exp: now() + 300 })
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
 /** The owner's own step, in their own session. */
 const decide = async (id, action) => {
  const path = '/agents/api/approvals/' + id, { value } = await h.send(path, undefined, h.owner)
  const response = await h.send(path + '/' + action, { revision: value.approval.revision, summary_sha256: value.approval.summary_sha256 }, h.owner)
  assert.equal(response.status, 200, response.text)
  return { shown: value.approval, result: response.value.approval }
 }
 const pause = paused => h.send('/agents/api/pause', { paused }, h.owner)
 return { h, origin, mail, context, settings, policy, agent, decide, pause }
}
