-- Where on the page the person was looking (2026-12): the section in view when they opened the feedback panel.
-- JSON: { id, heading, selector, tag, index, count, trail, offset, scroll, viewport, at } (src/api.js cleanSection).
-- src/schema.js applies this automatically and idempotently (it skips columns that already exist).
-- Run by hand only on a database that has never been opened by the Worker: ALTER TABLE fails if a column exists.
ALTER TABLE feedback ADD COLUMN section_json TEXT;
