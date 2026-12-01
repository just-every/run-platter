-- Business facts needed to reissue an exact handoff after restore. Live links,
-- SMS assent authority, sessions and verification codes stay installation-local.
ALTER TABLE p_signer_replacements ADD COLUMN proposal_version INTEGER;
ALTER TABLE p_signer_replacements ADD COLUMN delegation_phone TEXT;
ALTER TABLE p_signer_replacements ADD COLUMN delegation_previous_phone TEXT;

UPDATE p_signer_replacements AS h
SET delegation_phone=s.delegation_phone, delegation_previous_phone=s.delegation_previous_phone
FROM p_shares AS s
WHERE s.delegation_event_id=h.id;
