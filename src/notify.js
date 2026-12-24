// Emails to people (README "Emails to people"). The platform's email rule (overyondr-website-v1 handbook 06, "Emails to
// people: one rule for every portal"; owner, 20 Dec 2026: "I want to ensure that people aren't receiving too many
// emails"). An email has to need the person; everything else stays in the app.
//
//   Asked to act   a question put to an item's author, a comment assigned to someone, a named reviewer on a review
//                  round (and their reminders): emailed right away; can't be switched off (shown locked).
//   Mentioned      @mentions (asset review): emailed after 10 minutes; three or more waiting become one email; on by
//                  default; at most 10 mention emails per person a day (the rest wait for the roundup, or the app).
//   Everything     status changes and replies to an item's author, overdue notes: in the app only (the widget's
//   else           My feedback, the Dev Portal home), unless the person chose a roundup.
//   Choices        each person changes these defaults in Email settings (handbook 06 "Email settings: each person
//                  chooses"; see prefsFrom below): asks twice a day; mentions hourly/daily/weekly/off; everything else
//                  daily/weekly; roundup hour, weekday, working days only.
//   Limits         never about your own action; at most one email per item per person per hour for mentions and
//                  updates (asks are never held back by it; what waited rides along with the ask); the same ask never twice (table email_asks); reminders only for
//                  asks, at most two (after 2 and 5 working days, 8:00–18:00 Eastern), then the ask shows as overdue
//                  and the person who asked gets one note in the app.
//   Every email    a subject naming the item and what is needed, one button, a plain-text part, "You're getting
//                  this because …", a footer link to Email settings (/email), List-Unsubscribe (one click, signed, for
//                  mentions and the summary; for asks it opens the settings), Reply-To the person who acted.
//
// Transport:
//   staging      the staging Outbox (/__staging/outbox, src/staging.js); nothing leaves Cloudflare.
//   resend       production with the RESEND_API_KEY secret, from feedback@overyondrdev.com ("Yondr Feedback").
//   off          production without the key: nothing is queued or sent (the settings say "emails are off").
// Sending: queueNotice() records the news (author_notices) and flushes in the background. What has to wait (the hour,
// a mention's 10 minutes, a summary's time, reminders) is sent by a later flush: any later API request (at most once a
// minute per isolate) and Yondr Ops' 5-minute run (POST /api/ops/notify, src/opsync.js). The Worker has no cron of its
// own (the account's cron slots are used up).
import { isStaging, outboxSend } from './staging.js';
import { remindDue } from './rounds.js';
import { namesFor } from './people.js';

export const WINDOW_MS = 60 * 60_000;          // one email per item per person per hour
export const EXPIRE_MS = 3 * 24 * 60 * 60_000; // news older than 3 days that never went out is dropped
export const SUMMARY_EXPIRE_MS = 9 * 24 * 60 * 60_000; // …news waiting for a roundup: 9 days (weekly roundups)
export const MENTION_DELAY_MS = 10 * 60_000;   // a mention waits 10 minutes…
export const MENTION_BUNDLE = 3;               // …and three or more waiting become one email
export const MENTION_DAILY_CAP = 10;           // mention emails per person per day (this tool counts as one portal)
export const REMINDER_DAYS = [2, 5];           // reminders for an ask: after 2, then 5 working days
export const OVERDUE_DAYS = 7;                 // then (2 working days after the last reminder) it is overdue
export const TZ = 'America/New_York';
export const WORK_START = 8;
export const WORK_END = 18;
export const DEFAULT_SUMMARY = '09:00';        // the default roundup hour (and the older "daily digest")
export const FROM = 'feedback@overyondrdev.com';
export const FROM_NAME = 'Yondr Feedback';
const HOME = 'https://overyondrdev.com/';     // the Dev Portal home: what needs you, across the portals
const CLOSED = ['done', 'wont_do', 'later', 'rejected', 'already_fixed'];
const STATUS = { new: 'New', reviewing: 'In review', agreed: 'Agreed', planned: 'Planned', in_progress: 'In progress', done: 'Done', wont_do: 'Won’t do', later: 'Later',
  implementing: 'Being built', rejected: 'Closed', already_fixed: 'Already fixed' };
// Owner decisions that are not news for the author: parking an item (Later) and starting to build it (owner's rule,
// 4 Dec 2026: "Later sends nothing"; the author hears when it is live).
export const QUIET = ['later', 'implementing'];
const PROJECTS = { v1: 'the website (V1)', v2: 'the website (V2)', v3: 'the website (V3)', portal: 'the Dev Portal', ads: 'the ad library', requests: 'Marketing requests',
  cards: 'Christmas cards', assets: 'the Asset Library' };
const EMAIL_RE = /^[^@\s]+@[^@\s]+$/;

export function emailMode(env) {
  if (isStaging(env)) return 'outbox';
  return env.RESEND_API_KEY ? 'resend' : 'off';
}
export const toolOrigin = (env) => (isStaging(env) ? 'https://staging-feedback.overyondrdev.com' : 'https://feedback.overyondrdev.com');
/** The Email settings page (every email's footer, List-Unsubscribe for asks). */
export const settingsUrl = (env) => `${toolOrigin(env)}/email`;

