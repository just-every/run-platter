import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, createServer } from 'node:net'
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

// AUTH_ORIGIN is a binding, so it must be known before workerd starts. Keep
// that address bound and pass TCP (including TLS) through to its own listener.
async function listenForWorker() {
  const host = '127.0.0.1', clients = new Set()
  let port
  const server = createServer(client => {
    if (!port) return client.destroy()
    const worker = connect(port, host)
    clients.add(client)
    client.on('close', () => { clients.delete(client); worker.destroy() })
    client.on('error', () => worker.destroy())
    worker.on('error', () => client.destroy())
    worker.on('close', () => client.end())
    client.pipe(worker).pipe(client)
  })
  server.listen(0, host)
  await once(server, 'listening')
  return {
    port: server.address().port,
    forwardTo(url) { port = Number(url.port) },
    async close() {
      const closed = once(server, 'close')
      server.close()
      for (const client of clients) client.destroy()
      await closed
    },
  }
}

export async function harness(options = {}) {
  const entry = options.entry ?? 'tests/worker.ts'
  // The tests read the product under its own name, so they still pass once a firm sets src/branding.json.
  const alias={'#platter-branding':'./tests/branding.json',...options.alias},bundleKey=entry+JSON.stringify(alias)
  const bundle = bundles[bundleKey] ??= await build({ alias,entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['workerd', 'worker', 'browser'], external: ['node:*', 'cloudflare:*'], target: 'es2023' })
  const dir = options.root ? join(options.root, '.wrangler/state/v3') : await mkdtemp(join(tmpdir(), 'platter-test-'))
  let mf, listener
  const close = async () => {
    try {
      await listener?.close()
    } finally {
      try { await mf?.dispose() }
      finally { if (!options.root) await rm(dir, { recursive: true, force: true }) }
    }
  }
  try {
    if (!options.root && !options.migrateThrough) await migratedD1(dir)
    if (!options.origin) listener = await listenForWorker()
    const origin = options.origin ?? `${options.https?'https':'http'}://127.0.0.1:${listener.port}`, setup = randomBytes(32).toString('hex')
    const auth = { AUTH_LOCAL: 'true', OWNER_EMAIL: 'owner@studio.example', SESSION_SECRET: randomBytes(32).toString('hex'), SETUP_TOKEN: setup, MAIL_PROVIDER: 'development', MAIL_FROM: 'auth@studio.example', ...options.auth, AUTH_ORIGIN: origin }
    if (auth.SETUP_TOKEN === undefined) delete auth.SETUP_TOKEN
    // dispatchFetch also needs the public Host when workerd listens on a different port.
    const runtimeOptions = () => ({ ...convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'], d1Databases, bindings: auth, upstream: origin, ...(options.outboundService ? { outboundService: options.outboundService } : {}), ...(options.assetsDirectory ? { serviceBindings: { ASSETS: async request => {
      const root=resolve(options.assetsDirectory), file=resolve(root,'.'+new URL(request.url).pathname)
      if(!file.startsWith(root+sep))return new Response(null,{status:404})
      try{return new Response(await readFile(file),{headers:{'content-type':({'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'})[extname(file)]??'application/octet-stream'}})}catch{return new Response(null,{status:404})}
    } } } : {}) }), resourcePersistencePath: dir })
    mf = new Miniflare({...runtimeOptions(),...(options.https?{https:true}:{}),...(options.cf===false?{cf:{}}:{})})
    listener?.forwardTo(await mf.ready)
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
    return { db, mf, origin, owner, auth, send, cmd, state, signIn, confirmMail, close }
  } catch (error) { await close(); throw error }
}

export async function run(fn) { const h = await harness(); try { await fn(h) } finally { await h.close() } }
