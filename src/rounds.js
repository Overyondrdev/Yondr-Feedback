// Review rounds (owner's second review of the asset review, 8 Dec 2026: "The messages at the top aren't useful in their
// current state and won't scale for mass rounds of feedback - we need a system that scales and can work in multiple
// complex senecios"). README "Asset review" → "Review rounds". Modelled on Ziflow, Filestage and Frame.io.
//
//   A round per asset version, numbered (Round 1, 2, 3 …), with a state (In review → Changes requested → Approved →
//   Published), an optional due date, named reviewers each with a decision (Pending / Approved / Changes requested),
//   and "Require these reviewers to approve" (off by default): with it on, Approved waits for every named reviewer.
//   asset_reviews stays the asset's CURRENT state (src/review.js, unchanged rows); the current round mirrors it:
//     - an asset reviewed before rounds existed gets its round 1 the first time it is read (nothing is rewritten);
//     - a state change on a newer version closes the current round (outcome = its state) and opens the next;
//     - Publish closes the round as Published; Reopen review opens the next round.
//   Comments belong to the round of the version they were left on (or carried forward to); comments with no version or
//   no spot belong to the current round.
//   Emails (the email rule, src/notify.js): a newly named reviewer gets one "Please review" (an ask: right away, never
//   twice, not for adding yourself). "Due soon": named reviewers who haven't decided get one reminder the day before the
//   due date, on working days 8:00–18:00 Eastern; it counts towards the ask's two reminders (sent from the notification
//   flush that already runs on every API request and Yondr Ops' 5-minute call; no new cron).
import { avatarOf, CLOSED, REVIEW_LABEL, validVersion } from './review.js';
import { namesFor } from './people.js';
import { ASK_SLOTS, composeReminder, eastern, inWorkingHours, assetInfo, listHeaders, prefsFor, requestReview, sendEmail, settingsUrl } from './notify.js';

export const DECISIONS = ['pending', 'approved', 'changes_requested'];
export const DECISION_LABEL = { pending: 'Pending', approved: 'Approved', changes_requested: 'Changes requested' };
const now = () => new Date().toISOString();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A due date (YYYY-MM-DD), null to clear, or undefined if invalid. Pure. */
export function cleanDue(v) {
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return undefined;
  return v;
}

export async function roundRows(env, project, asset) {
  const { results } = await env.DB.prepare('SELECT * FROM review_rounds WHERE project = ? AND asset = ? ORDER BY number').bind(project, asset).all();
  return results;
}
export async function currentRound(env, project, asset) {
  return env.DB.prepare('SELECT * FROM review_rounds WHERE project = ? AND asset = ? ORDER BY number DESC LIMIT 1').bind(project, asset).first();
}

