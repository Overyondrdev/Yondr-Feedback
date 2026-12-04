// Emails to authors (src/notify.js), Yondr Ops → feedback (src/opsync.js), settings and "On this page" (src/settings.js,
// src/api.js pageFeedback), through the Worker's fetch handler with an in-memory D1.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { composeEmail, flushNotices, isNews, WINDOW_MS } from '../src/notify.js';
import { opsEffect, validOpsEvent } from '../src/opsync.js';
import { resetNameCache, shortName } from '../src/people.js';
import { validSetting } from '../src/settings.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';
const ADMIN = 'ben.admin@overyondr.com';
const STAFF = 'cy.staff@overyondr.com';
const OTHER = 'dee.new@overyondr.com';
const ORIGIN = 'https://v1.overyondrdev.com';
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

let env;
let mails;
let waits;
const ctx = { waitUntil: (p) => waits.push(p) };
beforeEach((t) => {
  resetSchemaCache();
  resetNameCache();
  mails = [];
  waits = [];
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com',
    RESEND_API_KEY: 're_test', OPS_INGEST_TOKEN: TOKEN,
    DIRECTORY: { get: async (k) => (k === 'directory:v1' ? { people: [{ name: 'Dee Newton', email: OTHER }, { name: 'Cy Staffer', email: STAFF }] } : null) } };
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === 'https://api.resend.com/emails') { mails.push(JSON.parse(init.body)); return new Response('{"id":"x"}'); }
    return new Response('{}', { status: 201 }); // ops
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
const newItem = (as = STAFF, extra = {}) => call('feedback', { method: 'POST', as, body: { project: 'v1', type: 'bug', message: 'The menu does not open', title: 'Menu broken',
  url: 'https://v1.overyondrdev.com/about', path: '/about', pageTitle: 'About', ...extra } });

// ------------------------------------------------------------------ pure rules
test('isNews: only someone else’s status change or public reply', () => {
  const item = { id: 1, author_email: STAFF };
  assert.equal(isNews(item, ADMIN, 'status', { from: 'new', to: 'done' }), true);
  assert.equal(isNews(item, STAFF, 'status', { from: 'new', to: 'done' }), false, 'own change');
  assert.equal(isNews(item, ADMIN, 'status', { from: 'done', to: 'done' }), false);
  assert.equal(isNews(item, ADMIN, 'comment', { body: 'hi', internal: true }), false, 'internal note');
  assert.equal(isNews(item, 'yondr-ops', 'comment', { body: 'Fixed' }), true);
  assert.equal(isNews({ id: 2, author_email: 'nobody' }, ADMIN, 'status', { from: 'new', to: 'done' }), false);
});

test('composeEmail: one digest, net status change, replies, how to turn it off; no other addresses', () => {
  const item = { id: 7, author_email: STAFF, project: 'v1', title: 'Menu broken', message: 'x', url: 'https://v1.overyondrdev.com/about', page_title: 'About' };
  const m = composeEmail(item, [
    { kind: 'status', detail: { from: 'new', to: 'reviewing' }, created_at: 't1' },
    { kind: 'comment', detail: { body: 'Looking at it', by: 'team' }, created_at: 't2' },
    { kind: 'status', detail: { from: 'reviewing', to: 'done' }, created_at: 't3' },
  ]);
  assert.equal(m.subject, 'Updates on your feedback #7');
  assert.match(m.text, /Status: New → Done/);
  assert.match(m.text, /The team replied/);
  assert.match(m.text, /Looking at it/);
  assert.match(m.text, /turn it off/);
  assert.match(m.text, /https:\/\/v1\.overyondrdev\.com\/about/);
  assert.doesNotMatch(m.text, /@overyondr\.com/);
  assert.equal(composeEmail(item, [{ kind: 'status', detail: { from: 'new', to: 'done' } }]).subject, 'Your feedback #7 is now Done');
  assert.equal(composeEmail(item, [{ kind: 'comment', detail: { body: 'x', by: 'yondr-ops' } }]).subject, 'New reply on your feedback #7');
  assert.match(composeEmail(item, [{ kind: 'comment', detail: { body: 'x', by: 'yondr-ops' } }]).text, /Yondr Ops \(automatic\)/);
});

test('opsEffect: verified → Done; reverted/rejected → In review; Won’t do is kept with an internal note', () => {
  assert.deepEqual(opsEffect({ status: 'agreed' }, 'verified', { liveSince: '2026-12-03T14:05:00Z', autofixId: 4 }).status, 'done');
  assert.match(opsEffect({ status: 'agreed' }, 'verified', { liveSince: '2026-12-03T14:05:00Z' }).comment, /^Fixed automatically — live since 3 Dec 2026, 14:05 UTC/);
  assert.equal(opsEffect({ status: 'done' }, 'verified', {}).status, null);
  assert.equal(opsEffect({ status: 'done' }, 'reverted', {}).status, 'reviewing');
  assert.equal(opsEffect({ status: 'new' }, 'rejected', {}).status, 'reviewing');
  const w = opsEffect({ status: 'wont_do' }, 'verified', { autofixId: 4 });
  assert.equal(w.status, null);
  assert.equal(w.internal, true);
  assert.equal(validOpsEvent({ feedback_id: 1, autofix_id: 2, event: 'merged' }).error, 'event must be one of: verified, reverted, rejected, progress, validity.');
  assert.ok(validOpsEvent({ feedback_id: 1, autofix_id: 2, event: 'verified', live_since: '2026-12-03T00:00:00Z' }).event);
});

