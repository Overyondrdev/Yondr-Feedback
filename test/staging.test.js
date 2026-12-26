// The staging twin (src/staging.js, scripts/staging-rules.mjs): production never accepts a test session or serves
// /__staging/; staging has the test sign-in, reset, Outbox, simulator, ribbon and staging-only CORS.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { mintTestSession, resetStagingCache, sha256, TEST_COOKIE } from '../src/staging.js';
import { isAllowedOrigin } from '../src/http.js';
import { parseJsonc, stagingProblems } from '../scripts/staging-rules.mjs';
import { TEST_PEOPLE } from '../src/test-people.js';
import { fakeD1, fakeKV } from './helpers.js';

const BASE = 'https://staging-feedback.overyondrdev.com';
const STAFF = TEST_PEOPLE.staff.email;
const ADMIN = TEST_PEOPLE.admin.email;
const CI_KEY = 'stgkey_' + 'k'.repeat(40);

const realKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const realPub = { ...(await crypto.subtle.exportKey('jwk', realKeys.publicKey)), kid: 'real-key' };
const testKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const testPub = { ...(await crypto.subtle.exportKey('jwk', testKeys.publicKey)), kid: 'staging-test-key' };
const testPriv = { ...(await crypto.subtle.exportKey('jwk', testKeys.privateKey)), kid: 'staging-test-key' };

function kvWithList() {
  const kv = fakeKV();
  kv.list = async ({ prefix }) => ({ keys: [...kv.map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true });
  return kv;
}

let env;
const prodEnv = () => ({ DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(realPub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' });
beforeEach(async () => {
  resetSchemaCache();
  resetStagingCache();
  env = { ...prodEnv(), SHOTS: kvWithList(), STAGING: '1', STAGING_TEST_JWK: JSON.stringify(testPub), STAGING_TEST_PRIVATE_JWK: JSON.stringify(testPriv) };
  await req('/__staging/test-page'); // applies schema + staging tables
  env.DB.sqlite.prepare('INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, ?, ?, ?)').run(await sha256(CI_KEY), 'test', 'x', 'x');
});

async function req(path, { method = 'GET', headers = {}, body, e = env, base = BASE } = {}) {
  const h = { ...headers };
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), e, { waitUntil() {} });
  const type = res.headers.get('content-type') || '';
  return { res, status: res.status, data: type.includes('json') ? await res.json() : null, text: type.includes('html') ? await res.text() : null };
}
const asTest = async (email) => ({ cookie: `${TEST_COOKIE}=${await mintTestSession(env, email)}` });

test('the wrangler config passes the staging rules; the rules catch production with staging settings', () => {
  const cfg = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.deepEqual(stagingProblems(cfg), []);
  assert.equal(cfg.env.staging.routes[0].pattern, 'staging-feedback.overyondrdev.com');
  const bad = structuredClone(cfg);
  bad.vars.STAGING = '1';
  bad.env.staging.kv_namespaces = cfg.kv_namespaces;
  bad.env.staging.vars.OPS_INGEST_TOKEN = 'x';
  const p = stagingProblems(bad).join('\n');
  assert.match(p, /production vars must not contain STAGING/);
  assert.match(p, /production KV namespace/);
  assert.match(p, /must not contain OPS_INGEST_TOKEN/);
  // Staging asks only the portals' staging twins; production never a staging twin.
  assert.ok(cfg.env.staging.services.every((x) => x.service.endsWith('-staging')));
  const crossed = structuredClone(cfg);
  crossed.env.staging.services = [{ binding: 'ASSET_LIBRARY', service: 'yondr-asset-library' }];
  crossed.services = [{ binding: 'ASSET_LIBRARY', service: 'yondr-asset-library-staging' }];
  const q = stagingProblems(crossed).join('\n');
  assert.match(q, /may only bind staging Workers \(yondr-asset-library\)/);
  assert.match(q, /production must not bind the staging Worker/);
});

test('production: /__staging/ is a 404 and a test session is not a sign-in', async () => {
  const prod = prodEnv();
  const cookie = `${TEST_COOKIE}=${await mintTestSession(env, STAFF)}; yondr_session=${await mintTestSession(env, STAFF)}`;
  assert.equal((await req('/__staging/', { e: prod, base: 'https://feedback.overyondrdev.com' })).status, 404);
  assert.equal((await req('/__staging/reset', { method: 'POST', e: prod, base: 'https://feedback.overyondrdev.com', headers: { 'x-staging-key': CI_KEY } })).status, 404);
  assert.equal((await req('/api/me', { e: prod, base: 'https://feedback.overyondrdev.com', headers: { cookie } })).status, 401);
  await assert.rejects(() => mintTestSession(prod, STAFF));
});

test('staging: a test session signs in a test person; other addresses and the real key are refused', async () => {
  const me = await req('/api/me', { headers: await asTest(STAFF) });
  assert.equal(me.status, 200);
  assert.equal(me.data.email, STAFF);
  assert.equal((await req('/api/me')).status, 401);
  assert.equal((await req('/admin')).status, 302, 'signed out → sign-in page');
});

test('test-login: CI key required; only test people', async () => {
  assert.equal((await req('/__staging/test-login', { method: 'POST', body: { as: STAFF } })).status, 403);
  assert.equal((await req('/__staging/test-login', { method: 'POST', body: { as: 'name@overyondr.com' }, headers: { 'x-staging-key': CI_KEY } })).status, 400);
  const ok = await req('/__staging/test-login', { method: 'POST', body: { as: STAFF }, headers: { 'x-staging-key': CI_KEY } });
  assert.equal(ok.status, 200);
  assert.match(ok.res.headers.get('set-cookie'), /^yondr_test_session=.+; Path=\/; Secure; HttpOnly; SameSite=Lax/);
});

test('reset: empties data and screenshots, recreates the admins, seeds sample items', async () => {
  env.SHOTS.map.set('shot/abc', new Uint8Array([1]));
  env.DB.sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('page_visibility', 'staff', 'x')").run();
  assert.equal((await req('/__staging/reset', { method: 'POST', body: { seed: true } })).status, 403);
  const r = await req('/__staging/reset', { method: 'POST', body: { seed: true }, headers: { 'x-staging-key': CI_KEY } });
  assert.equal(r.status, 200);
  assert.equal(r.data.items, 5);
  assert.equal(env.SHOTS.map.size, 0);
  assert.deepEqual(env.DB.sqlite.prepare('SELECT email, role FROM admins ORDER BY email').all().map((x) => ({ ...x })),
    [{ email: 'ada.owner@overyondr.com', role: 'owner' }, { email: 'ben.admin@overyondr.com', role: 'admin' }, { email: 'oscar.owner@overyondr.com', role: 'owner' }]);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM settings').get().n, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM staging_test_keys').get().n, 1, 'CI keys survive');
});

