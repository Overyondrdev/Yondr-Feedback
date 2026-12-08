-- Asset review (Dec 2026; README "Asset review"). Applied automatically by src/schema.js; kept here as documentation.
-- Additive only: reactions reuse the existing `votes` table (+1 agree / -1 disagree, one per person and item).
CREATE TABLE IF NOT EXISTS mentions (
  feedback_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  by_email TEXT NOT NULL,
  comment_id INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY (feedback_id, email)
);
CREATE INDEX IF NOT EXISTS mentions_email ON mentions(email, feedback_id);
CREATE TABLE IF NOT EXISTS asset_reviews (
  project TEXT NOT NULL,
  asset TEXT NOT NULL,
  state TEXT NOT NULL,          -- in_review | changes_requested | approved
  summary TEXT,
  version TEXT,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  digest_json TEXT,
  digest_at TEXT,
  PRIMARY KEY (project, asset)
);
ALTER TABLE feedback ADD COLUMN anchor_carry TEXT;  -- JSON array of later versions the thread was carried forward to
-- The review record (src/workflow.js): approval, and Publish, which freezes the review (state 'published').
ALTER TABLE asset_reviews ADD COLUMN approved_by TEXT;
ALTER TABLE asset_reviews ADD COLUMN approved_at TEXT;
ALTER TABLE asset_reviews ADD COLUMN published_by TEXT;
ALTER TABLE asset_reviews ADD COLUMN published_at TEXT;
ALTER TABLE asset_reviews ADD COLUMN published_version TEXT;
ALTER TABLE asset_reviews ADD COLUMN publish_forced INTEGER;
ALTER TABLE asset_reviews ADD COLUMN open_at_publish INTEGER;
-- feedback.status may also be 'in_progress' (asset comments: Open → In progress → Done / Won't change).
