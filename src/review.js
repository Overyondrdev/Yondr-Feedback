// Asset review (owner's request, 7 Dec 2026: "Users need to be able to click on a specific area and leave feedback …
// I should see avatars on the asset where comments have been left so that i'm not leaving the same feedback twice and so
// I can agree or disagree with the feedback … Feedback is specific to the asset"). README "Asset review".
//
// The Asset Library's viewer draws the review (markers, threads, toolbar); this file holds the data rules it relies on:
//   - avatars: initials and a stable colour per person (never an email address or a photo);
//   - reactions: Agree / Disagree, stored in the existing `votes` table (+1 / -1, one per person and item), so the
//     dashboard's score and "Most agreed" count them too;
//   - mentions: @colleague on a thread (table `mentions`): they may then see and reply to it, and get one email;
//   - the asset's review state (In review → Changes requested → Approved, table `asset_reviews`) and a digest of its
//     open comments (counts always; one Workers AI sentence when it answers, no names or emails in the prompt).
import { namesFor } from './people.js';
import { queueNotice } from './notify.js';
import { soft } from './resilience.js';

export const REVIEW_STATES = ['in_review', 'changes_requested', 'approved'];
export const REVIEW_LABEL = { in_review: 'In review', changes_requested: 'Changes requested', approved: 'Approved', published: 'Published' };
export const CLOSED = ['done', 'wont_do', 'later', 'rejected', 'already_fixed'];
export const MAX_MENTIONS = 10;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const now = () => new Date().toISOString();
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** 0..11: the colour of a person's avatar, the same on every asset. FNV-1a over the address; only 12 buckets. Pure. */
export function hueOf(email) {
  let h = 0x811c9dc5;
  for (const ch of String(email || '').toLowerCase()) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % 12;
}
/** "Val V." → "VV", "Bea Brand-admin" → "BB", "A colleague" → "AC". Pure. */
export function initialsOf(name) {
  const parts = String(name || '').replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p));
  if (!parts.length) return '?';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
/** Avatar fields for an author (name as others see it; "You" is only a label, the initials stay theirs). */
export function avatarOf(email, name) {
  return { initials: initialsOf(name), hue: hueOf(email) };
}

