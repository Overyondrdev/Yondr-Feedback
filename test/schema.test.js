import test from 'node:test';
import assert from 'node:assert/strict';
import { applySchema, ADDED_COLUMNS } from '../src/schema.js';
import { fakeD1, legacyDb } from './helpers.js';

const columns = (db) => db.sqlite.prepare('PRAGMA table_info(feedback)').all().map((c) => c.name);

test('upgrading the existing database is additive, idempotent and backfills project from site', async () => {
  const db = legacyDb();
  const before = columns(db);
  await applySchema(db);
  await applySchema(db); // second run (another isolate, or the next deploy) changes nothing and doesn't fail
  const after = columns(db);
  assert.deepEqual(after.slice(0, before.length), before, 'existing columns untouched');
  for (const [table, col] of ADDED_COLUMNS) {
    const cols = db.sqlite.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    assert.equal(cols.filter((c) => c === col).length, 1, `${table}.${col}`);
  }
  const rows = db.sqlite.prepare('SELECT site, project, asset, asset_label, message FROM feedback ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.site, r.project, r.asset, r.asset_label]), [['v1', 'v1', null, null], ['v2', 'v2', null, null], ['portal', 'portal', null, null]]);
  const idx = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  assert.ok(idx.includes('feedback_project') && idx.includes('feedback_asset'));
});

test('rows written later by the old website Worker (no project) get backfilled on the next start', async () => {
  const db = legacyDb();
  await applySchema(db);
  db.sqlite.prepare(`INSERT INTO feedback (created_at, updated_at, author_email, site, url, path, type, message)
    VALUES ('2026-11-28T10:00:00Z', '2026-11-28T10:00:00Z', 'cy.staff@overyondr.com', 'v2', 'u', '/', 'bug', 'via old worker')`).run();
  await applySchema(db);
  assert.equal(db.sqlite.prepare("SELECT project FROM feedback WHERE message = 'via old worker'").get().project, 'v2');
});

test('a brand-new database gets the full schema', async () => {
  const db = fakeD1();
  await applySchema(db);
  await applySchema(db);
  const tables = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  for (const t of ['activity', 'admins', 'attachments', 'comments', 'feedback', 'summaries', 'votes']) assert.ok(tables.includes(t), t);
  assert.ok(columns(db).includes('asset_label'));
});

test('adding section_json keeps every existing row and value, and runs again without error', async () => {
  const db = legacyDb();
  await applySchema(db);
  db.sqlite.prepare("UPDATE feedback SET context = '{\"scroll\":{\"x\":0,\"y\":500}}', asset = 'ad-1' WHERE site = 'v1'").run();
  const before = db.sqlite.prepare('SELECT * FROM feedback ORDER BY id').all().map((r) => ({ ...r }));
  // Simulate a database from before this column existed but with data written since.
  db.sqlite.exec('ALTER TABLE feedback DROP COLUMN section_json');
  await applySchema(db);
  await applySchema(db);
  assert.equal(columns(db).filter((c) => c === 'section_json').length, 1);
  const after = db.sqlite.prepare('SELECT * FROM feedback ORDER BY id').all().map((r) => ({ ...r }));
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((r) => r.section_json), before.map(() => null));
  assert.deepEqual(after, before.map((r) => ({ ...r, section_json: null })));
});

test('adding topic keeps every existing row and value (NULL topic), and runs again without error', async () => {
  const db = legacyDb();
  await applySchema(db);
  const before = db.sqlite.prepare('SELECT id, project, type, message FROM feedback ORDER BY id').all().map((r) => ({ ...r }));
  db.sqlite.exec('ALTER TABLE feedback DROP COLUMN topic');
  await applySchema(db);
  await applySchema(db);
  assert.equal(columns(db).filter((c) => c === 'topic').length, 1);
  assert.deepEqual(db.sqlite.prepare('SELECT id, project, type, message FROM feedback ORDER BY id').all().map((r) => ({ ...r })), before);
  assert.ok(db.sqlite.prepare('SELECT topic FROM feedback').all().every((r) => r.topic === null));
});
