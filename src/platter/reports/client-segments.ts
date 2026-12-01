import { commit, need, text, type Actor } from '../model'

export const clientSegmentLimit = 80

export function clientSegmentInput(value: unknown): string {
 if (value === undefined || value === '') return ''
 need(typeof value === 'string' && value.length <= clientSegmentLimit, 'Enter a client segment of up to 80 characters')
 return value.trim()
}

// REPORT-002 groups proposals by the current segment of the client on the decision revision.
export const clientSegmentKey = (segment: string) => segment.normalize('NFC').trim().toLowerCase()
export const clientSegment = (client: { variable_fields?: string }) =>
 (JSON.parse(client.variable_fields ?? '{}').segment ?? '') as string

export async function saveClientSegment(db: D1Database, actor: Actor, input: Record<string, unknown>) {
 need(actor.role === 'owner', 'Only the owner manages client segments', 403)
 const id = text(input.id, 'a client'), version = Number(input.version), segment = clientSegmentInput(input.segment)
 await commit(db, actor, [db.prepare("UPDATE p_clients SET variable_fields=json_set(variable_fields,'$.segment',?),version=version+1 WHERE id=?").bind(segment,id)], false,
  {sql:'EXISTS(SELECT 1 FROM p_clients WHERE id=? AND version=?)',values:[id,version]})
 return {id}
}
