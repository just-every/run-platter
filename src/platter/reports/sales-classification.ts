import { commit, need, text, type Actor } from '../model'
import { permitted } from '../permissions'

export function salesLabel(value: unknown, label: string) {
 return value === undefined || (typeof value === 'string' && !value.trim()) ? '' : text(value, label, 100)
}

export async function setClientSegment(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 need(actor.role === 'owner', 'Only the owner edits client segments', 403)
 const id = text(input.id, 'a client')
 const client = await db.prepare('SELECT version FROM p_clients WHERE id=?').bind(id).first<{version:number}>()
 need(client, 'Client not found', 404)
 const version = Number(input.version), segment = salesLabel(input.segment, 'a client segment')
 need(client.version === version, 'The client changed. Reload before continuing.', 409)
 await commit(db, actor, [
  db.prepare('UPDATE p_clients SET segment=?,version=version+1 WHERE id=?').bind(segment, id),
 ], true, { sql:'EXISTS(SELECT 1 FROM p_clients WHERE id=? AND version=?)', values:[id,version] })
 return { id }
}

export async function setProposalService(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 need(actor.role !== 'agent', 'A person sets the proposal service', 403)
 const { id } = await permitted(db, actor, input.id, 'edit')
 const rawVersion = input.serviceVersion
 need(typeof rawVersion === 'number' || (typeof rawVersion === 'string' && /^\d+$/.test(rawVersion)), 'Provide a service version')
 const version = Number(rawVersion), service = salesLabel(input.service, 'a service')
 need(Number.isSafeInteger(version) && version >= 0, 'Provide a service version')
 await commit(db, actor, [
  db.prepare('INSERT INTO p_proposal_services(proposal_id,service,version) VALUES(?,?,1) ON CONFLICT(proposal_id) DO UPDATE SET service=excluded.service,version=p_proposal_services.version+1').bind(id, service),
 ], false, { sql:'COALESCE((SELECT version FROM p_proposal_services WHERE proposal_id=?),0)=?', values:[id,version] })
 return { id }
}
