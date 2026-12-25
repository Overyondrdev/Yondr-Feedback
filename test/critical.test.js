// Critical is really critical (owner, 25 Dec 2026): anyone may mark their feedback critical, but it counts as confirmed
// only once an admin set or confirmed it; any other priority change clears it.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { resetNameCache } from '../src/people.js';
import { fakeD1, fakeKV } from './helpers.js';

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
const patch = (id, body, as = OWNER) => call('feedback/' + id, { method: 'PATCH', as, body });

test('critical from the sender is not confirmed; an admin confirms; another priority or the author clears it', async () => {
  const id = (await call('feedback', { method: 'POST', as: STAFF, body: { project: 'v2', path: '/contact', type: 'bug', priority: 'critical', message: 'Form broken' } })).data.id;
  let it = await get(id);
  assert.equal(it.priority, 'critical');
  assert.equal(it.priority_confirmed_at, null);
  assert.equal((await patch(id, { priority: 'critical' })).status, 200);
  it = await get(id);
  assert.equal(it.priority_confirmed_by, OWNER);
  assert.ok(it.priority_confirmed_at);
  await patch(id, { priority: 'high' });
  it = await get(id);
  assert.equal(it.priority, 'high');
  assert.equal(it.priority_confirmed_at, null);
  await patch(id, { priority: 'critical' });
  assert.ok((await get(id)).priority_confirmed_at, 'an admin choosing Critical confirms it at once');
  // the author re-marking their own new item critical is not a confirmation
  await patch(id, { priority: 'critical' }, STAFF);
  assert.equal((await get(id)).priority_confirmed_at, null);
  // other edits keep the confirmation
  await patch(id, { priority: 'critical' });
  await patch(id, { status: 'reviewing' });
  assert.ok((await get(id)).priority_confirmed_at);
});