/** The page a pinned comment was left on, with ?comment=<id> (opens it with the pin highlighted). */
export function commentLink(item) {
  const u = new URL(item.url);
  u.hash = '';
  u.searchParams.set('comment', String(item.id));
  return u.toString();
}
/** Where an email's button goes for one item: the pinned comment, or the page (its My feedback). Null if unknown. */
export function itemLink(item) {
  if (!item || !/^https:\/\//.test(item.url || '')) return null;
  return item.anchor_json || item.asset ? commentLink(item) : item.url;
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const iso = (ms) => new Date(ms).toISOString();

// ------------------------------------------------------------------ time: working days, 8:00–18:00 Eastern
const FMT = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, weekday: 'short' });
const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
/** The Eastern date ('YYYY-MM-DD'), time ('HH:MM'), hour and weekday (0 = Sunday) of an instant. Pure. */
export function eastern(ms) {
  const p = Object.fromEntries(FMT.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${String(hour).padStart(2, '0')}:${p.minute}`, hour, minute: Number(p.minute), second: Number(p.second), weekday: WEEKDAY[p.weekday] };
}
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
export const isWorkingDay = (ms) => { const d = eastern(ms).weekday; return d >= 1 && d <= 5; };
/** Reminders and summaries go out only now: Monday to Friday, 8:00–18:00 Eastern. Pure. */
export function inWorkingHours(ms) {
  const e = eastern(ms);
  return e.weekday >= 1 && e.weekday <= 5 && e.hour >= WORK_START && e.hour < WORK_END;
}
/** Working days (Mon–Fri, Eastern) from an instant to now: the weekdays after its date, up to and including today. Pure. */
export function workingDaysSince(at, nowMs) {
  const start = eastern(Date.parse(at)).date;
  const today = eastern(nowMs).date;
  let n = 0;
  let d = start;
  for (let i = 0; i < 120 && d < today; i++) {
    d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const w = weekday(d);
    if (w >= 1 && w <= 5) n++;
  }
  return n;
}
/** The instant today's Eastern day began (for "per day" counts). Pure, to the second. */
export function easternDayStart(nowMs) {
  const e = eastern(nowMs);
  return nowMs - ((e.hour * 60 + e.minute) * 60 + e.second) * 1000 - (nowMs % 1000);
}

// ------------------------------------------------------------------ people's choices (Email settings)
// Handbook 06 "Email settings: each person chooses" (owner, 20 Dec 2026: "not a one size fits all"):
//   Asked to act     now (default) | twice (9:00 and 14:00 Eastern, working days). Never off.
//   Mentioned        now (default; after 10 min, bundled) | hourly | daily | weekly | off (the app only)
//   Everything else  off (default; the app only) | daily | weekly
//   Roundups         one hour for both (08:00–18:00 Eastern, default 09:00), a weekday for weekly (default Monday),
//                    "Only on working days" (default on). Never sent empty. A kind on a roundup gets no other emails.
export const ASK_MODES = ['now', 'twice'];
export const MENTION_MODES = ['now', 'hourly', 'daily', 'weekly', 'off'];
export const OTHER_MODES = ['off', 'daily', 'weekly'];
export const ROUNDUP_HOURS = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];
export const ASK_SLOTS = [9, 14];
const ROUNDUP = ['daily', 'weekly'];
/**
 * A notify_prefs row (or none) as the Email settings. Older choices carry over without rewriting the row: "Email me
 * about my feedback" off (email_me = 0) → Mentioned Off; "Daily digest" (digest = 1) → Everything else Daily at 9:00. Pure.
 */
export function prefsFrom(row) {
  const r = row || {};
  const asks = ASK_MODES.includes(r.asks_mode) ? r.asks_mode : 'now';
  const mentions = MENTION_MODES.includes(r.mentions_mode) ? r.mentions_mode : Number(r.email_me) === 0 ? 'off' : 'now';
  const other = OTHER_MODES.includes(r.other_mode) ? r.other_mode : Number(r.digest) === 1 ? 'daily' : 'off';
  const hour = ROUNDUP_HOURS.includes(r.roundup_hour) ? r.roundup_hour : DEFAULT_SUMMARY;
  const day = Number.isInteger(r.roundup_day) && r.roundup_day >= 0 && r.roundup_day <= 6 ? r.roundup_day : 1;
  const working_days = r.working_days == null ? true : Number(r.working_days) !== 0;
  return { asks, mentions, other, hour, day, working_days,
    summary: other === 'daily' ? hour : null, // the older single "daily summary at H"
    summary_sent_on: r.summary_sent_on || null, weekly_sent_on: r.weekly_sent_on || null, mentions_sent_at: r.mentions_sent_at || null, asks_slot: r.asks_slot || null };
}
/** A person's email choices from one read. email_me and digest are the older names (kept for older pages). */
export async function prefsFor(db, email) {
  const r = await db.prepare('SELECT * FROM notify_prefs WHERE email = ?').bind(email).first().catch(() => null);
  const p = prefsFrom(r);
  return { ...p, email_me: p.mentions !== 'off', digest: p.other !== 'off' };
}
/** Mention emails on? (The older "Email me about my feedback".) No row = yes. */
export async function emailMe(db, email) { return (await prefsFor(db, email)).email_me; }
/** A roundup of everything else chosen (the Asset Library's "Daily digest")? No row = no. */
export async function digestMe(db, email) { return (await prefsFor(db, email)).digest; }

/** Check a change: { asks?, mentions?, other?, hour?, day?, working_days? }. Returns { change } or { error }. Pure. */
export function cleanPrefs(b = {}) {
  const change = {};
  if ('asks' in b) { if (!ASK_MODES.includes(b.asks)) return { error: `asks must be one of: ${ASK_MODES.join(', ')} (asks can't be turned off).` }; change.asks_mode = b.asks; }
  if ('mentions' in b) {
    const v = b.mentions === true ? 'now' : b.mentions === false ? 'off' : b.mentions;
    if (!MENTION_MODES.includes(v)) return { error: `mentions must be one of: ${MENTION_MODES.join(', ')}.` };
    change.mentions_mode = v;
  }
  if ('other' in b) { if (!OTHER_MODES.includes(b.other)) return { error: `other must be one of: ${OTHER_MODES.join(', ')}.` }; change.other_mode = b.other; }
  if ('hour' in b) { if (!ROUNDUP_HOURS.includes(b.hour)) return { error: `hour must be one of: ${ROUNDUP_HOURS.join(', ')} (Eastern).` }; change.roundup_hour = b.hour; }
  if ('day' in b) { const d = Number(b.day); if (!Number.isInteger(d) || d < 0 || d > 6) return { error: 'day must be 0 (Sunday) to 6 (Saturday).' }; change.roundup_day = d; }
  if ('working_days' in b) { if (typeof b.working_days !== 'boolean') return { error: 'working_days must be true or false.' }; change.working_days = b.working_days ? 1 : 0; }
  return { change };
}
const PREF_COLS = ['asks_mode', 'mentions_mode', 'other_mode', 'roundup_hour', 'roundup_day', 'working_days'];
/** Save a checked change (cleanPrefs().change). Only additive columns are written; email_me / digest kept in step. */
export async function setPrefs(db, email, change = {}) {
  const c = { ...change };
  if ('mentions_mode' in c) c.email_me = c.mentions_mode === 'off' ? 0 : 1;
  if ('other_mode' in c) c.digest = c.other_mode === 'off' ? 0 : 1;
  const cols = Object.keys(c).filter((k) => PREF_COLS.includes(k) || k === 'email_me' || k === 'digest');
  if (!cols.length) return;
  const at = new Date().toISOString();
  const insertCols = ['email', 'email_me', 'updated_at', ...cols.filter((k) => k !== 'email_me')];
  const vals = [email, 'email_me' in c ? c.email_me : 1, at, ...cols.filter((k) => k !== 'email_me').map((k) => c[k])];
  await db.prepare(`INSERT INTO notify_prefs (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})
    ON CONFLICT(email) DO UPDATE SET ${[...cols, 'updated_at'].map((k) => `${k} = excluded.${k}`).join(', ')}`).bind(...vals).run();
}
/** The older names: "Email me about my feedback" is Mentioned now/off; "Daily digest" is Everything else daily/off. */
export const setEmailMe = (db, email, on) => setPrefs(db, email, { mentions_mode: on ? 'now' : 'off' });
export async function setDigest(db, email, on) {
  const p = await prefsFor(db, email);
  if (on && p.other !== 'off') return; // keep the roundup they picked
  await setPrefs(db, email, { other_mode: on ? 'daily' : 'off' });
}

/** Is a roundup due now? which: 'daily' | 'weekly'. Pure. */
export function roundupDue(p, which, nowMs) {
  const e = eastern(nowMs);
  if (e.hm < p.hour) return false;
  if (which === 'daily') return (!p.working_days || (e.weekday >= 1 && e.weekday <= 5)) && p.summary_sent_on !== e.date;
  // Weekly: on the chosen day (a weekend day moves to Monday with "Only on working days").
  const day = p.working_days && (p.day === 0 || p.day === 6) ? 1 : p.day;
  return e.weekday === day && p.weekly_sent_on !== e.date;
}
/**
 * The "twice a day" slot that is open now ('YYYY-MM-DD 09' / '… 14'), or null. Working days only. Pure. A slot is open
 * for its hour (9:00–9:59, 14:00–14:59 Eastern), as the reminders are: an ask made after 15:00 waits for the next 9:00
 * instead of going out at once because nothing had been sent at 14:00 (24 Dec 2026). The flush runs every 5 minutes.
 */
export function askSlot(nowMs) {
  const e = eastern(nowMs);
  if (e.weekday < 1 || e.weekday > 5) return null;
  return ASK_SLOTS.includes(e.hour) ? `${e.date} ${String(e.hour).padStart(2, '0')}` : null;
}

// ------------------------------------------------------------------ what kind of email
/** 'ask' (can't be switched off) | 'mention' | 'other' (the app and the daily summary only). Pure. */
export function classOf(kind, detail = {}) {
  if (kind === 'mention') return 'mention';
  if (kind === 'assigned' || kind === 'question' || kind === 'review' || (kind === 'comment' && detail && detail.question)) return 'ask';
  return 'other';
}

/**
 * Should this change be news for someone? Pure. Never about their own action.
 * @param item  the feedback row; actor: who made the change (an email, or 'yondr-ops')
 * @param kind  'status' (detail { from, to }) | 'comment' (detail { body, internal, question? }) | 'mention' / 'assigned'
 *              (detail { to, body, by }) | 'overdue' (detail { to, what })
 */
export function isNews(item, actor, kind, detail = {}) {
  if (kind === 'mention' || kind === 'assigned') return !!item && EMAIL_RE.test(detail.to || '') && String(actor || '').toLowerCase() !== detail.to && !!String(detail.body || '').trim();
  if (kind === 'overdue') return EMAIL_RE.test(detail.to || '') && String(actor || '').toLowerCase() !== detail.to;
  if (!item || !EMAIL_RE.test(item.author_email || '')) return false;
  if (actor && String(actor).toLowerCase() === item.author_email) return false; // their own change
  if (kind === 'status') return !!detail.to && detail.from !== detail.to && !QUIET.includes(detail.to) && !(detail.from === 'later' && detail.to === 'new');
  if (kind === 'comment') return !detail.internal && !!String(detail.body || '').trim();
  return false;
}

/** Register an ask (for its reminders), once: false if this same ask was already made (it is never sent twice). */
export async function recordAsk(db, { kind, ref, feedback_id = null, round_id = null, recipient, asker = null }, nowMs = Date.now()) {
  // A new question on an item replaces the one still open there (its reminders stop; the new one starts afresh).
  if (kind === 'question') await db.prepare("UPDATE email_asks SET done_at = ? WHERE kind = 'question' AND feedback_id = ? AND recipient = ? AND done_at IS NULL").bind(iso(nowMs), feedback_id, recipient).run();
  const r = await db.prepare(`INSERT INTO email_asks (kind, ref, feedback_id, round_id, recipient, asker, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(ref, recipient) DO NOTHING`).bind(kind, ref, feedback_id, round_id, recipient, asker, iso(nowMs)).run();
  return !!(r.meta && r.meta.changes);
}

/** Record news for one person and send what is due in the background. Never throws. */
export async function queueNotice(env, ctx, item, actor, kind, detail = {}, { flush = true } = {}) {
  try {
    if (emailMode(env) === 'off' || !isNews(item, actor, kind, detail)) return false;
    const by = EMAIL_RE.test(String(actor || '')) ? String(actor).toLowerCase() : null; // for Reply-To; never shown
    const d = kind === 'comment' ? { body: clip(detail.body, 600), by: detail.by || 'team', ...(detail.question ? { question: true } : {}) }
      : kind === 'mention' || kind === 'assigned' ? { body: clip(detail.body, 600), by: clip(detail.by || 'A colleague', 80) }
        : kind === 'overdue' ? { what: clip(detail.what, 200), label: clip(detail.label, 120), url: detail.url || null }
          : { from: detail.from, to: detail.to };
    if (by) d.actor = by;
    const recipient = kind === 'mention' || kind === 'assigned' || kind === 'overdue' ? detail.to : item.author_email;
    // Asks are registered for their reminders; the same ask is never emailed twice.
    if (kind === 'assigned' && !(await recordAsk(env.DB, { kind: 'assigned', ref: `assigned:${item.id}`, feedback_id: item.id, recipient, asker: by }))) return false;
    if (kind === 'comment' && detail.question) {
      await recordAsk(env.DB, { kind: 'question', ref: `question:${item.id}:${detail.ref || Date.now()}`, feedback_id: item.id, recipient, asker: by });
    }
    await env.DB.prepare('INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(item ? item.id : 0, recipient, kind, JSON.stringify(d), new Date().toISOString()).run();
    if (!flush) return true;
    const p = flushNotices(env).catch((e) => console.error('notify flush failed', e && e.message));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p); else await p;
    return true;
  } catch (e) {
    console.error('notify queue failed', e && e.message);
    return false;
  }
}

// ------------------------------------------------------------------ composing (pure)
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
/**
 * Every email has the same shape: the lines, one button, why it was sent, the Email settings link. Pure.
 * @param o { subject, lines: [string], button?: { label, url }, why, settings, off?: { label, url } }
 */
export function layout({ subject, lines, button, why, settings, off }) {
  const foot = [why, `Email settings: ${settings}`, ...(off ? [`${off.label}: ${off.url}`] : []), '— Yondr Feedback'];
  const text = [...lines, '', ...(button ? [`${button.label}: ${button.url}`, ''] : []), ...foot].join('\n');
  const para = (l) => (l ? `<p style="margin:0 0 6px">${esc(l)}</p>` : '<div style="height:8px"></div>');
  const html = '<div style="font:15px/1.5 Arial,Helvetica,sans-serif;color:#2B3326;max-width:560px">'
    + lines.map(para).join('')
    + (button ? `<p style="margin:18px 0"><a href="${esc(button.url)}" style="display:inline-block;background:#1C300B;color:#F4F6EE;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">${esc(button.label)}</a></p>` : '')
    + `<hr style="border:0;border-top:1px solid #D3D6C8;margin:18px 0 10px"><p style="margin:0 0 4px;font-size:13px;color:#62675A">${esc(why)}</p>`
    + `<p style="margin:0;font-size:13px;color:#62675A"><a href="${esc(settings)}" style="color:#4F6B35">Email settings</a>${off ? ` · <a href="${esc(off.url)}" style="color:#4F6B35">${esc(off.label)}</a>` : ''} · Yondr Feedback</p></div>`;
  return { subject, text, html };
}

const whereOf = (item) => item.asset_label || PROJECTS[item.project || item.site] || item.project || item.site || 'a Yondr site';
const whatOf = (item, n = 70) => clip(item.title || item.message, n);
const statusChange = (statuses) => {
  const first = statuses[0];
  const last = statuses[statuses.length - 1];
  return first && last && STATUS[last.detail.to] && first.detail.from !== last.detail.to ? { from: STATUS[first.detail.from] || first.detail.from, to: STATUS[last.detail.to] } : null;
};
const byName = (n, names = {}) => (n.detail.actor && names[n.detail.actor]) || (n.detail.by && n.detail.by !== 'team' && n.detail.by !== 'yondr-ops' ? n.detail.by : null);

/**
 * The email for one item: an ask (a question to the author, a comment assigned to them), with whatever else waited for
 * that item (status changes, replies, mentions). Or mentions alone. Pure. notices: author_notices rows (oldest first)
 * with parsed `detail`. opts: { dateFmt, settings, names: { email: name }, off }.
 */
export function composeEmail(item, notices, { dateFmt = (x) => x, settings = 'https://feedback.overyondrdev.com/email', names = {}, off = null } = {}) {
  const questions = notices.filter((n) => n.kind === 'comment' && n.detail.question);
  const assigned = notices.filter((n) => n.kind === 'assigned');
  const mentions = notices.filter((n) => n.kind === 'mention');
  const replies = notices.filter((n) => n.kind === 'comment' && !n.detail.question);
  const status = statusChange(notices.filter((n) => n.kind === 'status'));
  const where = whereOf(item);
  const what = whatOf(item);
  const link = itemLink(item);
  const lines = ['Hello,', ''];
  let subject; let why; let button;
  if (questions.length) {
    const who = byName(questions[questions.length - 1], names) || 'The team';
    subject = `Please answer: a question about your feedback #${item.id} “${clip(what, 50)}”`;
    lines.push(`${who} asked you a question about the feedback you left on ${where}${item.page_title ? ` (${clip(item.page_title, 60)})` : ''}:`, `“${what}”`, '');
    why = `You're getting this because ${who === 'The team' ? 'the team' : who} asked you a question and is waiting for your answer. Questions can't be switched off.`;
    button = link ? { label: 'Answer the question', url: link } : null;
  } else if (assigned.length) {
    const who = byName(assigned[0], names) || 'A colleague';
    subject = `Please handle: a comment on ${clip(where, 50)} assigned to you`;
    lines.push(`${who} assigned you a comment on ${where}:`, `“${clip(item.title || item.message, 120)}”`, '', 'Mark it In progress when you start and Done when it is handled, right on the asset.', '');
    why = `You're getting this because ${who} assigned this comment to you. Assignments can't be switched off: someone is waiting for it.`;
    button = link ? { label: 'Open the comment', url: link } : null;
  } else {
    // Mentions alone (asset review).
    const who = byName(mentions[0] || notices[0], names) || 'A colleague';
    subject = `${clip(who, 60)} mentioned you on ${clip(where, 60)}`;
    lines.push(`You were mentioned in a comment on ${where}:`, `“${clip(item.title || item.message, 120)}”`, '');
    why = `You're getting this because ${who} mentioned you. You can turn mention emails off in Email settings.`;
    button = link ? { label: 'See the thread and reply', url: link } : null;
  }
  for (const q of questions) lines.push(`Question (${dateFmt(q.created_at)}):`, `  ${q.detail.body}`);
  for (const m of mentions) lines.push(`${byName(m, names) || 'A colleague'} mentioned you (${dateFmt(m.created_at)}):`, `  ${m.detail.body}`);
  if (status || replies.length) lines.push('', 'Also on this item:');
  if (status) lines.push(`Status: ${status.from} → ${status.to}`);
  for (const c of replies) lines.push(`${c.detail.by === 'yondr-ops' ? 'Yondr Ops (automatic)' : byName(c, names) || 'The team'} replied (${dateFmt(c.created_at)}):`, `  ${c.detail.body}`);
  if (!button) lines.push('', 'Open the feedback panel on the page and choose My feedback.');
  return layout({ subject, lines, button, why, settings, off: mentions.length && !questions.length && !assigned.length ? off : null });
}

/** One email listing three or more mentions (on more than one item). Pure. groups: [{ item, notices }]. */
export function composeMentions(groups, { dateFmt = (x) => x, settings = 'https://feedback.overyondrdev.com/email', names = {}, off = null } = {}) {
  const n = groups.reduce((t, g) => t + g.notices.length, 0);
  const places = [...new Set(groups.map((g) => clip(whereOf(g.item), 40)))];
  const subject = `${n} mentions for you: ${places.slice(0, 2).join(', ')}${places.length > 2 ? ` and ${places.length - 2} more` : ''}`;
  const lines = ['Hello,', '', `You were mentioned ${n} times:`, ''];
  for (const { item, notices } of groups) {
    lines.push(`• ${whereOf(item)}: “${clip(item.title || item.message, 90)}”`);
    for (const m of notices) lines.push(`    ${byName(m, names) || 'A colleague'} (${dateFmt(m.created_at)}): ${clip(m.detail.body, 160)}`);
    const link = itemLink(item);
    if (link) lines.push(`    ${link}`);
    lines.push('');
  }
  return layout({ subject, lines, button: { label: 'See what needs you', url: HOME }, settings, off,
    why: 'You\'re getting this because colleagues mentioned you; three or more mentions come as one email. You can turn mention emails off in Email settings.' });
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = (hm) => { const h = parseInt(hm, 10); return `${h % 12 || 12}:00 ${h < 12 ? 'am' : 'pm'}`; };
/** A roundup: everything waiting since the last one, grouped by item. Pure. groups: [{ item, notices }].
 *  opts.which: 'daily' | 'weekly' | 'daily and weekly'; time ('HH:00'), day (0–6), working_days. */
export function composeSummary(groups, { dateFmt = (x) => x, settings = 'https://feedback.overyondrdev.com/email', names = {}, off = null, time = DEFAULT_SUMMARY, which = 'daily', day = 1, working_days = true } = {}) {
  const n = groups.reduce((t, g) => t + g.notices.length, 0);
  const subject = `Your ${which} feedback roundup: ${n} update${n === 1 ? '' : 's'} on ${groups.length} item${groups.length === 1 ? '' : 's'}`;
  const lines = ['Hello,', '', 'Here is what happened since your last roundup. Nothing here needs an answer from you.', ''];
  for (const { item, notices } of groups) {
    const head = item ? `${clip(item.asset_label || item.page_title || PROJECTS[item.project || item.site] || 'A Yondr page', 60)}: “${clip(item.title || item.message, 90)}”` : clip((notices[0].detail || {}).label || 'An ask', 90);
    lines.push(`• ${head}`);
    for (const x of notices) {
      const d = x.detail || {};
      const what = x.kind === 'status' ? `Status: ${STATUS[d.from] || d.from} → ${STATUS[d.to] || d.to}`
        : x.kind === 'assigned' ? `${byName(x, names) || 'A colleague'} assigned it to you`
          : x.kind === 'mention' ? `${byName(x, names) || 'A colleague'} mentioned you: ${clip(d.body, 140)}`
            : x.kind === 'overdue' ? d.what || 'No answer yet'
              : `${d.question ? 'A question for you' : d.by === 'yondr-ops' ? 'Yondr Ops (automatic)' : 'A reply'}: ${clip(d.body, 140)}`;
      lines.push(`    ${what} (${dateFmt(x.created_at)})`);
    }
    const link = item ? itemLink(item) : (notices[0].detail || {}).url;
    if (link) lines.push(`    ${link}`);
    lines.push('');
  }
  const when = which === 'weekly' ? `a weekly roundup on ${DAYS[day]} at ${hourLabel(time)}` : `a ${which} roundup at ${hourLabel(time)}`;
  return layout({ subject, lines, button: { label: 'Open the Dev Portal', url: HOME }, settings, off,
    why: `You're getting this because you chose ${when} (Eastern time${working_days ? ', working days' : ''}). Roundups are never sent empty.` });
}
/** Several asks in one email ("Email twice a day"). Pure. groups: [{ item | null, notices }]. */
export function composeAsks(groups, { dateFmt = (x) => x, settings = 'https://feedback.overyondrdev.com/email', names = {} } = {}) {
  const n = groups.reduce((t, g) => t + g.notices.filter((x) => classOf(x.kind, x.detail) === 'ask').length, 0);
  const subject = `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you: ${groups.map((g) => clip(g.item ? whereOf(g.item) : (g.notices[0].detail || {}).label || 'a review', 40)).slice(0, 2).join(', ')}${groups.length > 2 ? ` and ${groups.length - 2} more` : ''}`;
  const lines = ['Hello,', '', 'These are waiting for you:', ''];
  for (const { item, notices } of groups) {
    for (const x of notices) {
      const d = x.detail || {};
      if (x.kind === 'review') lines.push(`• Please review ${d.label} (round ${d.number})${d.due ? `, due ${d.due}` : ''}${d.by ? `: asked by ${d.by}` : ''}`, d.url ? `    ${d.url}` : '');
      else if (x.kind === 'assigned') lines.push(`• Please handle: a comment on ${whereOf(item)} assigned to you by ${byName(x, names) || 'a colleague'}: “${clip(item.title || item.message, 90)}”`, `    ${itemLink(item) || ''}`);
      else if (classOf(x.kind, d) === 'ask') lines.push(`• Please answer: ${byName(x, names) || 'the team'} asked about your feedback #${item.id} (${dateFmt(x.created_at)}): ${clip(d.body, 160)}`, `    ${itemLink(item) || ''}`);
    }
  }
  return layout({ subject, lines: lines.filter((l) => l !== '    '), button: { label: 'See what needs you', url: HOME }, settings,
    why: 'You\'re getting this because you chose to get what needs you twice a day (9:00 and 14:00 Eastern, working days). These can\'t be turned off: work would stall.' });
}
// The older name (asset review's daily digest).
export const composeDigest = composeSummary;

/** A reminder for an ask that is still open (n = 1 or 2), or "due soon" for a review. Pure. */
export function composeReminder({ kind, n, label, url, asker, due, dueWord }, { settings = 'https://feedback.overyondrdev.com/email' } = {}) {
  const who = asker || 'A colleague';
  const what = kind === 'review' ? `review ${label}` : kind === 'assigned' ? `the comment assigned to you on ${label}` : `answer the question about ${label}`;
  const subject = due ? `Review due ${dueWord}: ${label}` : `Reminder: ${what}`;
  const lines = ['Hello,', '', due ? `Your review of ${label} is due ${dueWord} (${due}).` : `A reminder: ${kind === 'review' ? `${who} asked you to review ${label}` : kind === 'assigned' ? `${who} assigned you a comment on ${label}` : `${who} asked you a question about ${label}`}, and it is still open.`,
    kind === 'review' ? 'Open it to leave your comments and give your decision: Approved or Changes requested.' : kind === 'assigned' ? 'Mark it In progress when you start and Done when it is handled.' : 'Open it to answer.'];
  return layout({ subject, lines, button: url ? { label: kind === 'review' ? 'Open the review' : kind === 'assigned' ? 'Open the comment' : 'Answer the question', url } : null, settings,
    why: `You're getting this because ${who === 'A colleague' ? 'a colleague is' : `${who} is`} waiting for you. Reminders can't be switched off; there are at most two.` });
}

/** A review request to a named reviewer. Pure. */
export function composeReviewRequest({ label, number, url, by, due }, { settings = 'https://feedback.overyondrdev.com/email' } = {}) {
  const who = by || 'A colleague';
  return layout({ subject: `Please review: ${label} (round ${number})`, settings,
    lines: ['Hello,', '', `${who} asked you to review ${label} (round ${number})${due ? `, due ${due}` : ''}.`, 'Leave your comments on the asset and give your decision: Approved or Changes requested.'],
    button: url ? { label: 'Open the review', url } : null,
    why: `You're getting this because ${who} named you as a reviewer. Review requests can't be switched off: the round waits for you.` });
}

// ------------------------------------------------------------------ one-click unsubscribe (signed links)
// The link turns ONE optional kind off for ONE person: mentions, or the daily summary. Asks can't be turned off. Signed
// with HMAC-SHA-256; the key is derived from the Worker's email secret (RESEND_API_KEY; on staging the staging-only
// STAGING_TEST_PRIVATE_JWK), so no new secret: rotating the key only makes older links say "open Email settings".
export const OPTIONAL = ['mentions', 'summary', 'roundup']; // roundup = an email with both kinds: turns both off
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let keyCache = { source: null, key: null };
async function linkKey(env) {
  const source = env.EMAIL_LINK_SECRET || env.RESEND_API_KEY || (isStaging(env) ? env.STAGING_TEST_PRIVATE_JWK : null);
  if (!source) return null;
  if (keyCache.source === source) return keyCache.key;
  const base = await crypto.subtle.importKey('raw', enc.encode(String(source)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const raw = await crypto.subtle.sign('HMAC', base, enc.encode('yondr-feedback email links v1'));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  keyCache = { source, key };
  return key;
}
/** A token for "turn off <kind> for <email>". Null when there is no key. */
export async function linkToken(env, email, kind) {
  if (!OPTIONAL.includes(kind)) return null;
  const key = await linkKey(env);
  if (!key) return null;
  const payload = `${b64u(enc.encode(email))}.${kind}`;
  return `${payload}.${b64u(await crypto.subtle.sign('HMAC', key, enc.encode(`unsubscribe|${payload}`)))}`;
}
/** { email, kind } when the token is genuine, else null. Constant-time (crypto.subtle.verify). */
export async function readToken(env, token) {
  const m = /^([A-Za-z0-9_-]{4,400})\.(mentions|summary|roundup)\.([A-Za-z0-9_-]{40,50})$/.exec(String(token || ''));
  if (!m) return null;
  const key = await linkKey(env);
  if (!key) return null;
  let ok = false;
  try { ok = await crypto.subtle.verify('HMAC', key, fromB64u(m[3]), enc.encode(`unsubscribe|${m[1]}.${m[2]}`)); } catch { ok = false; }
  if (!ok) return null;
  const email = new TextDecoder().decode(fromB64u(m[1]));
  return EMAIL_RE.test(email) ? { email, kind: m[2] } : null;
}
export const unsubscribeUrl = (env, token) => `${toolOrigin(env)}/unsubscribe?t=${encodeURIComponent(token)}`;
/** The List-Unsubscribe headers for one email. cls: 'mention' | 'summary' | 'roundup' (one click) | anything else (settings). */
export async function listHeaders(env, to, cls) {
  const kind = cls === 'mention' ? 'mentions' : cls === 'summary' ? 'summary' : cls === 'roundup' ? 'roundup' : null;
  const token = kind ? await linkToken(env, to, kind) : null;
  if (token) return { headers: { 'List-Unsubscribe': `<${unsubscribeUrl(env, token)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    off: { label: kind === 'mentions' ? 'Turn off mention emails' : kind === 'summary' ? 'Turn off this roundup' : 'Turn off these roundups', url: unsubscribeUrl(env, token) } };
  return { headers: { 'List-Unsubscribe': `<${settingsUrl(env)}>` }, off: null };
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Yondr Feedback</title><style>body{font:16px/1.5 system-ui,Arial,sans-serif;background:#FCFDF8;color:#2B3326;margin:0;padding:24px 16px}main{max-width:520px;margin:8vh auto}
h1{font-size:22px;margin:0 0 12px}button{font:inherit;font-weight:600;background:#1C300B;color:#F4F6EE;border:0;border-radius:8px;padding:10px 18px;cursor:pointer;min-height:44px}
button:focus-visible,a:focus-visible{outline:3px solid #1C300B;outline-offset:2px}a{color:#4F6B35}@media (prefers-color-scheme:dark){body{background:#141612;color:#D9DCD1}button{background:#DAFF6B;color:#1C300B}a{color:#A9BE8B}}</style></head>
<body><main>${body}</main></body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' } });
}
/**
 * /unsubscribe?t=<token> (no sign-in: mail apps call it without cookies; the signature is the permission, and all it
 * can do is turn one optional kind off for the person it names). GET shows a button (so link scanners never change
 * anything); POST (RFC 8058 one-click, or that button) turns it off.
 */
export async function unsubscribeRoute(request, env) {
  const url = new URL(request.url);
  const settings = settingsUrl(env);
  // No token at all (someone opened /unsubscribe by hand): the Email settings page, after the sign-in.
  if (!url.searchParams.has('t') && (request.method === 'GET' || request.method === 'HEAD')) return new Response(null, { status: 302, headers: { location: settings, 'cache-control': 'no-store' } });
  const t = await readToken(env, url.searchParams.get('t'));
  const what = (k) => (k === 'mentions' ? 'mention emails' : k === 'summary' ? 'the roundup of everything else' : 'these roundups');
  if (!t) return page('Link expired', `<h1>This link doesn't work any more</h1><p>Change your emails in <a href="${esc(settings)}">Email settings</a> (after signing in).</p>`, 400);
  if (request.method === 'GET' || request.method === 'HEAD') {
    return page('Turn off', `<h1>Turn off ${what(t.kind)}?</h1><p>For ${esc(t.email.split('@')[0])}. Emails that ask you to act (a question for you, a review, an assignment) still arrive: work would stall without them.</p>
<form method="post" action="/unsubscribe?t=${esc(encodeURIComponent(url.searchParams.get('t')))}"><button type="submit">Turn off ${what(t.kind)}</button></form><p><a href="${esc(settings)}">Email settings</a></p>`);
  }
  if (request.method !== 'POST') return page('Not allowed', '<h1>Not allowed</h1>', 405);
  await setPrefs(env.DB, t.email, t.kind === 'mentions' ? { mentions_mode: 'off' } : t.kind === 'summary' ? { other_mode: 'off' } : { mentions_mode: 'off', other_mode: 'off' });
  return page('Done', `<h1>Done: ${what(t.kind)} turned off</h1><p>They stay in the app. You can turn them back on (subscribe) in <a href="${esc(settings)}">Email settings</a>.</p>`);
}

// ------------------------------------------------------------------ sending
/** Send an email the way this tool sends all of them (Outbox on staging). msg: { to, subject, text, html, headers?, replyTo? } */
export async function sendEmail(env, msg) {
  const mode = emailMode(env);
  if (mode === 'off') return false;
  await send(env, mode, msg);
  return true;
}

async function send(env, mode, msg) {
  if (mode === 'outbox') return outboxSend(env, msg);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: `${FROM_NAME} <${FROM}>`, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html,
      ...(msg.replyTo ? { reply_to: msg.replyTo } : {}), ...(msg.headers ? { headers: msg.headers } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const utc = (at) => {
  const d = new Date(at);
  return Number.isNaN(+d) ? String(at) : `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
};
export { utc as formatUtc };
/** Reply-To the person who acted, when one person did. */
const replyToOf = (notices) => {
  const actors = [...new Set(notices.map((n) => n.detail && n.detail.actor).filter(Boolean))];
  return actors.length === 1 ? actors[0] : null;
};

/** Is there anything for flushNotices to do? One query: pending news, open asks old enough to remind, reviews due soon. */
export async function hasWork(db, nowMs = Date.now()) {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const tomorrow = new Date(nowMs + 86_400_000).toISOString().slice(0, 10);
  try {
    const r = await db.prepare(`SELECT EXISTS (SELECT 1 FROM author_notices WHERE sent_at IS NULL) AS pending,
      EXISTS (SELECT 1 FROM email_asks WHERE done_at IS NULL AND overdue_at IS NULL AND asked_at <= ? AND (reminded_at IS NULL OR reminded_at <= ?)) AS asks,
      EXISTS (SELECT 1 FROM round_reviewers rr JOIN review_rounds r ON r.id = rr.round_id WHERE rr.decision = 'pending'
        AND rr.reminded_at IS NULL AND r.closed_at IS NULL AND r.due_at IS NOT NULL AND r.due_at >= ? AND r.due_at <= ?) AS due`)
      .bind(iso(nowMs - 2 * 86_400_000), iso(nowMs - 20 * 3_600_000), today, tomorrow).first();
    return !!(r && (r.pending || r.asks || r.due));
  } catch (e) {
    console.error('notify check failed; flushing anyway', e && e.message);
    return true;
  }
}

const marks = (ids) => ids.map(() => '?').join(',');
async function prefsMap(db, emails) {
  const out = new Map();
  const list = [...new Set(emails)];
  for (let i = 0; i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT * FROM notify_prefs WHERE email IN (${marks(part)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of results || []) out.set(r.email, r);
  }
  return new Map(list.map((e) => [e, prefsFrom(out.get(e))]));
}
async function emailedWithin(db, fid, recipient, nowMs) {
  // 'sending' counts too: another flush may be sending this item's email right now.
  const last = await db.prepare("SELECT MAX(sent_at) AS at FROM author_notices WHERE feedback_id = ? AND recipient = ? AND outcome IN ('sent', 'sending')").bind(fid, recipient).first();
  return !!(last && last.at && nowMs - Date.parse(last.at) < WINDOW_MS);
}
async function mentionEmailsToday(db, recipient, nowMs) {
  // Each email gets its own sent_at (see stamp()), so distinct sent_at values = emails.
  const r = await db.prepare("SELECT COUNT(DISTINCT sent_at) AS n FROM author_notices WHERE recipient = ? AND kind = 'mention' AND outcome IN ('sent', 'sending') AND sent_at >= ?")
    .bind(recipient, iso(easternDayStart(nowMs))).first();
  return (r && r.n) || 0;
}

/** Where a waiting notice goes when it isn't emailed on its own: 'daily' | 'weekly' (a roundup) | null (the app only). Pure. */
export function roundupFor(p, kind) {
  if (kind === 'mention' && ROUNDUP.includes(p.mentions)) return p.mentions;
  return ROUNDUP.includes(p.other) ? p.other : null;
}
/** The email for one or more asks: one item → composeEmail; one review request → composeReviewRequest; more → a list. */
function composeAskEmail(groups, o) {
  if (groups.length === 1 && groups[0].item) return composeEmail(groups[0].item, groups[0].notices, o);
  const reviews = groups.flatMap((g) => g.notices.filter((x) => x.kind === 'review'));
  if (groups.length === 1 && reviews.length === 1) return composeReviewRequest(reviews[0].detail, o);
  return composeAsks(groups, o);
}

/** Send what is due: asks now (or at the person's twice-a-day slot), mentions after their wait (or in their roundup), the
 *  rest to the app or the person's roundup; then roundups and reminders. */
export async function flushNotices(env, { nowMs = Date.now(), maxEmails = 20 } = {}) {
  const mode = emailMode(env);
  const out = { sent: 0, off: 0, waiting: 0, failed: 0, expired: 0, bell: 0, reminders: 0 };
  if (mode === 'off') return out;
  const db = env.DB;
  // Nothing waiting, no ask to remind and no review due soon (the usual case): one read, then done.
  if (!(await hasWork(db, nowMs))) return out;
  const now = iso(nowMs);
  let n = 0;
  const stamp = () => iso(nowMs + n++); // one sent_at per email (mention emails are counted by it)
  const exp = await db.prepare(`UPDATE author_notices SET sent_at = ?, outcome = 'expired' WHERE sent_at IS NULL
    AND ((outcome IS NULL AND created_at < ?) OR (outcome = 'summary' AND created_at < ?))`).bind(now, iso(nowMs - EXPIRE_MS), iso(nowMs - SUMMARY_EXPIRE_MS)).run();
  out.expired = (exp.meta && exp.meta.changes) || 0;
  const { results } = await db.prepare('SELECT * FROM author_notices WHERE sent_at IS NULL AND outcome IS NULL ORDER BY id LIMIT 300').all();
  const rows = results.map((r) => ({ ...r, detail: JSON.parse(r.detail || '{}') }));
  const prefs = await prefsMap(db, rows.map((r) => r.recipient));
  const settings = settingsUrl(env);
  const names = await namesFor(env, [...new Set(rows.map((r) => r.detail.actor).filter(Boolean))]).catch(() => ({}));

  // Not an email now: the person's roundup, or the app (bell).
  const quiet = async (list) => {
    if (!list.length) return;
    const p = prefs.get(list[0].recipient);
    const toRoundup = list.filter((x) => roundupFor(p, x.kind)).map((x) => x.id);
    const toBell = list.filter((x) => !roundupFor(p, x.kind)).map((x) => x.id);
    if (toRoundup.length) await db.prepare(`UPDATE author_notices SET outcome = 'summary' WHERE id IN (${marks(toRoundup)}) AND sent_at IS NULL`).bind(...toRoundup).run();
    if (toBell.length) await db.prepare(`UPDATE author_notices SET sent_at = ?, outcome = 'bell' WHERE id IN (${marks(toBell)}) AND sent_at IS NULL`).bind(now, ...toBell).run();
    out.bell += list.length;
  };
  const sendGroups = (recipient, list, cls, compose) => sendNoticeEmail(env, mode, { recipient, list, cls, compose, stamp, out, settings, names });

  const groups = new Map();
  for (const x of rows) {
    const k = `${x.feedback_id}|${x.recipient}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const pool = new Map();   // recipient → mentions "right away" (after their 10 minutes)
  const hourly = new Map(); // recipient → mentions for the hourly roundup
  const twice = new Map();  // recipient → asks for the next twice-a-day slot
  const add = (m, k, l) => { if (l.length) m.set(k, [...(m.get(k) || []), ...l]); };
  for (const list of groups.values()) {
    const recipient = list[0].recipient;
    const p = prefs.get(recipient);
    const asks = list.filter((x) => classOf(x.kind, x.detail) === 'ask');
    const mentions = list.filter((x) => x.kind === 'mention');
    const others = list.filter((x) => classOf(x.kind, x.detail) === 'other');
    if (p.mentions === 'hourly') add(hourly, recipient, mentions);
    else if (p.mentions !== 'now') await quiet(mentions);
    if (asks.length && p.asks === 'twice') add(twice, recipient, asks);
    if (!asks.length || p.asks === 'twice') {
      await quiet(others);
      if (p.mentions === 'now') add(pool, recipient, mentions);
      continue;
    }
    // An ask goes right away, with whatever else waited for this item; never held back by the hourly limit (handbook
    // PR #148: only mentions and updates wait for it).
    if (out.sent >= maxEmails) { out.waiting += list.length; continue; }
    await sendGroups(recipient, [...asks, ...others, ...(p.mentions === 'now' ? mentions : [])], 'ask', composeAskEmail);
  }
  for (const [recipient, list] of pool) {
    const oldest = Math.min(...list.map((x) => Date.parse(x.created_at)));
    if (nowMs - oldest < MENTION_DELAY_MS || out.sent >= maxEmails) { out.waiting += list.length; continue; }
    const byItem = new Map();
    for (const x of list) { if (!byItem.has(x.feedback_id)) byItem.set(x.feedback_id, []); byItem.get(x.feedback_id).push(x); }
    const ready = [];
    for (const [fid, l] of byItem) {
      if (await emailedWithin(db, fid, recipient, nowMs)) out.waiting += l.length; else ready.push(l);
    }
    if (!ready.length) continue;
    let used = await mentionEmailsToday(db, recipient, nowMs);
    const total = ready.reduce((t, l) => t + l.length, 0);
    if (ready.length > 1 && total >= MENTION_BUNDLE) {
      if (used >= MENTION_DAILY_CAP) await quiet(ready.flat());
      else await sendGroups(recipient, ready.flat(), 'mention', (g, o) => composeMentions(g, o));
      continue;
    }
    for (const l of ready) {
      if (used >= MENTION_DAILY_CAP || out.sent >= maxEmails) { if (used >= MENTION_DAILY_CAP) await quiet(l); else out.waiting += l.length; continue; }
      if (await sendGroups(recipient, l, 'mention', (g, o) => composeEmail(g[0].item, g[0].notices, o))) used++;
    }
  }
  // Hourly roundup of mentions: at most one mention email an hour, listing the mentions since the last one.
  for (const [recipient, list] of hourly) {
    const p = prefs.get(recipient);
    const oldest = Math.min(...list.map((x) => Date.parse(x.created_at)));
    if (nowMs - oldest < MENTION_DELAY_MS || (p.mentions_sent_at && nowMs - Date.parse(p.mentions_sent_at) < WINDOW_MS) || out.sent >= maxEmails) { out.waiting += list.length; continue; }
    const items = new Set(list.map((x) => x.feedback_id));
    if (await sendGroups(recipient, list, 'mention', (g, o) => (items.size === 1 ? composeEmail(g[0].item, g[0].notices, o) : composeMentions(g, o)))) {
      await db.prepare('UPDATE notify_prefs SET mentions_sent_at = ? WHERE email = ?').bind(now, recipient).run();
    }
  }
  // Asks "twice a day": together in one email at 9:00 and 14:00 Eastern, working days.
  const slot = askSlot(nowMs);
  for (const [recipient, list] of twice) {
    const p = prefs.get(recipient);
    if (!slot || p.asks_slot === slot || out.sent >= maxEmails) { out.waiting += list.length; continue; }
    await db.prepare('UPDATE notify_prefs SET asks_slot = ? WHERE email = ?').bind(slot, recipient).run();
    await sendGroups(recipient, list, 'ask', composeAskEmail);
  }
  await soft('roundups', () => sendRoundups(env, mode, nowMs, out, stamp));
  // Reminders for asks still open, then the reviews due soon (src/rounds.js). Never fail the flush.
  await soft('ask reminders', () => remindAsks(env, nowMs, out));
  await soft('due reminders', async () => { out.reminders += (await remindDue(env, nowMs)) || 0; });
  return out;
}
const soft = (what, fn) => Promise.resolve().then(fn).catch((e) => console.error(what, 'failed', e && e.message));

/** Is this notice still for this person? (The item may be gone, the mention removed, the comment reassigned, the
 *  reviewer decided.) */
async function stillFor(db, item, x) {
  if (x.kind === 'review') {
    const r = await db.prepare(`SELECT rr.decision, r.closed_at FROM round_reviewers rr JOIN review_rounds r ON r.id = rr.round_id WHERE rr.round_id = ? AND rr.email = ?`)
      .bind(x.detail.round_id || 0, x.recipient).first();
    return !!r && r.decision === 'pending' && !r.closed_at;
  }
  if (x.kind === 'overdue') return true;
  if (!item) return false;
  if (x.kind === 'mention') return item.author_email !== x.recipient && !!(await db.prepare('SELECT 1 AS m FROM mentions WHERE feedback_id = ? AND email = ?').bind(item.id, x.recipient).first());
  if (x.kind === 'assigned') return item.assignee === x.recipient;
  return item.author_email === x.recipient;
}
/** Claim, check, compose, send, settle one email of waiting notices. compose(groups, opts) → { subject, text, html }. */
async function sendNoticeEmail(env, mode, { recipient, list, cls, compose, stamp, out, settings, names, extra = {} }) {
  const db = env.DB;
  const ids = list.map((x) => x.id);
  const at = stamp();
  const claim = await db.prepare(`UPDATE author_notices SET sent_at = ?, outcome = 'sending' WHERE id IN (${marks(ids)}) AND (sent_at IS NULL)`).bind(at, ...ids).run();
  if (!claim.meta || claim.meta.changes !== ids.length) return false;
  const settle = (outcome, l) => (l.length ? db.prepare(`UPDATE author_notices SET outcome = ? WHERE id IN (${marks(l.map((x) => x.id))})`).bind(outcome, ...l.map((x) => x.id)).run() : null);
  const byItem = new Map();
  for (const x of list) { if (!byItem.has(x.feedback_id)) byItem.set(x.feedback_id, []); byItem.get(x.feedback_id).push(x); }
  const groups = []; const gone = [];
  for (const [fid, notices] of byItem) {
    const item = fid ? await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(fid).first() : null;
    const keep = [];
    for (const x of notices) ((await stillFor(db, item, x)) ? keep : gone).push(x);
    if (keep.length) groups.push({ item, notices: keep });
  }
  await settle('gone', gone);
  if (!groups.length) return false;
  const { headers, off } = await listHeaders(env, recipient, cls);
  const sent = groups.flatMap((g) => g.notices);
  const msg = { to: recipient, ...compose(groups, { dateFmt: utc, settings, names, off, ...extra }), headers, replyTo: replyToOf(sent) };
  try {
    await send(env, mode, msg);
    await settle('sent', sent);
    out.sent++;
    return true;
  } catch (e) {
    console.error('email failed', cls, e && e.message);
    await settle('failed', sent);
    out.failed++;
    return false;
  }
}

/** Roundups due now: one email per person listing everything waiting for their daily and/or weekly roundup; never empty. */
export async function sendRoundups(env, mode, nowMs, out, stamp = () => iso(nowMs)) {
  const db = env.DB;
  const e = eastern(nowMs);
  const { results: people } = await db.prepare("SELECT DISTINCT recipient FROM author_notices WHERE sent_at IS NULL AND outcome = 'summary' LIMIT 200").all();
  if (!people.length) return;
  const prefs = await prefsMap(db, people.map((r) => r.recipient));
  for (const { recipient } of people) {
    const p = prefs.get(recipient);
    const { results } = await db.prepare("SELECT * FROM author_notices WHERE recipient = ? AND sent_at IS NULL AND outcome = 'summary' ORDER BY id LIMIT 300").bind(recipient).all();
    const list = results.map((x) => ({ ...x, detail: JSON.parse(x.detail || '{}') }));
    // A choice changed since (e.g. to Off): those go to the app only.
    const stale = list.filter((x) => !roundupFor(p, x.kind)).map((x) => x.id);
    if (stale.length) await db.prepare(`UPDATE author_notices SET sent_at = ?, outcome = 'bell' WHERE id IN (${marks(stale)})`).bind(iso(nowMs), ...stale).run();
    const due = { daily: roundupDue(p, 'daily', nowMs), weekly: roundupDue(p, 'weekly', nowMs) };
    const take = list.filter((x) => { const r = roundupFor(p, x.kind); return r && due[r]; });
    if (!take.length) continue; // a roundup is never sent empty
    const which = [...new Set(take.map((x) => roundupFor(p, x.kind)))];
    const kinds = new Set(take.map((x) => (x.kind === 'mention' ? 'm' : 'o')));
    const cls = kinds.size === 2 ? 'roundup' : kinds.has('m') ? 'mention' : 'summary';
    const names = await namesFor(env, [...new Set(take.map((x) => x.detail.actor).filter(Boolean))]).catch(() => ({}));
    // Roundup rows are claimed from outcome 'summary' (still sent_at IS NULL).
    const ok = await sendNoticeEmail(env, mode, { recipient, list: take, cls, stamp, out, settings: settingsUrl(env), names,
      compose: (g, o) => composeSummary(g, o), extra: { which: which.join(' and '), time: p.hour, day: p.day, working_days: p.working_days } });
    if (ok) {
      await db.prepare('UPDATE notify_prefs SET summary_sent_on = CASE WHEN ? THEN ? ELSE summary_sent_on END, weekly_sent_on = CASE WHEN ? THEN ? ELSE weekly_sent_on END, digest_sent_at = ? WHERE email = ?')
        .bind(which.includes('daily') ? 1 : 0, e.date, which.includes('weekly') ? 1 : 0, e.date, iso(nowMs), recipient).run();
    }
  }
}

// ------------------------------------------------------------------ asks: reminders and overdue
const ASSET_PAGE = { assets: (env, id) => `https://${isStaging(env) ? 'staging-assets' : 'assets'}.overyondrdev.com/a/${encodeURIComponent(id)}` };
/** An asset's name and page, from the newest comment on it (or the project's asset page). */
export async function assetInfo(env, project, asset) {
  const item = await env.DB.prepare('SELECT url, asset_label FROM feedback WHERE COALESCE(project, site) = ? AND asset = ? ORDER BY id DESC LIMIT 1').bind(project, asset).first().catch(() => null);
  const link = item && /^https:\/\//.test(item.url || '') ? item.url.split('?')[0] : ASSET_PAGE[project] ? ASSET_PAGE[project](env, asset) : null;
  return { label: (item && item.asset_label) || asset, link };
}

/** Where an ask stands: { done, label, url }. */
async function askState(env, a) {
  const db = env.DB;
  if (a.kind === 'review') {
    const r = await db.prepare(`SELECT rr.decision, r.closed_at, r.state, r.project, r.asset, r.number FROM round_reviewers rr JOIN review_rounds r ON r.id = rr.round_id
      WHERE rr.round_id = ? AND rr.email = ?`).bind(a.round_id, a.recipient).first();
    if (!r || r.decision !== 'pending' || r.closed_at || r.state !== 'in_review') return { done: true };
    const info = await assetInfo(env, r.project, r.asset);
    return { done: false, label: `${info.label} (round ${r.number})`, url: info.link };
  }
  const item = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(a.feedback_id).first();
  if (!item || CLOSED.includes(item.status)) return { done: true };
  const label = a.kind === 'question' ? `your feedback #${item.id} “${whatOf(item, 50)}”` : clip(whereOf(item), 60);
  if (a.kind === 'assigned') return { done: item.assignee !== a.recipient || item.status === 'in_progress', label, url: itemLink(item) };
  if (item.author_email !== a.recipient) return { done: true };
  const answered = await db.prepare('SELECT 1 AS x FROM comments WHERE feedback_id = ? AND author_email = ? AND created_at > ? LIMIT 1').bind(item.id, a.recipient, a.asked_at).first();
  return { done: !!answered, label, url: itemLink(item) };
}

/** Remind open asks (after 2 and 5 working days, in working hours), then mark them overdue and tell the asker once. */
export async function remindAsks(env, nowMs = Date.now(), out = { reminders: 0 }) {
  if (!inWorkingHours(nowMs)) return 0;
  const db = env.DB;
  const today = eastern(nowMs).date;
  const { results } = await db.prepare('SELECT * FROM email_asks WHERE done_at IS NULL AND overdue_at IS NULL AND asked_at <= ? ORDER BY id LIMIT 50')
    .bind(iso(nowMs - 2 * 86_400_000)).all();
  let sent = 0;
  for (const a of results || []) {
    const st = await askState(env, a);
    if (st.done) { await db.prepare('UPDATE email_asks SET done_at = ? WHERE id = ? AND done_at IS NULL').bind(iso(nowMs), a.id).run(); continue; }
    // "Email twice a day": reminders come with the 9:00 and 14:00 email, not in between.
    if ((await prefsFor(db, a.recipient)).asks === 'twice' && !ASK_SLOTS.includes(eastern(nowMs).hour)) continue;
    if (a.reminded_at && eastern(Date.parse(a.reminded_at)).date === today) continue; // at most one a day
    const days = workingDaysSince(a.asked_at, nowMs);
    if (a.reminders < REMINDER_DAYS.length && days >= REMINDER_DAYS[a.reminders]) {
      const claim = await db.prepare('UPDATE email_asks SET reminders = reminders + 1, reminded_at = ? WHERE id = ? AND reminders = ?').bind(iso(nowMs), a.id, a.reminders).run();
      if (!claim.meta || claim.meta.changes !== 1) continue;
      const asker = a.asker ? (await namesFor(env, [a.asker]).catch(() => ({})))[a.asker] || null : null;
      const { headers } = await listHeaders(env, a.recipient, 'ask');
      try {
        if (await sendEmail(env, { to: a.recipient, ...composeReminder({ kind: a.kind, n: a.reminders + 1, label: st.label, url: st.url, asker }, { settings: settingsUrl(env) }), headers, replyTo: a.asker || null })) { sent++; out.reminders++; }
      } catch (e) { console.error('ask reminder', e && e.message); }
    } else if (a.reminders >= REMINDER_DAYS.length && days >= OVERDUE_DAYS) {
      const claim = await db.prepare('UPDATE email_asks SET overdue_at = ? WHERE id = ? AND overdue_at IS NULL').bind(iso(nowMs), a.id).run();
      if (!claim.meta || claim.meta.changes !== 1 || !a.asker || a.asker === a.recipient) continue;
      // One note in the app for the person who asked (or in their daily summary): never an email.
      const who = (await namesFor(env, [a.recipient]).catch(() => ({})))[a.recipient] || 'A colleague';
      const what = `${who} hasn't ${a.kind === 'review' ? 'reviewed' : a.kind === 'assigned' ? 'handled' : 'answered'} it yet, after two reminders: it shows as overdue.`;
      await db.prepare('INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(a.feedback_id || 0, a.asker, 'overdue', JSON.stringify({ what, label: st.label, url: st.url, ask: a.id }), iso(nowMs)).run();
    }
  }
  return sent;
}

/** Named reviewers just added to a round: one "Please review" each (never to the person adding themselves; never twice). */
export async function requestReview(env, ctx, round, emails, by) {
  if (emailMode(env) === 'off' || !round) return 0;
  const run = async () => {
    let sent = 0;
    const info = await assetInfo(env, round.project, round.asset);
    const who = (await namesFor(env, [by]).catch(() => ({})))[by] || null;
    for (const to of emails) {
      if (!EMAIL_RE.test(to) || to === by) continue;
      if (!(await recordAsk(env.DB, { kind: 'review', ref: `review:${round.id}`, round_id: round.id, recipient: to, asker: by }))) continue;
      // "Email twice a day": the request waits for the next 9:00 or 14:00 email.
      if ((await prefsFor(env.DB, to)).asks === 'twice') {
        await env.DB.prepare('INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at) VALUES (0, ?, ?, ?, ?)')
          .bind(to, 'review', JSON.stringify({ label: info.label, url: info.link, by: who, number: round.number, due: round.due_at || null, round_id: round.id, actor: by }), new Date().toISOString()).run();
        continue;
      }
      const { headers } = await listHeaders(env, to, 'ask');
      try {
        await sendEmail(env, { to, ...composeReviewRequest({ label: info.label, number: round.number, url: info.link, by: who, due: round.due_at || null }, { settings: settingsUrl(env) }), headers, replyTo: by });
        sent++;
      } catch (e) { console.error('review request email', e && e.message); }
    }
    return sent;
  };
  const p = run().catch((e) => { console.error('review requests failed', e && e.message); return 0; });
  if (ctx && typeof ctx.waitUntil === 'function') { ctx.waitUntil(p); return 0; }
  return p;
}

let lastFlush = 0;
/** Opportunistic flush from any API request: at most once a minute per isolate, in the background. */
export function maybeFlush(env, ctx, nowMs = Date.now()) {
  if (emailMode(env) === 'off' || nowMs - lastFlush < 60_000 || !ctx || typeof ctx.waitUntil !== 'function') return;
  lastFlush = nowMs;
  ctx.waitUntil(flushNotices(env, { nowMs }).catch((e) => console.error('notify flush failed', e && e.message)));
}
