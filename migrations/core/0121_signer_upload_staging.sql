-- A signing transaction publishes these bytes only with the guarded decision.
CREATE TABLE p_signer_upload_staging (
 upload_id TEXT NOT NULL,
 part INTEGER NOT NULL,
 bytes_base64 TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY(upload_id,part)
);
CREATE INDEX p_signer_upload_staging_expiry ON p_signer_upload_staging(expires_at);
