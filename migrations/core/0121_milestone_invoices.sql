-- An operational grant binds the existing accepted revision to its current invitation.
CREATE TABLE p_milestone_invoice_grants (
 proposal_id TEXT PRIMARY KEY REFERENCES p_proposals(id),
 revision INTEGER NOT NULL,
 grant_id TEXT NOT NULL UNIQUE,
 invitation TEXT NOT NULL,
 remittance TEXT NOT NULL,
 authorized_by TEXT NOT NULL REFERENCES oa_operators(id),
 authorized_at INTEGER NOT NULL
);
CREATE TABLE p_milestone_invoices (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES p_acceptances(proposal_id),
 revision INTEGER NOT NULL,
 row_index INTEGER NOT NULL,
 agreement_hash TEXT NOT NULL,
 row_hash TEXT NOT NULL,
 number TEXT NOT NULL UNIQUE,
 label TEXT NOT NULL,
 issuer TEXT NOT NULL,
 currency TEXT NOT NULL,
 total_cents INTEGER NOT NULL CHECK(total_cents>0),
 issued_on TEXT NOT NULL,
 due_on TEXT NOT NULL,
 remittance TEXT NOT NULL,
 UNIQUE(proposal_id,revision,row_index)
);

-- Delivery is local transport. Restoring the financial record never requeues it.
CREATE TABLE p_milestone_invoice_mail (
 invoice_id TEXT PRIMARY KEY REFERENCES p_milestone_invoices(id),
 grant_id TEXT NOT NULL,
 started_at INTEGER
);
