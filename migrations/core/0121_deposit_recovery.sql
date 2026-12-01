CREATE TABLE p_deposit_recovery (
 id TEXT PRIMARY KEY,
 intent_id TEXT NOT NULL REFERENCES p_collection_intents(id),
 provider_attempt TEXT NOT NULL,
 reason TEXT NOT NULL,
 attempted_at INTEGER NOT NULL,
 observed_at INTEGER NOT NULL,
 mail_id TEXT UNIQUE,
 review TEXT,
 claimed_at INTEGER,
 UNIQUE(intent_id,provider_attempt)
);

-- Retain existing provider-confirmed declines for deposits that predate this feature.
INSERT INTO p_deposit_recovery(id,intent_id,provider_attempt,reason,attempted_at,observed_at)
 SELECT f.id,f.intent_id,f.provider_attempt,f.reason,f.attempted_at,f.observed_at
 FROM p_payment_failures f JOIN p_collection_intents i ON i.id=f.intent_id AND i.account_id=f.account_id;
