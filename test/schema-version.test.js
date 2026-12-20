// The cheap schema check (9 Dec 2026): an isolate reads one row (schema_meta) and runs the DDL only when the database
// is older than the code. Before, every cold start ran ~30 sequential D1 round trips and Ops' deep check tripped.
// Also: GET /api/ops/health (token only) and the early return of flushNotices.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';
import { ADDED_COLUMNS, AFTER, SCHEMA, SCHEMA_VERSION, applySchema, ensureSchema, resetSchemaCache, storedVersion, upgradeIfNeeded } from '../src/schema.js';
import { flushNotices, hasWork } from '../src/notify.js';
import { fakeD1, fakeKV, legacyDb } from './helpers.js';

const TOKEN = 'test-ingest-token-0123456789abcdef0123456789';
const BASE = 'https://feedback.overyondrdev.com';
const noWait = { wait: async () => {} };

/** Counts what reaches the database: statements run one by one, and batches. */
function counting(db) {
  const n = { single: 0, batch: 0, sql: [] };
  const wrap = (st, sql) => new Proxy(st, { get(t, k) {
    if (k === 'bind') return (...a) => wrap(t.bind(...a), sql);
    if (k === 'first' || k === 'run' || k === 'all') return async (...a) => { n.single++; n.sql.push(sql); return t[k](...a); };
    const v = t[k]; return typeof v === 'function' ? v.bind(t) : v;
  } });
  return { sqlite: db.sqlite, n, prepare: (sql) => wrap(db.prepare(sql), sql), batch: async (s) => { n.batch++; return db.batch(s); } };
}

beforeEach(() => resetSchemaCache());

test('SCHEMA_VERSION moves with the schema: changing SCHEMA, ADDED_COLUMNS or AFTER needs a bump here and in the code', () => {
  const fp = createHash('sha256').update(JSON.stringify({ SCHEMA, ADDED_COLUMNS, AFTER })).digest('hex').slice(0, 16);
  // If this fails you changed the schema: bump SCHEMA_VERSION in src/schema.js, then put the new pair here.
  assert.deepEqual({ version: SCHEMA_VERSION, fp }, { version: 3, fp: FINGERPRINT });
});
const FINGERPRINT = 'e01ebf266659b625';

test('a new database: the first check applies the schema and records the version; the next isolate only reads it', async () => {
  const db = counting(fakeD1());
  assert.equal(await storedVersion(db), 0, 'no schema_meta yet = version 0');
  assert.deepEqual(await upgradeIfNeeded(db, noWait), { applied: true, version: SCHEMA_VERSION });
  assert.equal(await storedVersion(db), SCHEMA_VERSION);
  // A new isolate (cold start): one read, no DDL, no batch.
  resetSchemaCache();
  db.n.single = 0; db.n.batch = 0; db.n.sql = [];
  await ensureSchema(db);
  assert.equal(db.n.batch, 0);
  assert.equal(db.n.single, 1);
  assert.match(db.n.sql[0], /FROM schema_meta/);
  // The same isolate again: nothing at all.
  await ensureSchema(db);
  assert.equal(db.n.single, 1);
});

test('upgrade path: an existing database without schema_meta (today\'s production) is upgraded once, data untouched', async () => {
  const db = legacyDb();
  const before = db.sqlite.prepare('SELECT id, site, message FROM feedback ORDER BY id').all().map((r) => ({ ...r }));
  assert.equal(await storedVersion(db), 0);
  const r = await upgradeIfNeeded(db, noWait);
  assert.equal(r.applied, true);
  assert.deepEqual(db.sqlite.prepare('SELECT id, site, message FROM feedback ORDER BY id').all().map((x) => ({ ...x })), before);
  assert.ok(db.sqlite.prepare('PRAGMA table_info(feedback)').all().some((c) => c.name === 'project'));
  assert.equal((await upgradeIfNeeded(db, noWait)).applied, false, 'second time: nothing to do');
});

test('an older stored version runs the DDL again (and adds a missing column); a newer one is left alone', async () => {
  const db = fakeD1();
  await applySchema(db);
  db.sqlite.exec('ALTER TABLE feedback DROP COLUMN topic');
  db.sqlite.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION - 1));
  assert.equal((await upgradeIfNeeded(db, noWait)).applied, true);
  assert.ok(db.sqlite.prepare('PRAGMA table_info(feedback)').all().some((c) => c.name === 'topic'));
  assert.equal(await storedVersion(db), SCHEMA_VERSION);
  // A database already upgraded by newer code (e.g. after a rollback): skipped, and the version never goes down.
  db.sqlite.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION + 5));
  assert.equal((await upgradeIfNeeded(db, noWait)).applied, false);
  await applySchema(db); // even a full apply by older code
  assert.equal(await storedVersion(db), SCHEMA_VERSION + 5);
});

