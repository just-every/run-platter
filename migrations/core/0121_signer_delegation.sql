-- Existing proposals are opt-out. Invitation state remains installation-local.
ALTER TABLE p_proposals ADD COLUMN signer_delegation INTEGER NOT NULL DEFAULT 0 CHECK(signer_delegation IN (0,1));
ALTER TABLE p_shares ADD COLUMN delegation_event_id TEXT;

-- Keep the handoff and any undo with the revision's credential-free signing history.
ALTER TABLE p_signer_replacements ADD COLUMN kind TEXT NOT NULL DEFAULT 'replacement' CHECK(kind IN ('replacement','delegation','delegation_undo'));
ALTER TABLE p_signer_replacements ADD COLUMN slot_id TEXT;
ALTER TABLE p_signer_replacements ADD COLUMN delegate_name TEXT;
