-- Exact offline people exports and their owner-reviewed import receipt.
CREATE TABLE p_pandadoc_people_moves (
 fingerprint TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES oa_operators(id),
 contacts_json TEXT NOT NULL,
 members_json TEXT NOT NULL,
 receipt_json TEXT NOT NULL,
 applied_at INTEGER NOT NULL
);
