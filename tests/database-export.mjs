import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'
import { getPlatformProxy } from 'wrangler'

const exec = promisify(execFile)
// A photo that does not compress, so the signed PDF is as large as asked.
const part = (type, data) => {
 const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
 out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
 return out
}
const photo = size => {
 const height = Math.ceil(size / 600), head = Buffer.alloc(13), rows = Array.from({ length: height }, () => Buffer.concat([Buffer.of(0), randomBytes(600)]))
 head.writeUInt32BE(200); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2
 return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(Buffer.concat(rows))), part('IEND', Buffer.alloc(0))])
}

const download = async (h, path, cookie) => {
 const response = await h.mf.dispatchFetch(h.origin + path, { headers: { cookie } })
 assert.equal(response.status, 200, path)
 return Buffer.from(await response.arrayBuffer())
}
export const agreement = (h, id, cookie) => download(h, '/api/platter/agreement.pdf?id=' + id, cookie)

/** The buyer signs an offer in Platter whose PDF holds a photo of this many bytes. */
export async function signedWithPhoto({ h, mail }, clientId, size) {
 await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
 const offer = await h.cmd('proposal.prepare', { clientId, title: `It's a \\n site for “Zoë”`, scope: "First line\nSecond line, 'quoted'", depositPercent: 0, packages: [{ id: 'one', label: 'Site', price: '1200.00' }] })
 const form = new FormData()
 for (const [name, value] of Object.entries({ id: offer.id, version: '1', consent: 'yes', file: new File([photo(size)], 'photo.png', { type: 'image/png' }) })) form.set(name, value)
 const request = new Request(h.origin + '/app/document-media', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, accept: 'application/json' }, body: form })
 const upload = await h.mf.dispatchFetch(request.url, { method: 'POST', headers: request.headers, body: await request.arrayBuffer() })
 assert.equal(upload.status, 200)
 const { media } = await upload.json()
 await h.cmd('proposal.document', { id: offer.id, version: 1, document: { version: 1, blocks: [
  { id: 'photo', type: 'image', title: 'Photo', text: '', assetId: media.id, alt: 'Studio' }, { id: 'sign', type: 'signature', title: 'Signature', text: '', recipientRole: 'client' }] } })
 await h.cmd('proposal.approve', { id: offer.id, version: 2, revision: 2 })
 const path = new URL((await h.cmd('proposal.send', { id: offer.id, version: 3 })).shareUrl).pathname
 assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
 const { cookie } = await h.send(path + '/action?name=code.verify', { code: mail.at(-1).text.match(/\b\d{6}\b/)[0] })
 const accepted = await h.send(path + '/action?name=accept', { name: 'Zoë Reed', optionId: 'one', consent: true, 'signature:sign': 'Zoë Reed' }, cookie)
 assert.equal(accepted.status, 200, accepted.text)
 return { id: offer.id, pdf: await download(h, path + '/agreement.pdf', cookie) }
}

/** A hash of every table's records, and the tables, indexes and triggers themselves, of a store that is not running. */
export async function contents(root) {
 const proxy = await getPlatformProxy({ configPath: join(root, 'wrangler.jsonc'), persist: { path: join(root, '.wrangler/state/v3') }, remoteBindings: false })
 try {
  const all = async sql => (await proxy.env.DB.prepare(sql).all()).results, rows = {}
  const schema = await all("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE '_cf%' ORDER BY type,name")
  for (const { name } of schema.filter(entry => entry.type === 'table')) rows[name] = createHash('sha256').update(JSON.stringify(await all(`SELECT * FROM "${name}"`))).digest('hex')
  return { schema, rows, broken: await all('PRAGMA foreign_key_check') }
 } finally { await proxy.dispose() }
}

/** The commands of docs/BACKUP-RESTORE.md. A refused load answers with what wrangler says. */
const wrangler = (root, ...args) => exec(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'), 'd1', ...args, 'foundation', '--local'],
 { cwd: root, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' }, maxBuffer: 5e7 })
export const exportDatabase = (root, file) => wrangler(root, 'export', '--output', file)
export const loadDatabase = async (root, file) => { try { await wrangler(root, 'execute', '--file', file); return 'loaded' } catch (error) { return error.stderr + error.stdout } }
export const query = (root, sql) => wrangler(root, 'execute', '--command', sql)
export const loadable = (file, output) => exec(process.execPath, [join('scripts', 'loadable-backup.mjs'), file, output]).then(({ stdout }) => stdout)
