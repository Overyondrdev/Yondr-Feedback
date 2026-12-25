-- Priority by AI (25 Dec 2026, src/severity.js): senders no longer choose a priority; the AI rates it and an admin can
-- overrule it. Applied automatically by src/schema.js (ADDED_COLUMNS, SCHEMA_VERSION 6); kept here as the record.
-- Additive and nullable: existing items keep the priority their sender chose until an owner has them rated.
ALTER TABLE feedback ADD COLUMN priority_source TEXT;
ALTER TABLE feedback ADD COLUMN priority_reason TEXT;
