// Owner decisions (src/decisions.js, src/decide.js): Implement / Deny / Later / Reject / Reopen are owners only, the
// status transitions, the authors' emails, the Later reminder date, Implement's questions with Yondr Ops (mocked), its
// progress, and the "Still valid?" check (fixed leaves review, changed stays flagged, nothing deleted).
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { decisionEffect, validDecision } from '../src/decisions.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';
const ADMIN = 'ben.admin@overyondr.com';
const STAFF = 'cy.staff@overyondr.com';
const ORIGIN = 'https://v2.overyondrdev.com';
const BASE = 'https://feedback.overyondrdev.com';
const TOKEN = 'x'.repeat(40);

const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

let env, mails, waits, ops, opsAnswer;
const ctx = { waitUntil: (p) => waits.push(p) };
beforeEach((t) => {
  resetSchemaCache();
  mails = []; waits = []; ops = [];
  opsAnswer = () => ({ ok: true });
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', RESEND_API_KEY: 're_test', OPS_INGEST_TOKEN: TOKEN };
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === 'https://api.resend.com/emails') { mails.push(JSON.parse(init.body)); return new Response('{"id":"x"}'); }
    const body = init.body ? JSON.parse(init.body) : null;
    ops.push({ path: new URL(String(url)).pathname, body });
    return Response.json(opsAnswer(new URL(String(url)).pathname, body));
  };
  t.after(() => { globalThis.fetch = orig; });
});