test('shortName and settings validation', () => {
  assert.equal(shortName('Dee Newton'), 'Dee N.');
  assert.equal(shortName(''), 'A colleague');
  assert.equal(validSetting('page_visibility', 'everyone').error, 'page_visibility must be one of: own, staff.');
  assert.deepEqual(validSetting('page_visibility', 'staff'), { key: 'page_visibility', value: 'staff' });
});

// ------------------------------------------------------------------ emails to authors
test('a reply and a status change by an admin email the author once; more news within the hour waits', async () => {
  await setup();
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [STAFF]);
  assert.match(mails[0].from, /feedback@overyondrdev\.com/);
  assert.match(mails[0].subject, /now In review/);
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Can you tell us which browser?' } });
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Only us', internal: true } });
  assert.equal(mails.length, 1, 'the second email waits for the hour');
  const r = await flushNotices(env, { nowMs: Date.now() + WINDOW_MS + 1000 });
  assert.equal(r.sent, 1);
  assert.equal(mails.length, 2);
  assert.match(mails[1].text, /which browser/);
  assert.doesNotMatch(mails[1].text, /Only us/, 'internal notes never go out');
});

test('the author’s own changes and replies are not emailed', async () => {
  await setup();
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: STAFF, body: { message: 'Edited' } });
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: STAFF, body: { body: 'More detail' } });
  assert.equal(mails.length, 0);
});

test('"Email me about my feedback" off: nothing is sent; GET/PATCH me carry the choice', async () => {
  await setup();
  const me = await call('me');
  assert.equal(me.data.email_me, true, 'on by default');
  assert.equal(me.data.emails_on, true);
  assert.equal(me.data.page_visibility, 'own');
  const off = await call('me', { method: 'PATCH', body: { email_me: false } });
  assert.equal(off.data.email_me, false);
  assert.equal((await call('me', { method: 'PATCH', body: { email_me: 'no' } })).status, 400);
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'done' } });
  assert.equal(mails.length, 0);
  const row = env.DB.sqlite.prepare('SELECT outcome FROM author_notices').get();
  assert.equal(row.outcome, 'off');
});

test('without RESEND_API_KEY nothing is queued or sent', async () => {
  delete env.RESEND_API_KEY;
  await setup();
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'done' } });
  assert.equal(mails.length, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM author_notices').get().n, 0);
  assert.equal((await call('me')).data.emails_on, false);
});

// ------------------------------------------------------------------ Yondr Ops → feedback
const opsCall = (body, { token = TOKEN, origin = 'https://ops.overyondrdev.com', csrf = true } = {}) => call('/api/ops/autofix', {
  method: 'POST', as: null, body, headers: { 'x-ops-token': token, origin, ...(csrf ? {} : { 'x-yondr-feedback': '' }) } });

test('Ops: a verified fix sets the item to Done with a public comment, once; the author is emailed', async () => {
  await setup();
  const { data } = await newItem();
  const r = await opsCall({ feedback_id: data.id, autofix_id: 12, event: 'verified', live_since: '2026-12-03T14:05:00Z' });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'done');
  const d = await call(`feedback/${data.id}`);
  assert.equal(d.data.item.status, 'done');
  assert.equal(d.data.comments.length, 1);
  assert.equal(d.data.comments[0].author_email, 'yondr-ops');
  assert.match(d.data.comments[0].body, /Fixed automatically — live since 3 Dec 2026, 14:05 UTC/);
  assert.equal(mails.length, 1, 'one email with the status and the comment');
  assert.match(mails[0].text, /Status: New → Done/);
  assert.match(mails[0].text, /Yondr Ops \(automatic\)/);
  const again = await opsCall({ feedback_id: data.id, autofix_id: 12, event: 'verified' });
  assert.equal(again.data.duplicate, true);
  const act = env.DB.sqlite.prepare("SELECT actor FROM activity WHERE action = 'ops_autofix'").all();
  assert.equal(act.length, 1);
  assert.equal(act[0].actor, 'yondr-ops');
});

test('Ops: reverted goes back to In review; Won’t do stays with an internal note; Ops changes are not reported back', async () => {
  await setup();
  const { data } = await newItem();
  let reported = 0;
  const f = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (String(url).startsWith('https://ops.')) reported++; return f(url, init); };
  await opsCall({ feedback_id: data.id, autofix_id: 3, event: 'verified' });
  await opsCall({ feedback_id: data.id, autofix_id: 3, event: 'reverted' });
  assert.equal((await call(`feedback/${data.id}`)).data.item.status, 'reviewing');
  assert.equal(reported, 0, 'no loop back to Ops');
  await call(`feedback/${data.id}`, { method: 'PATCH', as: OWNER, body: { status: 'wont_do' } });
  await opsCall({ feedback_id: data.id, autofix_id: 4, event: 'verified' });
  const d = await call(`feedback/${data.id}`, { as: ADMIN });
  assert.equal(d.data.item.status, 'wont_do');
  assert.equal(d.data.comments.at(-1).internal, 1);
});

