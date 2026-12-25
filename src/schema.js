// D1 schema for the feedback tool. Applied idempotently when the database is older than this code (SCHEMA_VERSION), so
// a fresh database needs no manual migration and the existing `yondr-feedback` database (created by the website Worker)
// is upgraded in place. The first request of each isolate reads one row (schema_meta) instead of running the whole
// DDL: on 9 Dec 2026 the old per-isolate check (30 sequential D1 round trips, ~500 cold starts a day) made Ops' 5-minute
// call take 1.5–7 s and tripped the deep check. Every change must be ADDITIVE and IDEMPOTENT: the website Worker may still read and write the same database.
// Keep migrations/*.sql in sync (they document the same statements for `wrangler d1 execute`).
import { sleep } from './resilience.js';

// Bump SCHEMA_VERSION whenever SCHEMA, ADDED_COLUMNS or AFTER change (test/schema.test.js fails until you do): the
// stored version decides whether an isolate runs the DDL. It only ever goes up (a rollback never lowers it).
import { TOUR_TABLE } from './tour.js';

export const SCHEMA_VERSION = 6; // 6: priority_source/reason; 5: priority_confirmed_by/at (25 Dec 2026); 2: tour_progress (13 Dec 2026); 3: the email rule (email_asks, notify_prefs columns); 4: each person's email choices (20 Dec 2026)

