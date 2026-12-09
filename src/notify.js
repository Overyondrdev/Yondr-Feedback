// Emails to authors about their own feedback (README "Emails to authors").
// When someone else replies publicly to an item (internal notes never count) or changes its status, the author gets an
// email: at most ONE per item per hour, so a burst of changes arrives as one digest of what happened. Each person can
// turn them off ("Email me about my feedback" in the widget's My feedback tab; on by default; table notify_prefs).
//
// Transport:
//   staging      the staging Outbox (/__staging/outbox, src/staging.js); nothing leaves Cloudflare.
//   resend       production with the RESEND_API_KEY secret, from feedback@overyondrdev.com ("Yondr Feedback").
//   off          production without the key: nothing is queued or sent (the toggle still shows, "emails are off").
// Sending: queueNotice() records the news (author_notices) and flushes in the background. Notices that must wait for the
// hour to pass are sent by a later flush: any later API request (at most once a minute per isolate) and Yondr Ops'
// 5-minute run (POST /api/ops/notify, src/opsync.js). The Worker has no cron of its own (the account's cron slots are used up).
import { isStaging, outboxSend } from './staging.js';
import { remindDue } from './rounds.js';

export const WINDOW_MS = 60 * 60_000;         // one email per item per hour
export const EXPIRE_MS = 3 * 24 * 60 * 60_000; // news older than 3 days that never went out is dropped
export const FROM = 'feedback@overyondrdev.com';
export const FROM_NAME = 'Yondr Feedback';
const STATUS = { new: 'New', reviewing: 'In review', agreed: 'Agreed', planned: 'Planned', in_progress: 'In progress', done: 'Done', wont_do: 'Won’t do', later: 'Later',
  implementing: 'Being built', rejected: 'Closed', already_fixed: 'Already fixed' };
// Owner decisions that are not news for the author: parking an item (Later) and starting to build it (owner's rule,
// 4 Dec 2026: "Later sends nothing"; the author hears when it is live).
export const QUIET = ['later', 'implementing'];
const PROJECTS = { v1: 'the website (V1)', v2: 'the website (V2)', v3: 'the website (V3)', portal: 'the Dev Portal', ads: 'the ad library', requests: 'Marketing requests',
  cards: 'Christmas cards', assets: 'the Asset Library' };

export function emailMode(env) {
  if (isStaging(env)) return 'outbox';
  return env.RESEND_API_KEY ? 'resend' : 'off';
}

