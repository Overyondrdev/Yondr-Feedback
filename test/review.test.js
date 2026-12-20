// Asset review (README "Asset review"; src/review.js): avatars, Agree / Disagree, @mentions, resolving your own,
// placing a general comment, carrying a thread forward, shapes, the asset's review state and the digest, and that
// nobody sees more than before.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { cleanAnchor, describeAnchor } from '../src/anchors.js';
import { resetPortalCache } from '../src/portals.js';
import { resetNameCache } from '../src/people.js';
import { carryList, cleanMentions, cleanReview, countDigest, hueOf, initialsOf } from '../src/review.js';
import { fakeD1, fakeKV } from './helpers.js';
import { flushNotices, MENTION_DELAY_MS } from '../src/notify.js';

const OWNER = 'ada.owner@overyondr.com';      // owner of the feedback tool
const VIEWER = 'val.viewer@overyondr.com';    // Asset Library Viewer
const OTHER = 'colin.contrib@overyondr.com';  // Asset Library Contributor (a regular user too)
const BRAND = 'bea.brand@overyondr.com';      // Asset Library Brand admin: sees everyone's comments on its assets
const ORIGIN = 'https://assets.overyondrdev.com';
const BASE = 'https://feedback.overyondrdev.com';
const ROLES = { [VIEWER]: 'viewer', [OTHER]: 'contributor', [BRAND]: 'admin' };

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


test('avatars: initials from the name and a stable colour per person; no email addresses', async () => {
  assert.equal(initialsOf('Val V.'), 'VV');
  assert.equal(initialsOf('Bea Brand-admin'), 'BB');
  assert.equal(initialsOf(''), '?');
  assert.equal(hueOf(VIEWER), hueOf(VIEWER.toUpperCase()));
  assert.ok(hueOf(VIEWER) >= 0 && hueOf(VIEWER) < 12);
  await pin(VIEWER, 'Headline too close to the logo');
  const l = await list(BRAND);
  const [it] = l.data.items;
  assert.equal(it.author.initials, 'VV');
  assert.equal(it.author.hue, hueOf(VIEWER));
  assert.equal(l.data.me.initials, 'BB');
  assert.doesNotMatch(JSON.stringify(l.data), /@overyondr\.com/);
});

test('Agree / Disagree: anyone who can see the comment; counts and names; stored as votes (the dashboard score)', async () => {
  const a = await pin(VIEWER, 'Logo too small');
  const react = (as, value) => call(`feedback/${a.data.id}/reaction`, { method: 'POST', as, body: { value } });
  // A regular user can't see (or react to) someone else's comment.
  assert.equal((await react(OTHER, 1)).status, 404);
  const r = await react(BRAND, 1);
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.reactions.agree, r.data.reactions.disagree, r.data.reactions.mine], [1, 0, 1]);
  assert.equal(r.data.reactions.people[0].name, 'You');
  assert.equal((await react(VIEWER, -1)).data.reactions.disagree, 1);
  assert.equal((await react(BRAND, 0)).data.reactions.agree, 0);
  await react(BRAND, 1);
  assert.equal((await react(BRAND, 2)).status, 400);
  const it = (await list(BRAND)).data.items[0];
  assert.deepEqual([it.reactions.agree, it.reactions.disagree], [1, 1]);
  assert.deepEqual(it.reactions.people.map((p) => [p.name, p.value]).sort(), [['Val V.', -1], ['You', 1]]);
  assert.doesNotMatch(JSON.stringify(it.reactions), /@/);
  const row = env.DB.sqlite.prepare('SELECT score FROM feedback WHERE id = ?').get(a.data.id);
  assert.equal(row.score, 0);
  // CSRF still applies.
  assert.equal((await call(`feedback/${a.data.id}/reaction`, { method: 'POST', as: BRAND, body: { value: 1 }, csrf: false })).status, 403);
});

