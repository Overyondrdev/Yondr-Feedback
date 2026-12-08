// Review rounds (src/rounds.js; README "Asset review" → "Review rounds"), the daily digest and "due soon" reminders (src/notify.js),
// owner's second review of the asset review, 8 Dec 2026.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { resetPortalCache } from '../src/portals.js';
import { resetNameCache } from '../src/people.js';
import { approvalProblem, cleanDue, inRound, remindDue, roundCounts } from '../src/rounds.js';
import { composeDigest, flushNotices } from '../src/notify.js';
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



const review = (as, body, sub = '') => call(`reviews${sub ? '/' + sub : ''}`, { method: 'POST', as, body: { project: 'assets', asset: 'usedufly1', ...body } });
const rounds = async (as = BRAND) => (await list(as)).data.rounds;

test('rounds: round 1 from the first review state; a newer version opens round 2 and closes round 1 with its outcome', async () => {
  await pin(VIEWER, 'v1 comment');
  assert.deepEqual(await rounds(), []);
  await review(BRAND, { state: 'changes_requested', version: 'v_abc123' });
  let r = await rounds();
  assert.equal(r.length, 1);
  assert.equal(r[0].number, 1);
  assert.equal(r[0].state, 'changes_requested');
  assert.equal(r[0].counts.total, 1);
  await review(BRAND, { state: 'in_review', version: 'v_def456' });
  r = await rounds();
  assert.deepEqual(r.map((x) => [x.number, x.version, x.state, x.outcome, x.current]), [[1, 'v_abc123', 'changes_requested', 'changes_requested', false], [2, 'v_def456', 'in_review', null, true]]);
  assert.ok(r[0].closed_at);
  // The v1 comment belongs to round 1; a comment on v2 to round 2.
  await pin(OTHER, 'v2 comment', { ...SPOT, version: 'v_def456' });
  r = await rounds();
  assert.equal(r[0].counts.total, 1);
  assert.equal(r[1].counts.total, 1);
});

test('an asset reviewed before rounds existed gets its round 1 from the stored review (nothing rewritten)', async () => {
  await pin(VIEWER, 'x');
  await review(BRAND, { state: 'approved', version: 'v_abc123' });
  env.DB.sqlite.prepare('DELETE FROM review_rounds').run(); // as if written before rounds existed
  const before = env.DB.sqlite.prepare('SELECT * FROM asset_reviews').get();
  const r = await rounds();
  assert.equal(r.length, 1);
  assert.equal(r[0].state, 'approved');
  assert.equal(r[0].version, 'v_abc123');
  assert.deepEqual(env.DB.sqlite.prepare('SELECT * FROM asset_reviews').get(), before);
});

test('reviewers: the brand team names them (no emails in the API), each decides for themselves; "require approval" holds Approved back', async () => {
  await pin(VIEWER, 'x');
  await review(BRAND, { state: 'in_review', version: 'v_abc123' });
  assert.equal((await review(OTHER, { add: [VIEWER] }, 'round')).status, 403);
  assert.equal((await review(BRAND, { add: [VIEWER, OTHER], due_at: '2026-12-11', require_reviewers: true }, 'round')).status, 200);
  assert.equal((await review(BRAND, { due_at: 'Friday' }, 'round')).status, 400);
  let r = (await rounds())[0];
  assert.equal(r.due_at, '2026-12-11');
  assert.equal(r.require_reviewers, true);
  assert.deepEqual(r.reviewers.map((x) => [x.name, x.decision, x.comments]), [['Val V.', 'pending', 1], ['Colin C.', 'pending', 0]]);
  assert.doesNotMatch(JSON.stringify(await list(OTHER)), /@overyondr\.com/);
  // Not named: no decision.
  assert.equal((await review(ASSET_OWNER, { decision: 'approved' }, 'decision')).status, 403);
  assert.equal((await review(VIEWER, { decision: 'maybe' }, 'decision')).status, 400);
  assert.equal((await review(VIEWER, { decision: 'approved' }, 'decision')).status, 200);
  // Approved waits for every named reviewer.
  const held = await review(BRAND, { state: 'approved', version: 'v_abc123' });
  assert.equal(held.status, 409);
  assert.match(held.data.error, /1 still has to/);
  assert.equal((await review(OTHER, { decision: 'approved' }, 'decision')).status, 200);
  assert.equal((await review(BRAND, { state: 'approved', version: 'v_abc123' })).status, 200);
  r = (await rounds(VIEWER))[0];
  assert.equal(r.decided, 2);
  assert.equal(r.reviewers.find((x) => x.me).name, 'You');
  // Remove a reviewer by id.
  assert.equal((await review(BRAND, { remove: [r.reviewers[1].id] }, 'round')).status, 200);
  assert.equal((await rounds())[0].reviewers.length, 1);
});