/** The current round; an asset reviewed before rounds existed gets its round 1 from its stored review (read-time). */
export async function ensureRound(env, project, asset) {
  const cur = await currentRound(env, project, asset);
  if (cur) return cur;
  const r = await env.DB.prepare('SELECT * FROM asset_reviews WHERE project = ? AND asset = ?').bind(project, asset).first();
  if (!r) return null;
  const published = r.state === 'published';
  await env.DB.prepare(`INSERT OR IGNORE INTO review_rounds (project, asset, number, version, state, summary, created_by, created_at, updated_by, updated_at, closed_at, outcome)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(project, asset, r.published_version || r.version || null, r.state, r.summary || null, r.updated_by, r.updated_at,
    r.updated_by, r.updated_at, published ? r.published_at || r.updated_at : null, published ? 'published' : null).run();
  return currentRound(env, project, asset);
}

async function openRound(env, user, project, asset, number, { version, state = 'in_review', summary = null }) {
  const at = now();
  await env.DB.prepare(`INSERT INTO review_rounds (project, asset, number, version, state, summary, created_by, created_at, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(project, asset, number, version || null, state, summary, user.email, at, user.email, at).run();
  await log(env, user, 'round_opened', { project, asset, number, version: version || null });
}
async function closeRound(env, round, outcome) {
  await env.DB.prepare('UPDATE review_rounds SET closed_at = ?, outcome = ? WHERE id = ? AND closed_at IS NULL').bind(now(), outcome, round.id).run();
}
async function log(env, user, action, detail) {
  try {
    await env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (NULL, ?, ?, ?, ?)').bind(user.email, action, JSON.stringify(detail), now()).run();
  } catch (e) { console.error('activity log', action, e && e.message); }
}

/**
 * May the current round become Approved? With "Require these reviewers to approve" on, every named reviewer must have
 * approved. Pure. Returns null or [status, message].
 */
export function approvalProblem(round, reviewers, { state, version } = {}) {
  if (state !== 'approved' || !round || !round.require_reviewers) return null;
  if (version && round.version && version !== round.version) return null; // a new round starts; its rule is off
  const waiting = reviewers.filter((r) => r.decision !== 'approved');
  if (!waiting.length) return null;
  return [409, `This round needs every named reviewer to approve first: ${waiting.length} still ${waiting.length === 1 ? 'has' : 'have'} to.`];
}
export async function reviewerRows(env, roundId) {
  const { results } = await env.DB.prepare('SELECT * FROM round_reviewers WHERE round_id = ? ORDER BY added_at, id').bind(roundId).all();
  return results;
}

/** After the asset's review state changed (src/review.js writeReview): keep the rounds in step. Call ensureRound() BEFORE
 *  writing the new state, so an older review's round 1 keeps its own version. */
export async function syncRound(env, user, project, asset, { state, summary, version }) {
  const cur = await ensureRound(env, project, asset);
  if (!cur) return;
  if (version && cur.version && version !== cur.version) {
    // A newer version under review: the round of the old one ends with what it reached; the next round starts.
    if (!cur.closed_at) await closeRound(env, cur, cur.state);
    await openRound(env, user, project, asset, cur.number + 1, { version, state, summary });
    return;
  }
  await env.DB.prepare('UPDATE review_rounds SET state = ?, summary = ?, version = COALESCE(version, ?), updated_by = ?, updated_at = ? WHERE id = ?')
    .bind(state, summary, version || null, user.email, now(), cur.id).run();
}
/** Publish closes the current round as Published. */
export async function publishRound(env, user, project, asset) {
  const cur = await ensureRound(env, project, asset);
  if (!cur) return;
  await env.DB.prepare("UPDATE review_rounds SET state = 'published', updated_by = ?, updated_at = ?, closed_at = ?, outcome = 'published' WHERE id = ?").bind(user.email, now(), now(), cur.id).run();
}
/** Reopen review: the next round, In review, on this version. */
export async function reopenRound(env, user, project, asset, version) {
  const cur = await ensureRound(env, project, asset);
  if (cur && !cur.closed_at) await closeRound(env, cur, cur.state);
  await openRound(env, user, project, asset, cur ? cur.number + 1 : 1, { version });
}

/** Change the current round's settings and reviewers (the caller checked "manage"). Returns null or [status, message]. */
export async function updateRound(env, user, project, asset, b, cleanEmails, ctx = null) {
  const cur = await ensureRound(env, project, asset);
  if (!cur) return [409, 'Set a review state first: that starts round 1.'];
  if (cur.closed_at) return [409, 'This round is closed.'];
  const sets = []; const args = [];
  if ('due_at' in b) {
    const d = cleanDue(b.due_at);
    if (d === undefined) return [400, 'Choose a due date (YYYY-MM-DD) or none.'];
    sets.push('due_at = ?'); args.push(d);
  }
  if ('require_reviewers' in b) { sets.push('require_reviewers = ?'); args.push(b.require_reviewers ? 1 : 0); }
  if (sets.length) await env.DB.prepare(`UPDATE review_rounds SET ${sets.join(', ')}, updated_by = ?, updated_at = ? WHERE id = ?`).bind(...args, user.email, now(), cur.id).run();
  const add = cleanEmails(b.add || []);
  const added = [];
  for (const email of add.slice(0, 25)) {
    const r = await env.DB.prepare('INSERT OR IGNORE INTO round_reviewers (round_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(cur.id, email, user.email, now()).run();
    if (r.meta && r.meta.changes) added.push(email);
  }
  // Each newly named reviewer is asked to review (an ask under the email rule: right away, once).
  if (added.length && cur.state === 'in_review') {
    const round = sets.length ? await currentRound(env, project, asset) : cur;
    await requestReview(env, ctx, round, added, user.email);
  }
  const remove = (Array.isArray(b.remove) ? b.remove : []).map(Number).filter(Number.isInteger).slice(0, 25);
  for (const id of remove) await env.DB.prepare('DELETE FROM round_reviewers WHERE id = ? AND round_id = ?').bind(id, cur.id).run();
  await log(env, user, 'round_updated', { project, asset, number: cur.number, ...(sets.length ? { settings: Object.keys(b).filter((k) => k === 'due_at' || k === 'require_reviewers') } : {}), added: add.length, removed: remove.length });
  return null;
}
/** A named reviewer's own decision on the current round. Returns null or [status, message]. */
export async function decide(env, user, project, asset, decision, note) {
  if (!DECISIONS.includes(decision)) return [400, 'Choose Approved, Changes requested or Pending.'];
  const cur = await ensureRound(env, project, asset);
  if (!cur || cur.closed_at) return [409, 'There is no open round to decide on.'];
  const row = await env.DB.prepare('SELECT id FROM round_reviewers WHERE round_id = ? AND email = ?').bind(cur.id, user.email).first();
  if (!row) return [403, 'Only the reviewers named on this round give a decision.'];
  await env.DB.prepare('UPDATE round_reviewers SET decision = ?, note = ?, decided_at = ? WHERE id = ?')
    .bind(decision, String(note || '').trim().slice(0, 280) || null, decision === 'pending' ? null : now(), row.id).run();
  await log(env, user, 'round_decision', { project, asset, number: cur.number, decision });
  return null;
}

/** Does this comment belong to this round? (its version, a version it was carried to, or none: the current round). Pure. */
export function inRound(item, round, isCurrent) {
  const a = item.anchor;
  const v = a && a.version;
  if (!v) return isCurrent;
  return v === round.version || (Array.isArray(item.carried) && item.carried.includes(round.version)) || (!round.version && isCurrent);
}
/** Counts of a round's comments. Pure. items: as the annotations API shows them (status, awaiting_author, anchor, carried). */
export function roundCounts(items, round, isCurrent) {
  const mine = items.filter((it) => inRound(it, round, isCurrent));
  const open = mine.filter((it) => !CLOSED.includes(it.status));
  return { total: mine.length, open: open.length, resolved: mine.length - open.length, questions: open.filter((it) => it.awaiting_author).length };
}

/** The rounds as the API shows them: no email addresses; reviewers by name and avatar, with their decision and how many comments they left. */
export async function readRounds(env, project, asset, items, rows, user) {
  const cur = await ensureRound(env, project, asset);
  if (!cur) return [];
  const rounds = await roundRows(env, project, asset);
  const reviewersBy = new Map();
  for (const r of rounds) reviewersBy.set(r.id, await reviewerRows(env, r.id));
  const emails = new Set();
  for (const list of reviewersBy.values()) for (const x of list) emails.add(x.email);
  const names = await namesFor(env, [...emails]);
  const byAuthor = (round, isCurrent, email) => rows.filter((r) => r.author_email === email && inRound(r, round, isCurrent)).length;
  return rounds.map((r) => {
    const isCurrent = r.id === cur.id;
    const reviewers = reviewersBy.get(r.id).map((x) => ({ id: x.id, name: x.email === user.email ? 'You' : names[x.email], ...avatarOf(x.email, names[x.email]), me: x.email === user.email,
      decision: x.decision, label: DECISION_LABEL[x.decision] || x.decision, decided_at: x.decided_at, note: x.note || null, comments: byAuthor(r, isCurrent, x.email) }));
    return { id: r.id, number: r.number, version: r.version, state: r.state, label: REVIEW_LABEL[r.state] || r.state, current: isCurrent,
      due_at: r.due_at || null, require_reviewers: !!r.require_reviewers, summary: r.summary || null, created_at: r.created_at, closed_at: r.closed_at || null,
      outcome: r.outcome || null, reviewers, decided: reviewers.filter((x) => x.decision !== 'pending').length, counts: roundCounts(items, r, isCurrent) };
  });
}

/** "Due soon": one reminder to each named reviewer still Pending on an open round due within a day. Working days,
 *  8:00–18:00 Eastern only; it counts towards the ask's two reminders and never comes the same day as another one. */
export async function remindDue(env, nowMs = Date.now()) {
  if (!inWorkingHours(nowMs)) return 0;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const tomorrow = new Date(nowMs + 86_400_000).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(`SELECT rr.id, rr.email, rr.round_id, r.asset, r.project, r.number, r.due_at, r.version FROM round_reviewers rr JOIN review_rounds r ON r.id = rr.round_id
    WHERE rr.decision = 'pending' AND rr.reminded_at IS NULL AND r.closed_at IS NULL AND r.due_at IS NOT NULL AND r.due_at >= ? AND r.due_at <= ? LIMIT 50`).bind(today, tomorrow).all()
    .catch(() => ({ results: [] }));
  let sent = 0;
  const day = eastern(nowMs).date;
  for (const x of results || []) {
    const ask = await env.DB.prepare("SELECT id, reminders, reminded_at, asker FROM email_asks WHERE ref = ? AND recipient = ?").bind(`review:${x.round_id}`, x.email).first().catch(() => null);
    if (ask && (ask.reminders >= 2 || (ask.reminded_at && eastern(Date.parse(ask.reminded_at)).date === day))) continue;
    if ((await prefsFor(env.DB, x.email)).asks === 'twice' && !ASK_SLOTS.includes(eastern(nowMs).hour)) continue; // with the 9:00 / 14:00 email
    const claim = await env.DB.prepare('UPDATE round_reviewers SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL').bind(new Date(nowMs).toISOString(), x.id).run();
    if (!claim.meta || claim.meta.changes !== 1) continue;
    if (ask) await env.DB.prepare('UPDATE email_asks SET reminders = reminders + 1, reminded_at = ? WHERE id = ?').bind(new Date(nowMs).toISOString(), ask.id).run();
    const info = await assetInfo(env, x.project, x.asset);
    const dueWord = x.due_at === today ? 'today' : 'tomorrow';
    const { headers } = await listHeaders(env, x.email, 'ask');
    const msg = composeReminder({ kind: 'review', label: info.label, url: info.link, due: x.due_at, dueWord }, { settings: settingsUrl(env) });
    try { if (await sendEmail(env, { to: x.email, ...msg, headers, replyTo: (ask && ask.asker) || null })) sent++; } catch (e) { console.error('due reminder', e && e.message); }
  }
  return sent;
}
