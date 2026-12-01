ALTER TABLE p_question_answers ADD COLUMN acknowledged_at INTEGER;
ALTER TABLE p_negotiations ADD COLUMN question_id TEXT REFERENCES p_questions(id);
