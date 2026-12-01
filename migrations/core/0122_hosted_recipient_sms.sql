-- Keep the firm’s identity policy when an archive restores business records.
CREATE TABLE p_hosted_sms_choices (
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 slot_id TEXT NOT NULL,
 PRIMARY KEY(proposal_id,slot_id)
);
-- Invitation-bound authority for identity texts during an in-person handoff.
-- Assent and delivery history remain in the existing business tables.
CREATE TABLE p_hosted_sms_authority (
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 slot_id TEXT NOT NULL,
 assent_id TEXT NOT NULL REFERENCES p_sms_assents(id),
 revoked_at INTEGER,
 member_version INTEGER NOT NULL,
 operator_version INTEGER NOT NULL,
 PRIMARY KEY(proposal_id,slot_id)
);

ALTER TABLE p_hosted_signing ADD COLUMN single_signer_name TEXT;
