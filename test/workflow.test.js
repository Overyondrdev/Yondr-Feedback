// Asset review, the human workflow (README "Asset review"; src/workflow.js): the review visibility setting (everyone by
// default, own as the later hierarchy), who may approve, Assign to…, the comment states, Publish (owners, only when
// Approved, the open-comment check, the audit, the freeze) and Reopen review.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { resetPortalCache } from '../src/portals.js';
import { resetNameCache } from '../src/people.js';
import { publishProblem, stateProblem, statusFor } from '../src/workflow.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';      // owner of the feedback tool
const VIEWER = 'val.viewer@overyondr.com';    // Asset Library Viewer
const OTHER = 'colin.contrib@overyondr.com';  // Asset Library Contributor (a regular user too)
const BRAND = 'bea.brand@overyondr.com';      // Asset Library Brand admin: sees everyone's comments on its assets
const ORIGIN = 'https://assets.overyondrdev.com';
const BASE = 'https://feedback.overyondrdev.com';
const ASSET_OWNER = 'oscar.owner@overyondr.com'; // an owner of the Asset Library (not of this tool)
const ROLES = { [VIEWER]: 'viewer', [OTHER]: 'contributor', [BRAND]: 'admin', [ASSET_OWNER]: 'owner' };

const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

// The Asset Library, as the service binding sees it: answers GET /api/ops/my-role for the session it is given.
let portalCalls;
let portalMode;
function fakePortal() {
  return {
    async fetch(req) {
      portalCalls.push({ url: req.url, cookie: req.headers.get('cookie') });
      if (portalMode === 'down') throw new Error('connection refused');
      if (portalMode === '500') return new Response('oops', { status: 500 });
      const tok = /yondr_session=([^;]+)/.exec(req.headers.get('cookie') || '');
      if (!tok) return Response.json({ error: 'sign in' }, { status: 401 });
      const email = JSON.parse(Buffer.from(tok[1].split('.')[1], 'base64url').toString()).email;
      return Response.json({ portal: 'assets', role: ROLES[email] || 'viewer' });
    },
  };
}

let env;
let sent;
const origFetch = globalThis.fetch;
beforeEach(async () => {
  resetSchemaCache();
  resetPortalCache();
  portalCalls = [];
  portalMode = 'up';
  sent = [];
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', ASSET_LIBRARY: fakePortal(), RESEND_API_KEY: 're_test' };
  resetNameCache();
  env.DIRECTORY = { async get() { return { people: [{ name: 'Val Viewer', email: VIEWER }, { name: 'Colin Contributor', email: OTHER }, { name: 'Bea Brand', email: BRAND }] }; } };
  globalThis.fetch = async (url, init = {}) => { sent.push({ url: String(url), body: JSON.parse(init.body || '{}') }); return Response.json({ id: 'm1' }); };
});
afterEach(() => { globalThis.fetch = origFetch; });

