// The email rule (overyondr-website-v1 handbook 06 "Emails to people"; src/notify.js, README "Emails to people"): one
// test per rule, through the Worker's fetch handler with an in-memory D1 and a fake Resend.
import test, { beforeEach, mock } from 'node:test';

// One fixed moment for every test here (24 Dec 2026: the rules depend on the time of day and the weekday, and sends also
// run during requests at "now", so these tests failed in the evening, Eastern time). Tuesday 15 Dec 2026, 08:00 Eastern:
// before the 9:00 slot and the 10:00 roundups. The clock moves only when a test says so.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T13:00:00Z') });
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { resetNameCache } from '../src/people.js';
import { hubSummary } from '../src/hub.js';
import {
  classOf, composeMentions, eastern, flushNotices, inWorkingHours, linkToken, MENTION_DAILY_CAP, MENTION_DELAY_MS, prefsFrom, readToken, remindAsks,
  WINDOW_MS, workingDaysSince, roundupDue, askSlot, cleanPrefs,
} from '../src/notify.js';
import { requestReview } from '../src/notify.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';
const ADMIN = 'ben.admin@overyondr.com';
const STAFF = 'cy.staff@overyondr.com';
const OTHER = 'dee.new@overyondr.com';
const ORIGIN = 'https://v1.overyondrdev.com';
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

let env; let mails; let waits;
const ctx = { waitUntil: (p) => waits.push(p) };
beforeEach((t) => {
  resetSchemaCache();
  resetNameCache();
  mails = []; waits = [];
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', RESEND_API_KEY: 're_test',
    DIRECTORY: { get: async (k) => (k === 'directory:v1' ? { people: [{ name: 'Dee Newton', email: OTHER }, { name: 'Cy Staffer', email: STAFF }, { name: 'Ben Admin', email: ADMIN }] } : null) } };
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === 'https://api.resend.com/emails') { mails.push(JSON.parse(init.body)); return new Response('{"id":"x"}'); }
    return new Response('{}', { status: 201 });
  };
  t.after(() => { globalThis.fetch = orig; });
});

async function call(path, { method = 'GET', as = STAFF, body, headers = {}, raw = false } = {}) {
  const h = { origin: ORIGIN, ...headers };
  if (as) h.cookie = `yondr_session=${await session(as)}`;
  if (method !== 'GET' && !raw) h['x-yondr-feedback'] = '1';
  if (body && !raw) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(BASE + (path.startsWith('/') ? path : '/api/' + path), { method, headers: h, body: body ? (raw ? body : JSON.stringify(body)) : undefined }), env, ctx);
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  await Promise.all(waits.splice(0));
  return { status: res.status, data, res };
}
async function setup() {
  await call('me');
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'x'), (?, 'admin', 'x')").run(OWNER, ADMIN);
}
const newItem = (as = STAFF, extra = {}) => call('feedback', { method: 'POST', as, body: { project: 'v1', type: 'bug', message: 'The menu does not open', title: 'Menu broken',
  url: 'https://v1.overyondrdev.com/about', path: '/about', pageTitle: 'About', ...extra } });
const ask = (id, body = 'Which browser?') => call(`feedback/${id}/comments`, { method: 'POST', as: ADMIN, body: { body, kind: 'question' } });
const mention = (id, who = OTHER, as = ADMIN) => call(`feedback/${id}/comments`, { method: 'POST', as, body: { body: `Have a look, ${who.split('.')[0]}`, mentions: [who] } });
const to = (email) => mails.filter((m) => m.to[0] === email);
/** The next working day at hour:00 Eastern after fromMs. */
function workingAt(hour, fromMs = Date.now()) {
  let ms = fromMs - (fromMs % 900_000) + 900_000;
  for (let i = 0; i < 3000; i++, ms += 900_000) { const e = eastern(ms); if (e.weekday >= 1 && e.weekday <= 5 && e.hour === hour && e.minute === 0) return ms; }
  throw new Error('no working hour');
}

