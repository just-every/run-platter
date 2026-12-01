-- Live publication authority stays local. Submission identity is business history.
CREATE TABLE p_public_signing_links (
 template_id TEXT PRIMARY KEY REFERENCES p_personal_templates(id),
 token TEXT NOT NULL UNIQUE,
 template_version INTEGER NOT NULL,
 review_id TEXT NOT NULL REFERENCES p_proposals(id),
 review_version INTEGER NOT NULL,
 policy_version INTEGER NOT NULL,
 owner_id TEXT NOT NULL REFERENCES oa_operators(id),
 owner_email TEXT NOT NULL,
 signer_slot TEXT,
 submission_cap INTEGER NOT NULL CHECK(submission_cap > 0),
 submissions INTEGER NOT NULL DEFAULT 0 CHECK(submissions BETWEEN 0 AND submission_cap),
 expires_at INTEGER NOT NULL,
 disabled_at INTEGER
);
CREATE TABLE p_public_signing_submissions (
 proposal_id TEXT PRIMARY KEY REFERENCES p_proposals(id),
 review_id TEXT NOT NULL REFERENCES p_proposals(id),
 name TEXT NOT NULL,
 company TEXT NOT NULL
);
