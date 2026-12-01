import { commit, need, text, type Actor } from './model'

export type AttachmentKind = 'w9' | 'insurance'
export interface AttachmentRef {
 id: string
 filename: string
 mediaType: string
 size: number
 sha256: string
 kind?: AttachmentKind
}
export interface AttachmentUpload {
 filename: string
 mediaType?: string
 bytes: ArrayBuffer | Uint8Array
}

export const signerUploadLimit = 25 * 1024 * 1024
export const signingFormLimit = 32 * 1024 * 1024
const signerFormats = [
 { type: 'application/pdf', extension: /\.pdf$/i, header: [0x25, 0x50, 0x44, 0x46, 0x2d] },
 { type: 'image/png', extension: /\.png$/i, header: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
 { type: 'image/jpeg', extension: /\.jpe?g$/i, header: [0xff, 0xd8, 0xff] },
]
export const signerUploadAccept = signerFormats.map(format => format.type).join(',')

// Base64 TEXT preserves exact bytes through the existing JSON archive transport.
// Small rows also keep every D1 value below its per-row and binding limits.
const chunkSize = 48 * 1024
const chunksPerStageWrite = 24
const chunksPerRead = 64
const columns = 'id,filename,media_type,size,sha256'
const reference = (row: any): AttachmentRef => ({ id: row.id, filename: row.filename, mediaType: row.media_type, size: row.size, sha256: row.sha256 })
const fingerprint = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')

function vendorKind(kind: unknown): asserts kind is AttachmentKind {
 need(kind === 'w9' || kind === 'insurance', 'Choose W-9 or insurance')
}
function encode(bytes: Uint8Array) {
 let binary = ''
 for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
 return btoa(binary)
}

function attachmentFilename(value: string) {
 const filename = text(value, 'an attachment filename', 255)
 need(!/[\u0000-\u001f\u007f/\\]/.test(filename), 'Use a filename without paths or control characters')
 return filename
}

function insertAttachmentFile(db: D1Database, { id, filename, mediaType, size, sha256 }: AttachmentRef) {
 return db.prepare('INSERT INTO p_attachment_files(id,filename,media_type,size,sha256,created_at) VALUES(?,?,?,?,?,?)')
  .bind(id, filename, mediaType, size, sha256, Date.now())
}

/** Prepare immutable bytes for the caller's authorized, atomic revision transaction. */
export async function prepareAttachment(db: D1Database, upload: AttachmentUpload, kind?: AttachmentKind) {
 need(upload && (upload.bytes instanceof ArrayBuffer || upload.bytes instanceof Uint8Array), 'Provide attachment bytes')
 const filename = attachmentFilename(upload.filename)
 const mediaType = upload.mediaType?.trim().toLowerCase() || 'application/octet-stream'
 need(mediaType.length <= 200 && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;[^\u0000-\u001f\u007f]*)?$/.test(mediaType), 'Provide a valid attachment media type')
 if (kind !== undefined) vendorKind(kind)
 const bytes = upload.bytes instanceof Uint8Array ? new Uint8Array(upload.bytes) : new Uint8Array(upload.bytes.slice(0))
 const attachment: AttachmentRef = { id: crypto.randomUUID(), filename, mediaType, size: bytes.byteLength, sha256: await fingerprint(bytes.buffer), ...(kind ? { kind } : {}) }
 const writes = [insertAttachmentFile(db, attachment)]
 for (let offset = 0, part = 0; offset < bytes.length; offset += chunkSize, part++) {
  writes.push(db.prepare('INSERT INTO p_attachment_chunks(file_id,part,bytes_base64) VALUES(?,?,?)').bind(attachment.id, part, encode(bytes.subarray(offset, offset + chunkSize))))
 }
 return { attachment, writes }
}

export type SignerUploadRef = AttachmentRef & { fieldId: string; fieldTitle: string }
type SignerUpload = { attachment: SignerUploadRef; file: File }

export async function prepareSignerUpload(file: File, fieldId: string, fieldTitle: string): Promise<SignerUpload> {
 need(file.size > 0, 'Choose a non-empty file')
 need(file.size <= signerUploadLimit, 'Each signer upload is limited to 25 MB', 413)
 const filename = attachmentFilename(file.name)
 const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
 const format = signerFormats.find(({type,extension,header:signature}) =>
  extension.test(filename) && (!file.type || file.type === 'application/octet-stream' || file.type === type)
  && signature.every((byte, offset) => byte === header[offset]))
 need(format, 'Upload a PDF, PNG or JPEG file', 415)
 const sha256 = await fingerprint(await file.arrayBuffer())
 return { attachment: { id: crypto.randomUUID(), filename, mediaType: format.type, size: file.size, sha256, fieldId, fieldTitle }, file }
}

