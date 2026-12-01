ALTER TABLE p_personal_templates ADD COLUMN signer_delegation INTEGER NOT NULL DEFAULT 0 CHECK(signer_delegation IN (0,1));
-- These numbers help staff bind new assent to the correct mailbox and invitation.
-- They remain on the installation-local share and are excluded from completion evidence.
ALTER TABLE p_shares ADD COLUMN delegation_phone TEXT;
ALTER TABLE p_shares ADD COLUMN delegation_previous_phone TEXT;