// ------------------------------------------------------------------ pure rules
test('classes: asks, mentions, everything else', () => {
  assert.equal(classOf('comment', { question: true }), 'ask');
  assert.equal(classOf('assigned'), 'ask');
  assert.equal(classOf('mention'), 'mention');
  assert.equal(classOf('comment', {}), 'other');
  assert.equal(classOf('status'), 'other');
  assert.equal(classOf('overdue'), 'other');
  const d = prefsFrom(null);
  assert.deepEqual([d.asks, d.mentions, d.other, d.hour, d.day, d.working_days], ['now', 'now', 'off', '09:00', 1, true], 'the defaults are the rule');
  assert.equal(prefsFrom({ email_me: 0 }).mentions, 'off', 'the older opt-out carries over');
  assert.equal(prefsFrom({ email_me: 0, mentions_mode: 'hourly' }).mentions, 'hourly', 'a new choice wins');
  assert.equal(prefsFrom({ digest: 1 }).other, 'daily');
  assert.equal(prefsFrom({ digest: 1 }).summary, '09:00');
  assert.equal(prefsFrom({ digest: 1, other_mode: 'off' }).other, 'off');
});

test('working days and hours: Eastern time, Monday to Friday, 8:00–18:00', () => {
  // Monday 15 Dec 2026, 14:00 UTC = 9:00 EST.
  const mon9 = Date.parse('2026-12-14T14:00:00Z');
  assert.equal(eastern(mon9).hm, '09:00');
  assert.equal(inWorkingHours(mon9), true);
  assert.equal(inWorkingHours(Date.parse('2026-12-14T12:30:00Z')), false, '7:30 Eastern');
  assert.equal(inWorkingHours(Date.parse('2026-12-14T23:00:00Z')), false, '18:00 Eastern');
  assert.equal(inWorkingHours(Date.parse('2026-12-19T16:00:00Z')), false, 'Saturday');
  assert.equal(workingDaysSince('2026-12-11T15:00:00Z', mon9), 1, 'Friday → Monday is one working day');
  assert.equal(workingDaysSince('2026-12-14T15:00:00Z', Date.parse('2026-12-16T15:00:00Z')), 2);
  assert.equal(workingDaysSince('2026-12-14T15:00:00Z', Date.parse('2026-12-21T15:00:00Z')), 5);
});

// ------------------------------------------------------------------ limits
test('never an email about your own action', async () => {
  await setup();
  const { data } = await newItem(ADMIN);
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'Me again', kind: 'question' } });
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  await call(`feedback/${data.id}/assign`, { method: 'POST', as: ADMIN, body: { email: ADMIN } });
  await mention(data.id, ADMIN, ADMIN);
  await flushNotices(env, { nowMs: Date.now() + 2 * WINDOW_MS });
  assert.equal(mails.length, 0);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM author_notices').get().n, 0, 'not even in the app');
});

test('an ask goes right away, can\'t be switched off and is never held by the hourly limit; the same ask never twice', async () => {
  await setup();
  await call('me', { method: 'PATCH', body: { mentions: false, summary: null } });
  const { data } = await newItem();
  await ask(data.id);
  assert.equal(to(STAFF).length, 1, 'right away, whatever the settings');
  // An update within the hour waits (the app, no summary chosen)…
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  assert.equal(to(STAFF).length, 1);
  // …but an ask is never held back by the hourly limit (handbook PR #148), even right after an email about the item.
  await ask(data.id, 'And the page?');
  assert.equal(to(STAFF).length, 2, 'the second ask goes right away');
  assert.match(to(STAFF)[1].text, /And the page\?/);
  // Another item is another email.
  const b = await newItem();
  await ask(b.data.id);
  assert.equal(to(STAFF).length, 3);
  // The same assignment again is the same ask: never twice.
  env.DB.sqlite.prepare("UPDATE feedback SET project = 'assets', site = 'assets', asset = 'x1' WHERE id = ?").run(data.id);
  const assign = (email) => call(`feedback/${data.id}/assign`, { method: 'POST', as: ADMIN, body: { email } });
  const before = to(OTHER).length;
  await assign(OTHER);
  await assign(null);
  await assign(OTHER);
  await flushNotices(env, { nowMs: Date.now() + 3 * WINDOW_MS });
  assert.equal(to(OTHER).length - before, 1);
  // A mention is not an ask: on an item that emailed Dee within the hour, it waits for the hour.
  const t0 = Date.now(); // the assignment email just went out
  await mention(data.id, OTHER, ADMIN);
  await flushNotices(env, { nowMs: t0 + 11 * 60_000 });
  assert.equal(to(OTHER).length - before, 1, 'the mention waits for the hour');
  await flushNotices(env, { nowMs: t0 + WINDOW_MS + 60_000 });
  assert.equal(to(OTHER).length - before, 2);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM email_asks WHERE kind = 'assigned'").get().n, 1);
});

