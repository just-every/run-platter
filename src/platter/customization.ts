import branding from '#platter-branding'
import { need } from './model'

export const proposalReferenceLabel = branding.proposalReferenceLabel
export const proposalReferenceLimit = 120

export function proposalReferenceWrites(db: D1Database, id: string, value: unknown) {
  if (value === undefined) return []
  need(proposalReferenceLabel, 'This installation has no proposal reference field')
  need(typeof value === 'string' && value.length <= proposalReferenceLimit && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value),
    `Enter a single-line ${proposalReferenceLabel} (up to ${proposalReferenceLimit} characters)`)
  const reference = value.trim() || null
  return [db.prepare('UPDATE p_proposals SET proposal_reference=? WHERE id=?').bind(reference, id)]
}
