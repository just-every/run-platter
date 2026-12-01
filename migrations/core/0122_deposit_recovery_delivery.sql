-- Keep the recovery outcome with the decline even when the outbox stays local.
ALTER TABLE p_deposit_recovery ADD COLUMN delivery_status TEXT;
CREATE INDEX p_payment_record_deposit ON p_payment_records(proposal_id,revision,currency);
UPDATE p_deposit_recovery SET delivery_status=(SELECT status FROM p_mail WHERE id=p_deposit_recovery.mail_id)
 WHERE mail_id IS NOT NULL;

CREATE TRIGGER p_deposit_recovery_delivery AFTER UPDATE OF status ON p_mail
 WHEN NEW.status<>OLD.status
 BEGIN
  UPDATE p_deposit_recovery SET delivery_status=NEW.status WHERE mail_id=NEW.id;
 END;
