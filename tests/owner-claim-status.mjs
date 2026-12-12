import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { request } from '@playwright/test'
import { archiveTemplate } from './archive-template.mjs'
import { browserEdge } from './browser-edge.mjs'
import { harness } from './harness.mjs'

const statusPath = '/api/rer/owner-claim-status'
const claimPath = '/auth/owner-claim'
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

async function signer() {
 const key = await webcrypto.subtle.generateKey({ name:'ECDSA', namedCurve:'P-256' }, true, ['sign','verify'])
 const kid = randomUUID()
 const jwk = await webcrypto.subtle.exportKey('jwk', key.publicKey)
 return { kid, jwk, sign:async (typ, fields) => {
  const body = encode({ alg:'ES256', typ, kid })+'.'+encode(fields)
  const signature = await webcrypto.subtle.sign({ name:'ECDSA', hash:'SHA-256' }, key.privateKey, Buffer.from(body))
  return body+'.'+Buffer.from(signature).toString('base64url')
 } }
}

test('A paired Business verifies the active Platter owner after the setup token is retired', { timeout:120000 }, async () => {
 const root = await mkdtemp(join(tmpdir(),'platter-owner-claim-'))
 const template = archiveTemplate()
 let edge, worker, caller
 try {
  await template.prepare()
  const installation = join(root,'installation')
  await template.checkout(installation)
  edge = await browserEdge()
  const primary = await signer(), retired = await signer()
  const origin = edge.origin, issuer = 'https://127.0.0.1', installationId = randomUUID()
  const email = 'avery@northwind-studio.example'
  const keys = (...signers) => JSON.stringify(Object.fromEntries(signers.map(key => [key.kid,key.jwk])))
  const auth = {
   AUTH_LOCAL:'false', MAIL_PROVIDER:'none', OWNER_EMAIL:email,
   RER_OWNER_CLAIM_ISSUER:issuer, RER_OWNER_CLAIM_INSTALLATION_ID:installationId,
   RER_OWNER_CLAIM_APP_ORIGIN:origin, RER_OWNER_CLAIM_PUBLIC_KEYS:keys(primary,retired),
  }
  const options = { root:installation, origin, unclaimed:true, entry:'dist/server/index.js', assetsDirectory:'dist/client' }
  worker = await harness({ ...options, auth })
  edge.attach(worker)
  caller = await request.newContext({ baseURL:origin, ignoreHTTPSErrors:true })
  const headers = { origin, 'cf-connecting-ip':'127.0.0.1' }
  const now = Math.floor(Date.now()/1000)
  const claims = { v:1, iss:issuer, aud:origin, installationId, email, iat:now, exp:now+240 }
  const grant = (key = primary, fields = {}) => key.sign('rer-import-grant+jwt', {
   ...claims, jti:randomUUID(), action:'owner-claim-status', ...fields,
  })
  const read = (token, body = {}) => caller.post(statusPath, {
   data:body, headers:token ? { authorization:'Bearer '+token } : {},
  })
  const refusal = async (response, code, error) => {
   assert.equal(response.status(),code)
   assert.deepEqual(await response.json(),{error})
   assert.equal(response.headers()['set-cookie'],undefined)
   assert.equal(response.headers()['cache-control'],'no-store')
  }
  const challenge = randomUUID(), statusGrant = await grant(primary,{jti:challenge})
  await refusal(await read(statusGrant),409,'native_owner_unavailable')

  const owner = await request.newContext({ baseURL:origin, ignoreHTTPSErrors:true, extraHTTPHeaders:headers })
  let actor
  try {
   const claim = await primary.sign('rer-owner-claim+jwt',{...claims,jti:randomUUID()})
   const admission = await owner.post(claimPath,{data:{token:claim,displayName:'Avery Shaw'},maxRedirects:0})
   assert.equal(admission.status(),303)
   const finish = await owner.post('/setup',{form:{confirm:'yes'},maxRedirects:0})
   assert.equal(finish.status(),303)
   assert.equal(finish.headers().location,'/app')
   const state = await owner.get('/api/platter/state')
   assert.equal(state.status(),200)
   actor = (await state.json()).actor
   assert.equal(actor.email,email)
   assert.equal(actor.role,'owner')
   await refusal(await owner.post(claimPath,{data:{token:claim},maxRedirects:0}),409,'claim_unavailable')
  } finally { await owner.dispose() }

  const retiredGrant = await grant(retired)
  assert.equal((await read(retiredGrant)).status(),200)
  const settings = { ...worker.auth, SETUP_TOKEN:undefined, RER_OWNER_CLAIM_PUBLIC_KEYS:keys(primary) }
  await worker.close()
  worker = undefined
  worker = await harness({ ...options, auth:settings })
  edge.attach(worker)

  const result = await read(statusGrant)
  assert.equal(result.status(),200)
  assert.equal(result.headers()['rer-owner-claim-door'],'base')
  assert.equal(result.headers()['cache-control'],'no-store')
  assert.equal(result.headers()['set-cookie'],undefined)
  const identity = {
   v:1, installationId, appOrigin:origin, email, challenge,
   owner:{id:actor.id,role:'owner',status:'active'}, importDoor:{enabled:false},
   deployment:{sourceSha:null,fingerprint:null,versionId:null},
  }
  assert.deepEqual(await result.json(),identity)
  assert.deepEqual(await (await read(statusGrant)).json(),identity)
  assert.equal((await caller.get('/api/platter/state')).status(),401)
  await refusal(await caller.post(claimPath,{headers,data:{},maxRedirects:0}),409,'claim_unavailable')
  await refusal(await read(),401,'grant_required')
  await refusal(await read(retiredGrant),403,'invalid_grant')
  for (const fields of [
   { email:'different@northwind-studio.example' },
   { installationId:randomUUID() },
   { aud:'https://127.0.0.1:1' },
   { iat:now-180,exp:now-60 },
   { action:'cutover-status' },
  ]) await refusal(await read(await grant(primary,fields)),403,'invalid_grant')
  await refusal(await read(statusGrant,{email}),400,'invalid_input')
 } finally {
  await caller?.dispose()
  await edge?.close()
  await worker?.close()
  await template.close()
  await rm(root,{recursive:true,force:true})
 }
})
