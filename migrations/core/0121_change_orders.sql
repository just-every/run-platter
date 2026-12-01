CREATE TABLE p_change_orders (
 proposal_id TEXT PRIMARY KEY REFERENCES p_proposals(id),
 agreement_id TEXT NOT NULL REFERENCES p_acceptances(proposal_id),
 CHECK(proposal_id <> agreement_id)
);
CREATE INDEX p_change_orders_agreement ON p_change_orders(agreement_id);
