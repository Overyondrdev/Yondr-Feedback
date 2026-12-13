// The Yondr home's hub API (src/hub.js): only through the binding-only `Hub` entrypoint, as the person.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { Hub } from '../src/index.js';
import { ensureSchema, resetSchemaCache } from '../src/schema.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';
const ADMIN = 'ben.admin@overyondr.com';
const VAL = 'val.viewer@overyondr.com';
const COLIN = 'colin.contrib@overyondr.com';

const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

let env;
beforeEach(async () => {
  resetSchemaCache();
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
  await ensureSchema(env.DB);
  const now = new Date().toISOString();
  const run = (sql, ...a) => env.DB.prepare(sql).bind(...a).run();
  await run("INSERT INTO admins (email, role, added_by, added_at) VALUES (?, 'owner', 'seed', ?)", OWNER, now).catch(() => run("INSERT INTO admins (email, role) VALUES (?, 'owner')", OWNER));
  await run("INSERT INTO admins (email, role, added_by, added_at) VALUES (?, 'admin', 'seed', ?)", ADMIN, now).catch(() => run("INSERT INTO admins (email, role) VALUES (?, 'admin')", ADMIN));
  const fb = (id, author, title, extra = {}) => run(`INSERT INTO feedback (id, created_at, updated_at, author_email, site, url, path, type, priority, status, title, message, assignee)
    VALUES (?, ?, ?, ?, 'portal', 'https://overyondrdev.com/', '/', 'bug', ?, ?, ?, 'Details', ?)`, id, now, now, author, extra.priority || 'normal', extra.status || 'new', title, extra.assignee || null);
  await fb(1, VAL, 'Pricing page spacing', { assignee: ADMIN });
  await fb(2, COLIN, 'Logo is blurry on phones', { priority: 'critical' });
  await fb(3, VAL, 'Old closed thing', { assignee: ADMIN, status: 'done' });
  await run("INSERT INTO review_rounds (project, asset, number, state, created_by, created_at) VALUES ('assets', 'a1b2c3', 2, 'in_review', ?, ?)", ADMIN, now);
  await run("INSERT INTO round_reviewers (round_id, email, decision, added_by, added_at) VALUES (1, ?, 'pending', ?, ?)", VAL, ADMIN, now);
  await run("INSERT INTO asset_reviews (project, asset, state, summary, updated_by, updated_at) VALUES ('assets', 'a1b2c3', 'in_review', 'Education flyer v3', ?, ?)", ADMIN, now);
});

async function hub(path, as) {
  const headers = as ? { cookie: `yondr_session=${await session(as)}` } : {};
  const res = await Hub.fetch(new Request('https://feedback.overyondrdev.com' + path, { headers }), env);
  return { status: res.status, cache: res.headers.get('cache-control'), data: await res.json() };
}

test('the public host answers 404 on /api/hub/*, even signed in', async () => {
  for (const p of ['/api/hub/summary', '/api/hub/search?q=logo']) {
    const res = await worker.fetch(new Request('https://feedback.overyondrdev.com' + p, { headers: { cookie: `yondr_session=${await session(OWNER)}` } }), env, { waitUntil() {} });
    assert.equal(res.status, 404);
  }
});

test('the Hub entrypoint: two GET paths only; signed out is 401', async () => {
  assert.equal((await hub('/api/me', VAL)).status, 404);
  assert.equal((await hub('/api/hub/summary')).status, 401);
});

test('a named reviewer sees the round; an assignee sees open items; an owner sees urgent decisions', async () => {
  const v = await hub('/api/hub/summary', VAL);
  assert.equal(v.status, 200);
  assert.match(v.cache, /no-store/);
  assert.equal(v.data.role, null);
  assert.deepEqual(v.data.needs_you.map((n) => [n.kind, n.stage, n.title, n.url]), [['asset_round', 'review', 'Education flyer v3', 'https://assets.overyondrdev.com/a/a1b2c3']]);

  const a = await hub('/api/hub/summary', ADMIN);
  assert.deepEqual(a.data.needs_you.map((n) => [n.kind, n.title]), [['feedback_assigned', 'Pricing page spacing']]); // not the closed one
  assert.equal(a.data.counts.decisions, undefined);

  const o = await hub('/api/hub/summary', OWNER);
  assert.equal(o.data.role, 'owner');
  assert.equal(o.data.counts.decisions, 2);
  assert.deepEqual(o.data.needs_you.map((n) => [n.kind, n.title]), [['decision', 'Logo is blurry on phones']]);
});

test('search: admins search everything, everyone else only their own items', async () => {
  assert.deepEqual((await hub('/api/hub/search?q=logo', ADMIN)).data.results.map((r) => r.id), ['2']);
  assert.deepEqual((await hub('/api/hub/search?q=logo', VAL)).data.results, []);
  assert.deepEqual((await hub('/api/hub/search?q=pricing', VAL)).data.results.map((r) => r.id), ['1']);
});
