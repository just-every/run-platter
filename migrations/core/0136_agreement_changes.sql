-- What the firm and client agreed after signing: a lower price, or a cancelled job and what is kept for it.
-- The signed acceptance never changes. The highest sequence says what the client owes now.
-- Only adds a table. Nothing depends on this file's number.
CREATE TABLE p_agreement_changes (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id),
 revision INTEGER NOT NULL,
 sequence INTEGER NOT NULL CHECK(sequence > 0),
 currency TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('reduced','cancelled','corrected')),
 previous_cents INTEGER NOT NULL CHECK(previous_cents >= 0),
 total_cents INTEGER NOT NULL CHECK(total_cents >= 0),
 deposit_cents INTEGER NOT NULL CHECK(deposit_cents >= 0 AND deposit_cents <= total_cents),
 amounts TEXT NOT NULL CHECK(json_valid(amounts)),
 agreed_on TEXT NOT NULL,
 agreed_by TEXT NOT NULL,
 reason TEXT NOT NULL,
 recorded_by TEXT NOT NULL REFERENCES oa_operators(id),
 recorded_at INTEGER NOT NULL,
 UNIQUE(proposal_id,revision,sequence)
);
