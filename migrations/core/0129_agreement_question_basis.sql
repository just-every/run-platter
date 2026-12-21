-- A signed question belongs to the receipt history at submission. Keep the
-- comparison data out of question projections and leave prior rows intact.
CREATE TABLE p_agreement_question_basis (
 question_id TEXT PRIMARY KEY REFERENCES p_questions(id) ON DELETE CASCADE,
 receipts TEXT NOT NULL
);
CREATE INDEX p_question_receipt_refunds ON p_refunds(payment_id,status);
