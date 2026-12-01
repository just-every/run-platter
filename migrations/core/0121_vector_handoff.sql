CREATE TABLE p_vector_handoffs (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL UNIQUE REFERENCES p_acceptances(proposal_id),
 revision INTEGER NOT NULL,
 connection_version INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','complete','failed')),
 started_at INTEGER,
 project_id TEXT,
 project_url TEXT,
 tasks_created INTEGER NOT NULL DEFAULT 0,
 failure TEXT
);

CREATE TABLE p_vector_handoff_authority (
 handoff_id TEXT PRIMARY KEY REFERENCES p_vector_handoffs(id) ON DELETE CASCADE
);

CREATE INDEX p_vector_handoffs_pending ON p_vector_handoffs(status, started_at);

CREATE TRIGGER p_vector_handoff_audit AFTER UPDATE OF status ON p_vector_handoffs
WHEN OLD.status != NEW.status AND NEW.status IN ('complete','failed')
BEGIN
 INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at)
 VALUES('vector-handoff:' || NEW.id,'workspace:vector','integration','handoff.vector.' || NEW.status,
  NEW.proposal_id,CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