async function call(path, { method = 'GET', as = VIEWER, body, origin = ORIGIN, csrf = true } = {}) {
  const h = {};
  if (as) h.cookie = `other=1; yondr_session=${await session(as)}; analytics=x`;
  if (origin) h.origin = origin;
  if (method !== 'GET' && csrf) h['x-yondr-feedback'] = '1';
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(BASE + '/api/' + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { res, status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
}
const SPOT = { surface: 'usedufly1', page: 1, x: 0.18, y: 0.22, version: 'v_abc123', ar: 0.773, label: 'Page 1' };
const pin = (as, message, anchor = SPOT) => call('feedback', { method: 'POST', as, body: { project: 'assets', asset: 'usedufly1', assetLabel: 'Flyer option 1', type: 'design',
  message, url: 'https://assets.overyondrdev.com/a/usedufly1/flyer-option-1', path: '/a/usedufly1/flyer-option-1', anchor } });
const list = (as, asset = 'usedufly1') => call(`annotations?project=assets&asset=${asset}`, { as });



const setState = (as, id, state, reason) => call(`feedback/${id}/state`, { method: 'POST', as, body: { state, reason } });
const assign = (as, id, email) => call(`feedback/${id}/assign`, { method: 'POST', as, body: { email } });
const review = (as, body, sub = '') => call(`reviews${sub ? '/' + sub : ''}`, { method: 'POST', as, body: { project: 'assets', asset: 'usedufly1', ...body } });

test('visibility "everyone" (the default): a regular user sees, replies to and reacts on others\' comments; "own" still filters', async () => {
  const a = await pin(VIEWER, 'Val: the logo is too small');
  const l = await list(OTHER);
  assert.equal(l.data.scope, 'all');
  assert.equal(l.data.visibility, 'everyone');
  assert.equal(l.data.can_manage, false);
  assert.deepEqual(l.data.items.map((i) => i.id), [a.data.id]);
  assert.equal((await call(`feedback/${a.data.id}`, { as: OTHER })).data.access.via, 'everyone');
  assert.equal((await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Agreed, much bigger please.' } })).status, 200);
  assert.equal((await call(`feedback/${a.data.id}/reaction`, { method: 'POST', as: OTHER, body: { value: 1 } })).status, 200);
  // Seeing is not managing: no states, no review state.
  assert.equal((await setState(OTHER, a.data.id, 'done')).status, 403);
  assert.equal((await review(OTHER, { state: 'approved' })).status, 403);
  // The owner switches to "own" (the later hierarchy): regular users see their own only again.
  await call('me', { as: OWNER });
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'x')").run(OWNER);
  assert.equal((await call('settings', { method: 'PATCH', as: OWNER, body: { review_visibility_assets: 'own' } })).status, 200);
  assert.equal((await list(OTHER)).data.items.length, 0);
  assert.equal((await call(`feedback/${a.data.id}`, { as: OTHER })).status, 404);
  assert.equal((await list(BRAND)).data.items.length, 1, 'Brand admins still see all');
  assert.equal((await call('settings', { method: 'PATCH', as: OWNER, body: { review_visibility_assets: 'nobody' } })).status, 400);
});

test('approve: only Brand admins and owners (and the tool\'s admins); everyone sees the state and who approved', async () => {
  await pin(VIEWER, 'x');
  assert.equal((await review(VIEWER, { state: 'approved' })).status, 403);
  assert.equal((await review(OTHER, { state: 'approved' })).status, 403);
  const ok = await review(BRAND, { state: 'approved', version: 'v_abc123' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.review.approved_by_name, 'Bea B.');
  assert.ok(ok.data.review.approved_at);
  assert.equal((await review(ASSET_OWNER, { state: 'changes_requested' })).status, 200);
  assert.equal((await list(VIEWER)).data.review.state, 'changes_requested');
});

test('Assign to…: the brand team assigns; the assignee is emailed, sees "Assigned to you" and marks In progress or Done', async () => {
  const a = await pin(VIEWER, 'The phone number is wrong');
  assert.equal((await assign(OTHER, a.data.id, OTHER)).status, 403);
  assert.equal((await assign(BRAND, a.data.id, 'someone@example.com')).status, 400);
  const r = await assign(BRAND, a.data.id, OTHER);
  assert.equal(r.status, 200);
  assert.equal(r.data.item.assignee_person.name, 'Colin C.');
  assert.equal(r.data.item.assignee, null, 'no email address for non-admins');
  const mail = sent.find((m) => m.url.includes('resend') && m.body.to[0] === OTHER);
  assert.ok(mail, 'the assignee is emailed');
  assert.match(mail.body.subject, /^Please handle: a comment on Flyer option 1 assigned to you/);
  assert.match(mail.body.text, /assigned you a comment on Flyer option 1/);
  const mine = (await list(OTHER)).data.items[0];
  assert.equal(mine.assigned_to_me, true);
  assert.equal((await setState(OTHER, a.data.id, 'wont_change', 'Not for me to decide')).status, 403);
  assert.equal((await setState(OTHER, a.data.id, 'in_progress')).data.item.status, 'in_progress');
  assert.equal((await setState(OTHER, a.data.id, 'done')).data.item.status, 'done');
  // Owner, 8 Dec 2026: the assignee reopens what they resolved, and In progress can go back to Open.
  assert.equal((await setState(OTHER, a.data.id, 'open')).data.item.status, 'reviewing', 'the assignee reopens');
  assert.equal((await setState(OTHER, a.data.id, 'in_progress')).data.item.status, 'in_progress');
  assert.equal((await setState(OTHER, a.data.id, 'open')).data.item.status, 'reviewing', 'In progress back to Open');
  assert.equal((await setState(OTHER, a.data.id, 'open')).status, 400, 'already open');
  await setState(OTHER, a.data.id, 'done');
  assert.equal((await setState(VIEWER, a.data.id, 'open')).data.item.status, 'reviewing');
  // Under "own" visibility the assignee still sees it.
  env.DB.sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('review_visibility_assets', 'own', 'x') ON CONFLICT(key) DO UPDATE SET value = 'own'").run();
  assert.equal((await call(`feedback/${a.data.id}`, { as: OTHER })).data.access.via, 'assignee');
  assert.equal((await assign(BRAND, a.data.id, null)).data.item.assignee_person, null);
  // Assigning a comment to its own author still emails them.
  assert.equal((await assign(BRAND, a.data.id, VIEWER)).status, 200);
  const n = env.DB.sqlite.prepare("SELECT outcome FROM author_notices WHERE kind = 'assigned' AND recipient = ?").get(VIEWER);
  assert.notEqual(n.outcome, 'gone', 'queued for them (sent, or waiting for the hourly rule)');
});

test('states: Open → In progress → Done, or Won\'t change with a reason the author sees', async () => {
  assert.equal(statusFor('open', 'new'), 'new');
  assert.equal(statusFor('open', 'done'), 'reviewing');
  assert.deepEqual(stateProblem({ manage: true }, 'new', 'wont_change', ''), [400, 'Say briefly why it won’t change: the author sees it.']);
  const a = await pin(VIEWER, 'Make it purple');
  assert.equal((await setState(BRAND, a.data.id, 'wont_change')).status, 400);
  const w = await setState(BRAND, a.data.id, 'wont_change', 'Purple is not a brand colour.');
  assert.equal(w.data.item.status, 'wont_do');
  assert.equal(w.data.comments.at(-1).body, 'Won’t change: Purple is not a brand colour.');
  const seen = (await list(VIEWER)).data.items[0];
  assert.equal(seen.decision_reason, 'Purple is not a brand colour.');
  // News, not an ask (the email rule): the author sees it on the asset and in My feedback; no email.
  assert.ok(!sent.some((m) => m.url.includes('resend') && m.body.to[0] === VIEWER));
  const note = env.DB.sqlite.prepare("SELECT detail, outcome FROM author_notices WHERE kind = 'comment' AND recipient = ?").get(VIEWER);
  assert.match(note.detail, /Purple is not a brand colour/);
  assert.equal(note.outcome, 'bell');
  // Site feedback keeps the dashboard's workflow.
  const site = await call('feedback', { method: 'POST', as: VIEWER, body: { project: 'v2', type: 'idea', message: 'site idea', url: 'https://v2.overyondrdev.com/', path: '/' } });
  assert.equal((await setState(BRAND, site.data.id, 'done')).status, 404);
});

test('Publish: owners only, only when Approved, open comments block unless "Publish anyway"; audited; then frozen; Reopen', async () => {
  assert.equal(publishProblem({ isOwner: false, review: { state: 'approved' }, openItems: [] })[0], 403);
  const a = await pin(VIEWER, 'Still open');
  const b = await pin(OTHER, 'Fixed already');
  await setState(BRAND, b.data.id, 'done');
  // Not approved yet.
  await review(BRAND, { state: 'in_review', version: 'v_abc123' });
  assert.equal((await review(ASSET_OWNER, { version: 'v_abc123' }, 'publish')).status, 409);
  await review(BRAND, { state: 'approved', version: 'v_abc123' });
  // Brand admins approve but don't publish.
  assert.equal((await review(BRAND, { version: 'v_abc123' }, 'publish')).status, 403);
  const blocked = await review(ASSET_OWNER, { version: 'v_abc123' }, 'publish');
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.data.open.map((o) => o.id), [a.data.id]);
  assert.equal((await review(ASSET_OWNER, { version: 'v_other' }, 'publish')).status, 409, 'a different version was approved');
  const p = await review(ASSET_OWNER, { version: 'v_abc123', force: true }, 'publish');
  assert.equal(p.status, 200);
  assert.equal(p.data.review.state, 'published');
  assert.equal(p.data.review.published_version, 'v_abc123');
  assert.equal(p.data.review.publish_forced, true);
  assert.equal(p.data.review.open_at_publish, 1);
  const audit = env.DB.sqlite.prepare("SELECT detail FROM activity WHERE action = 'review_published'").get();
  assert.deepEqual(JSON.parse(audit.detail), { project: 'assets', asset: 'usedufly1', version: 'v_abc123', forced: true, open: 1 });
  // Frozen: history stays visible, nothing changes.
  const l = await list(OTHER);
  assert.equal(l.data.frozen, true);
  assert.equal(l.data.items.length, 2);
  assert.equal((await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: BRAND, body: { body: 'late' } })).status, 409);
  assert.equal((await call(`feedback/${a.data.id}/reaction`, { method: 'POST', as: OTHER, body: { value: 1 } })).status, 409);
  assert.equal((await setState(BRAND, a.data.id, 'done')).status, 409);
  assert.equal((await pin(VIEWER, 'new one')).status, 409);
  assert.equal((await review(BRAND, { state: 'in_review' })).status, 409);
  assert.equal((await call(`feedback/${a.data.id}`, { as: VIEWER })).data.access.frozen, true);
  // Reopen review: owners only; a new round on a new version.
  assert.equal((await review(BRAND, { version: 'v_new' }, 'reopen')).status, 403);
  const r = await review(ASSET_OWNER, { version: 'v_new' }, 'reopen');
  assert.equal(r.data.review.state, 'in_review');
  assert.equal(r.data.review.version, 'v_new');
  assert.equal(r.data.review.published_version, 'v_abc123', 'the last publication stays on record');
  assert.equal((await pin(VIEWER, 'round two')).status, 201);
});
