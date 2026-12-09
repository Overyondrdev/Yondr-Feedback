-- Schema version (Dec 2026): each isolate reads this one row and runs the DDL only when it is older than the code's
-- SCHEMA_VERSION (src/schema.js). Applied automatically; kept here as documentation. Additive only.
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
