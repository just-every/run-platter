-- Installation-local custody only. The invitation and the audit remain business history.
CREATE TABLE p_agent_deliveries (
 owner_id TEXT NOT NULL,
 key_id TEXT NOT NULL REFERENCES p_agent_keys(id),
 operation_hash TEXT NOT NULL,
 proposal_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 version INTEGER NOT NULL,
 digest TEXT NOT NULL,
 mail_id TEXT NOT NULL UNIQUE REFERENCES p_mail(id),
 queued_at INTEGER NOT NULL,
 PRIMARY KEY(owner_id,key_id,operation_hash),
 UNIQUE(proposal_id,revision),
 FOREIGN KEY(proposal_id,revision) REFERENCES p_revisions(proposal_id,revision)
);
CREATE INDEX p_delivery_recipient_status ON p_delivery_events(recipient,status);

-- Make withdrawal of delegated authority durable even across a Worker rollback.
-- An already claimed attempt may have reached the network and must be reconciled.
CREATE TRIGGER p_agent_delivery_revoked AFTER UPDATE OF revoked_at ON p_agent_keys
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL BEGIN
 UPDATE p_mail SET status='uncertain',held_reason='sender_not_authorized'
 WHERE status='pending' AND id IN (
  SELECT mail_id FROM p_agent_deliveries WHERE owner_id=NEW.owner_id AND key_id=NEW.id
 );
END;
