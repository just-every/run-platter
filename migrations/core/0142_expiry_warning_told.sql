-- An offer's expiry warning is an email to the client. For an offer an agent sent, it goes only where a yes of the
-- company's covered words that told of it. 1 holds it back. Offers agents sent before this change were never told of.
ALTER TABLE p_expiry ADD COLUMN warning_hold INTEGER NOT NULL DEFAULT 0 CHECK(warning_hold IN (0,1));
-- Which agent sent it, and on which lasting yes, as for its reminders: a Stop, a revocation or a taken-back yes holds it.
ALTER TABLE p_expiry ADD COLUMN warning_agent TEXT;
UPDATE p_expiry SET warning_hold=1 WHERE EXISTS(SELECT 1 FROM p_agent_deliveries d JOIN p_proposals p ON p.id=d.proposal_id AND p.revision=d.revision
 WHERE d.proposal_id=p_expiry.proposal_id);