test('@mentions: the colleague may then see, reply and react, gets one email, and can\'t resolve', async () => {
  assert.deepEqual(cleanMentions([OTHER.toUpperCase(), OTHER, 'x@gmail.com', BRAND, 'bad'], BRAND), [OTHER]);
  const a = await pin(VIEWER, 'Is this the right phone number?');
  assert.equal((await call(`feedback/${a.data.id}`, { as: OTHER })).status, 404);
  const c = await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: BRAND, body: { body: 'Colin, can you check this?', mentions: [OTHER, 'someone@example.com'] } });
  assert.equal(c.status, 200);
  assert.equal(c.data.item.mentions.length, 1);
  const seen = await call(`feedback/${a.data.id}`, { as: OTHER });
  assert.equal(seen.status, 200);
  assert.equal(seen.data.access.via, 'mention');
  assert.equal(seen.data.access.can_resolve, false);
  assert.deepEqual((await list(OTHER)).data.items.map((i) => i.id), [a.data.id]);
  assert.equal((await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Yes, it is right.' } })).status, 200);
  assert.equal((await call(`feedback/${a.data.id}/reaction`, { method: 'POST', as: OTHER, body: { value: 1 } })).status, 200);
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: OTHER, body: { status: 'done' } })).status, 403);
  // Mentioning again sends nothing new.
  await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: BRAND, body: { body: 'Thanks', mentions: [OTHER] } });
  const notices = env.DB.sqlite.prepare("SELECT recipient, kind, outcome FROM author_notices WHERE kind = 'mention'").all();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].recipient, OTHER);
  assert.ok(!sent.some((s) => s.url.includes('resend') && s.body.to[0] === OTHER), 'a mention waits 10 minutes');
  await flushNotices(env, { nowMs: Date.now() + MENTION_DELAY_MS + 1000 });
  const mail = sent.find((s) => s.url.includes('resend') && s.body.to[0] === OTHER);
  assert.ok(mail, 'the mentioned colleague got an email');
  assert.match(mail.body.subject, /mentioned you on Flyer option 1/);
  assert.match(mail.body.text, /\?comment=/);
});

test('mentions in a new comment; an internal note never mentions', async () => {
  const a = await call('feedback', { method: 'POST', as: VIEWER, body: { project: 'assets', asset: 'usedufly1', type: 'design', message: 'Bea, what do you think?',
    url: 'https://assets.overyondrdev.com/a/usedufly1', path: '/a/usedufly1', anchor: SPOT, mentions: [OTHER] } });
  assert.equal(a.status, 201);
  assert.equal((await call(`feedback/${a.data.id}`, { as: OTHER })).data.access.via, 'mention');
});

test('placing a general comment adds a spot once (author, brand team), never rewrites one', async () => {
  const g = await call('feedback', { method: 'POST', as: VIEWER, body: { project: 'assets', asset: 'usedufly1', type: 'idea', message: 'Overall I like it',
    url: 'https://assets.overyondrdev.com/a/usedufly1', path: '/a/usedufly1' } });
  const place = (as, anchor) => call(`feedback/${g.data.id}`, { method: 'PATCH', as, body: { anchor } });
  assert.equal((await place(OTHER, SPOT)).status, 404);
  assert.equal((await place(BRAND, { ...SPOT, surface: 'another-asset' })).status, 400);
  const ok = await place(BRAND, SPOT);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.item.anchor_text, 'Page 1, top-left (18%, 22%)');
  assert.equal(ok.data.item.message, 'Overall I like it');
  assert.equal((await place(BRAND, { ...SPOT, x: 0.9 })).status, 409);
});

