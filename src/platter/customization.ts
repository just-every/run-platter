import branding from '#platter-branding'
import { need, text } from './model'

export const proposalReferenceLabel = branding.proposalReferenceLabel
export const proposalReferenceLimit = 120

export function proposalReferenceWrites(db: D1Database, id: string, value: unknown) {
  if (value === undefined) return []
  need(proposalReferenceLabel, 'This installation has no proposal reference field')
  need(typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value), 'Enter a single-line ' + proposalReferenceLabel)
  const reference = value.trim() ? text(value, proposalReferenceLabel, proposalReferenceLimit) : null
  return [db.prepare('UPDATE p_proposals SET proposal_reference=? WHERE id=?').bind(reference, id)]
}
