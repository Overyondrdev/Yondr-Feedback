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

test('composeEmail: an ask names the item and what is needed; what else waited comes along; why, one button, settings; no addresses', () => {
  const item = { id: 7, author_email: STAFF, project: 'v1', title: 'Menu broken', message: 'x', url: 'https://v1.overyondrdev.com/about', page_title: 'About' };
  const m = composeEmail(item, [
    { kind: 'status', detail: { from: 'new', to: 'reviewing' }, created_at: 't1' },
    { kind: 'comment', detail: { body: 'Which browser?', by: 'team', question: true, actor: ADMIN }, created_at: 't2' },
    { kind: 'comment', detail: { body: 'Looking at it', by: 'yondr-ops' }, created_at: 't3' },
  ], { names: { [ADMIN]: 'Ben A.' }, settings: `${BASE}/email` });
  assert.equal(m.subject, 'Please answer: a question about your feedback #7 “Menu broken”');
  assert.match(m.text, /Ben A\. asked you a question/);
  assert.match(m.text, /Which browser\?/);
  assert.match(m.text, /Status: New → In review/);
  assert.match(m.text, /Yondr Ops \(automatic\) replied/);
  assert.match(m.text, /Answer the question: https:\/\/v1\.overyondrdev\.com\/about/);
  assert.match(m.text, /You're getting this because Ben A\. asked you a question/);
  assert.match(m.text, /Email settings: https:\/\/feedback\.overyondrdev\.com\/email/);
  assert.doesNotMatch(m.text, /@overyondr\.com/);
  assert.equal((m.html.match(/<a href=/g) || []).length, 2, 'one button and the settings link');
  assert.match(m.html, />Answer the question</);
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
test('a status change and a reply stay in the app; a question emails the author right away, and so does the next one', async () => {
  await setup();
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Thanks, looking at it' } });
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Only us', internal: true } });
  assert.equal(mails.length, 0, 'updates need nothing from the author');
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM author_notices WHERE outcome = 'bell'").get().n, 2);
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Can you tell us which browser?', kind: 'question' } });
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [STAFF]);
  assert.match(mails[0].from, /feedback@overyondrdev\.com/);
  assert.match(mails[0].subject, /^Please answer: a question about your feedback #\d+/);
  assert.equal(mails[0].reply_to, ADMIN, 'Reply-To the person who asked');
  assert.deepEqual(mails[0].headers, { 'List-Unsubscribe': `<${BASE}/email>` }, 'an ask: the link opens the settings, no one-click');
  assert.doesNotMatch(mails[0].text, /Only us/, 'internal notes never go out');
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'And which page?', kind: 'question' } });
  assert.equal(mails.length, 2, 'an ask is never held back by the hourly limit');
  assert.match(mails[1].text, /which page/);
});

test('the author’s own changes and replies are not emailed', async () => {
  await setup();
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: STAFF, body: { message: 'Edited' } });
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: STAFF, body: { body: 'More detail' } });
  assert.equal(mails.length, 0);
});

