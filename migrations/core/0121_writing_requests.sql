-- Pending editor review is local to this installation. Accepted text lives in revisions.
CREATE TABLE p_writing_requests (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 block_id TEXT NOT NULL,
 editor_id TEXT NOT NULL REFERENCES oa_operators(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,
 revision INTEGER NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('rewrite','shorten','tone','summary','translate')),
 target TEXT,
 requested_at INTEGER NOT NULL,
 suggestion TEXT,
 agent_key_id TEXT,
 CHECK((suggestion IS NULL) = (agent_key_id IS NULL)),
 UNIQUE(proposal_id,block_id,editor_id)
);
CREATE INDEX p_writing_requests_pending ON p_writing_requests(requested_at,id) WHERE suggestion IS NULL;
