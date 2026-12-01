-- Local device authority. Agreement facts live in the existing immutable
-- signature records, and this table is excluded from business backups.
CREATE TABLE p_hosted_signing (
 device_hash TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
 host_id TEXT NOT NULL, started_at INTEGER NOT NULL,
 require_mailbox INTEGER NOT NULL CHECK(require_mailbox IN (0,1)),
 step TEXT, slot_id TEXT, invitation_hash TEXT,
 verification_method TEXT, verified_at INTEGER, code_generation INTEGER
);
ALTER TABLE p_shares ADD COLUMN code_scope TEXT;

DROP TRIGGER p_frozen_signature_facts;
CREATE TABLE p_signature_facts_next (
 proposal_id TEXT PRIMARY KEY REFERENCES p_acceptances(proposal_id), revision INTEGER NOT NULL,
 method TEXT NOT NULL CHECK(method IN ('mailbox code','SMS code','in person')),
 verified_at INTEGER, language TEXT CHECK(language IN ('en','es','fr','de','pt')), context TEXT
);
INSERT INTO p_signature_facts_next(proposal_id,revision,method,verified_at,language,context)
 SELECT proposal_id,revision,method,verified_at,language,context FROM p_signature_facts;
DROP TABLE p_signature_facts;
ALTER TABLE p_signature_facts_next RENAME TO p_signature_facts;
CREATE TRIGGER p_frozen_signature_facts BEFORE UPDATE ON p_signature_facts
 BEGIN SELECT RAISE(ABORT,'Signature facts are immutable'); END;
