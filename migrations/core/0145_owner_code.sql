-- A signature can rest on a one-time code that the owner gave the client while
-- email was off. The record names that method, so it is never read as a mailbox code.
DROP TRIGGER p_frozen_signature_facts;
CREATE TABLE p_signature_facts_next (
 proposal_id TEXT PRIMARY KEY REFERENCES p_acceptances(proposal_id), revision INTEGER NOT NULL,
 method TEXT NOT NULL CHECK(method IN ('mailbox code','SMS code','in person','owner code')),
 verified_at INTEGER, language TEXT CHECK(language IN ('en','es','fr','de','pt')), context TEXT
);
INSERT INTO p_signature_facts_next(proposal_id,revision,method,verified_at,language,context)
 SELECT proposal_id,revision,method,verified_at,language,context FROM p_signature_facts;
DROP TABLE p_signature_facts;
ALTER TABLE p_signature_facts_next RENAME TO p_signature_facts;
CREATE TRIGGER p_frozen_signature_facts BEFORE UPDATE ON p_signature_facts
 BEGIN SELECT RAISE(ABORT,'Signature facts are immutable'); END;
