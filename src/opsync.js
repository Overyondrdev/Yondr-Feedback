// What Yondr Ops tells this tool (server to server, README "Yondr Ops" → "From Ops"). Ops calls over its service binding
// FEEDBACK with the shared secret OPS_INGEST_TOKEN in X-Ops-Token, plus X-Yondr-Feedback: 1 and
// Origin: https://ops.overyondrdev.com (the normal CSRF rule). No sign-in cookie: these are the only API routes that
// take the token instead, and the token opens nothing else.
//   POST /api/ops/autofix  { feedback_id, autofix_id, event: verified | reverted | rejected, live_since? }
//                          verified → the item becomes Done with a public comment "Fixed automatically — live since …";
//                          reverted / rejected → back to In review with a comment. An item an admin marked Won't do keeps
//                          that status and gets an internal note instead. Once per fix and event (ops_syncs); logged in
//                          the activity trail with the actor "yondr-ops"; the author gets the usual email.
//                          { ..., event: progress, state } where an Implement stands (src/decide.js applyProgress);
//                          state "live" only confirms a verified fix (it never makes an item live by itself).
//   POST /api/ops/notify   sends author emails that were waiting for their hour (src/notify.js), from Ops' 5-minute run.
//   GET  /api/ops/health   Ops' deep check (deep:feedback): one `SELECT 1` on the feedback table, timed; answers
//                          { ok, db_ms } and nothing else (no personal data). No schema check, no other work.
// Changes made here are never reported back to Ops (no loop).
import { formatUtc, queueNotice, flushNotices } from './notify.js';
import { applyProgress, applyValidity } from './decide.js';
import { PROGRESS_STATES } from './decisions.js';

export const OPS_ACTOR = 'yondr-ops';
const parseJson = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
export const OPS_ROUTES = new Set(['POST /api/ops/autofix', 'POST /api/ops/notify', 'GET /api/ops/health']);
export const EVENTS = ['verified', 'reverted', 'rejected', 'progress', 'validity'];
// An item an owner closed (Denied, Later, Rejected, Already fixed) keeps its status; a note goes to the team instead.
const KEEP = ['wont_do', 'later', 'rejected', 'already_fixed'];

/** Constant-time comparison of X-Ops-Token with OPS_INGEST_TOKEN (at least 32 characters). */
export async function hasOpsToken(request, env) {
  const given = request.headers.get('x-ops-token') || '';
  const want = env.OPS_INGEST_TOKEN || '';
  if (!want || want.length < 32 || !given) return false;
  const e = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest('SHA-256', e.encode(given)), crypto.subtle.digest('SHA-256', e.encode(want))]);
  const x = new Uint8Array(a); const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * What one Ops event does to an item. Pure.
 * @returns { status: string|null (new status, or null = unchanged), comment: string, internal: boolean }
 */
export function opsEffect(item, event, { liveSince, autofixId } = {}) {
  const ref = `Yondr Ops auto-fix #${autofixId}`;
  if (KEEP.includes(item.status)) {
    const what = event === 'verified' ? `went live${liveSince ? ` on ${formatUtc(liveSince)}` : ''}` : event === 'reverted' ? 'was undone' : 'was rejected by an owner';
    return { status: null, internal: true, comment: `An automatic fix for this item ${what} (${ref}), but the item is marked ${{ wont_do: 'Denied', later: 'Later', rejected: 'Rejected', already_fixed: 'Already fixed' }[item.status]}, so its status was left as it is.` };
  }
  if (event === 'verified') {
    return { status: item.status === 'done' ? null : 'done', internal: false,
      comment: item.implement_state && item.type !== 'bug'
        ? `Done: built automatically and live since ${liveSince ? formatUtc(liveSince) : 'today'}. Thanks for the idea! If it isn’t quite right, reply here.`
        : `Fixed automatically — live since ${liveSince ? formatUtc(liveSince) : 'today'}. If it still isn’t right, reply here.` };
  }
  const why = event === 'reverted' ? 'The automatic fix for this was undone' : 'The automatic fix for this wasn’t accepted';
  return { status: item.status === 'reviewing' ? null : 'reviewing', internal: false, comment: `${why}, so it is back with the team to look at.` };
}

