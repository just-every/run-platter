-- An offer may ask for nothing up front. deposit_bps starts at 1 and signed rows are frozen, so 1 here says it instead.
-- This only adds columns: no row is rewritten, and an archive made before it can still be restored.
ALTER TABLE p_proposals ADD COLUMN no_deposit INTEGER NOT NULL DEFAULT 0 CHECK(no_deposit IN (0,1));
-- How many days the client has to pay each amount. Empty, as on every earlier offer, means on the day itself.
ALTER TABLE p_proposals ADD COLUMN payment_days INTEGER CHECK(payment_days BETWEEN 0 AND 365);
-- When a mail service at its limit said to come back. The message stays queued until then.
ALTER TABLE p_mail ADD COLUMN retry_at INTEGER;
