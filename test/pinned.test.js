// Comments pinned to an asset (README "Comments pinned to an asset"): the anchor, who sees what (the portal is asked as
// the person, over a service binding, with only their own session), threads with follow-up questions, emails, and that
// older items, older widgets and the CORS/CSRF rules are unchanged.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { cleanAnchor, describeAnchor, regionOf } from '../src/anchors.js';
import { forwardCookie, resetPortalCache } from '../src/portals.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';      // owner of the feedback tool
const VIEWER = 'val.viewer@overyondr.com';    // Asset Library Viewer
const OTHER = 'colin.contrib@overyondr.com';  // Asset Library Contributor (a regular user too)
const BRAND = 'bea.brand@overyondr.com';      // Asset Library Brand admin: sees everyone's comments on its assets
const ORIGIN = 'https://assets.overyondrdev.com';
const BASE = 'https://feedback.overyondrdev.com';
const REVIEWER = 'rae.reviewer@overyondr.com';
const ROLES = { [VIEWER]: 'viewer', [OTHER]: 'contributor', [BRAND]: 'admin', [REVIEWER]: 'reviewer' };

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
  // These tests describe the "own" review visibility (the later hierarchy); the default "everyone" is tested in
  // test/workflow.test.js.
  await applySchema(env.DB);
  env.DB.sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('review_visibility_assets', 'own', 'x')").run();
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

test('anchors are cleaned: relative coordinates, an optional area kept inside the page, a version', () => {
  assert.deepEqual(cleanAnchor({ surface: 'usedufly1', page: '2', x: '0.5', y: 0.25, w: 0.8, h: 0.1, version: 'v1', ar: 0.77, extra: 'dropped' }),
    { surface: 'usedufly1', page: 2, x: 0.5, y: 0.25, w: 0.5, h: 0.1, version: 'v1', ar: 0.77 });
  assert.equal(cleanAnchor({ surface: 'a', x: 1.2, y: 0.1 }), null);
  assert.equal(cleanAnchor({ surface: '<script>', x: 0.1, y: 0.1 }), null);
  assert.equal(cleanAnchor({ surface: 'a', x: '', y: 0.1 }), null);
  assert.equal(cleanAnchor(null), null);
  assert.equal(cleanAnchor({ surface: 'a', x: 0, y: 0, page: 0 }).page, 1);
  assert.equal(describeAnchor({ page: 1, x: 0.18, y: 0.22 }), 'Page 1, top-left (18%, 22%)');
  assert.equal(describeAnchor({ page: 2, x: 0.4, y: 0.48, w: 0.2, h: 0.08 }), 'Page 2, area at centre (40%, 48%; 20% × 8%)');
  assert.equal(regionOf(0.9, 0.9), 'bottom-right');
  assert.equal(regionOf(0.5, 0.1), 'top-centre');
});

test('only the Yondr session is forwarded to the portal (and the test session on staging only)', () => {
  assert.equal(forwardCookie('a=1; yondr_session=T; yondr_test_session=S; b=2'), 'yondr_session=T');
  assert.equal(forwardCookie('a=1; yondr_session=T; yondr_test_session=S', true), 'yondr_session=T; yondr_test_session=S');
  assert.equal(forwardCookie(''), '');
});

test('a pinned comment stores its anchor and spot text, and comes back at the same spot', async () => {
  const r = await pin(VIEWER, 'Make the headline bigger here');
  assert.equal(r.status, 201);
  const l = await list(VIEWER);
  assert.equal(l.status, 200);
  const [it] = l.data.items;
  assert.deepEqual(it.anchor, SPOT);
  assert.equal(it.anchor_text, 'Page 1, top-left (18%, 22%)');
  assert.equal(it.author_name, 'You');
  assert.equal(it.mine, true);
  assert.equal(it.open, true);
  assert.equal(it.author_email, undefined, 'no email addresses in the list');
  const d = await call(`feedback/${r.data.id}`);
  assert.deepEqual(d.data.item.anchor, SPOT);
  assert.equal(d.data.access.via, 'own');
  // The portal was asked once, with only the session cookie, at its my-role endpoint.
  assert.ok(portalCalls.length >= 1);
  assert.equal(portalCalls[0].url, 'https://assets.overyondrdev.com/api/ops/my-role');
  assert.match(portalCalls[0].cookie, /^yondr_session=[^;]+$/);
});

