-- Review rounds and emails that scale (Dec 2026, owner's second review of the asset review; README "Asset review").
-- Applied automatically by src/schema.js; kept here as documentation. Additive only: asset_reviews is untouched and
-- stays the asset's current state; existing reviews get their round 1 when first read (src/rounds.js).
CREATE TABLE IF NOT EXISTS review_rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  asset TEXT NOT NULL,
  number INTEGER NOT NULL,
  version TEXT,
  state TEXT NOT NULL,          -- in_review | changes_requested | approved | published
  due_at TEXT,
  require_reviewers INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT,
  closed_at TEXT,
  outcome TEXT,
  UNIQUE (project, asset, number)
);
CREATE TABLE IF NOT EXISTS round_reviewers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | changes_requested
  note TEXT,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  decided_at TEXT,
  reminded_at TEXT,
  UNIQUE (round_id, email)
);
CREATE INDEX IF NOT EXISTS round_reviewers_email ON round_reviewers(email, decision);
ALTER TABLE notify_prefs ADD COLUMN digest INTEGER;          -- 1 = one daily digest of asset comments
ALTER TABLE notify_prefs ADD COLUMN digest_sent_at TEXT;
