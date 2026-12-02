-- The public proposal welcome and its company setup receipt travel with the installation.
CREATE TABLE p_company_profile (
 singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
 name TEXT NOT NULL,
 about TEXT NOT NULL,
 services TEXT NOT NULL,
 email TEXT NOT NULL,
 website TEXT NOT NULL
);
