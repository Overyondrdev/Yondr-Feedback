// Brief hiccups must not become error messages (Asset Library incident, 4 Dec 2026: D1 answered "internal error" for a
// moment during the schema check and /api/me returned 500). Reads retry; side effects never fail a request; changes are
// never retried blindly.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';
import { applyWithRetry, ensureSchemaSoft, resetSchemaCache } from '../src/schema.js';
import { retryRead } from '../src/resilience.js';
import { fakeD1, fakeKV } from './helpers.js';

const STAFF = 'cy.staff@overyondr.com';
const BASE = 'https://feedback.overyondrdev.com';
const ORIGIN = 'https://ads.overyondrdev.com';
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

/** A D1 whose batch() and/or first() throw "internal error" the next `n` times. */
function flaky(db, { batch = 0, first = 0, run = 0 } = {}) {
  const left = { batch, first, run };
  const fail = (k) => { if (left[k] > 0) { left[k]--; throw new Error('D1_ERROR: internal error'); } };
  const wrapStmt = (st) => new Proxy(st, { get(t, k) {
    if (k === 'bind') return (...a) => wrapStmt(t.bind(...a));
    if (k === 'first' || k === 'run') return async (...a) => { fail(k); return t[k](...a); };
    const v = t[k]; return typeof v === 'function' ? v.bind(t) : v;
  } });
  return { sqlite: db.sqlite, left, prepare: (sql) => wrapStmt(db.prepare(sql)), batch: async (s) => { fail('batch'); return db.batch(s); } };
}

const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };
const noWait = { wait: async () => {} };

let env;
beforeEach(() => {
  resetSchemaCache();
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
});
async function call(path, { method = 'GET', body } = {}) {
  const h = { cookie: `yondr_session=${await session(STAFF)}`, origin: ORIGIN };
  if (method !== 'GET') h['x-yondr-feedback'] = '1';
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('schema check retries a passing D1 hiccup, and gives up after three tries', async () => {
  const db = flaky(fakeD1(), { batch: 2 });
  await applyWithRetry(db, noWait);
  assert.ok(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'feedback'").get());
  await assert.rejects(applyWithRetry(flaky(fakeD1(), { batch: 5 }), noWait), /internal error/);
});

test('a failing schema check does not fail an ordinary request', async () => {
  await quiet(() => ensureSchemaSoft(flaky(fakeD1(), { batch: 99 })));
  resetSchemaCache();
  // Tables exist (applied earlier); the check keeps failing; /api/me still answers.
  const db = fakeD1();
  await applyWithRetry(db);
  resetSchemaCache();
  env.DB = flaky(db, { batch: 99 });
  const r = await quiet(() => call('/api/me'));
  assert.equal(r.status, 200);
  assert.equal(r.data.email, STAFF);
});

test('retryRead: retries a throw, then gives up with the error', async () => {
  let n = 0;
  assert.equal(await retryRead(async () => { if (++n < 3) throw new Error('blip'); return 'ok'; }, noWait), 'ok');
  assert.equal(n, 3);
  await assert.rejects(retryRead(async () => { throw new Error('down'); }, noWait), /down/);
});

test('a GET survives a brief D1 hiccup on its reads', async () => {
  await applyWithRetry(env.DB);
  env.DB = flaky(env.DB, { first: 1 });
  const r = await call('/api/me');
  assert.equal(r.status, 200);
});

test('a change is not retried: one failed write is one 500 and nothing is written twice', async () => {
  await applyWithRetry(env.DB);
  const db = env.DB;
  let inserts = 0;
  env.DB = { ...db, prepare: (sql) => { const st = db.prepare(sql); if (/^INSERT INTO feedback/.test(sql)) return { bind: (...a) => ({ first: async () => { inserts++; throw new Error('D1_ERROR: internal error'); } }) }; return st; } };
  const r = await quiet(() => call('/api/feedback', { method: 'POST', body: { message: 'hello', project: 'v1' } }));
  assert.equal(r.status, 500);
  assert.equal(r.data.error, 'Something went wrong. Please try again.');
  assert.equal(inserts, 1);
});

test('feedback is saved even when the activity log and a screenshot fail', async () => {
  await applyWithRetry(env.DB);
  const db = env.DB;
  env.DB = { ...db, prepare: (sql) => (/^INSERT INTO activity/.test(sql) ? { bind: () => ({ run: async () => { throw new Error('D1_ERROR: internal error'); } }) } : db.prepare(sql)) };
  env.SHOTS = { ...fakeKV(), put: async () => { throw new Error('KV down'); } };
  const r = await quiet(() => call('/api/feedback', { method: 'POST', body: { message: 'still saved', project: 'v1',
    screenshots: [{ dataUrl: 'data:image/png;base64,' + Buffer.from('png').toString('base64'), width: 1, height: 1 }] } }));
  assert.equal(r.status, 201);
  const row = db.sqlite.prepare('SELECT message, attachment_count FROM feedback WHERE id = ?').get(r.data.id);
  assert.deepEqual({ ...row }, { message: 'still saved', attachment_count: 0 });
});

test('withdrawing feedback is not failed by a screenshot clean-up error', async () => {
  const created = await call('/api/feedback', { method: 'POST', body: { message: 'oops', project: 'v1',
    screenshots: [{ dataUrl: 'data:image/png;base64,' + Buffer.from('png').toString('base64'), width: 1, height: 1 }] } });
  env.SHOTS.delete = async () => { throw new Error('KV down'); };
  const r = await quiet(() => call(`/api/feedback/${created.data.id}`, { method: 'DELETE' }));
  assert.equal(r.status, 200);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback WHERE id = ?').get(created.data.id).n, 0);
});

test('an unexpected error on a page is a friendly page with "Try again"', async () => {
  const { errorResponse } = await import('../src/index.js');
  const res = errorResponse(new Request(BASE + '/admin'));
  assert.equal(res.status, 500);
  const html = await res.text();
  assert.match(html, /Try again/);
});

// The widget and admin clients: GET is retried twice on a network error or a 5xx; changes are sent once.
function clientApi(file) {
  const src = readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
  const start = src.indexOf('  function api(path, opts) {');
  let depth = 0, i = src.indexOf('{', start);
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
  return (fetchImpl) => new Function('fetch', 'API', 'setTimeout', `${src.slice(start, i + 1)}; return api;`)(fetchImpl, '/api/', (f) => f());
}
const reply = (status, body = {}) => ({ status, ok: status < 400, json: async () => body });

for (const file of ['widget.js', 'admin.js']) {
  test(`${file}: a read is retried after a 5xx or a network error`, async () => {
    const seq = [() => reply(503), () => { throw new TypeError('Failed to fetch'); }, () => reply(200, { ok: 1 })];
    let n = 0;
    const api = clientApi(file)(async () => seq[n++]());
    assert.deepEqual(await api('me'), { ok: 1 });
    assert.equal(n, 3);
  });
  test(`${file}: a change is sent once`, async () => {
    let n = 0;
    const api = clientApi(file)(async () => { n++; return reply(500, { error: 'Something went wrong. Please try again.' }); });
    await assert.rejects(api('feedback', { method: 'POST', body: { message: 'x' } }), /try again/);
    assert.equal(n, 1);
  });
}
