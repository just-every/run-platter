-- Rule activation is local to this installation. Runs retain their original action and activation.
CREATE TABLE p_automation_rules (
 event TEXT PRIMARY KEY CHECK(event IN ('proposal.sent','proposal.viewed')),
 activation_id TEXT NOT NULL UNIQUE,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 version INTEGER NOT NULL,
 action TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES oa_operators(id)
);
CREATE TABLE p_automation_runs (
 id TEXT PRIMARY KEY,
 event TEXT NOT NULL CHECK(event IN ('proposal.sent','proposal.viewed')),
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id),
 revision INTEGER NOT NULL,
 activation_id TEXT NOT NULL,
 action TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES oa_operators(id),
 queued_at INTEGER NOT NULL,
 attempted_at INTEGER,
 attempts INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','failed','succeeded')),
 error TEXT,
 UNIQUE(event, proposal_id, revision)
);
CREATE INDEX p_automation_pending ON p_automation_runs(queued_at,id) WHERE status='pending';
CREATE INDEX p_automation_history ON p_automation_runs(queued_at DESC,id DESC);
CREATE INDEX p_views_first_revision ON p_views(proposal_id,revision);

-- Capture the API's durable sent event in the same transaction as the send.
CREATE TRIGGER p_automation_sent AFTER INSERT ON p_webhook_events WHEN NEW.type='proposal.sent'
BEGIN
 INSERT INTO p_automation_runs(id,event,proposal_id,revision,activation_id,action,actor_id,queued_at)
 SELECT lower(hex(randomblob(16))),r.event,NEW.proposal_id,NEW.revision,r.activation_id,r.action,r.actor_id,NEW.occurred_at
 FROM p_automation_rules r WHERE r.event=NEW.type AND r.enabled=1
 ON CONFLICT(event,proposal_id,revision) DO NOTHING;
END;

-- The first measured view is a local lifecycle event. Only keep generic task
-- history here; recipient and device details stay in the tracking tables.
CREATE TRIGGER p_automation_viewed AFTER INSERT ON p_views
WHEN EXISTS(SELECT 1 FROM p_tracking_authority WHERE singleton=1)
BEGIN
 INSERT INTO p_automation_runs(id,event,proposal_id,revision,activation_id,action,actor_id,queued_at)
 SELECT lower(hex(randomblob(16))),r.event,NEW.proposal_id,NEW.revision,r.activation_id,r.action,r.actor_id,NEW.viewed_at
 FROM p_automation_rules r JOIN p_proposals p ON p.id=NEW.proposal_id AND p.revision=NEW.revision AND p.status='sent'
 WHERE r.event='proposal.viewed' AND r.enabled=1
 AND NOT EXISTS(SELECT 1 FROM p_views v WHERE v.proposal_id=NEW.proposal_id AND v.revision=NEW.revision AND v.id<>NEW.id)
 ON CONFLICT(event,proposal_id,revision) DO NOTHING;
END;
