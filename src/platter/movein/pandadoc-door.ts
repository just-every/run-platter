import { fail, need, type Actor } from '../model'
import { businessImportCommand } from './business-import'
import { documentImportCommand, documentOwner } from './document-import'
import { pandaDocPeople } from './pandadoc-people'

const documentOperations = new Set(['status', 'upload-start', 'upload-chunk', 'upload-finish', 'preview', 'apply', 'continue'])

export async function pandaDocMoveIn(db: D1Database, actor: Actor, request: Request) {
 await documentOwner(db, actor)
 need(request.method === 'POST', 'Use POST for PandaDoc move-in', 405)
 need(request.headers.get('content-type')?.includes('application/json'), 'Use JSON for PandaDoc move-in', 415)
 const raw = await request.text()
 need(new TextEncoder().encode(raw).length <= 2_200_000, 'PandaDoc request exceeds 2,200,000 bytes', 413)
 let body: unknown
 try { body = JSON.parse(raw) } catch { fail('Invalid JSON') }
 need(body && typeof body === 'object' && 'operation' in body && 'input' in body &&
  body.input && typeof body.input === 'object' && !Array.isArray(body.input), 'Supply an operation and its input object')
 const { operation, input } = body as { operation: string; input: Record<string, unknown> }
 if (operation === 'people.preview' || operation === 'people.apply') {
  return pandaDocPeople(db, actor, operation === 'people.apply', input)
 }
 if (operation === 'catalog.preview' || operation === 'catalog.apply') {
  return businessImportCommand(db, actor, 'business-import.' + operation.split('.')[1],
   { ...input, kind: 'catalog', format: 'pandadoc' }, { allowUnfetched: input.omitUnfetchedImages === true }, true)
 }
 if (operation === 'documents.create') {
  need(typeof input.replayKey === 'string', 'Supply the SHA-256 of the source file manifest')
  return documentImportCommand(db, actor, 'document-import.create', {
   label: input.label, replayKey: input.replayKey, kind: 'pandadoc-documents'
  })
 }
 if (typeof operation === 'string' && operation.startsWith('documents.') && documentOperations.has(operation.slice(10))) {
  const move = await db.prepare("SELECT 1 FROM p_document_moveins WHERE id=? AND owner_id=? AND kind='pandadoc-documents'")
   .bind(String(input.id), actor.id).first()
  need(move, 'PandaDoc document move-in was not found', 404)
  return documentImportCommand(db, actor, 'document-import.' + operation.slice(10), input)
 }
 fail('Unknown PandaDoc move-in operation', 404)
}