test('portal admins see everyone\'s comments; regular users only their own; others\' items stay hidden', async () => {
  const a = await pin(VIEWER, 'Val: logo too small');
  const b = await pin(OTHER, 'Colin: wrong phone number', { ...SPOT, page: 2, x: 0.7, y: 0.9 });
  assert.deepEqual((await list(VIEWER)).data.items.map((i) => i.id), [a.data.id]);
  assert.equal((await list(VIEWER)).data.scope, 'own');
  assert.deepEqual((await list(OTHER)).data.items.map((i) => i.id), [b.data.id]);
  // Reviewers review assets in review: they see everyone's comments (owner, 31 Dec 2026); contributors still only theirs.
  assert.equal((await list(REVIEWER)).data.scope, 'all');
  assert.equal((await list(REVIEWER)).data.items.length, 2);
  const brand = await list(BRAND);
  assert.equal(brand.data.scope, 'all');
  assert.equal(brand.data.can_manage, true);
  assert.deepEqual(brand.data.items.map((i) => [i.id, i.n ?? null, i.mine]), [[a.data.id, null, false], [b.data.id, null, false]]);
  // Threads: Colin can't open Val's; Bea can (via the portal) and sees no internal notes or activity.
  assert.equal((await call(`feedback/${a.data.id}`, { as: OTHER })).status, 404);
  const t = await call(`feedback/${a.data.id}`, { as: BRAND });
  assert.equal(t.status, 200);
  assert.equal(t.data.access.via, 'portal');
  assert.equal(t.data.access.can_status, true);
  assert.deepEqual(t.data.activity, []);
  // Counts for the compare view: only for people who see everyone's.
  const c = await call('annotations/counts?project=assets&asset=usedufly1,usedufly2', { as: BRAND });
  assert.deepEqual(c.data, { scope: 'all', counts: { usedufly1: { total: 2, open: 2 } } });
  assert.deepEqual((await call('annotations/counts?project=assets&asset=usedufly1', { as: VIEWER })).data, { scope: 'own', counts: {} });
  // Another project's admins don't come from this portal: the feedback tool's own admins see everything as before.
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'x')").run(OWNER);
  assert.equal((await list(OWNER)).data.items.length, 2);
});

test('the portal can\'t be reached: own only (and it is asked again after a short while)', async () => {
  await pin(VIEWER, 'Val comment');
  await pin(OTHER, 'Colin comment');
  portalMode = 'down';
  const r = await list(BRAND);
  assert.equal(r.status, 200);
  assert.equal(r.data.scope, 'own');
  assert.equal(r.data.items.length, 0);
  portalMode = '500';
  resetPortalCache();
  assert.equal((await list(BRAND)).data.scope, 'own');
  delete env.ASSET_LIBRARY;
  resetPortalCache();
  assert.equal((await list(BRAND)).data.scope, 'own');
  // Projects without a portal entry never ask anyone.
  portalCalls = [];
  assert.equal((await call('annotations?project=ads&asset=ad-1', { as: BRAND })).data.scope, 'own');
  assert.equal(portalCalls.length, 0);
});

test('a role answer is cached for a minute per person', async () => {
  await list(BRAND);
  await list(BRAND);
  await list(BRAND);
  assert.equal(portalCalls.length, 1);
});

test('a Brand admin asks a follow-up question; the author is emailed and answers in the same thread', async () => {
  const a = await pin(VIEWER, 'The photo looks dark');
  const q = await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: BRAND, body: { body: 'Which photo: the top or the bottom one?', kind: 'question' } });
  assert.equal(q.status, 200);
  assert.equal(q.data.comments[0].kind, 'question');
  const notices = env.DB.sqlite.prepare('SELECT recipient, kind, detail FROM author_notices').all();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].recipient, VIEWER);
  assert.equal(JSON.parse(notices[0].detail).question, true);
  const mail = sent.find((s) => s.url.includes('resend'));
  assert.ok(mail, 'an email went out');
  assert.match(mail.body.subject, /^Please answer: a question about your feedback #\d+ “The photo looks dark”/);
  assert.match(mail.body.text, /asked you a question/);
  assert.match(mail.body.text, /\/a\/usedufly1\/flyer-option-1\?comment=\d+/);
  // The author sees it, flagged, and answers. The author can't send a "question" to themselves.
  const mine = (await list(VIEWER)).data.items[0];
  assert.equal(mine.awaiting_author, true);
  assert.equal(mine.replies, 1);
  const ans = await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: VIEWER, body: { body: 'The top one', kind: 'question' } });
  assert.equal(ans.data.comments[1].kind, null);
  assert.equal((await list(VIEWER)).data.items[0].awaiting_author, false);
  // A regular user can't reply on someone else's comment.
  assert.equal((await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'me too' } })).status, 404);
});

