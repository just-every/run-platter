-- A buyer's step that Platter refused: which offer, which step, why and when. No signature, card detail, message text,
-- name or address is kept. It is measuring, so src/platter/tracking.ts applies the owner's choice, retention, holds and
-- erasure to it as it does to p_views. One row for each reason; a repeat moves its time.
-- Nothing else reads this file's number.
CREATE TABLE p_refused_steps(
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id), revision INTEGER NOT NULL,
 step TEXT NOT NULL CHECK(step IN ('open','verify','sign','pay')), reason TEXT NOT NULL,
 verified INTEGER NOT NULL CHECK(verified IN (0,1)), refused_at INTEGER NOT NULL,
 PRIMARY KEY(proposal_id,revision,step,reason,verified)
);