test('Email settings: the rule as defaults; every choice can be set; asks never off; the older bodies still work', async () => {
  await setup();
  const me = await call('me');
  assert.equal(me.data.email_me, true, 'on by default');
  assert.equal(me.data.emails_on, true);
  assert.equal(me.data.page_visibility, 'own');
  const s0 = me.data.email_settings;
  assert.deepEqual([s0.asks, s0.mentions, s0.other, s0.hour, s0.day, s0.working_days, s0.timezone, s0.url], ['now', 'now', 'off', '09:00', 1, true, 'America/New_York', `${BASE}/email`]);
  assert.deepEqual(s0.choices.mentions, ['now', 'hourly', 'daily', 'weekly', 'off']);
  const off = await call('me', { method: 'PATCH', body: { email_me: false } });
  assert.equal(off.data.email_me, false);
  assert.equal(off.data.email_settings.mentions, 'off');
  assert.equal((await call('me', { method: 'PATCH', body: { email_me: 'no' } })).status, 400);
  assert.equal((await call('me', { method: 'PATCH', body: { asks: 'off' } })).status, 400, 'asks can\'t be turned off');
  assert.equal((await call('me', { method: 'PATCH', body: { hour: '03:00' } })).status, 400, 'outside 8:00–18:00');
  assert.equal((await call('me', { method: 'PATCH', body: { day: 9 } })).status, 400);
  assert.equal((await call('me', { method: 'PATCH', body: { other: 'hourly' } })).status, 400, 'no hourly roundup for everything else');
  const all = await call('me', { method: 'PATCH', body: { asks: 'twice', mentions: 'weekly', other: 'daily', hour: '16:00', day: 3, working_days: false } });
  assert.deepEqual([all.data.email_settings.asks, all.data.email_settings.mentions, all.data.email_settings.other, all.data.email_settings.hour, all.data.email_settings.day, all.data.email_settings.working_days],
    ['twice', 'weekly', 'daily', '16:00', 3, false]);
  assert.equal(all.data.digest, true);
  // Older bodies: { summary } and { digest }.
  assert.equal((await call('me', { method: 'PATCH', body: { summary: null } })).data.email_settings.other, 'off');
  const sum = await call('me', { method: 'PATCH', body: { summary: '14:00' } });
  assert.deepEqual([sum.data.email_settings.other, sum.data.email_settings.hour], ['daily', '14:00']);
  assert.equal((await call('me', { method: 'PATCH', body: { digest: true } })).data.email_settings.hour, '14:00', 'keeps the hour they picked');
  await call('me', { method: 'PATCH', body: { asks: 'now', mentions: false } });
  const { data } = await newItem();
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Which browser?', kind: 'question' } });
  assert.equal(mails.length, 1, 'a question still arrives with mentions off');
});

test('an old "Email me" off and "Daily digest" on carry over without rewriting the row', async () => {
  await setup();
  env.DB.sqlite.prepare("INSERT INTO notify_prefs (email, email_me, digest, updated_at) VALUES (?, 0, 1, 'x')").run(STAFF);
  const me = await call('me');
  assert.equal(me.data.email_settings.mentions, 'off');
  assert.equal(me.data.email_settings.other, 'daily');
  assert.equal(me.data.email_settings.hour, '09:00');
  const row = env.DB.sqlite.prepare('SELECT mentions_mode, other_mode, roundup_hour FROM notify_prefs WHERE email = ?').get(STAFF);
  assert.deepEqual({ ...row }, { mentions_mode: null, other_mode: null, roundup_hour: null }, 'read-time mapping only');
});

// ------------------------------------------------------------------ Yondr Ops → feedback
const opsCall = (body, { token = TOKEN, origin = 'https://ops.overyondrdev.com', csrf = true } = {}) => call('/api/ops/autofix', {
  method: 'POST', as: null, body, headers: { 'x-ops-token': token, origin, ...(csrf ? {} : { 'x-yondr-feedback': '' }) } });

test('Ops: a verified fix sets the item to Done with a public comment, once; the author sees it in the app', async () => {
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
  assert.equal(mails.length, 0, 'news, not an ask: the author sees it under My feedback');
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM author_notices WHERE feedback_id = ? AND outcome = 'bell'").get(data.id).n, 2);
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

test('an email being sent right now counts for the hour: a mention waits for it', async () => {
  await setup();
  const { data } = await newItem();
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 11 * 60_000).toISOString();
  env.DB.sqlite.prepare("INSERT INTO mentions (feedback_id, email, by_email, created_at) VALUES (?, ?, ?, ?)").run(data.id, OTHER, ADMIN, old);
  env.DB.sqlite.prepare("INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at, sent_at, outcome) VALUES (?, ?, 'mention', '{\"body\":\"x\"}', ?, ?, 'sending')").run(data.id, OTHER, now, now);
  env.DB.sqlite.prepare("INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at) VALUES (?, ?, 'mention', '{\"body\":\"hi\"}', ?)").run(data.id, OTHER, old);
  const r = await flushNotices(env);
  assert.equal(r.sent, 0);
  assert.equal(r.waiting, 1);
  assert.equal(mails.length, 0);
});
