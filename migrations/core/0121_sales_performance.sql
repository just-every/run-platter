ALTER TABLE p_clients ADD COLUMN segment TEXT NOT NULL DEFAULT '' CHECK(length(segment) <= 100);

-- Reporting metadata can be edited independently of immutable offers and signatures.
CREATE TABLE p_proposal_services (
 proposal_id TEXT PRIMARY KEY REFERENCES p_proposals(id) ON DELETE CASCADE,
 service TEXT NOT NULL CHECK(length(service) <= 100),
 version INTEGER NOT NULL CHECK(version > 0)
);

CREATE INDEX p_payment_records_report_receipt ON p_payment_records(proposal_id, revision, currency, received_on);