test('Ops routes: wrong token 401, missing CSRF header or foreign origin 403, unknown item 404, no sign-in cookie needed', async () => {
  await setup();
  assert.equal((await opsCall({ feedback_id: 1, autofix_id: 1, event: 'verified' }, { token: 'nope' })).status, 401);
  const noCsrf = await worker.fetch(new Request(BASE + '/api/ops/autofix', { method: 'POST', headers: { 'x-ops-token': TOKEN, origin: 'https://ops.overyondrdev.com', 'content-type': 'application/json' }, body: '{}' }), env, ctx);
  assert.equal(noCsrf.status, 403);
  assert.equal((await opsCall({ feedback_id: 1, autofix_id: 1, event: 'verified' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await opsCall({ feedback_id: 999, autofix_id: 1, event: 'verified' })).status, 404);
  assert.equal((await opsCall({ feedback_id: 1, autofix_id: 1, event: 'nope' })).status, 422);
  const flush = await call('/api/ops/notify', { method: 'POST', as: null, headers: { 'x-ops-token': TOKEN, origin: 'https://ops.overyondrdev.com' } });
  assert.equal(flush.status, 200);
  assert.equal(flush.data.ok, true);
  delete env.OPS_INGEST_TOKEN;
  assert.equal((await opsCall({ feedback_id: 1, autofix_id: 1, event: 'verified' })).status, 401, 'no token configured = closed');
});

// ------------------------------------------------------------------ settings and "On this page"
test('settings: admins read, only owners change; logged', async () => {
  await setup();
  assert.equal((await call('settings')).status, 403, 'staff');
  assert.equal((await call('settings', { as: ADMIN })).data.settings.page_visibility, 'own');
  assert.equal((await call('settings', { method: 'PATCH', as: ADMIN, body: { page_visibility: 'staff' } })).status, 403);
  assert.equal((await call('settings', { method: 'PATCH', as: OWNER, body: { page_visibility: 'all' } })).status, 400);
  const ok = await call('settings', { method: 'PATCH', as: OWNER, body: { page_visibility: 'staff' } });
  assert.equal(ok.data.settings.page_visibility, 'staff');
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM activity WHERE action = 'setting_changed'").get().n, 1);
});

test('"On this page": off by default; when on, others’ items with names (no emails) and +1 only', async () => {
  await setup();
  const { data } = await newItem(OTHER);
  await newItem(OTHER, { path: '/elsewhere', url: 'https://v1.overyondrdev.com/elsewhere' });
  const off = await call('feedback/page?project=v1&path=%2Fabout');
  assert.deepEqual(off.data, { enabled: false, items: [] });
  assert.equal((await call(`feedback/${data.id}/vote`, { method: 'POST', body: { value: 1 } })).status, 404, 'no voting on others’ items while off');
  await call('settings', { method: 'PATCH', as: OWNER, body: { page_visibility: 'staff' } });
  const on = await call('feedback/page?project=v1&path=%2Fabout');
  assert.equal(on.data.enabled, true);
  assert.equal(on.data.items.length, 1);
  assert.equal(on.data.items[0].author_name, 'Dee N.');
  assert.equal(on.data.items[0].mine, false);
  assert.doesNotMatch(JSON.stringify(on.data), /@/, 'no email addresses');
  assert.equal(on.data.items[0].assignee, undefined);
  const v = await call(`feedback/${data.id}/vote`, { method: 'POST', body: { value: 1 } });
  assert.deepEqual(v.data, { score: 1, my_vote: 1 });
  const down = await call(`feedback/${data.id}/vote`, { method: 'POST', body: { value: -1 } });
  assert.deepEqual(down.data, { score: 0, my_vote: 0 }, '−1 is not offered: it takes the +1 back');
  assert.equal((await call(`feedback/${data.id}`)).status, 404, 'details, screenshots and comments stay private');
});

test('an email being sent right now counts for the hour: a second flush waits', async () => {
  await setup();
  const { data } = await newItem();
  const now = new Date().toISOString();
  env.DB.sqlite.prepare("INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at, sent_at, outcome) VALUES (?, ?, 'status', '{\"from\":\"new\",\"to\":\"reviewing\"}', ?, ?, 'sending')").run(data.id, STAFF, now, now);
  env.DB.sqlite.prepare("INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at) VALUES (?, ?, 'comment', '{\"body\":\"hi\"}', ?)").run(data.id, STAFF, now);
  const r = await flushNotices(env);
  assert.equal(r.sent, 0);
  assert.equal(r.waiting, 1);
  assert.equal(mails.length, 0);
});
