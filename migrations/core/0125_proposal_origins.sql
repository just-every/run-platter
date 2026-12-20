-- Installation bindings are local to an owner-issued REST credential.
CREATE TABLE p_booking_sources (
 key_id TEXT PRIMARY KEY REFERENCES p_rest_keys(key_id),
 installation_id TEXT NOT NULL
);
CREATE TRIGGER p_booking_source_fixed BEFORE UPDATE ON p_booking_sources
 BEGIN SELECT RAISE(ABORT,'Issue a replacement key to change installations'); END;

-- Only the audit attribution travels, never a foreign key to a credential.
CREATE TABLE p_proposal_origins (
 proposal_id TEXT NOT NULL,
 origin_version INTEGER NOT NULL CHECK(origin_version > 0),
 revision INTEGER NOT NULL,
 proposal_version INTEGER NOT NULL,
 installation_id TEXT NOT NULL,
 booking_id TEXT,
 audit_id TEXT NOT NULL UNIQUE REFERENCES p_audit(id),
 after_acceptance INTEGER NOT NULL CHECK(after_acceptance IN (0,1)),
 PRIMARY KEY(proposal_id,origin_version),
 FOREIGN KEY(proposal_id,revision) REFERENCES p_revisions(proposal_id,revision)
);
CREATE TRIGGER p_origin_fixed BEFORE UPDATE ON p_proposal_origins
 BEGIN SELECT RAISE(ABORT,'Append a booking correction'); END;
CREATE TRIGGER p_origin_retained BEFORE DELETE ON p_proposal_origins
 BEGIN SELECT RAISE(ABORT,'Retire the booking link'); END;
