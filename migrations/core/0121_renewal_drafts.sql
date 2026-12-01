ALTER TABLE p_renewal_notice_settings ADD COLUMN increase_bps INTEGER NOT NULL DEFAULT 0 CHECK(increase_bps BETWEEN 0 AND 10000);
ALTER TABLE p_renewal_notice_settings ADD COLUMN increase_cents INTEGER NOT NULL DEFAULT 0 CHECK(increase_cents BETWEEN 0 AND 1000000000);

CREATE TABLE p_renewal_drafts (
 source_id TEXT NOT NULL REFERENCES p_proposals(id),
 source_revision INTEGER NOT NULL,
 draft_id TEXT NOT NULL UNIQUE REFERENCES p_proposals(id),
 notice_date TEXT NOT NULL,
 renews_on TEXT NOT NULL,
 PRIMARY KEY(source_id, source_revision),
 FOREIGN KEY(source_id, source_revision) REFERENCES p_revisions(proposal_id, revision)
);
