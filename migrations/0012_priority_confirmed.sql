-- Critical is really critical (25 Dec 2026): anyone may mark their feedback critical; it shows as Critical only once an
-- admin set or confirmed it. Applied automatically by src/schema.js (ADDED_COLUMNS, SCHEMA_VERSION 5); kept here as the
-- record. Additive and nullable: existing items are unconfirmed until an admin confirms them.
ALTER TABLE feedback ADD COLUMN priority_confirmed_by TEXT;
ALTER TABLE feedback ADD COLUMN priority_confirmed_at TEXT;