/** Keep base64 payloads below D1's RPC limit. Only the signing batch publishes them. */
export async function retainSignerUploads(db: D1Database, uploads: SignerUpload[], sign: (files: D1PreparedStatement[]) => Promise<unknown>) {
 if (!uploads.length) {
  await sign([])
  return
 }
 const attachments = uploads.map(({ attachment }) => attachment)
 const ids = JSON.stringify(attachments.map(({ id }) => id))
 const expiresAt = Date.now() + 60 * 60 * 1000
 const stage = db.prepare("INSERT INTO p_signer_upload_staging(upload_id,part,bytes_base64,expires_at) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),? FROM json_each(?)")
 const parts: [string, number, string][] = []
 let partCount = 0
 const writeParts = async () => {
  await stage.bind(expiresAt, JSON.stringify(parts)).run()
  partCount += parts.length
  parts.length = 0
 }
 try {
  for (const { attachment, file } of uploads) {
   for (let offset = 0; offset < file.size; offset += chunkSize) {
    const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer())
    parts.push([attachment.id, offset / chunkSize, encode(bytes)])
    if (parts.length === chunksPerStageWrite) await writeParts()
   }
  }
  if (parts.length) await writeParts()
  await sign([
   db.prepare('INSERT INTO p_guard(ok) VALUES((SELECT COUNT(*) FROM p_signer_upload_staging WHERE upload_id IN (SELECT value FROM json_each(?)))=?)')
    .bind(ids, partCount),
   db.prepare("INSERT INTO p_attachment_files(id,filename,media_type,size,sha256,created_at) SELECT json_extract(value,'$.id'),json_extract(value,'$.filename'),json_extract(value,'$.mediaType'),json_extract(value,'$.size'),json_extract(value,'$.sha256'),? FROM json_each(?)")
    .bind(Date.now(), JSON.stringify(attachments)),
   db.prepare('INSERT INTO p_attachment_chunks(file_id,part,bytes_base64) SELECT upload_id,part,bytes_base64 FROM p_signer_upload_staging WHERE upload_id IN (SELECT value FROM json_each(?))').bind(ids),
   db.prepare('DELETE FROM p_signer_upload_staging WHERE upload_id IN (SELECT value FROM json_each(?))').bind(ids),
  ])
 } catch (error) {
  await db.prepare('DELETE FROM p_signer_upload_staging WHERE upload_id IN (SELECT value FROM json_each(?))')
   .bind(ids).run().catch(() => console.error('Signer upload staging cleanup failed'))
  throw error
 }
}

export async function purgeSignerUploadStaging(db: D1Database, at: number) {
 await db.prepare('DELETE FROM p_signer_upload_staging WHERE expires_at<=?').bind(at).run()
}

/** Only accepted snapshots grant access to retained signer files. */
export async function agreementUploads(db: D1Database, id: string, revision: number): Promise<SignerUploadRef[]> {
 const accepted = await db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=? AND revision=?').bind(id, revision).first<{snapshot:string}>()
 return accepted ? JSON.parse(accepted.snapshot).signerUploads ?? [] : []
}

/** Current defaults are copied into new revision snapshots, never read by client downloads. */
export async function vendorDocuments(db: D1Database): Promise<AttachmentRef[]> {
 const rows = (await db.prepare('SELECT f.*,v.kind FROM p_vendor_documents v JOIN p_attachment_files f ON f.id=v.file_id ORDER BY v.kind').all<any>()).results
 return rows.map(row => ({ ...reference(row), kind: row.kind }))
}