/** Reactions on these items: id → { agree, disagree, mine (1 | -1 | 0), people: [{ name, value }] }. Names only. */
export async function reactionsFor(env, ids, me) {
  const out = {};
  for (const id of ids) out[id] = { agree: 0, disagree: 0, mine: 0, people: [] };
  if (!ids.length) return out;
  const rows = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT feedback_id, email, value FROM votes WHERE feedback_id IN (${chunk.map(() => '?').join(',')}) ORDER BY created_at`).bind(...chunk).all();
    rows.push(...results);
  }
  const names = await namesFor(env, [...new Set(rows.map((r) => r.email))]);
  for (const r of rows) {
    const o = out[r.feedback_id];
    if (!o) continue;
    if (r.value > 0) o.agree++; else if (r.value < 0) o.disagree++;
    if (r.email === me) o.mine = r.value;
    o.people.push({ name: r.email === me ? 'You' : names[r.email], value: r.value, ...avatarOf(r.email, names[r.email]) });
  }
  return out;
}

/** Set (or take back, value 0) this person's reaction; recomputes the item's score. Returns the item's reactions. */
export async function setReaction(env, id, email, value) {
  const v = value === 1 || value === -1 ? value : 0;
  if (v) {
    await env.DB.prepare('INSERT INTO votes (feedback_id, email, value, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(feedback_id, email) DO UPDATE SET value = excluded.value, created_at = excluded.created_at')
      .bind(id, email, v, now()).run();
  } else {
    await env.DB.prepare('DELETE FROM votes WHERE feedback_id = ? AND email = ?').bind(id, email).run();
  }
  const s = await env.DB.prepare('SELECT COALESCE(SUM(value), 0) AS s FROM votes WHERE feedback_id = ?').bind(id).first();
  await env.DB.prepare('UPDATE feedback SET score = ? WHERE id = ?').bind(s.s, id).run();
  return (await reactionsFor(env, [id], email))[id];
}

// ------------------------------------------------------------------ mentions

/** The colleagues to mention: work addresses only (ALLOWED_EMAIL_DOMAINS), not the person mentioning, at most 10. Pure. */
export function cleanMentions(list, by, domains = 'overyondr.com') {
  const allowed = String(domains || 'overyondr.com').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const e = String(v ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(e) || e.length > 200 || !allowed.includes(e.split('@')[1]) || e === by || out.includes(e)) continue;
    out.push(e);
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
}

/** Record mentions (first mention per person and item wins) and queue one email to each newly mentioned person. */
export async function addMentions(env, ctx, item, by, emails, commentId, body) {
  const fresh = [];
  for (const e of emails) {
    if (e === item.author_email) continue; // the author already hears about every reply
    const r = await env.DB.prepare('INSERT INTO mentions (feedback_id, email, by_email, comment_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(feedback_id, email) DO NOTHING')
      .bind(item.id, e, by, commentId ?? null, now()).run();
    if (r.meta && r.meta.changes) fresh.push(e);
  }
  if (!fresh.length) return [];
  const who = (await namesFor(env, [by]))[by];
  for (const e of fresh) await queueNotice(env, ctx, item, by, 'mention', { to: e, body, by: who });
  return fresh;
}

/** Is this person mentioned on the item? */
export async function isMentioned(env, id, email) {
  return !!(await env.DB.prepare('SELECT 1 AS m FROM mentions WHERE feedback_id = ? AND email = ?').bind(id, email).first());
}

/** People mentioned on these items: id → [{ name, initials, hue }]. */
export async function mentionsFor(env, ids) {
  const out = {};
  if (!ids.length) return out;
  const { results } = await env.DB.prepare(`SELECT feedback_id, email FROM mentions WHERE feedback_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`).bind(...ids).all();
  const names = await namesFor(env, [...new Set(results.map((r) => r.email))]);
  for (const r of results) (out[r.feedback_id] ||= []).push({ name: names[r.email], ...avatarOf(r.email, names[r.email]) });
  return out;
}

// ------------------------------------------------------------------ carry forward

/** The versions a thread was carried forward to (JSON array), with one more added. Pure. */
export function carryList(json, add = null, from = null) {
  let list = [];
  try { list = JSON.parse(json || '[]'); } catch { list = []; }
  list = (Array.isArray(list) ? list : []).filter((v) => typeof v === 'string' && VERSION_RE.test(v));
  if (add && VERSION_RE.test(add) && add !== from && !list.includes(add)) list.push(add);
  return list.slice(0, 20);
}
export const validVersion = (v) => typeof v === 'string' && VERSION_RE.test(v);

// ------------------------------------------------------------------ review state and digest

/** A review state change, cleaned, or { error }. Pure. */
export function cleanReview(b) {
  if (!b || !REVIEW_STATES.includes(b.state)) return { error: 'Choose In review, Changes requested or Approved.' };
  const version = validVersion(b.version) ? b.version : null;
  return { state: b.state, summary: clip(b.summary, 280) || null, version };
}

const KIND = { design: 'change', content: 'wording', bug: 'problem', idea: 'idea', question: 'question', praise: 'praise', other: 'other' };
/** Counts of the open comments on an asset, and a plain sentence. Pure. items: feedback rows (anchor parsed). */
export function countDigest(items) {
  const open = items.filter((i) => !CLOSED.includes(i.status));
  const byPage = {};
  const byKind = {};
  for (const i of open) {
    const p = i.anchor ? `Page ${i.anchor.page || 1}` : 'General';
    byPage[p] = (byPage[p] || 0) + 1;
    const k = KIND[i.type] || 'other';
    byKind[k] = (byKind[k] || 0) + 1;
  }
  const questions = open.filter((i) => i.awaiting_author).length;
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : w.endsWith('s') ? '' : 's'}`;
  const pages = Object.entries(byPage).sort((a, b) => (a[0] === 'General') - (b[0] === 'General') || a[0].localeCompare(b[0], 'en', { numeric: true })).map(([p, n]) => `${n} on ${p === 'General' ? 'the whole asset' : p.toLowerCase()}`);
  const kinds = Object.entries(byKind).sort((a, b) => b[1] - a[1]).map(([k, n]) => pl(n, k));
  const text = open.length
    ? `${open.length} open: ${pages.join(', ')} · ${kinds.join(', ')}${questions ? ` · ${pl(questions, 'question')} waiting for an answer` : ''}`
    : 'No open comments.';
  return { open: open.length, resolved: items.length - open.length, by_page: byPage, by_kind: byKind, questions, text };
}