test('carry forward adds a later version and keeps the anchor as it was left', async () => {
  const a = await pin(VIEWER, 'Footer too small');
  const r = await call(`feedback/${a.data.id}`, { method: 'PATCH', as: BRAND, body: { carry_to: 'v_new2' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.item.carried, ['v_new2']);
  assert.deepEqual(r.data.item.anchor, SPOT);
  assert.deepEqual((await list(BRAND)).data.items[0].carried, ['v_new2']);
  assert.deepEqual(carryList('["a"]', 'a'), ['a']);
  assert.deepEqual(carryList('nope', 'b', 'b'), []);
  assert.equal((await call(`feedback/${a.data.id}`, { method: 'PATCH', as: BRAND, body: { carry_to: '<x>' } })).status, 400);
});

test('shapes: an arrow and a freehand highlight are stored with the spot', async () => {
  const arrow = cleanAnchor({ ...SPOT, shape: 'arrow', x2: 0.4, y2: 0.5 });
  assert.equal(arrow.shape, 'arrow');
  assert.equal(describeAnchor(arrow), 'Page 1, arrow to top-left (18%, 22%)');
  const pen = cleanAnchor({ ...SPOT, shape: 'pen', points: Array.from({ length: 120 }, (_, i) => [0.1 + i / 1000, 0.2]) });
  assert.equal(pen.points.length, 80);
  assert.equal(cleanAnchor({ ...SPOT, shape: 'pen', points: [[0.1, 0.1]] }).shape, undefined);
  assert.equal(cleanAnchor({ ...SPOT, w: 0.1, h: 0.1, shape: 'arrow', x2: 0.5, y2: 0.5 }).shape, undefined, 'an area is not an arrow too');
  const r = await pin(VIEWER, 'This arrow', arrow);
  assert.equal((await call(`feedback/${r.data.id}`)).data.item.anchor.shape, 'arrow');
});

test('review state: everyone reads it, only the brand team sets it; the digest is for those who see everything', async () => {
  assert.equal(cleanReview({ state: 'nope' }).error.length > 0, true);
  await pin(VIEWER, 'Headline too close');
  await pin(OTHER, 'Colour too dark', { ...SPOT, page: 2 });
  const q = 'reviews?project=assets&asset=usedufly1';
  assert.deepEqual((await call(q, { as: VIEWER })).data, { review: null, can_set: false });
  const set = (as, body) => call('reviews', { method: 'POST', as, body: { project: 'assets', asset: 'usedufly1', ...body } });
  assert.equal((await set(VIEWER, { state: 'approved' })).status, 403);
  assert.equal((await set(BRAND, { state: 'maybe' })).status, 400);
  const r = await set(BRAND, { state: 'changes_requested', summary: 'Headline spacing and the colour of page 2.', version: 'v_abc123' });
  assert.equal(r.status, 200);
  assert.equal(r.data.review.label, 'Changes requested');
  assert.equal(r.data.review.updated_by_name, 'Bea B.');
  const v = await list(VIEWER);
  assert.equal(v.data.review.state, 'changes_requested');
  assert.equal(v.data.review.updated_by_name, 'Bea B.');
  assert.equal(v.data.digest, null, 'regular users get no digest');
  const b = await list(BRAND);
  assert.equal(b.data.digest.open, 2);
  assert.match(b.data.digest.text, /^2 open: 1 on page 1, 1 on page 2/);
  const d = await call('reviews/digest', { method: 'POST', as: BRAND, body: { project: 'assets', asset: 'usedufly1' } });
  assert.equal(d.status, 200);
  assert.equal(d.data.digest.open, 2);
  assert.equal(d.data.digest.ai, null, 'no AI binding in tests: counts only');
  assert.equal((await call('reviews/digest', { method: 'POST', as: VIEWER, body: { project: 'assets', asset: 'usedufly1' } })).status, 403);
  const act = env.DB.sqlite.prepare("SELECT detail FROM activity WHERE action = 'review_state'").get();
  assert.match(act.detail, /changes_requested/);
});

test('the digest: counts by page and kind, open questions, and an AI line without names or emails', async () => {
  const items = [
    { status: 'new', type: 'design', anchor: { page: 1 } },
    { status: 'new', type: 'design', anchor: { page: 1 } },
    { status: 'new', type: 'content', anchor: { page: 2 }, awaiting_author: true },
    { status: 'done', type: 'design', anchor: { page: 2 } },
    { status: 'new', type: 'idea', anchor: null },
  ];
  const d = countDigest(items);
  assert.equal(d.open, 4);
  assert.equal(d.resolved, 1);
  assert.equal(d.text, '4 open: 2 on page 1, 1 on page 2, 1 on the whole asset · 2 changes, 1 wording, 1 idea · 1 question waiting for an answer');
  let prompt = '';
  env.AI = { async run(_m, o) { prompt = o.messages[0].content; return { response: '3 about the headline, 1 about colour' }; } };
  await pin(VIEWER, 'Email me at val.viewer@overyondr.com about the headline');
  await pin(OTHER, 'Headline font', { ...SPOT, page: 2 });
  const r = await call('reviews/digest', { method: 'POST', as: BRAND, body: { project: 'assets', asset: 'usedufly1' } });
  assert.equal(r.data.digest.ai, '3 about the headline, 1 about colour');
  assert.doesNotMatch(prompt, /overyondr\.com|Val|Colin/);
});

test('resolving your own is for comments on a portal\'s asset; other feedback stays with the admins', async () => {
  const g = await call('feedback', { method: 'POST', as: VIEWER, body: { project: 'v2', type: 'idea', message: 'A site idea', url: 'https://v2.overyondrdev.com/', path: '/' } });
  assert.equal((await call(`feedback/${g.data.id}`, { method: 'PATCH', as: VIEWER, body: { status: 'done' } })).status, 400);
});