/** Validate an Ops event. Pure. */
export function validOpsEvent(b) {
  if (!b || typeof b !== 'object') return { error: 'Send a JSON object.' };
  if (!Number.isInteger(b.feedback_id) || b.feedback_id < 1) return { error: 'feedback_id must be a positive integer.' };
  if (!EVENTS.includes(b.event)) return { error: `event must be one of: ${EVENTS.join(', ')}.` };
  // "validity": a daily "Still valid?" result ({ validity: { result, summary, evidence, checked_at } }); no fix involved.
  if (b.event === 'validity') {
    if (!b.validity || typeof b.validity !== 'object') return { error: 'validity must be an object.' };
    return { event: { feedback_id: b.feedback_id, event: 'validity', validity: b.validity } };
  }
  if (!Number.isInteger(b.autofix_id) || b.autofix_id < 1) return { error: 'autofix_id must be a positive integer.' };
  // "progress": where an Implement (or a triaged fix) stands.
  if (b.event === 'progress') {
    if (!PROGRESS_STATES.includes(b.state)) return { error: `state must be one of: ${PROGRESS_STATES.join(', ')}.` };
    const gh = (u) => (typeof u === 'string' && /^https:\/\/(github\.com\/Overyondrdev\/|ops\.overyondrdev\.com\/)/.test(u) ? u.slice(0, 300) : null);
    return { event: { feedback_id: b.feedback_id, autofix_id: b.autofix_id, event: 'progress', state: b.state, kind: b.kind === 'implement' ? 'implement' : 'triage',
      issue_url: gh(b.issue_url), pr_url: gh(b.pr_url), message: typeof b.message === 'string' ? b.message.slice(0, 400) : null } };
  }
  const live = b.live_since == null ? null : String(b.live_since);
  if (live && Number.isNaN(Date.parse(live))) return { error: 'live_since must be a date.' };
  return { event: { feedback_id: b.feedback_id, autofix_id: b.autofix_id, event: b.event, live_since: live } };
}

/** Apply one Ops event (POST /api/ops/autofix, and staging's simulator). Returns { status, body }. */
export async function applyOpsEvent(env, ctx, body) {
  const v = validOpsEvent(body);
  if (v.error) return { status: 422, body: { error: v.error } };
  const e = v.event;
  const db = env.DB;
  const item = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(e.feedback_id).first();
  if (!item) return { status: 404, body: { error: 'No such feedback item.' } };
  if (e.event === 'progress') return applyProgress(env, ctx, item, e);
  if (e.event === 'validity') {
    const r = await applyValidity(env, ctx, item, e.validity, OPS_ACTOR);
    return r.ok ? { status: 200, body: { ok: true, ...r } } : { status: 422, body: { error: r.error } };
  }
  const now = new Date().toISOString();
  const claim = await db.prepare('INSERT INTO ops_syncs (autofix_id, event, feedback_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(autofix_id, event) DO NOTHING')
    .bind(e.autofix_id, e.event, e.feedback_id, now).run();
  if (!claim.meta || !claim.meta.changes) return { status: 200, body: { ok: true, duplicate: true, status: item.status } };
  const fx = opsEffect(item, e.event, { liveSince: e.live_since, autofixId: e.autofix_id });
  const stmts = [];
  // An owner's Implement: the item shows Live / Undone / Not accepted. implement_state is the one source; the copy in
  // implement_json.state moves with it, so the two never disagree (7 Dec 2026: it stayed "publishing").
  if (item.implement_state) {
    const st = { verified: 'live', reverted: 'reverted', rejected: 'rejected' }[e.event];
    const info = { ...(parseJson(item.implement_json) || {}), state: st, updated_at: now };
    stmts.push(db.prepare('UPDATE feedback SET implement_state = ?, implement_json = ? WHERE id = ?').bind(st, JSON.stringify(info), item.id));
  }
  if (fx.status) stmts.push(db.prepare('UPDATE feedback SET status = ?, updated_at = ? WHERE id = ?').bind(fx.status, now, item.id));
  stmts.push(
    db.prepare('INSERT INTO comments (feedback_id, author_email, body, internal, created_at) VALUES (?, ?, ?, ?, ?)').bind(item.id, OPS_ACTOR, fx.comment, fx.internal ? 1 : 0, now),
    db.prepare('UPDATE feedback SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?').bind(now, item.id),
    db.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)').bind(item.id, OPS_ACTOR, 'ops_autofix',
      JSON.stringify({ event: e.event, autofix_id: e.autofix_id, ...(fx.status ? { status: { from: item.status, to: fx.status } } : {}) }), now),
  );
  await db.batch(stmts);
  if (fx.status) await queueNotice(env, ctx, item, OPS_ACTOR, 'status', { from: item.status, to: fx.status }, { flush: false });
  await queueNotice(env, ctx, item, OPS_ACTOR, 'comment', { body: fx.comment, internal: fx.internal, by: OPS_ACTOR });
  return { status: 200, body: { ok: true, duplicate: false, status: fx.status || item.status, comment: fx.internal ? 'internal' : 'public' } };
}

/** POST /api/ops/notify: send the author emails that are due. */
export async function opsFlush(env) {
  return { status: 200, body: { ok: true, ...(await flushNotices(env)) } };
}

/** GET /api/ops/health: does the feedback database answer, and how fast? { ok, db_ms } only. */
export async function opsHealth(env) {
  const started = Date.now();
  try {
    await env.DB.prepare('SELECT 1 AS ok FROM feedback LIMIT 1').first();
    return { status: 200, body: { ok: true, db_ms: Date.now() - started } };
  } catch (e) {
    console.error('ops health', e && (e.message || e));
    return { status: 503, body: { ok: false, db_ms: Date.now() - started } };
  }
}
