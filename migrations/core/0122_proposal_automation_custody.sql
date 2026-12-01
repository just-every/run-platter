-- Retain rule configuration in archives, with execution enabled only locally.
CREATE TABLE p_automation_authority (
 event TEXT PRIMARY KEY REFERENCES p_automation_rules(event),
 activation_id TEXT NOT NULL REFERENCES p_automation_rules(activation_id)
);
INSERT INTO p_automation_authority(event,activation_id)
 SELECT event,activation_id FROM p_automation_rules WHERE enabled=1;

-- The highest measured or explicitly suppressed revision prevents a repeat
-- visit from starting another follow-up after detailed views are purged.
CREATE TABLE p_automation_view_barriers (
 proposal_id TEXT PRIMARY KEY REFERENCES p_proposals(id),
 through_revision INTEGER NOT NULL
);
INSERT INTO p_automation_view_barriers(proposal_id,through_revision)
 SELECT proposal_id,MAX(revision) FROM (
  SELECT proposal_id,revision FROM p_views
  UNION ALL
  SELECT proposal_id,revision FROM p_automation_runs WHERE event='proposal.viewed'
 ) GROUP BY proposal_id;

DROP TRIGGER p_automation_sent;
CREATE TRIGGER p_automation_sent AFTER INSERT ON p_webhook_events WHEN NEW.type='proposal.sent'
BEGIN
 INSERT INTO p_automation_runs(id,event,proposal_id,revision,activation_id,action,actor_id,queued_at)
 SELECT lower(hex(randomblob(16))),r.event,NEW.proposal_id,NEW.revision,r.activation_id,r.action,r.actor_id,NEW.occurred_at
 FROM p_automation_rules r JOIN p_automation_authority a ON a.event=r.event AND a.activation_id=r.activation_id
 WHERE r.event=NEW.type AND r.enabled=1
 ON CONFLICT(event,proposal_id,revision) DO NOTHING;
END;

DROP TRIGGER p_automation_viewed;
CREATE TRIGGER p_automation_viewed AFTER INSERT ON p_views
WHEN EXISTS(SELECT 1 FROM p_tracking_authority WHERE singleton=1)
 AND EXISTS(SELECT 1 FROM p_proposals p WHERE p.id=NEW.proposal_id AND p.revision=NEW.revision AND p.status='sent')
 AND NOT EXISTS(SELECT 1 FROM p_automation_view_barriers b WHERE b.proposal_id=NEW.proposal_id AND b.through_revision>=NEW.revision)
BEGIN
 INSERT INTO p_automation_runs(id,event,proposal_id,revision,activation_id,action,actor_id,queued_at)
 SELECT lower(hex(randomblob(16))),r.event,NEW.proposal_id,NEW.revision,r.activation_id,r.action,r.actor_id,NEW.viewed_at
 FROM p_automation_rules r JOIN p_automation_authority a ON a.event=r.event AND a.activation_id=r.activation_id
 WHERE r.event='proposal.viewed' AND r.enabled=1
 ON CONFLICT(event,proposal_id,revision) DO NOTHING;
 INSERT INTO p_automation_view_barriers VALUES(NEW.proposal_id,NEW.revision)
 ON CONFLICT(proposal_id) DO UPDATE SET through_revision=excluded.through_revision;
END;
