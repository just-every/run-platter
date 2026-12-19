-- completed_at is the local response time, including uncertain responses.
-- Historical refunds without a verified provider date remain undated.
ALTER TABLE p_refunds ADD COLUMN refunded_on TEXT;
