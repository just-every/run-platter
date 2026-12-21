-- What the firm needs from the buyer before a job can be priced or done.
-- Items and answers are never edited: a changed ask or a newer file adds a row,
-- so what was asked, what arrived and who confirmed it stay on record.
CREATE TABLE p_input_requests (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 note TEXT NOT NULL,
 due_on TEXT NOT NULL,
 actor_id TEXT NOT NULL,
 actor_role TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX p_input_requests_proposal ON p_input_requests(proposal_id);
CREATE TABLE p_input_items (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL REFERENCES p_input_requests(id) ON DELETE CASCADE,
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 position INTEGER NOT NULL,
 name TEXT NOT NULL COLLATE NOCASE,
 detail TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('file','fact','permission')),
 required INTEGER NOT NULL CHECK(required IN (0,1)),
 replaces TEXT,
 closed_at INTEGER,
 closed_by TEXT,
 closed_reason TEXT CHECK(closed_reason IN ('withdrawn','replaced')),
 CHECK((closed_at IS NULL)=(closed_reason IS NULL))
);
CREATE INDEX p_input_items_request ON p_input_items(request_id,position);
-- A retried ask cannot put the same open item in front of the buyer twice.
CREATE UNIQUE INDEX p_input_items_open ON p_input_items(proposal_id,name) WHERE closed_at IS NULL;
CREATE TABLE p_input_answers (
 id TEXT PRIMARY KEY,
 item_id TEXT NOT NULL REFERENCES p_input_items(id) ON DELETE CASCADE,
 sequence INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('sent','unavailable')),
 text TEXT NOT NULL,
 file_id TEXT REFERENCES p_attachment_files(id),
 rights INTEGER CHECK(rights IN (0,1)),
 statement TEXT NOT NULL,
 proceed_without INTEGER NOT NULL CHECK(proceed_without IN (0,1)),
 late INTEGER NOT NULL CHECK(late IN (0,1)),
 email TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 UNIQUE(item_id,sequence)
);
-- Arrival is the buyer's act. Fitting the job is confirmed separately, by name.
CREATE TABLE p_input_checks (
 id TEXT PRIMARY KEY,
 answer_id TEXT NOT NULL REFERENCES p_input_answers(id) ON DELETE CASCADE,
 sequence INTEGER NOT NULL,
 fits INTEGER NOT NULL CHECK(fits IN (0,1)),
 note TEXT NOT NULL,
 actor_id TEXT NOT NULL,
 actor_role TEXT NOT NULL,
 checked_at INTEGER NOT NULL,
 UNIQUE(answer_id,sequence)
);
-- An agent can only draft one of these. A person sends it.
CREATE TABLE p_input_notices (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES p_proposals(id) ON DELETE CASCADE,
 message TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('draft','sent','discarded')),
 actor_id TEXT NOT NULL,
 actor_role TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 resolved_by TEXT,
 resolved_at INTEGER,
 recipient TEXT,
 mail_id TEXT,
 sent_on TEXT
);
CREATE UNIQUE INDEX p_input_notices_draft ON p_input_notices(proposal_id) WHERE status='draft';
CREATE UNIQUE INDEX p_input_notices_day ON p_input_notices(proposal_id,sent_on) WHERE status='sent';