const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
/** One AI sentence grouping the open comments into themes, or null. Messages only: no names, emails or ids. */
export async function aiLine(env, items) {
  const open = items.filter((i) => !CLOSED.includes(i.status)).slice(0, 40);
  if (!env.AI || open.length < 2) return null;
  const lines = open.map((i) => `- ${clip(i.message, 300).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')}`);
  const prompt = `These are open review comments on one design (a flyer, photo or logo). Group them into at most 4 themes and answer with ONE plain sentence of at most 25 words that counts them, like "3 about the headline, 2 about colour, 1 about the footer". No names, no quotes, no advice.\n\n${lines.join('\n')}`;
  const out = await env.AI.run(AI_MODEL, { messages: [{ role: 'user', content: prompt }], max_tokens: 80, temperature: 0.1 });
  const text = typeof out === 'string' ? out : out && out.response != null ? out.response : (out && out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content) || '';
  const line = clip(String(text).split('\n').find((l) => l.trim()) || '', 200).replace(/^["']|["']$/g, '');
  return line || null;
}

/** The stored review of an asset, as the API shows it (no email addresses). */
export async function readReview(env, project, asset, withDigest) {
  const r = await env.DB.prepare('SELECT * FROM asset_reviews WHERE project = ? AND asset = ?').bind(project, asset).first();
  if (!r) return null;
  const names = await namesFor(env, [r.updated_by, r.approved_by, r.published_by].filter(Boolean));
  const by = names[r.updated_by];
  let digest = null;
  try { digest = withDigest && r.digest_json ? JSON.parse(r.digest_json) : null; } catch { digest = null; }
  return { state: r.state, label: REVIEW_LABEL[r.state] || r.state, summary: r.summary, version: r.version, updated_at: r.updated_at,
    updated_by_name: by, updated_by: avatarOf(r.updated_by, by), digest, digest_at: withDigest ? r.digest_at : null,
    // The review record (src/workflow.js): approval and, once published, the frozen facts.
    approved_by_name: r.approved_by ? names[r.approved_by] : null, approved_at: r.approved_at || null,
    published_by_name: r.published_by ? names[r.published_by] : null, published_at: r.published_at || null,
    published_version: r.published_version || null, publish_forced: !!r.publish_forced, open_at_publish: r.open_at_publish ?? null,
    frozen: r.state === 'published' };
}

/** Change an asset's review state (the caller checked who may). */
export async function writeReview(env, user, project, asset, clean) {
  const before = await env.DB.prepare('SELECT state FROM asset_reviews WHERE project = ? AND asset = ?').bind(project, asset).first();
  const at = now();
  await env.DB.prepare(`INSERT INTO asset_reviews (project, asset, state, summary, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project, asset) DO UPDATE SET state = excluded.state, summary = excluded.summary, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(project, asset, clean.state, clean.summary, clean.version, user.email, at).run();
  if (clean.state === 'approved') await env.DB.prepare('UPDATE asset_reviews SET approved_by = ?, approved_at = ? WHERE project = ? AND asset = ?').bind(user.email, at, project, asset).run();
  await soft('activity log (review_state)', () => env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (NULL, ?, ?, ?, ?)')
    .bind(user.email, 'review_state', JSON.stringify({ project, asset, from: before ? before.state : null, to: clean.state, version: clean.version }), now()).run());
}

/** Work out and store the digest of an asset's open comments (counts always; the AI line when it answers). */
export async function writeDigest(env, project, asset, items) {
  const counts = countDigest(items);
  const ai = await soft('review digest (AI)', () => aiLine(env, items), null);
  const digest = { ...counts, ai };
  const at = now();
  const exists = await env.DB.prepare('SELECT 1 AS x FROM asset_reviews WHERE project = ? AND asset = ?').bind(project, asset).first();
  if (exists) await env.DB.prepare('UPDATE asset_reviews SET digest_json = ?, digest_at = ? WHERE project = ? AND asset = ?').bind(JSON.stringify(digest), at, project, asset).run();
  return { ...digest, at };
}

/** Publish: freeze the review (the caller checked publishProblem). */
export async function freezeReview(env, user, project, asset, { version, forced, open }) {
  const at = now();
  await env.DB.prepare(`UPDATE asset_reviews SET state = 'published', published_by = ?, published_at = ?, published_version = ?, publish_forced = ?, open_at_publish = ?,
    updated_by = ?, updated_at = ? WHERE project = ? AND asset = ?`).bind(user.email, at, version || null, forced ? 1 : 0, open, user.email, at, project, asset).run();
  await soft('activity log (review_published)', () => env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (NULL, ?, ?, ?, ?)')
    .bind(user.email, 'review_published', JSON.stringify({ project, asset, version: version || null, forced: !!forced, open }), at).run());
}
/** Reopen review: a new round (In review) on a version; the last publication stays on record. */
export async function reopenReview(env, user, project, asset, version) {
  const at = now();
  await env.DB.prepare(`UPDATE asset_reviews SET state = 'in_review', version = ?, summary = NULL, approved_by = NULL, approved_at = NULL, updated_by = ?, updated_at = ?
    WHERE project = ? AND asset = ?`).bind(version || null, user.email, at, project, asset).run();
  await soft('activity log (review_reopened)', () => env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (NULL, ?, ?, ?, ?)')
    .bind(user.email, 'review_reopened', JSON.stringify({ project, asset, version: version || null }), at).run());
}
/** Is feedback on this asset closed (its review published)? */
export async function isFrozen(env, project, asset) {
  if (!project || !asset) return false;
  const r = await env.DB.prepare("SELECT 1 AS f FROM asset_reviews WHERE project = ? AND asset = ? AND state = 'published'").bind(project, asset).first();
  return !!r;
}
export const FROZEN = 'Feedback on this asset is closed: it was published. An owner can reopen the review.';
