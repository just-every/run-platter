import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
export const once = () => ({ idempotency_key: randomUUID() })
export const moverScopes = ['movein.read', 'movein.manage', 'clients.write', 'templates.read', 'proposals.read', 'proposals.write', 'proposals.deliver']

/** What an agent does with one group of exported files: upload in parts, then apply the exact preview until it is done. */
export function mover(call) {
 const upload = async (kind, files, from = {}) => {
  let id
  for (const [filename, body] of files) {
   const bytes = Buffer.from(body)
   for (let position = 0; position < bytes.length; position += 480_000) ({ id } = await call('platter.movein.upload', { ...(id ? { id } : { kind, ...from }), filename, size: bytes.length, sha256: hash(bytes), position, base64: bytes.subarray(position, position + 480_000).toString('base64'), ...once() }))
  }
  return id
 }
 const apply = async (id, fingerprint, review = {}) => {
  for (let pass = 0; pass < 20; pass++) {
   const result = await call('platter.movein.apply', { id, fingerprint, ...review, ...once() })
   if (result.done) { assert.ok(result.proof.equal, JSON.stringify(result.proof)); return result.proof.here }
  }
  assert.fail('The import does not finish')
 }
 const undo = async id => {
  for (let pass = 0; pass < 20; pass++) if ((await call('platter.movein.undo', { id, ...once() })).done) return
  assert.fail('The undo does not finish')
 }
 /** Preview, then apply what it showed. */
 const bring = async (kind, files, review = {}) => {
  const id = await upload(kind, files), preview = await call('platter.movein.preview', { id, ...review })
  return { id, preview, here: await apply(id, preview.fingerprint, review) }
 }
 return { upload, apply, undo, bring }
}
