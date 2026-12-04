import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, extname, sep } from 'node:path'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { applyMigrations, d1Template } from './d1-template.mjs'

const bundles = {}
const d1Databases = { DB: 'local-foundation-only' }
const migratedD1 = d1Template(async root => {
 const mf = new Miniflare({
  ...convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases }),
  resourcePersistencePath: root,
  cf: false,
 })
 try {
  return { db: await mf.getD1Database('DB'), close: () => mf.dispose() }
 } catch (error) {
  await mf.dispose()
  throw error
 }
})

export async function harness(options = {}) {
  const entry = options.entry ?? 'tests/worker.ts'
  const bundleKey=entry+JSON.stringify({alias:options.alias,firstRun:options.firstRun})
  const plugins = entry === 'src/server.ts' ? [{
    name: 'company-answers',
    setup(build) {
      if (options.firstRun) build.onLoad({ filter: /\/src\/first-run\.json$/ }, () => ({
        contents: JSON.stringify({ content: options.firstRun }), loader: 'json',
      }))
      // Vite supplies the Start entry's virtual imports in production. These
      // tests only exercise paths owned by the Worker before it calls Start.
      build.onResolve({ filter: /^@tanstack\/react-start\/server-entry$/ }, () => ({
        path: 'start', namespace: 'company-answers',
      }))
      build.onLoad({ filter: /^start$/, namespace: 'company-answers' }, () => ({
        contents: 'export default { fetch() { throw new Error("Unexpected Start request") } }',
      }))
    },
  }] : []
  const bundle = bundles[bundleKey] ??= await build({ alias:options.alias??{}, plugins, entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['workerd', 'worker', 'browser'], external: ['node:*', 'cloudflare:*'], target: 'es2023' })
  const dir = options.root ? join(options.root, '.wrangler/state/v3') : await mkdtemp(join(tmpdir(), 'platter-test-'))
  let mf
  try {
    if (!options.root && !options.migrateThrough) await migratedD1(dir)
    const socket = createServer()
    await new Promise((resolve, reject) => {
      socket.once('error', reject)
      socket.listen(0, '127.0.0.1', resolve)
    })
    const port = socket.address().port
    await new Promise(resolve => socket.close(resolve))
    const origin = options.origin ?? `${options.https?'https':'http'}://127.0.0.1:${port}`, setup = randomBytes(32).toString('hex')
    const auth = { AUTH_LOCAL: 'true', OWNER_EMAIL: 'owner@studio.example', SESSION_SECRET: randomBytes(32).toString('hex'), SETUP_TOKEN: setup, MAIL_PROVIDER: 'development', MAIL_FROM: 'auth@studio.example', ...options.auth, AUTH_ORIGIN: origin }
    const runtimeOptions = () => ({ ...convertV4MiniflareOptions({ host: '127.0.0.1', port, modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'], d1Databases, bindings: auth, ...(options.origin ? { upstream: options.origin } : {}), ...(options.outboundService ? { outboundService: options.outboundService } : {}), ...(options.assetsDirectory ? { serviceBindings: { ASSETS: async request => {
      const root=resolve(options.assetsDirectory), file=resolve(root,'.'+new URL(request.url).pathname)
      if(!file.startsWith(root+sep))return new Response(null,{status:404})
      try{return new Response(await readFile(file),{headers:{'content-type':({'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'})[extname(file)]??'application/octet-stream'}})}catch{return new Response(null,{status:404})}
    } } } : {}) }), resourcePersistencePath: dir })
    mf = new Miniflare({...runtimeOptions(),...(options.https?{https:true}:{}),...(options.cf===false?{cf:{}}:{})})
    const db = await mf.getD1Database('DB')
    if (!options.root && options.migrateThrough) await applyMigrations(db, options.migrateThrough)
    const send = async (path, body, cookie = '', headers = {}) => {
      const response = await mf.dispatchFetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { host: new URL(origin).host, origin, 'content-type': 'application/json', cookie, ...(options.cf===false?{'user-agent':''}:{}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual' })
      const text = await response.text(); let value
      try { value = JSON.parse(text) } catch { value = text }
      return { status: response.status, value, text, headers: response.headers, cookie: response.headers.get('set-cookie')?.split(';')[0] }
    }
    const bootstrap = options.owner || options.unclaimed ? null : await send('/auth/bootstrap', { token: auth.SETUP_TOKEN, displayName: 'Jordan Venue' })
    if (bootstrap) assert.equal(bootstrap.status, 303, bootstrap.text)
    const owner = options.owner ?? bootstrap?.cookie
    const cmd = async (name, input, cookie = owner, status = 200, headers = {}) => {
      const r = await send('/api/platter/command', { name, input }, cookie, headers)
      assert.equal(r.status, status, `${name}: ${JSON.stringify(r.value)}`)
      return r.value.result ?? r.value
    }
    const state = async (cookie = owner, status = 200) => { const r = await send('/api/platter/state', undefined, cookie); assert.equal(r.status, status, JSON.stringify(r.value)); return r.value }
    const confirmMail = async email => {
      const rows = (await db.prepare('SELECT message FROM rer_mail_development_outbox ORDER BY sequence DESC').all()).results
      const message = rows.map(r => JSON.parse(r.message)).find(m => m.to.includes(email))
      assert.ok(message, 'invitation delivered to the local outbox')
      const token = new URL(message.text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
      const r = await send('/auth/confirm', { token })
      assert.equal(r.status, 303, JSON.stringify(r.value)); return r.cookie
    }
    const signIn = async email => { const response = await send('/auth/magic-link', {email}); assert.equal(response.status,202,response.text); return confirmMail(email) }
    return { db, mf, origin, owner, auth, send, cmd, state, signIn, confirmMail, close: async () => { await mf.dispose(); if (!options.root) await rm(dir, { recursive: true, force: true }) } }
  } catch (error) { await mf?.dispose(); if (!options.root) await rm(dir, { recursive: true, force: true }); throw error }
}

export async function run(fn) { const h = await harness(); try { await fn(h) } finally { await h.close() } }