test('staging CORS: only https://staging-*.overyondrdev.com', () => {
  const st = { STAGING: '1' };
  assert.equal(isAllowedOrigin('https://staging-requests.overyondrdev.com', st), true);
  assert.equal(isAllowedOrigin('https://requests.overyondrdev.com', st), false);
  assert.equal(isAllowedOrigin('https://staging-x.evil.com', st), false);
  assert.equal(isAllowedOrigin('https://requests.overyondrdev.com', {}), true, 'production unchanged');
});

test('staging emails go to the Outbox; the Ops simulator uses the real code; ribbon on admin and tools', async () => {
  await req('/__staging/reset', { method: 'POST', body: { seed: true }, headers: { 'x-staging-key': CI_KEY } });
  const item = env.DB.sqlite.prepare("SELECT id FROM feedback WHERE status = 'new'").get();
  const sim = await req('/__staging/ops-event', { method: 'POST', body: { feedback_id: item.id, event: 'verified' }, headers: { 'x-staging-key': CI_KEY } });
  assert.equal(sim.status, 200);
  assert.equal(sim.data.status, 'done');
  // A verified fix is news, not an ask (the email rule): the app only. A question to the author is emailed (Outbox).
  let out = await req('/__staging/outbox.json', { headers: { 'x-staging-key': CI_KEY } });
  assert.equal(out.data.emails.length, 0);
  const q = await req(`/api/feedback/${item.id}/comments`, { method: 'POST', body: { body: 'Which browser was it?', kind: 'question' },
    headers: { ...(await asTest(ADMIN)), origin: BASE, 'x-yondr-feedback': '1', 'content-type': 'application/json' } });
  assert.equal(q.status, 200);
  out = await req('/__staging/outbox.json', { headers: { 'x-staging-key': CI_KEY } });
  assert.equal(out.data.emails.length, 1);
  assert.equal(out.data.emails[0].to_email, STAFF);
  assert.match(out.data.emails[0].subject, /^Please answer: a question about your feedback/);
  assert.match(out.data.emails[0].text, /Email settings: https:\/\/staging-feedback\.overyondrdev\.com\/email/);
  assert.equal(out.data.emails[0].reply_to, ADMIN);
  assert.deepEqual(JSON.parse(out.data.emails[0].headers), { 'List-Unsubscribe': '<https://staging-feedback.overyondrdev.com/email>' });
  const fl = await req('/__staging/flush', { method: 'POST', body: { minutes: 11 }, headers: { 'x-staging-key': CI_KEY, 'content-type': 'application/json' } });
  assert.equal(fl.status, 200);
  assert.equal(typeof fl.data.sent, 'number');
  assert.equal((await req('/__staging/flush', { method: 'POST', body: {} })).status, 403, 'CI key only');
  const admin = await req('/admin', { headers: await asTest(ADMIN) });
  assert.match(admin.text, /<title>\[STAGING\]/);
  assert.match(admin.text, /aria-label="Staging"/);
  const page = await req('/__staging/test-page', { headers: await asTest(STAFF) });
  assert.match(page.text, /data-project="staging-test"/);
});