test('publish closes the round as Published; Reopen review starts the next round', async () => {
  await pin(VIEWER, 'x');
  await review(BRAND, { state: 'approved', version: 'v_abc123' });
  assert.equal((await review(ASSET_OWNER, { version: 'v_abc123', force: true }, 'publish')).status, 200);
  let r = await rounds();
  assert.deepEqual(r.map((x) => [x.number, x.state, x.outcome]), [[1, 'published', 'published']]);
  assert.equal((await review(ASSET_OWNER, { decision: 'approved' }, 'decision')).status, 409);
  assert.equal((await review(ASSET_OWNER, { version: 'v_def456' }, 'reopen')).status, 200);
  r = await rounds();
  assert.deepEqual(r.map((x) => [x.number, x.state, x.version]), [[1, 'published', 'v_abc123'], [2, 'in_review', 'v_def456']]);
});

test('pure rules: due dates, which round a comment belongs to, counts, the approval rule', () => {
  assert.equal(cleanDue('2026-12-11'), '2026-12-11');
  assert.equal(cleanDue(''), null);
  assert.equal(cleanDue('11/12/2026'), undefined);
  const round = { version: 'v2' };
  assert.equal(inRound({ anchor: { version: 'v2' } }, round, false), true);
  assert.equal(inRound({ anchor: { version: 'v1' }, carried: ['v2'] }, round, false), true);
  assert.equal(inRound({ anchor: { version: 'v1' } }, round, true), false);
  assert.equal(inRound({ anchor: null }, round, true), true);
  assert.deepEqual(roundCounts([{ anchor: { version: 'v2' }, status: 'new', awaiting_author: true }, { anchor: { version: 'v2' }, status: 'done' }], round, true),
    { total: 2, open: 1, resolved: 1, questions: 1 });
  assert.equal(approvalProblem({ require_reviewers: 0 }, [{ decision: 'pending' }], { state: 'approved' }), null);
  assert.equal(approvalProblem({ require_reviewers: 1, version: 'v2' }, [{ decision: 'approved' }], { state: 'approved', version: 'v2' }), null);
  assert.equal(approvalProblem({ require_reviewers: 1, version: 'v2' }, [{ decision: 'pending' }], { state: 'approved', version: 'v3' }), null, 'a new version starts a new round');
  assert.equal(approvalProblem({ require_reviewers: 1 }, [{ decision: 'changes_requested' }], { state: 'approved' })[0], 409);
});

test('daily digest: one email a day with every comment\'s news, instead of one per comment', async () => {
  const a = await pin(VIEWER, 'First point');
  const b = await pin(VIEWER, 'Second point');
  assert.equal((await call('me', { method: 'PATCH', as: VIEWER, body: { digest: true } })).data.digest, true);
  sent.length = 0;
  await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply one' } });
  await call(`feedback/${b.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply two' } });
  await flushNotices(env);
  assert.equal(sent.filter((m) => m.url.includes('resend') && m.body.to[0] === VIEWER).length, 0, 'the digest gathers first');
  await flushNotices(env, { nowMs: Date.now() + 7 * 3600_000 });
  const mails = sent.filter((m) => m.url.includes('resend') && m.body.to[0] === VIEWER);
  assert.equal(mails.length, 1, 'one digest');
  assert.match(mails[0].body.subject, /daily feedback digest: 2 updates on 2 comments/);
  assert.match(mails[0].body.text, /Reply one[\s\S]*Reply two/);
  // The next news waits for tomorrow.
  await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply three' } });
  await flushNotices(env, { nowMs: Date.now() + 14 * 3600_000 });
  assert.equal(sent.filter((m) => m.url.includes('resend') && m.body.to[0] === VIEWER).length, 1, 'one a day');
  await flushNotices(env, { nowMs: Date.now() + 32 * 3600_000 });
  assert.equal(sent.filter((m) => m.url.includes('resend') && m.body.to[0] === VIEWER).length, 2);
  assert.match(composeDigest([{ item: { message: 'm', asset_label: 'Flyer' }, notices: [{ kind: 'status', detail: { from: 'new', to: 'done' }, created_at: 'x' }] }]).text, /Status: New → Done/);
});

test('"due soon": one reminder to named reviewers still pending, the day before the due date', async () => {
  await pin(VIEWER, 'x');
  await review(BRAND, { state: 'in_review', version: 'v_abc123' });
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await review(BRAND, { add: [VIEWER, OTHER], due_at: tomorrow }, 'round');
  await review(OTHER, { decision: 'approved' }, 'decision');
  sent.length = 0;
  assert.equal(await remindDue(env), 1);
  assert.equal(await remindDue(env), 0, 'once');
  const m = sent.find((x) => x.url.includes('resend'));
  assert.deepEqual(m.body.to, [VIEWER]);
  assert.match(m.body.subject, /Review due tomorrow: Flyer option 1/);
});
