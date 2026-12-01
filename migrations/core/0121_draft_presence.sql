CREATE TABLE p_draft_presence (
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 operator_id TEXT NOT NULL REFERENCES oa_operators(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL,
 cursor TEXT,
 PRIMARY KEY (proposal_id, operator_id)
);
CREATE INDEX p_draft_presence_expiry ON p_draft_presence(expires_at);