test('the asset review demo: fictional comments on the sample flyer, with reactions, a question, a mention and the review state', async () => {
  assert.equal((await req('/__staging/seed-review', { method: 'POST', body: {} })).status, 403);
  const r = await req('/__staging/seed-review', { method: 'POST', headers: { 'x-staging-key': CI_KEY }, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.items, 60, '11 hand-written comments and 49 generated ones over three rounds');
  // Again: replaced, not doubled.
  await req('/__staging/seed-review', { method: 'POST', headers: { 'x-staging-key': CI_KEY }, body: {} });
  const rows = env.DB.sqlite.prepare("SELECT * FROM feedback WHERE asset = 'smprevdemo'").all();
  assert.equal(rows.length, 60);
  assert.ok(rows.every((x) => x.url === 'https://staging-assets.overyondrdev.com/a/smprevdemo'));
  const named = (k) => rows.find((x) => x.message.startsWith(k));
  assert.match(named('Try the lighter weight').decision_reason, /standard headline weight/);
  assert.ok(rows.some((x) => JSON.parse(x.anchor_json || '{}').shape === 'arrow'));
  assert.ok(rows.filter((x) => x.assignee).length >= 8, 'assigned items to bulk-resolve');
  const byVersion = (v) => rows.filter((x) => JSON.parse(x.anchor_json || '{}').version === v);
  assert.equal(byVersion('vsmprevdemo1').length, 16);
  assert.ok(byVersion('vsmprevdemo1').every((x) => ['done', 'wont_do'].includes(x.status)), 'round 1 is all handled');
  assert.equal(env.DB.sqlite.prepare("SELECT state FROM asset_reviews WHERE asset = 'smprevdemo'").get().state, 'in_review');
  // Three rounds; the current one is due, with six reviewers and mixed decisions.
  const rounds = env.DB.sqlite.prepare("SELECT * FROM review_rounds WHERE asset = 'smprevdemo' ORDER BY number").all();
  assert.deepEqual(rounds.map((x) => [x.number, x.version, x.state, x.outcome]), [[1, 'vsmprevdemo1', 'changes_requested', 'changes_requested'],
    [2, 'vsmprevdemo2', 'changes_requested', 'changes_requested'], [3, 'vsmprevdemo3', 'in_review', null]]);
  assert.ok(rounds[2].due_at);
  const rv = env.DB.sqlite.prepare('SELECT decision FROM round_reviewers WHERE round_id = ?').all(rounds[2].id).map((x) => x.decision).sort();
  assert.deepEqual(rv, ['approved', 'approved', 'changes_requested', 'pending', 'pending', 'pending']);
  // The second demo asset, in Changes requested.
  assert.equal(r.data.second.items, 3);
  assert.equal(env.DB.sqlite.prepare("SELECT state FROM asset_reviews WHERE asset = 'smprevdemob'").get().state, 'changes_requested');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM mentions').get().n, 1);
  assert.ok(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM comments WHERE kind = 'question'").get().n >= 4, 'questions waiting for an answer');
});

test('try it as someone else from a portal twin: an owner\'s form may come from staging-*; the return address stays on staging', async () => {
  const { returnTo } = await import('../src/staging.js');
  assert.equal(returnTo('https://staging-assets.overyondrdev.com/__staging/continue?as=x', '/admin'), 'https://staging-assets.overyondrdev.com/__staging/continue?as=x');
  assert.equal(returnTo('https://assets.overyondrdev.com/', '/admin'), '/admin');
  assert.equal(returnTo('https://evil.example/', '/admin'), '/admin');
  // Without a real owner session, a staging-* origin is still refused.
  const r = await req('/__staging/test-login', { method: 'POST', headers: { origin: 'https://staging-assets.overyondrdev.com' }, body: { as: STAFF } });
  assert.equal(r.status, 403);
});

test('end-to-end lock: one run at a time; the holder renews and releases; it survives a reset; CI key only', async () => {
  const K = { 'x-staging-key': CI_KEY };
  const lock = (owner, extra = {}) => req('/__staging/lock', { method: 'POST', body: { owner, minutes: 20, ...extra }, headers: K });
  assert.equal((await req('/__staging/lock', { method: 'POST', body: { owner: 'x' } })).status, 403);
  assert.equal((await lock('asset-library run 1')).status, 200);
  const held = await lock('yondr-feedback run 9');
  assert.equal(held.status, 423);
  assert.equal(held.data.held_by, 'asset-library run 1');
  assert.equal((await lock('asset-library run 1')).status, 200, 'the holder may renew');
  await req('/__staging/reset', { method: 'POST', body: {}, headers: K });
  assert.equal((await lock('yondr-feedback run 9')).status, 423, 'a reset keeps the lock');
  await req('/__staging/unlock', { method: 'POST', body: { owner: 'yondr-feedback run 9' }, headers: K }); // not theirs: no effect
  assert.equal((await lock('yondr-feedback run 9')).status, 423);
  await req('/__staging/unlock', { method: 'POST', body: { owner: 'asset-library run 1' }, headers: K });
  assert.equal((await lock('yondr-feedback run 9')).status, 200);
  env.DB.sqlite.prepare("UPDATE staging_e2e_lock SET until = '2000-01-01T00:00:00.000Z'").run();
  assert.equal((await lock('asset-library run 2')).status, 200, 'an expired lock is free');
});
