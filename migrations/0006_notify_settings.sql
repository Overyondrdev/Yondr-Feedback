-- 2026-12: author emails, tool settings and the Ops auto-fix loop. Applied automatically by src/schema.js; this file
-- documents the same statements for `wrangler d1 execute`. Additive and idempotent.
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notify_prefs (email TEXT PRIMARY KEY, email_me INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS author_notices (id INTEGER PRIMARY KEY AUTOINCREMENT, feedback_id INTEGER NOT NULL, recipient TEXT NOT NULL,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, sent_at TEXT, outcome TEXT);
CREATE INDEX IF NOT EXISTS author_notices_pending ON author_notices(sent_at, id);
CREATE INDEX IF NOT EXISTS author_notices_item ON author_notices(feedback_id, recipient, sent_at);
CREATE TABLE IF NOT EXISTS ops_syncs (autofix_id INTEGER NOT NULL, event TEXT NOT NULL, feedback_id INTEGER NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (autofix_id, event));
