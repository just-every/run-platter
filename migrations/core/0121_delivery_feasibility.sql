CREATE TABLE p_delivery_review_settings (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 margin_floor_bps INTEGER CHECK(margin_floor_bps BETWEEN 0 AND 9999),
 version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE p_delivery_review_jobs (
 currency TEXT NOT NULL CHECK(currency IN ('USD','AUD')),
 reference TEXT NOT NULL,
 job_type TEXT NOT NULL,
 planned_hour_units INTEGER NOT NULL CHECK(planned_hour_units>0),
 actual_hour_units INTEGER NOT NULL CHECK(actual_hour_units>0),
 actual_cost_cents INTEGER NOT NULL CHECK(actual_cost_cents>=0),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(currency,reference)
);
CREATE INDEX p_delivery_review_jobs_type ON p_delivery_review_jobs(currency,job_type,updated_at DESC,reference);

CREATE TABLE p_delivery_review_capacity (
 week_of TEXT PRIMARY KEY,
 available_hour_units INTEGER NOT NULL CHECK(available_hour_units>=0)
);
