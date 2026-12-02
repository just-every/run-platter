-- Workspace currency: an installation prices new proposals in the currency its owner chooses (USD, EUR, GBP,
-- AUD, NZD or CAD), not only USD. No stored amount or snapshot changes and existing installations stay USD (an
-- unset choice reads as USD).
ALTER TABLE p_installation_settings ADD COLUMN currency TEXT CHECK(currency IN ('USD','EUR','GBP','AUD','NZD','CAD'));

-- The four record currencies were added in 0017 with CHECK(currency IN ('AUD','USD')). Widen each to a
-- three-letter code (the app holds the supported list) without rebuilding a table: p_proposals is the parent of
-- most of the schema, and dropping it would run its ON DELETE actions. Each column is copied into a new
-- column, dropped and the copy renamed; every row keeps its value, and the 'AUD' default that labels
-- first-release records restored from pre-currency archives (PRICE-008) stays. The frozen-record triggers
-- would abort the copy, so they are set aside and recreated exactly as 0015 wrote them.
DROP TRIGGER p_frozen_proposal;
DROP TRIGGER p_frozen_revision;
DROP TRIGGER p_frozen_acceptance;
DROP TRIGGER p_frozen_invoice;

ALTER TABLE p_proposals ADD COLUMN currency_next TEXT NOT NULL DEFAULT 'AUD' CHECK(length(currency_next)=3 AND currency_next GLOB '[A-Z][A-Z][A-Z]');
UPDATE p_proposals SET currency_next=currency;
ALTER TABLE p_proposals DROP COLUMN currency;
ALTER TABLE p_proposals RENAME COLUMN currency_next TO currency;

ALTER TABLE p_revisions ADD COLUMN currency_next TEXT NOT NULL DEFAULT 'AUD' CHECK(length(currency_next)=3 AND currency_next GLOB '[A-Z][A-Z][A-Z]');
UPDATE p_revisions SET currency_next=currency;
ALTER TABLE p_revisions DROP COLUMN currency;
ALTER TABLE p_revisions RENAME COLUMN currency_next TO currency;

ALTER TABLE p_acceptances ADD COLUMN currency_next TEXT NOT NULL DEFAULT 'AUD' CHECK(length(currency_next)=3 AND currency_next GLOB '[A-Z][A-Z][A-Z]');
UPDATE p_acceptances SET currency_next=currency;
ALTER TABLE p_acceptances DROP COLUMN currency;
ALTER TABLE p_acceptances RENAME COLUMN currency_next TO currency;

ALTER TABLE p_invoices ADD COLUMN currency_next TEXT NOT NULL DEFAULT 'AUD' CHECK(length(currency_next)=3 AND currency_next GLOB '[A-Z][A-Z][A-Z]');
UPDATE p_invoices SET currency_next=currency;
ALTER TABLE p_invoices DROP COLUMN currency;
ALTER TABLE p_invoices RENAME COLUMN currency_next TO currency;

CREATE TRIGGER p_frozen_proposal BEFORE UPDATE ON p_proposals WHEN OLD.status='accepted' BEGIN SELECT RAISE(ABORT,'Accepted proposals are frozen'); END;
CREATE TRIGGER p_frozen_revision BEFORE UPDATE ON p_revisions BEGIN SELECT RAISE(ABORT,'Revisions are immutable'); END;
CREATE TRIGGER p_frozen_acceptance BEFORE UPDATE ON p_acceptances BEGIN SELECT RAISE(ABORT,'Acceptance is immutable'); END;
CREATE TRIGGER p_frozen_invoice BEFORE UPDATE ON p_invoices BEGIN SELECT RAISE(ABORT,'Export is immutable'); END;
