// The owner decisions and the "Still valid?" check, against the database (rules and wording: ./decisions.js).
//   decide()        POST /api/feedback/:id/decision  (owners; the router checks the role)
//   checkItem()     POST /api/feedback/:id/check     (admins and owners): ask Yondr Ops whether the item still applies
//   applyValidity() a check's result on the item: Fixed closes it as "Already fixed" (never deleted; reopen brings it
//                   back), Changed / Can't tell / Still valid only flag it. Used on demand, by Implement and by Ops'
//                   daily check (src/opsync.js, event "validity").
//   applyProgress() Ops' progress of an Implement (event "progress"): Queued → Building → Ready for your approval →
//                   Publishing; Failed and "with the team" make the item Planned (a person takes it). "live" only
//                   confirms a verified fix (and heals a stale implement_json.state).
import { callImplement, decisionEffect, implementPayload, OWNER_STATUSES, PROMPT_STATES, statusForImplement, validDecision } from './decisions.js';
import { notifyOps, OPS_URL, opsPayload, redact } from './ops.js';
import { queueNotice } from './notify.js';
import { isStaging } from './staging.js';
import { forwardCookie } from './portals.js';

export const OWNER_ONLY = OWNER_STATUSES;
export const OPS_ACTOR = 'yondr-ops';
// Items still waiting for a decision: a Fixed check closes these (never Done, Denied, Rejected or one being built).
export const REVIEW = ['new', 'reviewing', 'agreed', 'planned', 'later'];
export const VALIDITY = ['fixed', 'changed', 'still_valid', 'cant_tell'];

const nowIso = () => new Date().toISOString();
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

async function load(env, id) {
  const item = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
  if (!item) return null;
  const { results } = await env.DB.prepare('SELECT id FROM attachments WHERE feedback_id = ? ORDER BY created_at').bind(id).all();
  return { item, att: results };
}
const log = (env, id, actor, action, detail) => env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
  .bind(id, actor, action, JSON.stringify(detail), nowIso()).run().catch((e) => console.error('activity log failed', e && e.message));
async function comment(env, item, by, body, internal) {
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO comments (feedback_id, author_email, body, internal, created_at) VALUES (?, ?, ?, ?, ?)').bind(item.id, by, body, internal ? 1 : 0, now),
    env.DB.prepare('UPDATE feedback SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?').bind(now, item.id),
  ]);
}
/** The item as the API shows it (section parsed), for building Ops payloads. */
function withSection(item) { return { ...item, section: parse(item.section_json) }; }