async function call(path, { method = 'GET', as = STAFF, body, headers = {} } = {}) {
  const h = { origin: ORIGIN, ...headers };
  if (as) h.cookie = `yondr_session=${await session(as)}`;
  if (method !== 'GET') h['x-yondr-feedback'] = '1';
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(BASE + (path.startsWith('/') ? path : '/api/' + path), { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  await Promise.all(waits.splice(0));
  return { status: res.status, data };
}
async function setup() {
  await call('me');
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'x'), (?, 'admin', 'x')").run(OWNER, ADMIN);
}
async function newItem(over = {}) {
  const r = await call('feedback', { method: 'POST', body: { project: 'v2', type: 'design', message: 'The team section on /about looks a bit off, can we make it nicer?',
    url: 'https://v2.overyondrdev.com/about', path: '/about', pageTitle: 'About', context: { section: { heading: 'Our team', trail: ['About', 'Our team'] } }, ...over } });
  ops.length = 0;
  return r.data.id;
}
const decide = (id, body, as = OWNER) => call(`feedback/${id}/decision`, { method: 'POST', as, body });
const item = async (id) => (await call(`feedback/${id}`, { as: OWNER })).data;

test('pure: validation and effects', () => {
  const today = '2026-12-04';
  assert.match(validDecision({ action: 'nope' }, { today }).error, /action/);
  assert.match(validDecision({ action: 'later', remind_on: '2026-12-01' }, { today }).error, /from today/);
  assert.match(validDecision({ action: 'later', remind_on: '04/12/2026' }, { today }).error, /YYYY-MM-DD/);
  assert.match(validDecision({ action: 'reject' }, { today }).error, /Choose why/);
  assert.equal(validDecision({ action: 'later', remind_on: '2026-12-11' }, { today }).decision.remind_on, '2026-12-11');
  const deny = decisionEffect({}, { action: 'deny', reason: null }, { by: OWNER, now: 'x' });
  assert.equal(deny.status, 'wont_do');
  assert.match(deny.reply, /decided not to go ahead/);
  const dup = decisionEffect({}, { action: 'reject', category: 'duplicate', duplicate_of: 3 }, { by: OWNER, now: 'x' });
  assert.match(dup.reply, /following it up there \(see #3\)\./);
});

test('owners only: admins and staff get 403 for every decision, and can\'t set those statuses by hand', async () => {
  await setup();
  const id = await newItem();
  for (const body of [{ action: 'implement' }, { action: 'deny' }, { action: 'later' }, { action: 'reject', category: 'spam' }]) {
    assert.equal((await decide(id, body, ADMIN)).status, 403, `admin ${body.action}`);
    assert.equal((await decide(id, body, STAFF)).status, 403, `staff ${body.action}`);
  }
  for (const status of ['wont_do', 'later', 'rejected', 'already_fixed']) assert.equal((await call(`feedback/${id}`, { method: 'PATCH', as: ADMIN, body: { status } })).status, 403);
  assert.equal((await call(`feedback/${id}`, { method: 'PATCH', as: OWNER, body: { status: 'implementing' } })).status, 400, 'Implementing only through Implement');
  assert.equal((await call(`feedback/${id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } })).status, 200, 'other statuses as before');
  assert.equal((await decide(id, { action: 'deny' }, OWNER)).status, 200);
  const noCsrf = await worker.fetch(new Request(`${BASE}/api/feedback/${id}/decision`, { method: 'POST', headers: { origin: ORIGIN, cookie: `yondr_session=${await session(OWNER)}`, 'content-type': 'application/json' }, body: '{"action":"reopen"}' }), env, ctx);
  assert.equal(noCsrf.status, 403, 'CSRF unchanged');
});

test('deny: Denied with the owner\'s reason as a reply; in the app, not an email (the email rule); logged', async () => {
  await setup();
  const id = await newItem();
  const r = await decide(id, { action: 'deny', reason: 'We’re keeping the current layout for launch, but thank you!' });
  assert.equal(r.data.item.status, 'wont_do');
  assert.equal(r.data.item.decided_by, OWNER);
  const reply = r.data.comments.at(-1);
  assert.deepEqual([reply.internal, reply.body], [0, 'We’re keeping the current layout for launch, but thank you!']);
  assert.ok(r.data.activity.some((a) => a.action === 'decided' && a.detail.decision === 'deny'));
  // A status update needs nothing from the author: the app (My feedback) and their daily summary, if they chose one.
  assert.equal(mails.length, 0);
  const notes = env.DB.sqlite.prepare('SELECT kind, outcome, recipient FROM author_notices WHERE feedback_id = ? ORDER BY id').all(id);
  assert.deepEqual(notes.map((n) => [n.kind, n.outcome, n.recipient]), [['status', 'bell', STAFF], ['comment', 'bell', STAFF]]);
});

test('later: parked with the reminder date, out of the open list, no email; reopen brings it back', async () => {
  await setup();
  const id = await newItem();
  const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const r = await decide(id, { action: 'later', remind_on: soon, note: 'After launch' });
  assert.equal(r.data.item.status, 'later');
  assert.equal(r.data.item.remind_on, soon);
  assert.equal(r.data.comments.at(-1).internal, 1);
  assert.match(r.data.comments.at(-1).body, new RegExp(`Parked until ${soon}\\. After launch`));
  assert.equal(mails.length, 0, 'Later sends nothing');
  const open = await call('feedback?scope=all&status=new,reviewing,agreed,planned', { as: OWNER });
  assert.ok(!open.data.items.some((i) => i.id === id));
  assert.equal(ops.filter((o) => o.path === '/api/autofix/feedback').at(-1).body.status, 'later', 'Ops hears it is parked (stops a waiting fix)');
  const back = await decide(id, { action: 'reopen' });
  assert.deepEqual([back.data.item.status, back.data.item.remind_on], ['new', null]);
  assert.equal(mails.length, 0, 'reopening from Later is quiet too');
  assert.equal((await decide(id, { action: 'reopen' })).status, 409);
});

test('reject: a category, a kind reply for the author, the note stays with the team', async () => {
  await setup();
  const first = await newItem();
  const id = await newItem({ message: 'Same as the other one about the team section.' });
  assert.equal((await decide(id, { action: 'reject', category: 'duplicate', duplicate_of: id })).status, 400, 'not a duplicate of itself');
  const r = await decide(id, { action: 'reject', category: 'duplicate', duplicate_of: first, note: 'Merged into the first one.' });
  assert.deepEqual([r.data.item.status, r.data.item.reject_category, r.data.item.duplicate_of], ['rejected', 'duplicate', first]);
  const pub = r.data.comments.find((c) => !c.internal);
  assert.match(pub.body, new RegExp(`Someone has already raised the same thing.*see #${first}`));
  assert.equal(r.data.comments.find((c) => c.internal).body, 'Merged into the first one.');
  assert.equal(mails.length, 0, 'a status update: the app only');
  const notes = env.DB.sqlite.prepare('SELECT detail FROM author_notices WHERE feedback_id = ?').all(id);
  assert.ok(notes.length >= 1);
  assert.ok(notes.every((n) => !/Merged into/.test(n.detail)), 'internal notes never reach the author');
  const staffView = await call(`feedback/${id}`);
  assert.ok(!staffView.data.comments.some((c) => c.internal));
});

test('implement: Ops asks questions → shown on the item, nothing else changes; answers go back with the questions; then it builds', async () => {
  await setup();
  const id = await newItem();
  opsAnswer = (path, b) => (b.answers.length ? { ok: true, state: 'building', autofix_id: 41, issue_url: 'https://github.com/Overyondrdev/overyondr-website-v2/issues/9',
    estimate: { usd: 2, line: 'About $2.00 (most runs cost less).' }, validity: { result: 'still_valid', summary: 'Nothing changed.', evidence: [], checked_at: '2026-12-04T10:00:00Z' } }
    : { ok: true, state: 'questions', round: 1, interpretation: 'Tidy up the team section.', message: 'A few quick questions.',
      questions: [{ id: 'q1', text: 'What looks off?', options: ['Photo sizes', 'Spacing'] }], estimate: { usd: 2, line: 'About $2.00 (most runs cost less).' } });
  const q = await decide(id, { action: 'implement' });
  assert.equal(q.status, 200);
  assert.equal(q.data.item.status, 'new', 'no status change while questions are open');
  assert.equal(q.data.item.implement_state, 'questions');
  assert.equal(q.data.item.implement.questions[0].text, 'What looks off?');
  const sent = ops.at(-1);
  assert.equal(sent.path, '/api/autofix/implement');
  assert.equal(sent.body.section.heading, 'Our team');
  assert.ok(!JSON.stringify(sent.body).includes(STAFF), 'no personal data to Ops');
  assert.equal(sent.body.author_email, undefined);
  const b = await decide(id, { action: 'implement', answers: [{ id: 'q1', answer: 'Photo sizes' }], confirmed: true });
  assert.deepEqual(ops.at(-1).body.answers, [{ question: 'What looks off?', answer: 'Photo sizes' }]);
  assert.equal(ops.at(-1).body.round, 1);
  assert.equal(ops.at(-1).body.confirmed, true);
  assert.deepEqual([b.data.item.status, b.data.item.implement_state], ['implementing', 'building']);
  assert.equal(b.data.item.validity.result, 'still_valid', 'the check result is kept on the item');
  assert.equal(mails.length, 0, 'starting to build is not news for the author');
});

test('implement: progress from Ops; failed → Planned with a note; verified → Done "built automatically"', async () => {
  await setup();
  const id = await newItem();
  opsAnswer = () => ({ ok: true, state: 'queued', autofix_id: 41 });
  await decide(id, { action: 'implement' });
  const ev = (body) => call('/api/ops/autofix', { method: 'POST', as: null, body: { feedback_id: id, autofix_id: 41, ...body }, headers: { 'x-ops-token': TOKEN, origin: 'https://ops.overyondrdev.com' } });
  assert.equal((await ev({ event: 'progress', state: 'building' })).status, 200);
  assert.equal((await ev({ event: 'progress', state: 'awaiting_approval', pr_url: 'https://github.com/Overyondrdev/overyondr-website-v2/pull/5' })).status, 200);
  let d = await item(id);
  assert.deepEqual([d.item.status, d.item.implement_state, d.item.implement.pr_url], ['implementing', 'awaiting_approval', 'https://github.com/Overyondrdev/overyondr-website-v2/pull/5']);
  assert.equal((await ev({ event: 'progress', state: 'nope' })).status, 422);
  await ev({ event: 'verified', live_since: '2026-12-04T12:00:00Z' });
  d = await item(id);
  assert.deepEqual([d.item.status, d.item.implement_state], ['done', 'live']);
  assert.match(d.comments.at(-1).body, /built automatically and live since 4 Dec 2026/);
  // One source: the stored implement_json.state moves with implement_state (it stayed "publishing", 7 Dec 2026).
  const raw = async (fid) => JSON.parse((await env.DB.prepare('SELECT implement_json FROM feedback WHERE id = ?').bind(fid).first()).implement_json);
  assert.equal((await raw(id)).state, 'live');
  assert.equal(d.item.implement.state, 'live');
  assert.equal((await ev({ event: 'progress', state: 'live' })).status, 200, 'Ops confirming live is accepted');
  const id2 = await newItem({ message: 'Another clear request about the footer links colour on the about page' });
  opsAnswer = () => ({ ok: true, state: 'building', autofix_id: 42 });
  await decide(id2, { action: 'implement' });
  await call('/api/ops/autofix', { method: 'POST', as: null, body: { feedback_id: id2, autofix_id: 42, event: 'progress', state: 'failed', message: 'needs a human: too big' }, headers: { 'x-ops-token': TOKEN, origin: 'https://ops.overyondrdev.com' } });
  d = await item(id2);
  assert.deepEqual([d.item.status, d.item.implement_state], ['planned', 'failed']);
  assert.match(d.comments.at(-1).body, /couldn’t do this one: needs a human: too big/);
  assert.equal(d.comments.at(-1).internal, 1);
});

test('implement: send it to the team; Ops unreachable is a calm error', async () => {
  await setup();
  const id = await newItem();
  opsAnswer = (p, b) => (b.mode === 'team' ? { ok: true, state: 'with_team', issue_url: 'https://github.com/Overyondrdev/overyondr-website-v2/issues/7' } : { ok: true, state: 'forbidden', message: 'This needs a change the automatic builder can’t make (sign-in). Send it to the team instead?' });
  const f = await decide(id, { action: 'implement' });
  assert.equal(f.data.item.implement_state, 'forbidden');
  const t = await decide(id, { action: 'implement', mode: 'team', reason: 'forbidden' });
  assert.equal(ops.at(-1).body.mode, 'team');
  assert.equal(ops.at(-1).body.reason, 'forbidden');
  assert.deepEqual([t.data.item.status, t.data.item.implement_state], ['planned', 'with_team']);
  delete env.OPS_INGEST_TOKEN;
  const id2 = await newItem();
  const r = await decide(id2, { action: 'implement' });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /Deny, Later and Reject still work/);
});

test('still valid? fixed → Already fixed with evidence, the author thanked; changed → stays, flagged; nothing deleted', async () => {
  await setup();
  const id = await newItem();
  const id2 = await newItem({ message: 'The second heading on the about page has a typo.' });
  const before = env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback').get().n;
  opsAnswer = () => ({ ok: true, result: 'fixed', summary: 'The heading now reads “Our team”; changed in #12 on 28 Nov.', evidence: ['1 change since 2026-11-20.'], checked_at: '2026-12-04T10:00:00Z',
    commits: [{ sha: 'abc1234', date: '2026-11-28', message: 'Fix heading', url: 'https://github.com/Overyondrdev/overyondr-website-v2/commit/abc' }] });
  assert.equal((await call(`feedback/${id}/check`, { method: 'POST', as: STAFF })).status, 403, 'staff can\'t run it');
  const r = await call(`feedback/${id}/check`, { method: 'POST', as: ADMIN });
  assert.equal(r.status, 200);
  assert.equal(r.data.item.status, 'already_fixed');
  assert.equal(r.data.item.validity.result, 'fixed');
  assert.match(r.data.item.validity.summary, /now reads/);
  assert.equal(r.data.item.validity.checked_at, '2026-12-04T10:00:00Z');
  assert.match(r.data.comments.at(-1).body, /^This was already fixed\. Thanks!/);
  assert.equal(mails.length, 0, 'thanked in the app (and the daily summary), not by email');
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM author_notices WHERE feedback_id = ? AND outcome = 'bell'").get(id).n, 2);
  const filtered = await call('feedback?scope=all&status=already_fixed', { as: OWNER });
  assert.deepEqual(filtered.data.items.map((i) => i.id), [id], 'shown under its own filter');
  assert.equal((await decide(id, { action: 'reopen' })).data.item.status, 'new', 'the owner can reopen it if the check was wrong');
  opsAnswer = () => ({ ok: true, result: 'changed', summary: 'The about page was redesigned.', evidence: [], checked_at: '2026-12-04T10:00:00Z' });
  const c = await call(`feedback/${id2}/check`, { method: 'POST', as: OWNER });
  assert.deepEqual([c.data.item.status, c.data.item.validity_state], ['new', 'changed']);
  // Ops' daily check uses the same rule.
  opsAnswer = () => ({ ok: true });
  const daily = await call('/api/ops/autofix', { method: 'POST', as: null, body: { feedback_id: id2, event: 'validity', validity: { result: 'fixed', summary: 'Gone.', evidence: [], checked_at: '2026-12-05T03:20:00Z' } },
    headers: { 'x-ops-token': TOKEN, origin: 'https://ops.overyondrdev.com' } });
  assert.equal(daily.status, 200);
  assert.equal((await item(id2)).item.status, 'already_fixed');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, before, 'nothing deleted');
});

test('implement: the check said fixed → Already fixed, no build; changed → the owner may implement anyway', async () => {
  await setup();
  const id = await newItem();
  opsAnswer = (p, b) => (b.validity_ack ? { ok: true, state: 'building', autofix_id: 5 }
    : { ok: true, state: 'changed', message: 'The about page was redesigned. Implement anyway?', validity: { result: 'changed', summary: 'The about page was redesigned.', evidence: [], checked_at: '2026-12-04T10:00:00Z' } });
  const c = await decide(id, { action: 'implement' });
  assert.deepEqual([c.data.item.status, c.data.item.implement_state, c.data.item.validity_state], ['new', 'changed', 'changed']);
  const a = await decide(id, { action: 'implement', validity_ack: true });
  assert.equal(ops.at(-1).body.validity_ack, true);
  assert.equal(a.data.item.status, 'implementing');
  const id2 = await newItem();
  opsAnswer = () => ({ ok: true, state: 'already_fixed', message: 'This looks already fixed.', validity: { result: 'fixed', summary: 'Fixed in #3.', evidence: [], checked_at: '2026-12-04T10:00:00Z' } });
  const f = await decide(id2, { action: 'implement' });
  assert.equal(f.data.item.status, 'already_fixed');
});

test('implement: a stale implement_json.state is healed by Ops confirming live; live never makes an item live by itself', async () => {
  await setup();
  const id = await newItem();
  opsAnswer = () => ({ ok: true, state: 'queued', autofix_id: 70 });
  await decide(id, { action: 'implement' });
  const ev = (body) => call('/api/ops/autofix', { method: 'POST', as: null, body: { feedback_id: id, autofix_id: 70, ...body }, headers: { 'x-ops-token': TOKEN, origin: 'https://ops.overyondrdev.com' } });
  const raw = async () => JSON.parse((await env.DB.prepare('SELECT implement_json FROM feedback WHERE id = ?').bind(id).first()).implement_json);
  await ev({ event: 'progress', state: 'publishing' });
  // Ops says live before the verified event: nothing changes.
  const early = await ev({ event: 'progress', state: 'live' });
  assert.equal(early.data.ignored, true);
  let d = await item(id);
  assert.deepEqual([d.item.status, d.item.implement_state], ['implementing', 'publishing']);
  // The state before the fix (item 86): implement_state live, implement_json.state still publishing.
  await env.DB.prepare("UPDATE feedback SET status = 'done', implement_state = 'live' WHERE id = ?").bind(id).run();
  assert.equal((await raw()).state, 'publishing');
  d = await item(id);
  assert.equal(d.item.implement.state, 'live', 'the API shows the one source even before healing');
  const r = await ev({ event: 'progress', state: 'live' });
  assert.equal(r.status, 200);
  assert.equal(r.data.duplicate, true);
  assert.equal((await raw()).state, 'live', 'healed');
  assert.equal((await raw()).autofix_id, 70, 'the rest of implement_json is kept');
  d = await item(id);
  assert.equal(d.item.status, 'done');
});
