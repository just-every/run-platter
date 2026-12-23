-- One connection to the tool that keeps the deals. The sealed text is its private key; places say how far each kind of change was told.
CREATE TABLE p_sales_connection(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 generation TEXT NOT NULL,
 endpoint TEXT NOT NULL,
 sealed TEXT NOT NULL,
 places TEXT NOT NULL,
 connected_at INTEGER NOT NULL,
 connected_by TEXT NOT NULL REFERENCES oa_operators(id),
 last_told_at INTEGER,
 problem TEXT CHECK(problem IN ('unreachable','refused')),
 problem_since INTEGER,
 refused_events INTEGER NOT NULL DEFAULT 0,
 lease_until INTEGER,
 CHECK((problem IS NULL)=(problem_since IS NULL))
);
-- Each look for something to tell asks what one offer was last sent and whether its buyer opened it before.
CREATE INDEX p_webhook_event_proposal ON p_webhook_events(proposal_id);
CREATE INDEX p_audit_client_view ON p_audit(subject) WHERE action='proposal.view' AND actor_role='client';
