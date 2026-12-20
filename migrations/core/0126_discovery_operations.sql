-- Installation-local receipts. The original revision holds the only copy of the notes.
CREATE TABLE p_discovery_operations (
 owner_id TEXT NOT NULL,
 key_id TEXT NOT NULL REFERENCES p_agent_keys(id),
 operation_hash TEXT NOT NULL,
 input_hash TEXT NOT NULL,
 proposal_id TEXT NOT NULL UNIQUE,
 revision INTEGER NOT NULL,
 version INTEGER NOT NULL,
 PRIMARY KEY(owner_id,key_id,operation_hash),
 FOREIGN KEY(proposal_id,revision) REFERENCES p_revisions(proposal_id,revision)
);
