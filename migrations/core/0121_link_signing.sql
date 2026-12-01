-- The sender's choice and the browser binding are local to a single invitation.
ALTER TABLE p_shares ADD COLUMN link_only INTEGER NOT NULL DEFAULT 0 CHECK(link_only IN (0,1));
ALTER TABLE p_shares ADD COLUMN link_network_hash TEXT;

CREATE TABLE p_signature_facts_next (
 proposal_id TEXT PRIMARY KEY REFERENCES p_acceptances(proposal_id), revision INTEGER NOT NULL,
 method TEXT NOT NULL CHECK(method IN ('mailbox code','SMS code','email link only')), verified_at INTEGER,
 language TEXT CHECK(language IN ('en','es','fr','de','pt')),
 context TEXT
);
INSERT INTO p_signature_facts_next SELECT * FROM p_signature_facts;
DROP TABLE p_signature_facts;
ALTER TABLE p_signature_facts_next RENAME TO p_signature_facts;
CREATE TRIGGER p_frozen_signature_facts BEFORE UPDATE ON p_signature_facts BEGIN SELECT RAISE(ABORT,'Signature facts are immutable'); END;
