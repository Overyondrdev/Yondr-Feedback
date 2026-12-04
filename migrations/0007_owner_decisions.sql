-- 2026-12: owner decisions on feedback (Implement / Deny / Later / Reject; src/decisions.js). New status values
-- later | implementing | rejected | already_fixed (Deny uses the existing wont_do; already_fixed comes from the
-- "Still valid?" check). Applied automatically by src/schema.js; this file
-- documents the same statements for `wrangler d1 execute`. Additive: nullable columns only, no data rewritten.
ALTER TABLE feedback ADD COLUMN decided_by TEXT;
ALTER TABLE feedback ADD COLUMN decided_at TEXT;
ALTER TABLE feedback ADD COLUMN decision_reason TEXT;
ALTER TABLE feedback ADD COLUMN reject_category TEXT;
ALTER TABLE feedback ADD COLUMN duplicate_of INTEGER;
ALTER TABLE feedback ADD COLUMN remind_on TEXT;
ALTER TABLE feedback ADD COLUMN implement_state TEXT;
ALTER TABLE feedback ADD COLUMN implement_json TEXT;
ALTER TABLE feedback ADD COLUMN validity_state TEXT;
ALTER TABLE feedback ADD COLUMN validity_json TEXT;
CREATE INDEX IF NOT EXISTS feedback_remind ON feedback(status, remind_on);
