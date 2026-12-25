// The AI rates priority (25 Dec 2026, src/severity.js) and "Still valid?" for assets compares versions (src/decide.js).
// Critical is really critical (owner, 25 Dec 2026): anyone may mark their feedback critical, but it counts as confirmed
// only once an admin set or confirmed it; any other priority change clears it.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { resetNameCache } from '../src/people.js';
import { fakeD1, fakeKV } from './helpers.js';
import { parseSeverity, rateSeverity, severityPrompt } from '../src/severity.js';
import { assetVerdict } from '../src/decide.js';

const OWNER = 'ada.owner@overyondr.com';
const STAFF = 'cy.staff@overyondr.com';
const BASE = 'https://feedback.overyondrdev.com';
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}
let env; let prompts; let reply;
beforeEach(async () => {
  resetSchemaCache(); resetNameCache();
  prompts = [];
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
  env.AI = { async run(_m, o) { prompts.push(o.messages[0].content); return { response: JSON.stringify(reply) }; } };
  await applySchema(env.DB);
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_by, added_at) VALUES (?, 'owner', 'seed', 'x')").run(OWNER);
});
async function call(path, { method = 'GET', as = OWNER, body } = {}) {
  const h = { cookie: `yondr_session=${await session(as)}`, origin: BASE };
  if (method !== 'GET') h['x-yondr-feedback'] = '1';
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(BASE + '/api/' + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const item = (message) => call('feedback', { method: 'POST', as: STAFF, body: { project: 'v2', path: '/about', type: 'bug', message } });

const get = async (id) => (await call('feedback/' + id)).data.item;
const ai = (priority, reason = 'Blocks enquiries.') => async () => ({ response: JSON.stringify({ priority, reason }) });

test('parseSeverity: only the four levels; reason kept short; anything else is no rating', () => {
  assert.deepEqual(parseSeverity({ response: 'Sure: {"priority":"High","reason":"  Main task blocked. "}' }), { priority: 'high', reason: 'Main task blocked.' });
  assert.equal(parseSeverity({ response: '{"priority":"urgent"}' }), null);
  assert.equal(parseSeverity({ response: 'no idea' }), null);
  assert.match(severityPrompt({ project: 'v2', path: '/contact', type: 'bug', message: 'URGENT!!! colour is off' }), /does not make it critical/);
});

test('the AI rates a new item; critical stays unconfirmed; an admin\'s choice is never re-rated', async () => {
  const id = (await call('feedback', { method: 'POST', as: STAFF, body: { project: 'v2', path: '/contact', type: 'bug', message: 'The contact form errors on submit' } })).data.id;
  assert.deepEqual(await rateSeverity(env, { waitUntil() {} }, id, { ai: ai('critical') }), { priority: 'critical', reason: 'Blocks enquiries.' });
  let it = await get(id);
  assert.equal(it.priority, 'critical');
  assert.equal(it.priority_source, 'ai');
  assert.equal(it.priority_reason, 'Blocks enquiries.');
  assert.equal(it.priority_confirmed_at, null, 'AI critical still needs an admin');
  await call('feedback/' + id, { method: 'PATCH', body: { priority: 'high' } });
  assert.equal(await rateSeverity(env, { waitUntil() {} }, id, { ai: ai('low') }), null);
  it = await get(id);
  assert.equal(it.priority, 'high');
  assert.equal(it.priority_source, 'admin');
  assert.equal(it.priority_reason, null);
});

test('owners rate older open items in batches; admins can\'t', async () => {
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_by, added_at) VALUES ('ben.admin@overyondr.com', 'admin', 'seed', 'x')").run();
  for (const m of ['One', 'Two']) await call('feedback', { method: 'POST', as: STAFF, body: { project: 'v2', path: '/', type: 'design', message: m } });
  env.AI = { async run() { return { response: '{"priority":"low","reason":"Cosmetic."}' }; } };
  assert.equal((await call('severity/rate-open', { method: 'POST', as: 'ben.admin@overyondr.com' })).status, 403);
  const r = await call('severity/rate-open', { method: 'POST' });
  assert.deepEqual(r.data, { rated: 2, left: 0 });
});

test('Still valid? for an asset comment: a newer version means changed; the same version means still valid', () => {
  const detail = { version: { id: 'v5', version: 5, created_at: '2026-12-23T10:00:00Z' }, review: { versions: [{ id: 'v5', version: 5 }, { id: 'v4', version: 4 }] } };
  const onOld = assetVerdict({ anchor_json: JSON.stringify({ version: 'v4' }), created_at: '2026-12-20T00:00:00Z' }, detail);
  assert.equal(onOld.result, 'changed');
  assert.match(onOld.summary, /version 5/);
  assert.match(onOld.evidence[0], /version 4/);
  assert.equal(assetVerdict({ anchor_json: JSON.stringify({ version: 'v5' }) }, detail).result, 'still_valid');
  assert.equal(assetVerdict({ created_at: '2026-12-24T00:00:00Z' }, detail).result, 'still_valid', 'a general comment after the upload');
  assert.equal(assetVerdict({ created_at: '2026-12-20T00:00:00Z' }, detail).result, 'changed', 'a general comment before it');
  assert.equal(assetVerdict({}, {}).result, 'cant_tell');
});
