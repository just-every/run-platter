CREATE TABLE p_bulk_proposals (
 id TEXT PRIMARY KEY,
 creator_id TEXT NOT NULL,
 template_name TEXT NOT NULL,
 template_version INTEGER NOT NULL,
 pace_minutes INTEGER NOT NULL CHECK(pace_minutes BETWEEN 15 AND 1440 AND pace_minutes % 15 = 0),
 created_at INTEGER NOT NULL,
 approved_at INTEGER,
 owner_id TEXT,
 owner_version INTEGER,
 policy_version INTEGER,
 next_at INTEGER
);

CREATE TABLE p_bulk_proposal_rows (
 batch_id TEXT NOT NULL REFERENCES p_bulk_proposals(id) ON DELETE CASCADE,
 line INTEGER NOT NULL,
 client_label TEXT NOT NULL,
 proposal_id TEXT UNIQUE REFERENCES p_proposals(id) ON DELETE CASCADE,
 proposal_revision INTEGER,
 proposal_version INTEGER,
 status TEXT NOT NULL CHECK(status IN ('ready','held','queued','sent')),
 issue TEXT,
 sent_at INTEGER,
 PRIMARY KEY(batch_id, line)
);

CREATE INDEX p_bulk_proposal_due ON p_bulk_proposals(next_at) WHERE next_at IS NOT NULL;

CREATE TABLE p_bulk_proposal_mail (
 mail_id TEXT PRIMARY KEY REFERENCES p_mail(id) ON DELETE CASCADE
);