/** The page a pinned comment was left on, with ?comment=<id> (opens it with the pin highlighted). */
export function commentLink(item) {
  const u = new URL(item.url);
  u.hash = '';
  u.searchParams.set('comment', String(item.id));
  return u.toString();
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** Is this person getting emails? No row = yes. */
export async function emailMe(db, email) {
  const r = await db.prepare('SELECT email_me FROM notify_prefs WHERE email = ?').bind(email).first();
  return !r || r.email_me !== 0;
}
/** Both of a person's email choices from one read: { email_me, digest } (no row = emails on, no digest). */
export async function prefsFor(db, email) {
  const r = await db.prepare('SELECT * FROM notify_prefs WHERE email = ?').bind(email).first();
  return { email_me: !r || r.email_me !== 0, digest: !!(r && r.digest === 1) };
}
/** Daily digest instead of one email per comment (asset review; owner's second review, 8 Dec 2026)? No row = no. */
export async function digestMe(db, email) {
  const r = await db.prepare('SELECT digest FROM notify_prefs WHERE email = ?').bind(email).first().catch(() => null);
  return !!(r && r.digest === 1);
}
export async function setDigest(db, email, on) {
  await db.prepare(`INSERT INTO notify_prefs (email, email_me, digest, updated_at) VALUES (?, 1, ?, ?)
    ON CONFLICT(email) DO UPDATE SET digest = excluded.digest, updated_at = excluded.updated_at`).bind(email, on ? 1 : 0, new Date().toISOString()).run();
}
export async function setEmailMe(db, email, on) {
  await db.prepare(`INSERT INTO notify_prefs (email, email_me, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET email_me = excluded.email_me, updated_at = excluded.updated_at`).bind(email, on ? 1 : 0, new Date().toISOString()).run();
}

/**
 * Should this change be news for the author? Pure.
 * @param item  the feedback row; actor: who made the change (an email, or 'yondr-ops')
 * @param kind  'status' (detail { from, to }) | 'comment' (detail { body, internal, by })
 */
export function isNews(item, actor, kind, detail = {}) {
  // Asset review: a colleague @mentioned on a thread (detail.to) hears about it once (src/review.js addMentions).
  if (kind === 'mention' || kind === 'assigned') return !!item && /^[^@\s]+@[^@\s]+$/.test(detail.to || '') && String(actor || '').toLowerCase() !== detail.to && !!String(detail.body || '').trim();
  if (!item || !/^[^@\s]+@[^@\s]+$/.test(item.author_email || '')) return false;
  if (actor && String(actor).toLowerCase() === item.author_email) return false; // their own change
  if (kind === 'status') return !!detail.to && detail.from !== detail.to && !QUIET.includes(detail.to) && !(detail.from === 'later' && detail.to === 'new');
  if (kind === 'comment') return !detail.internal && !!String(detail.body || '').trim();
  return false;
}

/** Record news for the author and send what is due in the background. Never throws. */
export async function queueNotice(env, ctx, item, actor, kind, detail = {}, { flush = true } = {}) {
  try {
    if (emailMode(env) === 'off' || !isNews(item, actor, kind, detail)) return false;
    const d = kind === 'comment' ? { body: clip(detail.body, 600), by: detail.by || 'team', ...(detail.question ? { question: true } : {}) }
      : kind === 'mention' || kind === 'assigned' ? { body: clip(detail.body, 600), by: clip(detail.by || 'A colleague', 80) } : { from: detail.from, to: detail.to };
    const recipient = kind === 'mention' || kind === 'assigned' ? detail.to : item.author_email;
    await env.DB.prepare('INSERT INTO author_notices (feedback_id, recipient, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(item.id, recipient, kind, JSON.stringify(d), new Date().toISOString()).run();
    if (!flush) return true;
    const p = flushNotices(env).catch((e) => console.error('notify flush failed', e && e.message));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p); else await p;
    return true;
  } catch (e) {
    console.error('notify queue failed', e && e.message);
    return false;
  }
}

/** The email for one item's news. Pure. notices: author_notices rows (oldest first) with parsed `detail`. */
export function composeEmail(item, notices, { dateFmt = (iso) => iso } = {}) {
  // Someone @mentioned the recipient on a thread that isn't theirs (asset review).
  if (notices.length && notices.every((n) => n.kind === 'mention' || n.kind === 'assigned')) return composeMention(item, notices, dateFmt);
  const statuses = notices.filter((n) => n.kind === 'status');
  const comments = notices.filter((n) => n.kind === 'comment');
  const first = statuses[0];
  const last = statuses[statuses.length - 1];
  const status = first && last && STATUS[last.detail.to] && first.detail.from !== last.detail.to
    ? { from: STATUS[first.detail.from] || first.detail.from, to: STATUS[last.detail.to] } : null;
  const what = clip(item.title || item.message, 80);
  // Denied, Rejected, Already fixed: a kind subject, the reason is in the reply.
  const kindTo = last && ['wont_do', 'rejected'].includes(last.detail.to) ? `About your feedback #${item.id}`
    : last && last.detail.to === 'already_fixed' ? `Your feedback #${item.id} was already fixed — thanks!` : null;
  const subject = kindTo && status ? kindTo
    : status && !comments.length ? `Your feedback #${item.id} is now ${status.to}`
    : comments.length && !status && comments.some((c) => c.detail.question) ? `A question about your feedback #${item.id}`
    : comments.length && !status ? `New reply on your feedback #${item.id}`
    : `Updates on your feedback #${item.id}`;
  const where = PROJECTS[item.project || item.site] || item.project || item.site || 'a Yondr site';
  const lines = [
    'Hello,',
    '',
    `There's news about the feedback you left on ${where}${item.page_title ? ` (${clip(item.page_title, 80)})` : ''}:`,
    `"${what}"`,
    '',
  ];
  if (status) lines.push(`Status: ${status.from} → ${status.to}`);
  for (const c of comments) {
    const who = c.detail.by === 'yondr-ops' ? 'Yondr Ops (automatic)' : 'The team';
    lines.push(`${who} ${c.detail.question ? 'asked you a question' : 'replied'} (${dateFmt(c.created_at)}):`, `  ${c.detail.body}`);
  }
  lines.push('',
    item.anchor_json && /^https:\/\//.test(item.url || '') ? `To reply, open ${commentLink(item)} (it opens with your comment highlighted on the asset).`
      : item.url ? `To reply, open ${item.url} and choose Give feedback → My feedback.` : 'To reply, open the feedback panel on the page and choose My feedback.',
    '',
    'You get this because "Email me about my feedback" is on. You can turn it off in the feedback panel under My feedback.',
    '— Yondr Feedback');
  const text = lines.join('\n');
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1E1E1E">${text.split('\n').map((l) => (l ? `<div>${esc(l)}</div>` : '<br>')).join('')}</div>`;
  return { subject, text, html };
}

function composeMention(item, notices, dateFmt) {
  const where = item.asset_label || PROJECTS[item.project || item.site] || 'a Yondr asset';
  const first = notices[0].detail;
  const assigned = notices.some((n) => n.kind === 'assigned');
  const subject = assigned ? `${clip(first.by, 60)} assigned you a comment on ${clip(where, 60)}` : `${clip(first.by, 60)} mentioned you on ${clip(where, 60)}`;
  const lines = ['Hello,', '', assigned ? `A comment on ${where} was assigned to you:` : `You were mentioned in a comment on ${where}:`, `"${clip(item.title || item.message, 120)}"`, ''];
  for (const n of notices) if (n.kind === 'mention') lines.push(`${n.detail.by} (${dateFmt(n.created_at)}):`, `  ${n.detail.body}`);
  if (assigned) lines.push('Mark it In progress when you start and Done when it is handled, right on the asset.');
  lines.push('', /^https:\/\//.test(item.url || '') ? `To see the thread and reply, open ${commentLink(item)}` : 'Open the asset to see the thread and reply.', '',
    'You can turn these emails off in the feedback panel under My feedback.', '— Yondr Feedback');
  const text = lines.join('\n');
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1E1E1E">${text.split('\n').map((l) => (l ? `<div>${esc(l)}</div>` : '<br>')).join('')}</div>`;
  return { subject, text, html };
}

export const DIGEST_MS = 24 * 60 * 60_000; // a daily digest at most once a day
export const DIGEST_GATHER_MS = 6 * 60 * 60_000; // …once its oldest news is 6 hours old

/** One email with a person's news on every comment since the last digest. Pure. groups: [{ item, notices }]. */
export function composeDigest(groups, { dateFmt = (iso) => iso } = {}) {
  const n = groups.reduce((t, g) => t + g.notices.length, 0);
  const subject = `Your daily feedback digest: ${n} update${n === 1 ? '' : 's'} on ${groups.length} comment${groups.length === 1 ? '' : 's'}`;
  const lines = ['Hello,', '', 'Here is what happened on the comments you follow since your last digest:', ''];
  for (const { item, notices } of groups) {
    lines.push(`• ${clip(item.asset_label || item.page_title || PROJECTS[item.project || item.site] || 'A Yondr page', 60)}: "${clip(item.title || item.message, 90)}"`);
    for (const x of notices) {
      const d = x.detail || {};
      const what = x.kind === 'status' ? `Status: ${STATUS[d.from] || d.from} → ${STATUS[d.to] || d.to}`
        : x.kind === 'assigned' ? `${d.by} assigned it to you` : x.kind === 'mention' ? `${d.by} mentioned you: ${clip(d.body, 140)}`
          : `${d.question ? 'A question for you' : 'A reply'}: ${clip(d.body, 140)}`;
      lines.push(`    ${what} (${dateFmt(x.created_at)})`);
    }
    lines.push(`    ${/^https:\/\//.test(item.url || '') ? (item.anchor_json ? commentLink(item) : item.url) : ''}`.trimEnd(), '');
  }
  lines.push('You get one digest a day because you chose "Daily digest" for your emails. You can change it in the comments panel on any asset.', '— Yondr Feedback');
  const text = lines.join('\n');
  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1E1E1E">${text.split('\n').map((l) => (l ? `<div>${esc(l)}</div>` : '<br>')).join('')}</div>`;
  return { subject, text, html };
}

/** Send an email the way this tool sends all of them (Outbox on staging). For src/rounds.js reminders. */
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
    body: JSON.stringify({ from: `${FROM_NAME} <${FROM}>`, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const utc = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? String(iso) : `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
};
export { utc as formatUtc };

/** Is there anything for flushNotices to do? One query: pending notices, or reviewers whose round is due today/tomorrow. */
export async function hasWork(db, nowMs = Date.now()) {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const tomorrow = new Date(nowMs + 86_400_000).toISOString().slice(0, 10);
  try {
    const r = await db.prepare(`SELECT EXISTS (SELECT 1 FROM author_notices WHERE sent_at IS NULL) AS pending,
      EXISTS (SELECT 1 FROM round_reviewers rr JOIN review_rounds r ON r.id = rr.round_id WHERE rr.decision = 'pending'
        AND rr.reminded_at IS NULL AND r.closed_at IS NULL AND r.due_at IS NOT NULL AND r.due_at >= ? AND r.due_at <= ?) AS due`)
      .bind(today, tomorrow).first();
    return !!(r && (r.pending || r.due));
  } catch (e) {
    console.error('notify check failed; flushing anyway', e && e.message);
    return true;
  }
}

/** Send every item's news that is due (nothing sent for that item and person in the last hour). */
export async function flushNotices(env, { nowMs = Date.now(), maxEmails = 20 } = {}) {
  const mode = emailMode(env);
  const out = { sent: 0, off: 0, waiting: 0, failed: 0, expired: 0 };
  if (mode === 'off') return out;
  const db = env.DB;
  // Nothing waiting and no review due soon (the usual case): one read, then done.
  if (!(await hasWork(db, nowMs))) return out;
  const now = new Date(nowMs).toISOString();
  const exp = await db.prepare("UPDATE author_notices SET sent_at = ?, outcome = 'expired' WHERE sent_at IS NULL AND created_at < ?")
    .bind(now, new Date(nowMs - EXPIRE_MS).toISOString()).run();
  out.expired = (exp.meta && exp.meta.changes) || 0;
  const { results } = await db.prepare('SELECT * FROM author_notices WHERE sent_at IS NULL ORDER BY id LIMIT 300').all();
  // People who chose the daily digest: their news waits for one email a day (sendDigests below).
  const digestPeople = new Map(((await db.prepare('SELECT email, digest_sent_at FROM notify_prefs WHERE digest = 1 AND email_me != 0').all().catch(() => ({ results: [] }))).results || [])
    .map((r) => [r.email, r.digest_sent_at]));
  const groups = new Map();
  const digests = new Map();
  for (const n of results) {
    if (digestPeople.has(n.recipient)) {
      if (!digests.has(n.recipient)) digests.set(n.recipient, []);
      digests.get(n.recipient).push({ ...n, detail: JSON.parse(n.detail || '{}') });
      continue;
    }
    const k = `${n.feedback_id}|${n.recipient}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ ...n, detail: JSON.parse(n.detail || '{}') });
  }
  for (const list of groups.values()) {
    if (out.sent >= maxEmails) { out.waiting += list.length; continue; }
    const { feedback_id: fid, recipient } = list[0];
    // 'sending' counts too: another flush may be sending this item's email right now.
    const last = await db.prepare("SELECT MAX(sent_at) AS at FROM author_notices WHERE feedback_id = ? AND recipient = ? AND outcome IN ('sent', 'sending')").bind(fid, recipient).first();
    if (last && last.at && nowMs - Date.parse(last.at) < WINDOW_MS) { out.waiting += list.length; continue; }
    const ids = list.map((n) => n.id);
    const marks = ids.map(() => '?').join(',');
    const settle = (outcome) => db.prepare(`UPDATE author_notices SET outcome = ? WHERE id IN (${marks})`).bind(outcome, ...ids).run();
    // Claim the group, so two flushes at the same moment can't both send it.
    const claim = await db.prepare(`UPDATE author_notices SET sent_at = ?, outcome = 'sending' WHERE id IN (${marks}) AND sent_at IS NULL`).bind(now, ...ids).run();
    if (!claim.meta || claim.meta.changes !== ids.length) continue;
    const item = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(fid).first();
    // News for the author, or (asset review) for someone still mentioned on the item.
    // (or, asset review, the person a comment is assigned to)
    const mentionOnly = list.every((n) => n.kind === 'mention' || n.kind === 'assigned');
    const stillThere = item && (mentionOnly
      ? (item.assignee === recipient && list.some((n) => n.kind === 'assigned'))
        || (item.author_email !== recipient && !!(await db.prepare('SELECT 1 AS m FROM mentions WHERE feedback_id = ? AND email = ?').bind(fid, recipient).first()))
      : item.author_email === recipient);
    if (!stillThere) { await settle('gone'); continue; }
    if (!(await emailMe(db, recipient))) { await settle('off'); out.off++; continue; }
    const msg = { to: recipient, ...composeEmail(item, list, { dateFmt: utc }) };
    try {
      await send(env, mode, msg);
      await settle('sent');
      out.sent++;
    } catch (e) {
      console.error('author email failed', fid, e && e.message);
      await settle('failed');
      out.failed++;
    }
  }
  for (const [recipient, list] of digests) {
    const lastAt = digestPeople.get(recipient);
    // At most one a day, and only once the oldest news has waited DIGEST_GATHER_MS (so it gathers a day's worth).
    const oldest = Math.min(...list.map((x) => Date.parse(x.created_at)));
    if ((lastAt && nowMs - Date.parse(lastAt) < DIGEST_MS) || nowMs - oldest < DIGEST_GATHER_MS) { out.waiting += list.length; continue; }
    const ids = list.map((x) => x.id);
    const marks = ids.map(() => '?').join(',');
    const claim = await db.prepare(`UPDATE author_notices SET sent_at = ?, outcome = 'sending' WHERE id IN (${marks}) AND sent_at IS NULL`).bind(now, ...ids).run();
    if (!claim.meta || claim.meta.changes !== ids.length) continue;
    const byItem = new Map();
    for (const x of list) { if (!byItem.has(x.feedback_id)) byItem.set(x.feedback_id, []); byItem.get(x.feedback_id).push(x); }
    const groupsOut = [];
    for (const [fid, notices] of byItem) {
      const item = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(fid).first();
      if (item) groupsOut.push({ item, notices });
    }
    const outcome = groupsOut.length ? 'sent' : 'gone';
    try {
      if (groupsOut.length) {
        await send(env, mode, { to: recipient, ...composeDigest(groupsOut, { dateFmt: utc }) });
        await db.prepare('UPDATE notify_prefs SET digest_sent_at = ? WHERE email = ?').bind(now, recipient).run();
        out.sent++;
      }
      await db.prepare(`UPDATE author_notices SET outcome = ? WHERE id IN (${marks})`).bind(outcome, ...ids).run();
    } catch (e) {
      console.error('digest email failed', e && e.message);
      await db.prepare(`UPDATE author_notices SET outcome = 'failed' WHERE id IN (${marks})`).bind(...ids).run();
      out.failed++;
    }
  }
  // Review rounds: "due soon" reminders to named reviewers who haven't decided (src/rounds.js). Never fails the flush.
  await remindDue(env, nowMs).catch((e) => console.error('due reminders failed', e && e.message));
  return out;
}

let lastFlush = 0;
/** Opportunistic flush from any API request: at most once a minute per isolate, in the background. */
export function maybeFlush(env, ctx, nowMs = Date.now()) {
  if (emailMode(env) === 'off' || nowMs - lastFlush < 60_000 || !ctx || typeof ctx.waitUntil !== 'function') return;
  lastFlush = nowMs;
  ctx.waitUntil(flushNotices(env, { nowMs }).catch((e) => console.error('notify flush failed', e && e.message)));
}
