import type { DiscoveryNote } from './discovery'
import { agentAuthority, hash, need, type Actor } from './model'
import { scope } from './permissions'

export const discoveryFields = ['discoveryClientId','discoveryTitle','discoveryDeposit','discoveryNotes']
export const operationPattern = '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'

// Only return the citation and reason. The unmatched text can itself be private.
export function unmatchedRequests(notes: DiscoveryNote[]) {
 return notes.filter(note => note.unmatched).map(({timestamp,kind,unmatched}) => ({timestamp,kind,unmatched}))
}

/** The same receipt for a draft from structured fields. Its key never meets a key used for notes. */
export async function preparationOperation(db: D1Database, actor: Actor, input: Record<string,unknown>) {
 const { operationKey: key, ...fields } = input
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('proposals.write'), 'Drafting grant required', 403)
 need(typeof key === 'string' && new RegExp(operationPattern).test(key), 'Use an opaque operation key of 1–128 letters, digits, hyphens or underscores')
 const identity = [actor.id,actor.keyId,await hash('prepare\n' + key)], names = Object.keys(fields).sort()
 const fingerprint = await hash(JSON.stringify([...identity,...names.map(name => [name,fields[name]])]))
 const visible = scope(actor,'view')
 async function recover() {
  const grant = agentAuthority(actor)
  const row = await db.prepare(`SELECT d.input_hash,p.id,d.revision,d.version,p.revision AS currentRevision,p.version AS currentVersion FROM p_discovery_operations d
   LEFT JOIN p_proposals p ON p.id=d.proposal_id AND (${visible.sql}) AND (${grant.sql}) WHERE d.owner_id=? AND d.key_id=? AND d.operation_hash=?`)
   .bind(...visible.values,...grant.values,...identity).first<{input_hash:string;id:string|null;revision:number;version:number;currentRevision:number;currentVersion:number}>()
  if (!row) return
  need(row.id,'The draft this key made is no longer visible to you. Ask the owner.',404)
  need(row.input_hash === fingerprint,'This operation key already made a draft from different input. Use a new key for a new draft.',409)
  const { id,revision,version,currentRevision,currentVersion } = row
  return {id,revision,version,alreadyPrepared:true,...(currentVersion===version?{}:{currentRevision,currentVersion})}
 }
 function insert(id:string,revision:number,version:number) {
  return db.prepare(`INSERT INTO p_discovery_operations
   (owner_id,key_id,operation_hash,input_hash,proposal_id,revision,version) VALUES(?,?,?,?,?,?,?)`)
   .bind(...identity,fingerprint,id,revision,version)
 }
 return {recover,insert}
}

export async function discoveryOperation(db: D1Database, actor: Actor, input: Record<string,unknown>) {
 if (input.operationKey === undefined && input.recoverOnly === undefined) return
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('discovery.write'), 'Discovery grant required', 403)
 const key = input.operationKey
 need(typeof key === 'string' && new RegExp(operationPattern).test(key), 'Invalid operation key')
 const lookup = input.recoverOnly === true
 if (lookup) {
  need(Object.keys(input).length === 2, 'Recover with only operationKey and recoverOnly')
 } else {
  need(input.recoverOnly === undefined && discoveryFields.every(field => Object.hasOwn(input,field)) &&
   Object.keys(input).length === discoveryFields.length + 1, 'Provide the four discovery fields and operationKey')
 }
 const identity = [actor.id,actor.keyId,await hash(key)]
 // Fixed order, exact submitted strings, independent of JSON property order or live catalog.
 const fingerprint = lookup ? null : await hash(JSON.stringify([...identity,...discoveryFields.map(field => input[field])]))
 const visible = scope(actor,'view')
 async function recover() {
  // Keep an inaccessible operation occupied. Treat it like a missing receipt for lookup.
  // Recheck even after a competing commit. Stop, expiry or an owner version
  // change can invalidate the principal while this request is in flight.
  const grant = agentAuthority(actor)
  const row = await db.prepare(`SELECT d.input_hash,d.proposal_id AS id,d.revision,d.version,r.discovery_notes
   FROM p_discovery_operations d
   LEFT JOIN p_proposals p ON p.id=d.proposal_id AND (${visible.sql}) AND (${grant.sql})
   LEFT JOIN p_revisions r ON r.proposal_id=p.id AND r.revision=d.revision
    AND json_extract(r.snapshot,'$.client_id')=p.client_id
   WHERE d.owner_id=? AND d.key_id=? AND d.operation_hash=?`)
   .bind(...visible.values,...grant.values,...identity).first<{input_hash:string;id:string;revision:number;version:number;discovery_notes:string|null}>()
  if (!row && !lookup) return
  need(row?.discovery_notes,'No accessible preparation receipt',404)
  need(lookup || row.input_hash === fingerprint,'Operation key already used with different input',409)
  return {id:row.id,revision:row.revision,version:row.version,unmatchedRequests:unmatchedRequests(JSON.parse(row.discovery_notes))}
 }
 function insert(id:string,revision:number,version:number) {
  return db.prepare(`INSERT INTO p_discovery_operations
   (owner_id,key_id,operation_hash,input_hash,proposal_id,revision,version) VALUES(?,?,?,?,?,?,?)`)
   .bind(...identity,fingerprint,id,revision,version)
 }
 return {recover,insert}
}