/** Validity as stored and shown (only known fields, clipped). Pure. */
export function cleanValidity(v) {
  if (!v || !VALIDITY.includes(v.result)) return null;
  return {
    result: v.result, summary: clip(v.summary, 300) || null,
    evidence: (Array.isArray(v.evidence) ? v.evidence : []).map((e) => clip(e, 240)).filter(Boolean).slice(0, 4),
    checked_at: typeof v.checked_at === 'string' && !Number.isNaN(Date.parse(v.checked_at)) ? v.checked_at : nowIso(),
    commits: (Array.isArray(v.commits) ? v.commits : []).slice(0, 5).map((c) => ({ sha: clip(c && c.sha, 12), date: clip(c && c.date, 30), message: clip(c && c.message, 160),
      url: /^https:\/\/github\.com\/Overyondrdev\//.test(String(c && c.url)) ? String(c.url).slice(0, 300) : null })),
  };
}

/** A "Still valid?" result on an item. Fixed + still in review → Already fixed, with a kind note to the author. */
export async function applyValidity(env, ctx, item, result, actor) {
  const v = cleanValidity(result);
  if (!v) return { ok: false, error: 'Unknown result.' };
  const close = v.result === 'fixed' && REVIEW.includes(item.status);
  const now = nowIso();
  if (close) {
    await env.DB.prepare(`UPDATE feedback SET validity_state = ?, validity_json = ?, status = 'already_fixed', decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`)
      .bind(v.result, JSON.stringify(v), actor, now, now, item.id).run();
    const note = `This was already fixed. Thanks! ${v.summary || ''}`.trim();
    await comment(env, item, OPS_ACTOR, note, false);
    await log(env, item.id, actor, 'validity', { result: v.result, closed: true, status: { from: item.status, to: 'already_fixed' } });
    await queueNotice(env, ctx, item, OPS_ACTOR, 'status', { from: item.status, to: 'already_fixed' }, { flush: false });
    await queueNotice(env, ctx, item, OPS_ACTOR, 'comment', { body: note, internal: false, by: OPS_ACTOR });
  } else {
    await env.DB.prepare('UPDATE feedback SET validity_state = ?, validity_json = ?, updated_at = ? WHERE id = ?').bind(v.result, JSON.stringify(v), now, item.id).run();
    await log(env, item.id, actor, 'validity', { result: v.result, closed: false });
  }
  return { ok: true, result: v.result, closed: close };
}

// Staging has no Ops: a stand-in that reads the item's own words ("already fixed" / "changed"), so the flow can be tried.
export function stagingValidity(item) {
  const t = `${item.title || ''} ${item.message || ''}`.toLowerCase();
  const at = nowIso();
  if (t.includes('already fixed')) return { result: 'fixed', summary: 'The heading this was about now reads “Section two”, so this looks fixed (staging sample).', evidence: ['Staging stand-in for the repository check.'], checked_at: at };
  if (t.includes('page changed')) return { result: 'changed', summary: 'The test page was redesigned after this was reported, so it may already be dealt with. Have a look and decide (staging sample).', evidence: ['Staging stand-in for the repository check.'], checked_at: at };
  return { result: 'still_valid', summary: 'Nothing on this page has changed since it was reported, so it still needs doing (staging sample).', evidence: ['Staging stand-in for the repository check.'], checked_at: at };
}

async function askValidity(env, item, att) {
  if (isStaging(env)) return { status: 200, body: stagingValidity(item) };
  if (!env.OPS_INGEST_TOKEN) return { status: 503, body: { error: 'Yondr Ops isn’t connected to this tool yet (OPS_INGEST_TOKEN), so the check can’t run.' } };
  const s = parse(item.section_json);
  try {
    const res = await fetch(OPS_URL + '/api/autofix/validity', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-ops-token': env.OPS_INGEST_TOKEN, 'user-agent': 'yondr-feedback' },
      body: JSON.stringify({ ...opsPayload(item, att, 'validity'), section: s ? { heading: redact(clip(s.heading, 120)) || null } : null }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json().catch(() => ({}));
    return res.ok ? { status: 200, body } : { status: 502, body: { error: `Yondr Ops answered ${res.status}. Try again in a minute.` } };
  } catch { return { status: 502, body: { error: 'Yondr Ops didn’t answer in time. Try again in a minute.' } }; }
}

// "Still valid?" for a comment on an Asset Library asset (25 Dec 2026: the repository check could only ever say "Can't
// tell" for a deck or a flyer, whose content isn't code). The question is whether a newer version was uploaded since the
// comment: asked of the Asset Library as the person (service binding, their own session; they must be able to see it).
// A new version is "changed" (look again), never "fixed": only a person can say the comment was dealt with.
export function assetVerdict(item, detail, nowMs = Date.now()) {
  const at = new Date(nowMs).toISOString();
  const cur = detail && detail.version;
  if (!cur) return { result: 'cant_tell', summary: 'We couldn\u2019t tell whether this asset has been updated. Have a look at it and decide.', evidence: [], checked_at: at };
  const anchor = parse(item.anchor_json) || {};
  const day = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
  const label = (v) => 'version ' + v.version + (v.created_at ? ', added ' + day(v.created_at) : '');
  const versions = (detail.review && Array.isArray(detail.review.versions) ? detail.review.versions : []);
  const onVersion = anchor.version ? versions.find((v) => v.id === anchor.version) : null;
  const newer = anchor.version ? cur.id !== anchor.version : Date.parse(cur.created_at || 0) > Date.parse(item.created_at || 0);
  if (newer) {
    return { result: 'changed', summary: `A newer version of this asset has been added since this comment (${label(cur)}). Look at the new version to see whether it deals with the comment, then close it or keep it open.`,
      evidence: [onVersion ? `The comment was made on version ${onVersion.version}.` : `The comment was made on ${String(item.created_at || '').slice(0, 10)}.`, `Current: ${label(cur)}.`], checked_at: at };
  }
  return { result: 'still_valid', summary: `The asset hasn\u2019t been updated since this comment was left (it\u2019s still ${label(cur)}), so the comment still needs dealing with.`, evidence: [`Current: ${label(cur)}.`], checked_at: at };
}
async function assetValidity(env, request, item) {
  if (!env.ASSET_LIBRARY) return null;
  const cookie = forwardCookie(request.headers.get('cookie'), isStaging(env));
  if (!cookie) return null;
  try {
    const res = await env.ASSET_LIBRARY.fetch(new Request('https://assets.overyondrdev.com/api/assets/' + encodeURIComponent(item.asset), {
      headers: { cookie, accept: 'application/json', 'user-agent': 'yondr-feedback' }, signal: AbortSignal.timeout(10_000) }));
    if (res.status === 404 || res.status === 403) return { status: 200, body: { result: 'cant_tell', summary: 'We couldn\u2019t open this asset to check it (it may have been archived). Have a look and decide.', evidence: [], checked_at: nowIso() } };
    if (!res.ok) return { status: 502, body: { error: `The Asset Library answered ${res.status}. Try again in a minute.` } };
    return { status: 200, body: assetVerdict(item, await res.json()) };
  } catch { return { status: 502, body: { error: 'The Asset Library didn\u2019t answer in time. Try again in a minute.' } }; }
}

/** POST /api/feedback/:id/check. */
export async function checkItem(id, env, user, ctx, request) {
  const l = await load(env, id);
  if (!l) return { status: 404, error: 'Not found' };
  const viaAsset = l.item.asset && (l.item.project || l.item.site) === 'assets' && request ? await assetValidity(env, request, l.item) : null;
  const r = viaAsset || await askValidity(env, l.item, l.att);
  if (r.status !== 200) return { status: r.status, error: r.body.error };
  await applyValidity(env, ctx, l.item, r.body, user.email);
  return { ok: true };
}

/** POST /api/feedback/:id/decision (owners). Returns { ok } or { status, error }. */
export async function decide(id, request, env, user, ctx) {
  const b = await request.json().catch(() => null);
  const v = validDecision(b, { today: nowIso().slice(0, 10) });
  if (v.error) return { status: 400, error: v.error };
  const d = v.decision;
  const l = await load(env, id);
  if (!l) return { status: 404, error: 'Not found' };
  const { item, att } = l;
  if (d.action === 'implement') return implement(env, ctx, item, att, d, user);
  if (d.action === 'reopen' && !['later', 'wont_do', 'rejected', 'already_fixed'].includes(item.status)) {
    return { status: 409, error: 'Only Later, Denied, Rejected or Already fixed items can be reopened.' };
  }
  if (d.action === 'reject' && d.duplicate_of && (d.duplicate_of === item.id || !(await env.DB.prepare('SELECT id FROM feedback WHERE id = ?').bind(d.duplicate_of).first()))) {
    return { status: 400, error: `There is no other item #${d.duplicate_of}.` };
  }
  const now = nowIso();
  const fx = decisionEffect(item, d, { by: user.email, now });
  const cols = Object.keys(fx.sets);
  await env.DB.prepare(`UPDATE feedback SET status = ?, ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(fx.status, ...cols.map((c) => fx.sets[c]), now, item.id).run();
  if (fx.reply) await comment(env, item, user.email, fx.reply, false);
  if (fx.internal) await comment(env, item, user.email, fx.internal, true);
  await log(env, item.id, user.email, 'decided', { decision: d.action, status: { from: item.status, to: fx.status },
    ...(d.category ? { category: d.category } : {}), ...(d.remind_on ? { remind_on: d.remind_on } : {}), ...(d.duplicate_of ? { duplicate_of: d.duplicate_of } : {}) });
  const next = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(item.id).first();
  // Ops: closing (Denied, Later, Rejected) stops a fix that hasn't started; reopening triages again (src/ops.js).
  if (env.OPS_INGEST_TOKEN) notifyOps(env, ctx, item, next, att);
  // The author: a kind email for Denied / Rejected (one per item per hour, opt-out); Later and reopening tell nobody.
  if (fx.status !== item.status) await queueNotice(env, ctx, next, user.email, 'status', { from: item.status, to: fx.status }, { flush: !fx.reply });
  if (fx.reply) await queueNotice(env, ctx, next, user.email, 'comment', { body: fx.reply, internal: false });
  return { ok: true };
}

/** Implement: ask Ops (or staging's stand-in), keep its answer on the item. */
async function implement(env, ctx, item, att, d, user) {
  const prev = parse(item.implement_json) || {};
  // Answers carry on while Ops is asking (questions or a prompt); a fresh Implement starts over.
  const asking = PROMPT_STATES.includes(item.implement_state) || item.implement_state === 'changed';
  const qa = d.answers.map((a) => ({ id: a.id, question: ((prev.questions || []).find((q) => q.id === a.id) || {}).text || a.id, answer: a.answer }));
  const answers = [...(asking ? prev.answers || [] : []), ...qa];
  const round = asking ? prev.round || 0 : 0;
  const payload = { ...implementPayload(withSection(item), att, { answers, note: d.note, interpretation: asking ? prev.interpretation : null, confirmed: d.confirmed, round, mode: d.mode, reason: d.reason }),
    ...(d.validity_ack ? { validity_ack: true } : {}) };
  const r = await callImplement(env, payload);
  if (r.status !== 200) return { status: r.status, error: r.body.error };
  const body = r.body || {};
  const state = body.state === 'under_way' ? (body.progress || 'building') : String(body.state || 'failed').slice(0, 30);
  const info = {
    state, message: clip(body.message, 500) || null, questions: Array.isArray(body.questions) ? body.questions.slice(0, 4) : null,
    interpretation: clip(body.interpretation || (asking ? prev.interpretation : '') || '', 600) || null, answers, round: Number.isInteger(body.round) ? body.round : round,
    estimate: body.estimate && typeof body.estimate === 'object' ? { usd: body.estimate.usd ?? null, line: clip(body.estimate.line, 200) || null, paused: !!body.estimate.paused } : prev.estimate || null,
    autofix_id: body.autofix_id || prev.autofix_id || null, issue_url: body.issue_url || null, pr_url: body.pr_url || null, updated_at: nowIso(),
  };
  const now = nowIso();
  const status = statusForImplement(state, item.status);
  await env.DB.prepare(`UPDATE feedback SET implement_state = ?, implement_json = ?, decided_by = ?, decided_at = ?${status ? ', status = ?' : ''}, updated_at = ? WHERE id = ?`)
    .bind(state, JSON.stringify(info), user.email, now, ...(status ? [status] : []), now, item.id).run();
  await log(env, item.id, user.email, 'decided', { decision: d.mode === 'team' ? 'send_to_team' : 'implement', state, ...(status ? { status: { from: item.status, to: status } } : {}),
    ...(qa.length ? { answers: qa.length } : {}) });
  if (body.validity) {
    const fresh = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(item.id).first();
    await applyValidity(env, ctx, fresh, body.validity, user.email);
  }
  if (status) await queueNotice(env, ctx, { ...item, status }, user.email, 'status', { from: item.status, to: status });
  return { ok: true };
}

/** Ops' progress of an Implement or a triaged fix (event "progress"). Returns { status, body }. */
export async function applyProgress(env, ctx, item, e) {
  const prev = parse(item.implement_json) || {};
  if (item.implement_state === e.state) {
    // Already there. Heal a stale copy in implement_json (an item went live while it said "publishing", 7 Dec 2026).
    if (item.implement_json && prev.state !== e.state) {
      await env.DB.prepare('UPDATE feedback SET implement_json = ? WHERE id = ?').bind(JSON.stringify({ ...prev, state: e.state, updated_at: nowIso() }), item.id).run();
    }
    return { status: 200, body: { ok: true, duplicate: true, status: item.status } };
  }
  // "live" only confirms the "verified" event (which sets Done and the comment); it never makes an item live by itself.
  if (e.state === 'live') return { status: 200, body: { ok: true, duplicate: true, ignored: true, status: item.status } };
  const info = { ...prev, state: e.state, autofix_id: e.autofix_id || prev.autofix_id || null, issue_url: e.issue_url || prev.issue_url || null,
    pr_url: e.pr_url || prev.pr_url || null, message: e.message || null, kind: e.kind || prev.kind || null, updated_at: nowIso() };
  // Being built by an owner's Implement: Failed / with the team → Planned (a person takes it).
  const status = item.status === 'implementing' && (e.state === 'failed' || e.state === 'with_team') ? 'planned'
    : item.status === 'implementing' && e.state === 'cancelled' ? 'reviewing' : null;
  const now = nowIso();
  await env.DB.prepare(`UPDATE feedback SET implement_state = ?, implement_json = ?${status ? ', status = ?' : ''}, updated_at = ? WHERE id = ?`)
    .bind(e.state, JSON.stringify(info), ...(status ? [status] : []), now, item.id).run();
  await log(env, item.id, OPS_ACTOR, 'ops_progress', { state: e.state, autofix_id: e.autofix_id || null, ...(status ? { status: { from: item.status, to: status } } : {}) });
  if (status === 'planned' && e.state === 'failed') {
    await comment(env, item, OPS_ACTOR, `The automatic builder couldn’t do this one${e.message ? `: ${clip(e.message, 300)}` : '.'} It is Planned: a person takes it from here.`, true);
  }
  if (status) await queueNotice(env, ctx, item, OPS_ACTOR, 'status', { from: item.status, to: status });
  return { status: 200, body: { ok: true, duplicate: false, status: status || item.status } };
}

export { OWNER_STATUSES };
