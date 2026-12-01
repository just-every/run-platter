CREATE TABLE p_followup_drafts (
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id),
 revision INTEGER NOT NULL,
 recipient TEXT NOT NULL,
 view_id TEXT NOT NULL,
 section TEXT NOT NULL,
 subject TEXT NOT NULL,
 body TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version > 0),
 PRIMARY KEY(proposal_id, revision, recipient),
 FOREIGN KEY(view_id, section) REFERENCES p_tracking_reading(view_id, section) ON DELETE CASCADE
);
CREATE INDEX p_followup_drafts_reading ON p_followup_drafts(view_id, section);
