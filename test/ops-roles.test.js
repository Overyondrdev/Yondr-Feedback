// Roles from Yondr Ops (src/ops-roles.js) through the Worker's fetch handler, as Ops sends them: the person's own
// session, X-Yondr-Feedback: 1, Origin https://ops.overyondrdev.com.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { opsRoleProblem } from '../src/ops-roles.js';
import { fakeKV, legacyDb } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';
const OWNER2 = 'dee.new@overyondr.com'; // made an owner in one test
const ADMIN = 'ben.admin@overyondr.com';
const STAFF = 'cy.staff@overyondr.com';
const OPS = 'https://ops.overyondrdev.com';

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
beforeEach(() => {
  resetSchemaCache();
  env = { DB: legacyDb(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'x'), (?, 'admin', 'x')").run(OWNER, ADMIN);
});

async function call(method, { as = OWNER, body, origin = OPS, csrf = true } = {}) {
  const h = { origin };
  if (as) h.cookie = `yondr_session=${await session(as)}`;
  if (csrf) h['x-yondr-feedback'] = '1';
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request('https://feedback.overyondrdev.com/api/ops/roles', { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: res.status, data: await res.json() };
}
const activity = () => env.DB.sqlite.prepare("SELECT actor, action, detail FROM activity WHERE action LIKE 'admin_%' ORDER BY id").all().map((r) => ({ ...r, detail: JSON.parse(r.detail) }));

test('signed out: 401', async () => {
  assert.equal((await call('GET', { as: null })).status, 401);
  assert.equal((await call('PUT', { as: null, body: { email: STAFF, role: 'admin' } })).status, 401);
});

test('only owners: admins and staff get 403 through the Ops path', async () => {
  for (const as of [ADMIN, STAFF]) {
    assert.equal((await call('GET', { as })).status, 403, as);
    assert.equal((await call('PUT', { as, body: { email: STAFF, role: 'admin' } })).status, 403, as);
  }
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admins').get().n, 2);
});

test('GET lists roles, people and the rule hint', async () => {
  const r = await call('GET');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.roles.map((x) => x.id), ['admin', 'owner']);
  assert.match(r.data.hint, /Only owners can make owners/);
  assert.deepEqual(r.data.people.map((p) => [p.email, p.role]), [[OWNER, 'owner'], [ADMIN, 'admin']]);
});

test('an owner grants, changes and removes a role; each change is audited "via ops"', async () => {
  let r = await call('PUT', { body: { email: STAFF, role: 'admin' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.changed, true);
  r = await call('PUT', { body: { email: STAFF, role: 'owner' } });
  assert.equal(env.DB.sqlite.prepare('SELECT role, added_by FROM admins WHERE email = ?').get(STAFF).role, 'owner');
  r = await call('PUT', { body: { email: STAFF, role: null } });
  assert.equal(r.status, 200);
  assert.equal(env.DB.sqlite.prepare('SELECT * FROM admins WHERE email = ?').get(STAFF), undefined);
  const log = activity();
  assert.deepEqual(log.map((a) => [a.actor, a.action, a.detail.via]), [[OWNER, 'admin_added', 'ops'], [OWNER, 'admin_added', 'ops'], [OWNER, 'admin_removed', 'ops']]);
  assert.equal(log[1].detail.from, 'admin');
});

test('CSRF: the header and the Ops origin (or the tool itself) are required', async () => {
  assert.equal((await call('PUT', { csrf: false, body: { email: STAFF, role: 'admin' } })).status, 403);
  assert.equal((await call('PUT', { origin: 'https://evil.example', body: { email: STAFF, role: 'admin' } })).status, 403);
  // Staging accepts staging-* origins only, but Ops (the one exception, for this path).
  env.STAGING = '1';
  assert.equal((await call('PUT', { body: { email: STAFF, role: 'admin' } })).status, 200);
});

test('never locks out: no changing your own role, the last owner stays', async () => {
  let r = await call('PUT', { body: { email: OWNER, role: 'admin' } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /your own role/);
  // Another owner, then the first owner is the last one again after a removal.
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'x')").run(OWNER2);
  r = await call('PUT', { body: { email: OWNER2, role: 'admin' } });
  assert.equal(r.status, 200);
  assert.deepEqual(opsRoleProblem({ actorEmail: OWNER2, targetEmail: OWNER, current: 'owner', next: null, owners: 1 })[0], 409);
  assert.deepEqual(opsRoleProblem({ actorEmail: OWNER2, targetEmail: OWNER, current: 'owner', next: 'admin', owners: 1 })[0], 409);
  assert.equal(opsRoleProblem({ actorEmail: OWNER2, targetEmail: OWNER, current: 'owner', next: 'admin', owners: 2 }), null);
  r = await call('PUT', { body: { email: STAFF, role: 'boss' } });
  assert.equal(r.status, 400);
  r = await call('PUT', { body: { email: 'someone@example.com', role: 'admin' } });
  assert.equal(r.status, 400);
});

test('the admin page path also keeps the last owner', async () => {
  const h = { origin: 'https://feedback.overyondrdev.com', 'x-yondr-feedback': '1', 'content-type': 'application/json', cookie: `yondr_session=${await session(OWNER)}` };
  const res = await worker.fetch(new Request('https://feedback.overyondrdev.com/api/admins', { method: 'POST', headers: h, body: JSON.stringify({ email: OWNER, role: 'admin' }) }), env);
  assert.equal(res.status, 409);
  assert.equal(env.DB.sqlite.prepare('SELECT role FROM admins WHERE email = ?').get(OWNER).role, 'owner');
});
