-- Pinned comments (Dec 2026; README "Comments pinned to an asset"). Applied automatically by src/schema.js
-- (ADDED_COLUMNS); kept here as documentation. Additive and nullable: every existing row stays a "general" comment.
ALTER TABLE feedback ADD COLUMN anchor_json TEXT;   -- { surface, page, x, y, w?, h?, version?, ar?, label? }
ALTER TABLE feedback ADD COLUMN anchor_text TEXT;   -- "Page 1, top-left (18%, 22%)"
ALTER TABLE comments ADD COLUMN kind TEXT;          -- 'question' = a follow-up question; NULL = a reply
