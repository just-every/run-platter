-- Widen the deposit range without rebuilding the parent table or touching its children.
-- Copy existing rates with the accepted-proposal update guard temporarily suspended.
DROP TRIGGER p_frozen_proposal;
ALTER TABLE p_proposals ADD COLUMN deposit_bps_next INTEGER NOT NULL DEFAULT 0 CHECK(deposit_bps_next BETWEEN 0 AND 10000);
UPDATE p_proposals SET deposit_bps_next=deposit_bps;
ALTER TABLE p_proposals DROP COLUMN deposit_bps;
ALTER TABLE p_proposals RENAME COLUMN deposit_bps_next TO deposit_bps;
CREATE TRIGGER p_frozen_proposal BEFORE UPDATE ON p_proposals WHEN OLD.status='accepted' BEGIN SELECT RAISE(ABORT,'Accepted proposals are frozen'); END;
