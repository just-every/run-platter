-- Installation-local change markers, never a copy or digest of private text.
-- Existing records start with a null marker. Update both sides of a move.
-- Neither proposal versions nor millisecond timestamps cover these writes.
CREATE TABLE p_followup_changes (
 proposal_id TEXT PRIMARY KEY REFERENCES p_proposals(id) ON DELETE CASCADE,
 marker TEXT NOT NULL DEFAULT (hex(randomblob(16)))
);

CREATE TRIGGER p_followup_added AFTER INSERT ON p_followups BEGIN
 INSERT INTO p_followup_changes(proposal_id) VALUES(NEW.proposal_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
CREATE TRIGGER p_followup_changed AFTER UPDATE ON p_followups BEGIN
 INSERT INTO p_followup_changes(proposal_id)
 SELECT id FROM p_proposals WHERE id IN (OLD.proposal_id,NEW.proposal_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
CREATE TRIGGER p_followup_removed AFTER DELETE ON p_followups BEGIN
 INSERT INTO p_followup_changes(proposal_id) VALUES(OLD.proposal_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;

CREATE TRIGGER p_question_added AFTER INSERT ON p_questions BEGIN
 INSERT INTO p_followup_changes(proposal_id) VALUES(NEW.proposal_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
CREATE TRIGGER p_question_changed AFTER UPDATE ON p_questions BEGIN
 INSERT INTO p_followup_changes(proposal_id)
 SELECT id FROM p_proposals WHERE id IN (OLD.proposal_id,NEW.proposal_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
CREATE TRIGGER p_question_removed AFTER DELETE ON p_questions BEGIN
 INSERT INTO p_followup_changes(proposal_id) VALUES(OLD.proposal_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;

CREATE TRIGGER p_answer_added AFTER INSERT ON p_question_answers BEGIN
 INSERT INTO p_followup_changes(proposal_id)
 SELECT proposal_id FROM p_questions WHERE id=NEW.question_id
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
CREATE TRIGGER p_answer_changed AFTER UPDATE ON p_question_answers BEGIN
 INSERT INTO p_followup_changes(proposal_id)
 SELECT DISTINCT proposal_id FROM p_questions WHERE id IN (OLD.question_id,NEW.question_id)
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
CREATE TRIGGER p_answer_removed AFTER DELETE ON p_question_answers BEGIN
 INSERT INTO p_followup_changes(proposal_id)
 SELECT proposal_id FROM p_questions WHERE id=OLD.question_id
 ON CONFLICT(proposal_id) DO UPDATE SET marker=excluded.marker;
END;