test('portal admins mark done or reopen, nothing else; authors resolve their own; others can\'t change the status', async () => {
  const a = await pin(VIEWER, 'Fix the margin');
  const done = await call(`feedback/${a.data.id}`, { method: 'PATCH', as: BRAND, body: { status: 'done' } });
  assert.equal(done.status, 200);
  assert.equal(done.data.item.status, 'done');
  assert.equal((await list(BRAND)).data.items[0].open, false);
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: BRAND, body: { status: 'rejected' } })).status, 403);
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: BRAND, body: { message: 'edited' } })).status, 400);
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: BRAND, body: { status: 'reviewing' } })).data.item.status, 'reviewing');
  // Asset review: the author may resolve their own open comment (and reopen it once resolved), nothing else.
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: VIEWER, body: { status: 'done' } })).data.item.status, 'done');
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: VIEWER, body: { status: 'reviewing' } })).data.item.status, 'reviewing');
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: VIEWER, body: { status: 'agreed' } })).status, 400);
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: OTHER, body: { status: 'done' } })).status, 404);
});

test('older items without an anchor still list, as general comments; older widgets still post', async () => {
  // As the live database holds them today: feedback on the asset with no position.
  await call('me'); // applies the schema
  env.DB.sqlite.prepare(`INSERT INTO feedback (created_at, updated_at, author_email, site, project, asset, asset_label, url, path, type, status, message)
    VALUES ('2026-12-05T10:00:00Z', '2026-12-05T10:00:00Z', ?, 'assets', 'assets', 'usedufly1', 'Flyer option 1', 'https://assets.overyondrdev.com/a/usedufly1', '/a/usedufly1', 'design', 'new', 'General thought')`).run(VIEWER);
  const old = await call('feedback', { method: 'POST', body: { project: 'assets', asset: 'usedufly1', type: 'idea', message: 'From an older widget', url: 'https://assets.overyondrdev.com/a/usedufly1', path: '/a/usedufly1' } });
  assert.equal(old.status, 201);
  assert.deepEqual(Object.keys(old.data).sort(), ['asset', 'id', 'project']);
  const l = await list(BRAND);
  assert.equal(l.data.items.length, 2);
  for (const i of l.data.items) { assert.equal(i.anchor, null); assert.equal(i.anchor_text, null); }
  // The existing endpoints keep every field they had, plus the new ones.
  const mine = await call('feedback?scope=mine', { as: VIEWER });
  for (const k of ['id', 'project', 'site', 'asset', 'asset_label', 'section', 'implement', 'validity', 'tags', 'context', 'anchor', 'anchor_text']) assert.ok(k in mine.data.items[0], k);
  // A bad anchor is simply dropped.
  const bad = await pin(VIEWER, 'Odd anchor', { surface: 'usedufly1', x: 5, y: -1 });
  assert.equal(bad.status, 201);
  assert.equal((await call(`feedback/${bad.data.id}`)).data.item.anchor, null);
});

test('CORS and CSRF are unchanged for the new routes', async () => {
  const evil = await call('annotations?project=assets&asset=usedufly1', { origin: 'https://evil.example' });
  assert.equal(evil.res.headers.get('access-control-allow-origin'), null);
  const ok = await call('annotations?project=assets&asset=usedufly1');
  assert.equal(ok.res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(ok.res.headers.get('access-control-allow-credentials'), 'true');
  const a = await pin(VIEWER, 'x');
  assert.equal((await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: BRAND, body: { body: 'q' }, csrf: false })).status, 403);
  assert.equal((await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: BRAND, body: { body: 'q' }, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('annotations?project=assets&asset=usedufly1', { as: null })).status, 401);
  assert.equal((await call('annotations?project=assets', {})).status, 400);
});