/** Settings replacement retains all prior file versions, including their original bytes. */
export async function saveVendorDocument(db: D1Database, actor: Actor, kind: AttachmentKind, upload: AttachmentUpload | null) {
 need(['owner','admin'].includes(actor.role), 'Only the owner changes vendor document defaults', 403)
 vendorKind(kind)
 if (upload === null) {
  await commit(db, actor, [db.prepare('DELETE FROM p_vendor_documents WHERE kind=?').bind(kind)], true)
  return null
 }
 const prepared = await prepareAttachment(db, upload, kind)
 await commit(db, actor, [...prepared.writes, db.prepare('INSERT INTO p_vendor_documents(kind,file_id,updated_at) VALUES(?,?,?) ON CONFLICT(kind) DO UPDATE SET file_id=excluded.file_id,updated_at=excluded.updated_at')
  .bind(kind, prepared.attachment.id, Date.now())], true)
 return prepared.attachment
}

/** Resolve IDs only after the caller has checked proposal/default selection authority. */
export async function resolveAttachments(db: D1Database, ids: string[]): Promise<AttachmentRef[]> {
 need(Array.isArray(ids) && ids.every(id => typeof id === 'string') && new Set(ids).size === ids.length, 'Choose distinct attachment files')
 const attachments: AttachmentRef[] = []
 for (const id of ids) {
  const row = await db.prepare(`SELECT ${columns} FROM p_attachment_files WHERE id=?`).bind(text(id, 'an attachment')).first<any>()
  need(row, 'Attachment not found', 404)
  attachments.push(reference(row))
 }
 return attachments
}

/** Copy JSON snapshot references without retaining mutable object aliases. */
export function copyAttachments(value: unknown): AttachmentRef[] {
 if (value === undefined) return []
 need(Array.isArray(value), 'Invalid attachment snapshot')
 const copied = value.map((entry: any): AttachmentRef => {
  need(entry && typeof entry === 'object', 'Invalid attachment snapshot')
  need(Number.isSafeInteger(entry.size) && entry.size >= 0 && typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256), 'Invalid attachment snapshot')
  const attachment = { id: text(entry.id, 'an attachment'), filename: text(entry.filename, 'an attachment filename', 255), mediaType: text(entry.mediaType, 'an attachment media type', 200), size: entry.size, sha256: entry.sha256 }
  if (entry.kind === undefined) return attachment
  vendorKind(entry.kind)
  return { ...attachment, kind: entry.kind }
 })
 need(new Set(copied.map(item => item.id)).size === copied.length, 'Choose distinct attachment files')
 return copied
}

/** The route must select this reference from an authorized frozen snapshot or settings. */
export async function downloadAttachment(db: D1Database, allowed: AttachmentRef): Promise<Response> {
 const [attachment] = copyAttachments([allowed])
 const row = await db.prepare(`SELECT ${columns} FROM p_attachment_files WHERE id=?`).bind(attachment.id).first<any>()
 need(row, 'Attachment not found', 404)
 need(row.filename === attachment.filename && row.media_type === attachment.mediaType && row.size === attachment.size && row.sha256 === attachment.sha256, 'Attachment snapshot does not match its retained version', 409)
 const partCount = Math.ceil(attachment.size / chunkSize)
 const count = await db.prepare('SELECT COUNT(*) AS count FROM p_attachment_chunks WHERE file_id=?').bind(attachment.id).first<number>('count')
 need(count === partCount, 'Attachment bytes are incomplete', 409)
 const bytes = new Uint8Array(attachment.size)
 let offset = 0
 let part = 0
 while (part < partCount) {
  const { results } = await db.prepare('SELECT part,bytes_base64 FROM p_attachment_chunks WHERE file_id=? AND part>=? ORDER BY part LIMIT ?')
   .bind(attachment.id, part, chunksPerRead).all<{ part: number; bytes_base64: string }>()
  need(results.length === Math.min(chunksPerRead, partCount - part), 'Attachment bytes are incomplete', 409)
  for (const chunk of results) {
   need(chunk.part === part++, 'Attachment bytes are incomplete', 409)
   const binary = atob(chunk.bytes_base64)
   need(binary.length === Math.min(chunkSize, attachment.size - offset), 'Attachment bytes are incomplete', 409)
   for (let i = 0; i < binary.length; i++) bytes[offset++] = binary.charCodeAt(i)
  }
 }
 need(await fingerprint(bytes.buffer) === attachment.sha256, 'Attachment integrity check failed', 409)
 const asciiName = attachment.filename.replace(/[^\x20-\x7e]|["\\]/g, '_')
 const encodedName = encodeURIComponent(attachment.filename).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase())
 return new Response(bytes, { headers: {
  'content-type': attachment.mediaType,
  'content-length': String(attachment.size),
  'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
 } })
}