test('concurrent first requests each check (no shared promise); once done, later requests read nothing; two isolates upgrading at once both succeed', async () => {
  const db = counting(fakeD1());
  // No promise is shared between requests: workerd fails a request that awaits a promise from a request that has
  // ended (17 Dec 2026). Each concurrent first request does its own idempotent check, and all succeed.
  await Promise.all([ensureSchema(db), ensureSchema(db), ensureSchema(db)]);
  const reads = db.n.sql.filter((s) => /FROM schema_meta/.test(s)).length;
  assert.ok(reads >= 1 && reads <= 3, 'at most one version read per request');
  await ensureSchema(db);
  assert.equal(db.n.sql.filter((s) => /FROM schema_meta/.test(s)).length, reads, 'nothing read once the schema is done');
  assert.equal(await storedVersion(db), SCHEMA_VERSION);
  // Two isolates (separate caches) racing on the same database: both read "old", both run the DDL (D1 runs each batch
  // on its own; the fake runs them one after the other). Nothing fails; one row of version.
  const shared = legacyDb();
  assert.deepEqual([await storedVersion(shared), await storedVersion(shared)], [0, 0]);
  await applySchema(shared);
  await applySchema(shared);
  assert.equal(await storedVersion(shared), SCHEMA_VERSION);
  assert.equal(shared.sqlite.prepare('SELECT COUNT(*) AS n FROM schema_meta').get().n, 1);
});

test('a failed version read is retried, and a failed check is forgotten so the next request tries again', async () => {
  const db = fakeD1();
  await applySchema(db);
  let fails = 2;
  const flaky = { sqlite: db.sqlite, batch: (s) => db.batch(s), prepare: (sql) => {
    const st = db.prepare(sql);
    return /schema_meta/.test(sql) && !/INSERT/.test(sql) ? { first: async () => { if (fails-- > 0) throw new Error('D1_ERROR: internal error'); return st.first(); } } : st;
  } };
  assert.deepEqual(await upgradeIfNeeded(flaky, noWait), { applied: false, version: SCHEMA_VERSION });
  fails = 99;
  const o = console.error; console.error = () => {};
  try { await assert.rejects(upgradeIfNeeded(flaky, noWait), /internal error/); } finally { console.error = o; }
  fails = 3; // ensureSchema waits for real between tries; 3 failures exhaust its retries
  await assert.rejects(ensureSchema(flaky), /internal error/);
  fails = 0;
  await ensureSchema(flaky); // not cached as failed
});

// ------------------------------------------------------------------ GET /api/ops/health

async function health(env, headers = {}) {
  const res = await worker.fetch(new Request(BASE + '/api/ops/health', { headers }), env, { waitUntil() {} });
  return { status: res.status, data: await res.json(), headers: res.headers };
}

test('GET /api/ops/health: the right token gets { ok, db_ms } and nothing else; anything else is a 401', async () => {
  const db = fakeD1();
  await applySchema(db);
  db.sqlite.prepare(`INSERT INTO feedback (created_at, updated_at, author_email, site, url, path, type, message)
    VALUES ('t', 't', 'cy.staff@overyondr.com', 'v1', 'u', '/', 'bug', 'secret text')`).run();
  const env = { DB: db, SHOTS: fakeKV(), OPS_INGEST_TOKEN: TOKEN, ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
  const ok = await health(env, { 'x-ops-token': TOKEN });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.data).sort(), ['db_ms', 'ok']);
  assert.equal(ok.data.ok, true);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await health(env)).status, 401);
  assert.equal((await health(env, { 'x-ops-token': 'wrong-token-0123456789abcdef0123456789' })).status, 401);
  assert.equal((await health({ ...env, OPS_INGEST_TOKEN: '' }, { 'x-ops-token': TOKEN })).status, 401, 'no secret = closed');
  // A POST is not the health route (and the token opens nothing else).
  const post = await worker.fetch(new Request(BASE + '/api/ops/health', { method: 'POST', headers: { 'x-ops-token': TOKEN } }), env, { waitUntil() {} });
  assert.equal(post.status, 401);
});

test('GET /api/ops/health does no schema work and answers 503 { ok: false } when the database fails', async () => {
  const db = counting(fakeD1());
  await applySchema(db);
  resetSchemaCache();
  db.n.single = 0; db.n.batch = 0;
  const env = { DB: db, SHOTS: fakeKV(), OPS_INGEST_TOKEN: TOKEN };
  assert.equal((await health(env, { 'x-ops-token': TOKEN })).status, 200);
  assert.equal(db.n.single, 1);
  assert.equal(db.n.batch, 0);
  const broken = { prepare: () => ({ first: async () => { throw new Error('D1_ERROR: internal error'); } }) };
  const o = console.error; console.error = () => {};
  try {
    const r = await health({ DB: broken, OPS_INGEST_TOKEN: TOKEN }, { 'x-ops-token': TOKEN });
    assert.equal(r.status, 503);
    assert.equal(r.data.ok, false);
  } finally { console.error = o; }
});

// ------------------------------------------------------------------ flushNotices: nothing to do = one read

test('flushNotices with nothing pending makes one query and returns', async () => {
  const db = counting(fakeD1());
  await applySchema(db);
  db.n.single = 0; db.n.batch = 0;
  const out = await flushNotices({ DB: db, RESEND_API_KEY: 'x' });
  assert.deepEqual(out, { sent: 0, off: 0, waiting: 0, failed: 0, expired: 0, bell: 0, reminders: 0 });
  assert.equal(db.n.single, 1);
  assert.equal(await hasWork(db), false);
  db.sqlite.prepare("INSERT INTO author_notices (feedback_id, recipient, kind, created_at) VALUES (1, 'cy.staff@overyondr.com', 'comment', ?)").run(new Date().toISOString());
  assert.equal(await hasWork(db), true);
});
