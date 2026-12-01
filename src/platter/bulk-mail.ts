import { need } from './model'
import { expiryOpenSql } from './expiry'

export const policyVersion = 'COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)'
export const currentOwner = "o.status='active' AND o.role='owner'"
export const batchAuthority = `EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=b.owner_id AND o.version=s.owner_version AND ${currentOwner}) AND s.policy_version=${policyVersion}`

/** Recheck the exact reviewed revision and owner immediately before provider contact. */
export async function requireBulkMailAuthority(db: D1Database, mailId: string, current: { version: number; revision: number; status: string }) {
 const row = await db.prepare(`SELECT r.proposal_version,r.proposal_revision,
  (${batchAuthority} AND ${expiryOpenSql('p')}) AS authorized
  FROM p_bulk_proposal_mail bm JOIN p_mail m ON m.id=bm.mail_id JOIN p_bulk_proposal_rows r ON r.proposal_id=m.proposal_id
  JOIN p_proposals p ON p.id=m.proposal_id
  JOIN p_bulk_proposals b ON b.id=r.batch_id LEFT JOIN p_bulk_proposal_schedule s ON s.batch_id=b.id
  WHERE bm.mail_id=?`).bind(Date.now(),mailId).first<{ proposal_version: number; proposal_revision: number; authorized: number }>()
 if (row) need(row.authorized && current.status === 'sent' && current.version === row.proposal_version + 1 && current.revision === row.proposal_revision,
  'The batch invitation no longer has exact revision and owner authorization', 403)
}