export const SCHEMA = [
  // One row per key; schema_version = the SCHEMA_VERSION last applied in full.
  `CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    author_email TEXT NOT NULL,
    site TEXT NOT NULL,                -- legacy: v1 | v2 | portal (now = project; see ADDED_COLUMNS)
    url TEXT NOT NULL,
    path TEXT NOT NULL,
    page_title TEXT,
    type TEXT NOT NULL,                -- bug | design | content | idea | question | praise | other
    priority TEXT NOT NULL DEFAULT 'normal',  -- low | normal | high | critical
    status TEXT NOT NULL DEFAULT 'new',       -- new | reviewing | agreed | planned | done | wont_do (Denied); since 2026-12 also
                                              -- later | implementing | rejected (owner decisions, src/decisions.js) |
                                              -- already_fixed ("Still valid?" found it fixed)
    title TEXT,
    message TEXT NOT NULL,
    assignee TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    context TEXT NOT NULL DEFAULT '{}',
    score INTEGER NOT NULL DEFAULT 0,
    comment_count INTEGER NOT NULL DEFAULT 0,
    attachment_count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS feedback_author ON feedback(author_email, created_at)`,
  `CREATE INDEX IF NOT EXISTS feedback_status ON feedback(status, created_at)`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    feedback_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'screenshot',
    content_type TEXT NOT NULL,
    width INTEGER, height INTEGER, bytes INTEGER,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS attachments_feedback ON attachments(feedback_id)`,
  `CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id INTEGER NOT NULL,
    author_email TEXT NOT NULL,
    body TEXT NOT NULL,
    internal INTEGER NOT NULL DEFAULT 0,  -- 1 = admin-only note
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS comments_feedback ON comments(feedback_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS votes (
    feedback_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    value INTEGER NOT NULL,              -- 1 agree / -1 disagree
    created_at TEXT NOT NULL,
    PRIMARY KEY (feedback_id, email)
  )`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id INTEGER,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS activity_feedback ON activity(feedback_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS admins (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'admin',  -- owner | admin
    added_by TEXT,
    added_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    item_count INTEGER NOT NULL,
    content TEXT NOT NULL
  )`,
  // Browser errors from pages that embed the widget (src/client-errors.js). One row per project + page + message +
  // source; `count` adds up repeats. No user, no query strings, no email addresses.
  `CREATE TABLE IF NOT EXISTS client_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    page_path TEXT NOT NULL,
    message TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',     -- script URL without query string, plus :line:column
    count INTEGER NOT NULL DEFAULT 0,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS client_errors_key ON client_errors(project, page_path, message, source)`,
  `CREATE INDEX IF NOT EXISTS client_errors_recent ON client_errors(last_seen)`,
  // Short-lived counters (pruned after a day): reports per project for the 15-minute Ops window, and requests per
  // person per hour for the rate limit (user_key = SHA-256 of the email, not the email).
  `CREATE TABLE IF NOT EXISTS client_error_hits (
    project TEXT NOT NULL,
    at TEXT NOT NULL,
    n INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS client_error_hits_project ON client_error_hits(project, at)`,
  `CREATE TABLE IF NOT EXISTS client_error_limits (
    user_key TEXT NOT NULL,
    hour TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (user_key, hour)
  )`,
  // Tool settings changed by owners in the admin (src/settings.js), e.g. page_visibility = own | staff.
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  )`,
  // Each person's "Email me about my feedback" choice (src/notify.js). No row = on (the default).
  `CREATE TABLE IF NOT EXISTS notify_prefs (
    email TEXT PRIMARY KEY,
    email_me INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`,
  // News for one person about one item (src/notify.js, the email rule): kind status | comment (detail.question = an
  // ask) | mention | assigned | overdue. Pending while sent_at IS NULL (outcome NULL, or 'summary' = waiting for the
  // person's daily summary). outcome: sent | bell (in the app only) | summary | off | gone (item deleted) | failed |
  // expired.
  `CREATE TABLE IF NOT EXISTS author_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id INTEGER NOT NULL,
    recipient TEXT NOT NULL,
    kind TEXT NOT NULL,                  -- status | comment | mention | assigned (asset review: recipient = the person mentioned or assigned)
    detail TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    sent_at TEXT,
    outcome TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS author_notices_pending ON author_notices(sent_at, id)`,
  `CREATE INDEX IF NOT EXISTS author_notices_item ON author_notices(feedback_id, recipient, sent_at)`,
  // What Yondr Ops told this tool about auto-fixes (src/opsync.js): one row per fix and event, so a retry is a no-op.
  `CREATE TABLE IF NOT EXISTS ops_syncs (
    autofix_id INTEGER NOT NULL,
    event TEXT NOT NULL,                 -- verified | reverted | rejected
    feedback_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (autofix_id, event)
  )`,
  // Asset review (2026-12, src/review.js; README "Asset review"): people @mentioned in a thread. A mention lets that
  // person see and reply to the thread and sends them one email (src/notify.js, kind 'mention').
  `CREATE TABLE IF NOT EXISTS mentions (
    feedback_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    by_email TEXT NOT NULL,
    comment_id INTEGER,                  -- the reply that mentioned them; NULL = mentioned in the comment itself
    created_at TEXT NOT NULL,
    PRIMARY KEY (feedback_id, email)
  )`,
  `CREATE INDEX IF NOT EXISTS mentions_email ON mentions(email, feedback_id)`,
  // The review state of one asset (2026-12, src/review.js): in_review | changes_requested | approved, a short summary
  // and the version it applies to; digest_json = the latest digest of its open comments (counts, and an AI line).
  `CREATE TABLE IF NOT EXISTS asset_reviews (
    project TEXT NOT NULL,
    asset TEXT NOT NULL,
    state TEXT NOT NULL,                 -- in_review | changes_requested | approved | published (frozen; src/workflow.js)
    summary TEXT,
    version TEXT,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    digest_json TEXT,
    digest_at TEXT,
    PRIMARY KEY (project, asset)
  )`,
  // Review rounds (2026-12, owner's second review: "we need a system that scales"; src/rounds.js): one round per asset
  // version, numbered; asset_reviews stays the asset's current state and the current round mirrors it.
  `CREATE TABLE IF NOT EXISTS review_rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    asset TEXT NOT NULL,
    number INTEGER NOT NULL,
    version TEXT,
    state TEXT NOT NULL,                 -- in_review | changes_requested | approved | published
    due_at TEXT,                         -- YYYY-MM-DD, optional
    require_reviewers INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT,
    closed_at TEXT,
    outcome TEXT,
    UNIQUE (project, asset, number)
  )`,
  // A round's named reviewers and their decision (pending | approved | changes_requested).
  `CREATE TABLE IF NOT EXISTS round_reviewers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    round_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    decision TEXT NOT NULL DEFAULT 'pending',
    note TEXT,
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    decided_at TEXT,
    reminded_at TEXT,
    UNIQUE (round_id, email)
  )`,
  // The admin dashboard's tour: which version each person has seen (src/tour.js, handbook 13 "Tours").
  TOUR_TABLE,
  // The email rule (handbook 06 "Emails to people", 20 Dec 2026; src/notify.js): every ask put to someone (a question
  // to an item's author, a comment assigned to someone, a named reviewer on a round), so it is emailed once (UNIQUE) and
  // reminded at most twice (after 2 and 5 working days), then shown as overdue. done_at: answered, decided, closed or
  // gone. Never deleted.
  `CREATE TABLE IF NOT EXISTS email_asks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,                  -- question | assigned | review
    ref TEXT NOT NULL,                   -- question:<item>:<comment> | assigned:<item> | review:<round>
    feedback_id INTEGER,
    round_id INTEGER,
    recipient TEXT NOT NULL,
    asker TEXT,
    asked_at TEXT NOT NULL,
    reminders INTEGER NOT NULL DEFAULT 0,
    reminded_at TEXT,
    overdue_at TEXT,
    done_at TEXT,
    UNIQUE (ref, recipient)
  )`,
];

// Columns added after the first release (2026-11, universal feedback tool). SQLite has no ADD COLUMN IF NOT EXISTS,
// so ensureSchema() adds whichever are missing. All nullable: rows written before (or by the old website Worker)
// stay valid.
//   project      which site or tool the feedback is about (v1, v2, portal, ads, requests, cards, ...)
//   asset        optional id of one item inside that project (an ad, a request, a card design)
//   asset_label  human-readable name of that item, as the embedding tool described it
//   section_json the part of the page the person was looking at (JSON, see cleanSection in src/api.js); NULL for
//                rows written before 2026-12 and by older widgets
//   topic        optional part of the tool the feedback is about, picked in the widget (Marketing requests:
//                new-request, approvals, ...; see src/api.js cleanTopic); NULL for other projects and older rows
export const ADDED_COLUMNS = [
  ['feedback', 'project', 'TEXT'],
  ['feedback', 'asset', 'TEXT'],
  ['feedback', 'asset_label', 'TEXT'],
  ['feedback', 'section_json', 'TEXT'],
  ['feedback', 'topic', 'TEXT'],
  // Owner decisions (2026-12, src/decisions.js): Implement / Deny / Later / Reject. All nullable; existing rows unchanged.
  //   decided_by, decided_at  the owner who last decided and when
  //   decision_reason         Deny: the reason the author sees (also posted as a reply)
  //   reject_category         Reject: duplicate | spam | not_an_issue | cant_reproduce | other; duplicate_of = item id
  //   remind_on               Later: YYYY-MM-DD; Yondr Ops reminds the owners that day
  //   implement_state         Implement: questions | forbidden | no_workflow | needs_workflow_update | no_repo |
  //                           switched_off | queued | building | awaiting_approval | publishing | live | failed |
  //                           with_team | cancelled | rejected | reverted
  //   implement_json          Implement: { questions, interpretation, answers, round, estimate, message, autofix_id,
  //                           issue_url, pr_url } (JSON)
  ['feedback', 'decided_by', 'TEXT'],
  ['feedback', 'decided_at', 'TEXT'],
  ['feedback', 'decision_reason', 'TEXT'],
  ['feedback', 'reject_category', 'TEXT'],
  ['feedback', 'duplicate_of', 'INTEGER'],
  ['feedback', 'remind_on', 'TEXT'],
  ['feedback', 'implement_state', 'TEXT'],
  ['feedback', 'implement_json', 'TEXT'],
  // "Still valid?" (2026-12, Yondr Ops src/validity.js): the latest check of the item against the repository.
  //   validity_state  fixed | changed | still_valid | cant_tell; validity_json { result, summary, evidence, checked_at, commits }
  ['feedback', 'validity_state', 'TEXT'],
  ['feedback', 'validity_json', 'TEXT'],
  // Critical confirmed (25 Dec 2026, owner: "if it's critical then it's really critical"): anyone may mark their feedback
  // critical; it shows as CRITICAL only once an admin set or confirmed it. Cleared when the priority changes otherwise.
  ['feedback', 'priority_confirmed_by', 'TEXT'],
  ['feedback', 'priority_confirmed_at', 'TEXT'],
  // Priority by AI (25 Dec 2026, src/severity.js): who set the current priority ('ai' | 'admin'; NULL = the sender, before
  // 25 Dec 2026, or not rated yet) and the AI's one-line reason.
  ['feedback', 'priority_source', 'TEXT'],
  ['feedback', 'priority_reason', 'TEXT'],
  // Pinned comments (2026-12, src/anchors.js): the exact spot on an asset. anchor_json { surface, page, x, y, w?, h?,
  // version?, ar?, label? } (0..1 of the displayed image); anchor_text "Page 1, top-left (18%, 22%)". NULL = a general
  // comment (every older row).
  ['feedback', 'anchor_json', 'TEXT'],
  ['feedback', 'anchor_text', 'TEXT'],
  // comments.kind: 'question' = a follow-up question to the author (shown as "Question"); NULL = a reply.
  ['comments', 'kind', 'TEXT'],
  // Asset review (2026-12): anchor_carry = JSON array of later asset versions a pinned thread was carried forward to
  // ("still applies to v2"); the anchor itself is never rewritten. NULL = only the version it was left on.
  ['feedback', 'anchor_carry', 'TEXT'],
  // Asset review, the review record (2026-12, src/workflow.js): who approved and when; Publish freezes it with who
  // published, when, which version, and how many comments were still open ("Publish anyway" = publish_forced 1).
  ['asset_reviews', 'approved_by', 'TEXT'],
  ['asset_reviews', 'approved_at', 'TEXT'],
  ['asset_reviews', 'published_by', 'TEXT'],
  ['asset_reviews', 'published_at', 'TEXT'],
  ['asset_reviews', 'published_version', 'TEXT'],
  ['asset_reviews', 'publish_forced', 'INTEGER'],
  ['asset_reviews', 'open_at_publish', 'INTEGER'],
  // Emails that scale (2026-12): a person may take a daily digest of asset comments instead of one email per comment
  // (digest = 1), sent at most once a day (digest_sent_at).
  ['notify_prefs', 'digest', 'INTEGER'],
  ['notify_prefs', 'digest_sent_at', 'TEXT'],
  // The email rule and each person's choices (20 Dec 2026, src/notify.js prefsFrom; handbook 06 "Email settings: each
  // person chooses"). NULL = not chosen yet: the default, or what the older email_me / digest said.
  //   asks_mode        now | twice (9:00 and 14:00 Eastern, working days)
  //   mentions_mode    now | hourly | daily | weekly | off   (NULL: email_me = 0 → off, else now)
  //   other_mode       off | daily | weekly                 (NULL: digest = 1 → daily, else off)
  //   roundup_hour     'HH:00' Eastern, 08:00–18:00 (default 09:00); roundup_day 0–6 (default 1, Monday);
  //   working_days     1 / 0 (default 1)
  //   summary_sent_on, weekly_sent_on  the Eastern date of the last daily / weekly roundup
  //   mentions_sent_at the last hourly mention roundup; asks_slot the last twice-a-day slot sent ('YYYY-MM-DD HH')
  ['notify_prefs', 'asks_mode', 'TEXT'],
  ['notify_prefs', 'mentions_mode', 'TEXT'],
  ['notify_prefs', 'other_mode', 'TEXT'],
  ['notify_prefs', 'roundup_hour', 'TEXT'],
  ['notify_prefs', 'roundup_day', 'INTEGER'],
  ['notify_prefs', 'working_days', 'INTEGER'],
  ['notify_prefs', 'summary_sent_on', 'TEXT'],
  ['notify_prefs', 'weekly_sent_on', 'TEXT'],
  ['notify_prefs', 'mentions_sent_at', 'TEXT'],
  ['notify_prefs', 'asks_slot', 'TEXT'],
];

// Run after the columns exist.
export const AFTER = [
  `CREATE INDEX IF NOT EXISTS feedback_project ON feedback(project, created_at)`,
  `CREATE INDEX IF NOT EXISTS feedback_asset ON feedback(project, asset)`,
  `CREATE INDEX IF NOT EXISTS feedback_remind ON feedback(status, remind_on)`,
  `CREATE INDEX IF NOT EXISTS round_reviewers_email ON round_reviewers(email, decision)`,
  `CREATE INDEX IF NOT EXISTS email_asks_open ON email_asks(done_at, overdue_at, asked_at)`,
  `CREATE INDEX IF NOT EXISTS author_notices_recipient ON author_notices(recipient, kind, sent_at)`,
  // Backfill: before `project` existed, `site` (v1 | v2 | portal) said which website the feedback was about.
  // Also catches rows the old website Worker writes during the switch-over.
  `UPDATE feedback SET project = site WHERE project IS NULL`,
];

async function addMissingColumns(db) {
  // One PRAGMA per table (not per column), all in one round trip.
  const tables = [...new Set(ADDED_COLUMNS.map(([t]) => t))];
  const infos = await db.batch(tables.map((t) => db.prepare(`PRAGMA table_info(${t})`)));
  const have = new Map(tables.map((t, i) => [t, new Set(((infos[i] && infos[i].results) || []).map((c) => c.name))]));
  for (const [table, col, type] of ADDED_COLUMNS) {
    if (have.get(table).has(col)) continue;
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).run();
    } catch (e) {
      // Another isolate added it at the same moment.
      if (!/duplicate column/i.test(String(e && e.message))) throw e;
    }
  }
}

// Record the version in the same batch as AFTER, so it is written only once everything before it succeeded. Never lowers it.
const RECORD_VERSION = `INSERT INTO schema_meta (key, value, updated_at) VALUES ('schema_version', ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  WHERE CAST(schema_meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)`;

export async function applySchema(db, version = SCHEMA_VERSION) {
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  await addMissingColumns(db);
  await db.batch([...AFTER.map((s) => db.prepare(s)), db.prepare(RECORD_VERSION).bind(String(version), new Date().toISOString())]);
}

/** The schema version stored in the database; 0 when there is none yet (or no schema_meta table). */
export async function storedVersion(db) {
  try {
    const row = await db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").first();
    const n = row ? parseInt(row.value, 10) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    if (/no such table/i.test(String(e && e.message))) return 0;
    throw e;
  }
}

/** One cheap read; the full DDL only when the database is older than this code. Exported for tests. */
export async function upgradeIfNeeded(db, { version = SCHEMA_VERSION, tries = 3, wait = sleep } = {}) {
  let have;
  for (let i = 1; ; i++) {
    try { have = await storedVersion(db); break; } catch (e) {
      if (i >= tries) throw e;
      await wait(150 * i * i);
    }
  }
  if (have >= version) return { applied: false, version: have };
  await applyWithRetry(db, { tries, wait, version });
  return { applied: true, version };
}

/** applySchema(), retried: D1 now and then answers "internal error" for a moment (Asset Library, 4 Dec 2026). */
export async function applyWithRetry(db, { tries = 3, wait = sleep, version = SCHEMA_VERSION } = {}) {
  for (let i = 1; ; i++) {
    try { return await applySchema(db, version); } catch (e) {
      if (i >= tries) throw e;
      await wait(150 * i * i);
    }
  }
}

// Remember only that the schema is done, never the promise: a promise made in one request can't be awaited by
// another once the first request ends (workerd: "This promise was created by a request that has since ended"), so
// a shared promise failed every request waiting on it whenever the first one was cancelled (17 Dec 2026).
let ready = false;
/**
 * Once per isolate: read the stored schema version and, only if it is older than SCHEMA_VERSION, create missing
 * tables/columns. Two requests or isolates upgrading at once is safe (every statement
 * is idempotent, a duplicate column is ignored, the version only goes up).
 */
export async function ensureSchema(db) {
  if (ready) return;
  await upgradeIfNeeded(db);
  ready = true;
}
/**
 * For ordinary requests: the schema already exists in production, so a failed check must not take the tool down.
 * Logs and carries on; the next request tries again. (Ops calls and the staging tools still await ensureSchema.)
 */
export async function ensureSchemaSoft(db) {
  try { await ensureSchema(db); } catch (e) { console.error('schema check failed; serving anyway', e && e.message); }
}
/** For tests: forget that the schema was applied in this isolate. */
export function resetSchemaCache() { ready = false; }
