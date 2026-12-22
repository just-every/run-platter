-- Money received outside Platter by any other way (a card terminal, cash, a bank transfer outside the US) keeps its
-- name in plain words here. A receipt with a name was paid by method 'other', whatever its method column holds:
-- 0045 allows only stripe, check, wire and ach_credit there. Read both through src/platter/payment-methods.ts.
-- The column's CHECK stays as it is on purpose. A rewritten column or table would refuse every archive made before
-- this file; an added column restores them. Nothing else reads this file's number.
ALTER TABLE p_payment_records ADD COLUMN method_name TEXT CHECK(method_name IS NULL OR length(method_name) BETWEEN 1 AND 60);
