-- Retain batch results in the archive without restoring dispatch authority.
CREATE TABLE p_bulk_proposal_schedule (
 batch_id TEXT PRIMARY KEY REFERENCES p_bulk_proposals(id) ON DELETE CASCADE,
 owner_version INTEGER,
 policy_version INTEGER,
 next_at INTEGER
);
INSERT INTO p_bulk_proposal_schedule(batch_id,owner_version,policy_version,next_at)
 SELECT id,owner_version,policy_version,next_at FROM p_bulk_proposals;
DROP INDEX p_bulk_proposal_due;
ALTER TABLE p_bulk_proposals DROP COLUMN owner_version;
ALTER TABLE p_bulk_proposals DROP COLUMN policy_version;
ALTER TABLE p_bulk_proposals DROP COLUMN next_at;
CREATE INDEX p_bulk_proposal_due ON p_bulk_proposal_schedule(next_at) WHERE next_at IS NOT NULL;

ALTER TABLE p_bulk_proposal_rows ADD COLUMN client_email TEXT;
ALTER TABLE p_bulk_proposal_rows ADD COLUMN deliveries TEXT NOT NULL DEFAULT '[]';
UPDATE p_bulk_proposal_rows SET client_label='Client row' WHERE proposal_id IS NULL;
UPDATE p_bulk_proposal_rows AS r SET deliveries=(
 SELECT json_group_array(status) FROM (
  SELECT m.status FROM p_bulk_proposal_mail bm JOIN p_mail m ON m.id=bm.mail_id
  WHERE m.proposal_id=r.proposal_id ORDER BY m.rowid
 )
) WHERE status='sent';
CREATE TRIGGER p_bulk_proposal_delivery_status AFTER UPDATE OF status ON p_mail
WHEN EXISTS(SELECT 1 FROM p_bulk_proposal_mail WHERE mail_id=NEW.id)
BEGIN
 UPDATE p_bulk_proposal_rows SET deliveries=(
  SELECT json_group_array(status) FROM (
   SELECT m.status FROM p_bulk_proposal_mail bm JOIN p_mail m ON m.id=bm.mail_id
   WHERE m.proposal_id=NEW.proposal_id ORDER BY m.rowid
  )
 ) WHERE proposal_id=NEW.proposal_id;
END;
