-- Feedback topics (2026-12): the part of a tool the feedback is about, picked in the widget (first used by Marketing
-- requests: new-request, approvals, notifications, ...). Optional; NULL for other projects and older rows.
-- src/schema.js applies this automatically and idempotently (it skips columns that already exist).
-- Run by hand only on a database that has never been opened by the Worker: ALTER TABLE fails if a column exists.
ALTER TABLE feedback ADD COLUMN topic TEXT;
