-- Existing notice grants authorize delivery only.
ALTER TABLE p_renewal_notice_authority ADD COLUMN prepare_draft INTEGER NOT NULL DEFAULT 0 CHECK(prepare_draft IN (0,1));
