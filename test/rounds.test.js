// Review rounds (src/rounds.js; README "Asset review" → "Review rounds"), the daily digest and "due soon" reminders (src/notify.js),
// owner's second review of the asset review, 8 Dec 2026.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { resetPortalCache } from '../src/portals.js';
import { resetNameCache } from '../src/people.js';
import { approvalProblem, cleanDue, inRound, remindDue, roundCounts } from '../src/rounds.js';
import { composeDigest, eastern, flushNotices } from '../src/notify.js';

/** The next working day at hour:00 Eastern from now (reminders and summaries only go out then). */
function workingAt(hour, fromMs = Date.now()) {
  let ms = fromMs - (fromMs % 900_000) + 900_000;
  for (let i = 0; i < 2000; i++, ms += 900_000) { const e = eastern(ms); if (e.weekday >= 1 && e.weekday <= 5 && e.hour === hour && e.minute === 0) return ms; }
  throw new Error('no working hour found');
}
const tick = () => new Promise((r) => setTimeout(r, 10));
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

test('daily summary: off by default; one email at the chosen time on a working day, never empty; the older "digest" maps to 9:00', async (t) => {
  // A fixed working-day morning (Tuesday 15 Dec 2026, 07:00 Eastern): sends also run during requests at "now", so after
  // 9:00 Eastern the summary would go out early (24 Dec 2026). Restored after this test.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T12:00:00Z') });
  const a = await pin(VIEWER, 'First point');
  const b = await pin(VIEWER, 'Second point');
  sent.length = 0;
  // Off by default: replies go to the app only.
  await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply zero' } });
  assert.equal(env.DB.sqlite.prepare("SELECT outcome FROM author_notices WHERE recipient = ?").get(VIEWER).outcome, 'bell');
  assert.equal((await call('me', { method: 'PATCH', as: VIEWER, body: { digest: true } })).data.email_settings.summary, '09:00', 'the older digest = a daily roundup at 9:00');
  await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply one' } });
  await call(`feedback/${b.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply two' } });
  const mailsTo = () => sent.filter((m) => m.url.includes('resend') && m.body.to[0] === VIEWER);
  const at8 = workingAt(8);
  await flushNotices(env, { nowMs: at8 });
  assert.equal(mailsTo().length, 0, 'before 9:00: waits');
  const at9 = at8 + 3_600_000 + 60_000;
  await flushNotices(env, { nowMs: at9 });
  assert.equal(mailsTo().length, 1, 'one summary');
  const m = mailsTo()[0].body;
  assert.match(m.subject, /^Your daily feedback roundup: 2 updates on 2 items/);
  assert.match(m.text, /Reply one[\s\S]*Reply two/);
  assert.doesNotMatch(m.text, /Reply zero/, 'what was already in the app before the summary was chosen');
  assert.match(m.headers['List-Unsubscribe'], /^<https:\/\/feedback\.overyondrdev\.com\/unsubscribe\?t=/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  // The next news waits for the next working day's summary; an empty day sends nothing.
  await call(`feedback/${a.data.id}/comments`, { method: 'POST', as: OTHER, body: { body: 'Reply three' } });
  await flushNotices(env, { nowMs: at9 + 3_600_000 });
  assert.equal(mailsTo().length, 1, 'one a day');
  const next9 = workingAt(9, at9 + 3_600_000) + 60_000;
  await flushNotices(env, { nowMs: next9 });
  assert.equal(mailsTo().length, 2);
  await flushNotices(env, { nowMs: workingAt(9, next9 + 3_600_000) + 60_000 });
  assert.equal(mailsTo().length, 2, 'empty summaries are never sent');
  assert.match(composeDigest([{ item: { message: 'm', asset_label: 'Flyer' }, notices: [{ kind: 'status', detail: { from: 'new', to: 'done' }, created_at: 'x' }] }]).text, /Status: New → Done/);
});

test('a named reviewer is asked once, right away (never the person adding themselves); "due soon" in working hours counts as a reminder', async () => {
  await pin(VIEWER, 'x');
  await review(BRAND, { state: 'in_review', version: 'v_abc123' });
  sent.length = 0;
  const at10 = workingAt(10);
  const due = new Date(at10 + 86_400_000).toISOString().slice(0, 10);
  await review(BRAND, { add: [VIEWER, OTHER, BRAND], due_at: due }, 'round');
  await tick();
  const asks = sent.filter((x) => x.url.includes('resend'));
  assert.deepEqual(asks.map((x) => x.body.to[0]).sort(), [OTHER, VIEWER].sort(), 'not to Bea, who added herself');
  assert.match(asks[0].body.subject, /^Please review: Flyer option 1 \(round 1\)/);
  assert.equal(asks[0].body.reply_to, BRAND);
  assert.deepEqual(asks[0].body.headers, { 'List-Unsubscribe': '<https://feedback.overyondrdev.com/email>' });
  // Removing and adding again is the same ask: never twice.
  const r = (await rounds())[0];
  await review(BRAND, { remove: [r.reviewers.find((x) => x.name === 'Colin C.').id] }, 'round');
  await review(BRAND, { add: [OTHER] }, 'round');
  await tick();
  assert.equal(sent.filter((x) => x.url.includes('resend') && x.body.to[0] === OTHER).length, 1);
  await review(OTHER, { decision: 'approved' }, 'decision');
  await review(BRAND, { decision: 'approved' }, 'decision');
  sent.length = 0;
  // Sunday: nothing. A working day: Val (still pending) gets "due soon", once.
  const sunday = (() => { let ms = at10; while (eastern(ms).weekday !== 0) ms += 3_600_000; return ms; })();
  assert.equal(await remindDue(env, sunday), 0, 'not outside working hours');
  assert.equal(await remindDue(env, at10), 1);
  assert.equal(await remindDue(env, at10), 0, 'once');
  const m = sent.find((x) => x.url.includes('resend'));
  assert.deepEqual(m.body.to, [VIEWER]);
  assert.match(m.body.subject, /Review due tomorrow: Flyer option 1/);
  assert.equal(env.DB.sqlite.prepare("SELECT reminders FROM email_asks WHERE kind = 'review' AND recipient = ?").get(VIEWER).reminders, 1, 'counts towards the two reminders');
});