test('mentions wait 10 minutes; three or more become one email; can be switched off', async () => {
  await setup();
  const items = [];
  for (let i = 0; i < 3; i++) items.push((await newItem()).data.id);
  await mention(items[0]);
  await flushNotices(env, { nowMs: Date.now() + MENTION_DELAY_MS - 30_000 });
  assert.equal(to(OTHER).length, 0, 'not before 10 minutes');
  await mention(items[1]);
  await mention(items[2]);
  await flushNotices(env, { nowMs: Date.now() + MENTION_DELAY_MS + 30_000 });
  assert.equal(to(OTHER).length, 1, 'three mentions → one email');
  const m = to(OTHER)[0];
  assert.match(m.subject, /^3 mentions for you/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(m.headers['List-Unsubscribe'], /^<https:\/\/feedback\.overyondrdev\.com\/unsubscribe\?t=[\w.-]+>$/);
  assert.match(m.text, /Turn off mention emails: https:\/\/feedback\.overyondrdev\.com\/unsubscribe\?t=/);
  assert.match(m.text, /You're getting this because colleagues mentioned you/);
  // Switched off: the next mention stays in the app.
  await call('me', { method: 'PATCH', as: OTHER, body: { mentions: false } });
  const d = (await newItem()).data.id;
  await mention(d);
  await flushNotices(env, { nowMs: Date.now() + 2 * MENTION_DELAY_MS });
  assert.equal(to(OTHER).length, 1);
  assert.equal(env.DB.sqlite.prepare("SELECT outcome FROM author_notices WHERE feedback_id = ? AND kind = 'mention'").get(d).outcome, 'bell');
  assert.match(composeMentions([{ item: { id: 1, message: 'm', asset_label: 'Flyer' }, notices: [{ kind: 'mention', detail: { body: 'hi', by: 'Ben A.' }, created_at: 'x' }] }]).text, /Ben A\. \(x\): hi/);
});

test('at most 10 mention emails a person a day: the rest wait for the daily summary (or the app)', async () => {
  await setup();
  await call('me', { method: 'PATCH', as: OTHER, body: { summary: '17:00' } });
  // Ten mention emails already went out today.
  const today = new Date().toISOString();
  for (let i = 0; i < MENTION_DAILY_CAP; i++) {
    env.DB.sqlite.prepare("INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at, sent_at, outcome) VALUES (?, ?, 'mention', '{}', ?, ?, 'sent')")
      .run(900 + i, OTHER, today, new Date(Date.now() - 5 * 60_000 + i).toISOString());
  }
  const id = (await newItem()).data.id;
  await mention(id);
  await flushNotices(env, { nowMs: Date.now() + MENTION_DELAY_MS + 1000 });
  assert.equal(to(OTHER).length, 0);
  assert.equal(env.DB.sqlite.prepare("SELECT outcome FROM author_notices WHERE feedback_id = ? AND kind = 'mention'").get(id).outcome, 'summary');
});

test('everything else: the app only by default; with a summary chosen it waits for it', async () => {
  await setup();
  const { data } = await newItem();
  await call(`feedback/${data.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: ADMIN, body: { body: 'On it' } });
  await flushNotices(env, { nowMs: Date.now() + 5 * WINDOW_MS });
  assert.equal(mails.length, 0);
  assert.deepEqual(env.DB.sqlite.prepare('SELECT outcome FROM author_notices ORDER BY id').all().map((r) => r.outcome), ['bell', 'bell']);
});

test('reminders only for asks: after 2 and 5 working days, in working hours, at most two; then overdue and one note for the asker', async () => {
  await setup();
  const { data } = await newItem();
  await ask(data.id);
  // Pretend the question was asked last Monday morning.
  const monday = (() => { let ms = workingAt(10); while (eastern(ms).weekday !== 1) ms += 86_400_000; return ms; })();
  env.DB.sqlite.prepare('UPDATE email_asks SET asked_at = ?').run(new Date(monday).toISOString());
  env.DB.sqlite.prepare('UPDATE comments SET created_at = ?').run(new Date(monday).toISOString());
  const day = (n, hour = 10) => monday + n * 86_400_000 + (hour - 10) * 3_600_000;
  mails.length = 0;
  assert.equal(await remindAsks(env, day(1)), 0, 'Tuesday: 1 working day');
  assert.equal(await remindAsks(env, day(2, 6)), 0, 'Wednesday 6:00: outside working hours');
  assert.equal(await remindAsks(env, day(2)), 1, 'Wednesday: 2 working days');
  assert.equal(await remindAsks(env, day(2, 15)), 0, 'one a day at most');
  assert.match(mails[0].subject, /^Reminder: answer the question about your feedback #\d+/);
  assert.match(mails[0].text, /at most two/);
  assert.equal(mails[0].reply_to, ADMIN);
  assert.equal(await remindAsks(env, day(5)), 0, 'Saturday');
  assert.equal(await remindAsks(env, day(7)), 1, 'next Monday: 5 working days');
  assert.equal(await remindAsks(env, day(8)), 0, 'no third reminder');
  assert.equal(await remindAsks(env, day(9)), 0, 'Wednesday: overdue (7 working days)');
  assert.equal(mails.length, 2);
  const a = env.DB.sqlite.prepare('SELECT reminders, overdue_at FROM email_asks').get();
  assert.equal(a.reminders, 2);
  assert.ok(a.overdue_at);
  const note = env.DB.sqlite.prepare("SELECT recipient, outcome FROM author_notices WHERE kind = 'overdue'").all();
  assert.deepEqual(note.map((n) => n.recipient), [ADMIN], 'one note for the person who asked');
  await remindAsks(env, day(10));
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM author_notices WHERE kind = 'overdue'").get().n, 1, 'only once');
  // In the app: overdue for both.
  const hubAsker = await hubSummary(env, { email: ADMIN });
  assert.ok(hubAsker.needs_you.some((n) => n.kind === 'overdue_ask' && n.overdue));
  const hubAuthor = await hubSummary(env, { email: STAFF });
  assert.ok(hubAuthor.needs_you.some((n) => n.kind === 'question' && n.overdue));
  // The note is never an email: it goes to the app (no summary chosen).
  await flushNotices(env, { nowMs: day(10) });
  assert.equal(to(ADMIN).length, 0);
});

test('an answered question gets no reminder', async () => {
  await setup();
  const { data } = await newItem();
  await ask(data.id);
  env.DB.sqlite.prepare('UPDATE email_asks SET asked_at = ?').run(new Date(Date.now() - 10 * 86_400_000).toISOString());
  await call(`feedback/${data.id}/comments`, { method: 'POST', as: STAFF, body: { body: 'Firefox' } });
  mails.length = 0;
  assert.equal(await remindAsks(env, workingAt(10)), 0);
  assert.ok(env.DB.sqlite.prepare('SELECT done_at FROM email_asks').get().done_at);
});

// ------------------------------------------------------------------ one-click unsubscribe
test('one click: a signed link turns mentions off for that person only; GET only asks; a forged or altered link changes nothing', async () => {
  await setup();
  const t = await linkToken(env, OTHER, 'mentions');
  assert.deepEqual(await readToken(env, t), { email: OTHER, kind: 'mentions' });
  // No sign-in needed (mail apps call it without cookies). GET shows a button and changes nothing.
  const g = await call(`/unsubscribe?t=${encodeURIComponent(t)}`, { as: null });
  assert.equal(g.status, 200);
  assert.match(g.data, /Turn off mention emails/);
  assert.match(g.res.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await call('me', { as: OTHER })).data.email_settings.mentions, 'now');
  // RFC 8058: POST List-Unsubscribe=One-Click.
  const p = await call(`/unsubscribe?t=${encodeURIComponent(t)}`, { as: null, method: 'POST', raw: true, body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(p.status, 200);
  assert.equal((await call('me', { as: OTHER })).data.email_settings.mentions, 'off');
  assert.equal((await call('me', { as: STAFF })).data.email_settings.mentions, 'now', 'nobody else');
  // Altered: another person's address with this signature, another kind, a broken signature, another key.
  const [, kind, sig] = t.split('.');
  const forged = `${Buffer.from(STAFF).toString('base64url')}.${kind}.${sig}`;
  assert.equal(await readToken(env, forged), null);
  assert.equal((await call(`/unsubscribe?t=${encodeURIComponent(forged)}`, { as: null, method: 'POST', raw: true, body: 'x' })).status, 400);
  assert.equal(await readToken(env, t.replace('.mentions.', '.summary.')), null);
  assert.equal(await readToken(env, t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA')), null);
  assert.equal(await readToken({ ...env, RESEND_API_KEY: 're_other' }, t), null, 'a rotated key retires old links');
  assert.equal(await linkToken(env, OTHER, 'asks'), null, 'asks can\'t be turned off');
  assert.equal((await call('/unsubscribe', { as: null })).res.headers.get('location'), `${BASE}/email`, 'no token: Email settings');
  assert.equal((await call('/unsubscribe?t=nope', { as: null })).status, 400);
});

test('the Email settings page needs a sign-in; any signed-in person may open it', async () => {
  await setup();
  const out = await call('/email', { as: null });
  assert.equal(out.status, 302);
  const page = await call('/email', { as: STAFF });
  assert.equal(page.status, 200);
  assert.match(page.data, /Email settings/);
  assert.match(page.data, /\/email\.js\?v=/);
  // Your profile (owner, 20 Dec 2026: "my profile access should be through my profile picture in the bottom of the nav"):
  // the header (photo, name, email, role), then Email settings in place.
  assert.match(page.data, /<h1 id="pf-h">Your profile<\/h1>/);
  assert.match(page.data, /\/yondr-avatar\.js\?v=/);
  assert.ok(page.data.indexOf('id="profile"') < page.data.indexOf('id="email"'), 'the header comes first');
});

test('the admin’s profile picture at the foot of the sidebar opens Your profile (/email)', async () => {
  const { readFileSync } = await import('node:fs');
  const admin = readFileSync(new URL('../public/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /me: \{ email: S\.me\.email, name: S\.me\.name \|\| name\(S\.me\.email\), role: 'Feedback admin', href: '\/email' \}/);
});

// ------------------------------------------------------------------ each person's choices (handbook 06 "Email settings: each person chooses")
/** The next Monday at hour:00 Eastern after fromMs, plus days. */
function mondayAt(hour, days = 0, fromMs = Date.now()) {
  let ms = workingAt(hour, fromMs);
  while (eastern(ms).weekday !== 1) ms = workingAt(hour, ms + 3_600_000);
  return ms + days * 86_400_000;
}
// Pretend what is waiting happened at `ms`: the notices and the asks made just now (their reminders count working days
// from asked_at), so a test pinned to a coming Monday doesn't depend on today's weekday (24 Dec 2026).
const backdate = (ms) => {
  const at = new Date(ms).toISOString();
  env.DB.sqlite.prepare('UPDATE author_notices SET created_at = ? WHERE sent_at IS NULL').run(at);
  env.DB.sqlite.prepare('UPDATE email_asks SET asked_at = ? WHERE done_at IS NULL AND reminders = 0').run(at);
};
const setMe = (as, body) => call('me', { method: 'PATCH', as, body });

test('pure: roundup timing (daily, weekly, working days) and the twice-a-day slots', () => {
  const mon = mondayAt(9);
  const p = prefsFrom({ other_mode: 'daily', roundup_hour: '09:00' });
  assert.equal(roundupDue(p, 'daily', mon - 60_000), false, '8:59');
  assert.equal(roundupDue(p, 'daily', mon), true);
  assert.equal(roundupDue({ ...p, summary_sent_on: eastern(mon).date }, 'daily', mon + 3_600_000), false, 'once a day');
  assert.equal(roundupDue(p, 'daily', mon - 2 * 86_400_000), false, 'Saturday, working days only');
  assert.equal(roundupDue({ ...p, working_days: false }, 'daily', mon - 2 * 86_400_000), true, 'Saturday when working days are off');
  const w = prefsFrom({ other_mode: 'weekly', roundup_hour: '10:00', roundup_day: 3 });
  assert.equal(roundupDue(w, 'weekly', mon + 3_600_000), false, 'Monday');
  assert.equal(roundupDue(w, 'weekly', mon + 2 * 86_400_000 + 3_600_000), true, 'Wednesday 10:00');
  const sat = prefsFrom({ roundup_day: 6 });
  assert.equal(roundupDue(sat, 'weekly', mon), true, 'a Saturday roundup moves to Monday on working days');
  assert.equal(roundupDue({ ...sat, working_days: false }, 'weekly', mon - 2 * 86_400_000), true, '…and stays on Saturday without');
  assert.equal(askSlot(mon - 3_600_000), null, '8:00');
  assert.equal(askSlot(mon), `${eastern(mon).date} 09`);
  assert.equal(askSlot(mon + 5 * 3_600_000), `${eastern(mon).date} 14`);
  assert.equal(askSlot(mon + 1 * 3_600_000), null, '10:00: between slots, waits for 14:00');
  assert.equal(askSlot(mon + 6 * 3_600_000), null, '15:00: after the 14:00 hour, waits for the next 9:00');
  assert.equal(askSlot(mon - 2 * 86_400_000), null, 'Saturday');
  assert.equal(cleanPrefs({ mentions: true }).change.mentions_mode, 'now');
  assert.ok(cleanPrefs({ asks: 'off' }).error);
});

test('Mentioned: hourly roundup — one email an hour listing the mentions since the last', async () => {
  await setup();
  await setMe(OTHER, { mentions: 'hourly' });
  const a = (await newItem()).data.id; const b = (await newItem()).data.id; const c = (await newItem()).data.id;
  await mention(a); await mention(b);
  const t = Date.now();
  await flushNotices(env, { nowMs: t + MENTION_DELAY_MS + 1000 });
  assert.equal(to(OTHER).length, 1, 'one email for both');
  assert.match(to(OTHER)[0].subject, /^2 mentions for you|mentioned you/);
  await mention(c);
  await flushNotices(env, { nowMs: t + 30 * 60_000 });
  assert.equal(to(OTHER).length, 1, 'not again within the hour');
  await flushNotices(env, { nowMs: t + MENTION_DELAY_MS + WINDOW_MS + 2000 });
  assert.equal(to(OTHER).length, 2);
});

test('Mentioned: daily and weekly roundups; Everything else daily; one email with both, one click turns both off', async () => {
  await setup();
  await setMe(OTHER, { mentions: 'daily', other: 'daily', hour: '10:00' });
  const mine = (await newItem(OTHER)).data.id;
  const a = (await newItem()).data.id;
  await mention(a);
  await call(`feedback/${mine}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  const mon10 = mondayAt(10);
  backdate(mon10 - 3_600_000);
  await flushNotices(env, { nowMs: mon10 - 30 * 60_000 });
  assert.equal(to(OTHER).length, 0, 'before 10:00: nothing, no separate mention email');
  await flushNotices(env, { nowMs: mon10 + 60_000 });
  assert.equal(to(OTHER).length, 1);
  const m = to(OTHER)[0];
  assert.match(m.subject, /^Your daily feedback roundup: 2 updates on 2 items/);
  assert.match(m.text, /mentioned you/);
  assert.match(m.text, /Status: New → In review/);
  assert.match(m.text, /daily roundup at 10:00 am \(Eastern time, working days\)/);
  const tok = /unsubscribe\?t=([\w.-]+)>/.exec(m.headers['List-Unsubscribe'])[1];
  assert.match(tok, /\.roundup\./);
  await call(`/unsubscribe?t=${tok}`, { as: null, method: 'POST', raw: true, body: 'List-Unsubscribe=One-Click' });
  const s = (await call('me', { as: OTHER })).data.email_settings;
  assert.deepEqual([s.mentions, s.other], ['off', 'off']);
});

test('Everything else weekly: on the chosen day and hour only; never empty', async () => {
  await setup();
  await setMe(STAFF, { other: 'weekly', day: 3, hour: '15:00' });
  const id = (await newItem()).data.id;
  await call(`feedback/${id}`, { method: 'PATCH', as: ADMIN, body: { status: 'reviewing' } });
  const mon15 = mondayAt(15);
  backdate(mon15 - 3_600_000);
  await flushNotices(env, { nowMs: mon15 + 60_000 });
  await flushNotices(env, { nowMs: mon15 + 86_400_000 + 60_000 });
  assert.equal(to(STAFF).length, 0, 'Monday and Tuesday: nothing');
  await flushNotices(env, { nowMs: mon15 + 2 * 86_400_000 + 60_000 });
  assert.equal(to(STAFF).length, 1, 'Wednesday 15:00');
  assert.match(to(STAFF)[0].subject, /^Your weekly feedback roundup/);
  assert.match(to(STAFF)[0].text, /weekly roundup on Wednesday at 3:00 pm/);
  assert.equal(to(STAFF)[0].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  await flushNotices(env, { nowMs: mon15 + 9 * 86_400_000 + 60_000 });
  assert.equal(to(STAFF).length, 1, 'next week, nothing new: no email');
});

test('Asked to act twice a day: asks wait for 9:00 / 14:00 Eastern on working days and come together; reminders only then', async () => {
  await setup();
  await setMe(STAFF, { asks: 'twice' });
  const a = (await newItem()).data.id; const b = (await newItem()).data.id;
  await ask(a); await ask(b, 'Which page?');
  assert.equal(to(STAFF).length, 0, 'not right away');
  const mon = mondayAt(9);
  backdate(mon - 2 * 3_600_000);
  await flushNotices(env, { nowMs: mon - 30 * 60_000 });
  assert.equal(to(STAFF).length, 0, '8:30: waits');
  await flushNotices(env, { nowMs: mon + 60_000 });
  assert.equal(to(STAFF).length, 1, '9:00: one email with both');
  assert.match(to(STAFF)[0].subject, /^2 things need you/);
  assert.match(to(STAFF)[0].text, /Which browser\?[\s\S]*Which page\?/);
  assert.match(to(STAFF)[0].text, /twice a day/);
  await ask(a, 'And the device?');
  backdate(mon + 3_600_000);
  await flushNotices(env, { nowMs: mon + 2 * 3_600_000 });
  assert.equal(to(STAFF).length, 1, '11:00: waits for 14:00');
  await flushNotices(env, { nowMs: mon + 5 * 3_600_000 + 60_000 });
  assert.equal(to(STAFF).length, 2, '14:00');
  assert.match(to(STAFF)[1].subject, /^Please answer/);
  // Reminders for this person only at the slots.
  env.DB.sqlite.prepare('UPDATE email_asks SET asked_at = ?').run(new Date(mon - 7 * 86_400_000).toISOString());
  env.DB.sqlite.prepare('UPDATE comments SET created_at = ?').run(new Date(mon - 7 * 86_400_000).toISOString());
  assert.equal(await remindAsks(env, mon + 3_600_000), 0, '10:00: no reminder');
  assert.ok((await remindAsks(env, mon + 5 * 3_600_000 + 120_000)) >= 1, '14:00: reminders');
});

test('a review request to someone on twice a day waits for the slot', async () => {
  await setup();
  await setMe(OTHER, { asks: 'twice' });
  env.DB.sqlite.prepare("INSERT INTO review_rounds (id, project, asset, number, state, created_by, created_at) VALUES (5, 'assets', 'fly1', 2, 'in_review', ?, 'x')").run(ADMIN);
  env.DB.sqlite.prepare("INSERT INTO round_reviewers (round_id, email, added_by, added_at) VALUES (5, ?, ?, 'x')").run(OTHER, ADMIN);
  await requestReview(env, null, { id: 5, project: 'assets', asset: 'fly1', number: 2 }, [OTHER], ADMIN);
  assert.equal(to(OTHER).length, 0);
  const mon = mondayAt(9);
  backdate(mon - 3_600_000);
  await flushNotices(env, { nowMs: mon + 60_000 });
  assert.equal(to(OTHER).length, 1);
  assert.match(to(OTHER)[0].subject, /^Please review: fly1 \(round 2\)/);
});
