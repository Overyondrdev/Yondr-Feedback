// Feedback API at https://feedback.overyondrdev.com/api/*. Called by the widget from any *.overyondrdev.com site
// (CORS + CSRF rules in ./http.js, applied by ./index.js) and by the admin dashboard on this host.
// Storage: D1 (env.DB) for records, KV (env.SHOTS) for screenshots, Workers AI (env.AI) for summaries.
// The caller (index.js) has already checked the Yondr sign-in and passes the user in.
import { ensureSchemaSoft } from './schema.js';
import { background, retryRead, soft } from './resilience.js';
import { roleOf } from './auth.js';
import { notifyOps, opsCallsFor } from './ops.js';
import { rateOpen, rateSeverity } from './severity.js';
import { ASK_MODES, cleanPrefs, digestMe, emailMode, MENTION_MODES, OTHER_MODES, prefsFor, maybeFlush, queueNotice, ROUNDUP_HOURS, setDigest, setPrefs, settingsUrl, TZ } from './notify.js';
import { getSettings, setSetting, validSetting } from './settings.js';
import { namesFor, shortName } from './people.js';
import { listClientErrors, recordClientErrors } from './client-errors.js';
import { opsRoles } from './ops-roles.js';
import { tourGet, tourSave } from './tour.js';
import { checkItem, decide, OWNER_ONLY } from './decide.js';
import { cleanAnchor, describeAnchor } from './anchors.js';
import { portalAccess, PORTALS } from './portals.js';
import { addMentions, avatarOf, carryList, cleanMentions, cleanReview, countDigest, isMentioned, mentionsFor, reactionsFor, readReview, setReaction,
  validVersion, writeDigest, writeReview, freezeReview, reopenReview, isFrozen, FROZEN } from './review.js';
import { isAssetComment, isPortal, publishProblem, reviewVisibility, stateProblem, statusFor } from './workflow.js';
import { approvalProblem, decide as decideRound, ensureRound, publishRound, readRounds, reopenRound, reviewerRows, syncRound, updateRound } from './rounds.js';

const TYPES = ['bug', 'design', 'content', 'idea', 'question', 'praise', 'other'];
const PRIORITIES = ['low', 'normal', 'high', 'critical'];
// wont_do = Denied. later, implementing, rejected: owner decisions (src/decisions.js); already_fixed: the "Still valid?" check.
// in_progress: asset comments (Open → In progress → Done / Won't change; src/workflow.js).
const STATUSES = ['new', 'reviewing', 'agreed', 'planned', 'in_progress', 'done', 'wont_do', 'later', 'implementing', 'rejected', 'already_fixed'];
// Not in review any more (summaries, "most agreed").
const CLOSED_SQL = "('done', 'wont_do', 'later', 'rejected', 'already_fixed')";
const MAX_SHOTS = 6;
const MAX_SHOT_BYTES = 8 * 1024 * 1024;

// A project is the site or tool feedback is about: v1, v2, v3, portal, ads, requests, cards, ...
export const PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export function cleanProject(v) {
  const p = String(v ?? '').trim().toLowerCase();
  return PROJECT_RE.test(p) ? p : null;
}
// An asset is one item inside a project (an ad id, a request number, a card design). Free text, kept short.
export function cleanAsset(v) {
  const a = String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
  return a || null;
}

// A topic is the part of a tool the feedback is about, chosen in the widget (e.g. Marketing requests: `approvals`,
// `new-request`). Optional; an id like a project id. Topic names live in public/widget.js and public/admin.js.
export const cleanTopic = cleanProject;

// The part of the page the person was looking at (widget `context.section`, captured when the panel opened). Only
// the known fields, clipped; anything else is dropped. Returns null when nothing useful is left.
const int = (v) => (Number.isFinite(+v) ? Math.max(-1e7, Math.min(1e7, Math.round(+v))) : null);
const text = (v, n) => { const t = String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n); return t || null; };
export function cleanSection(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {
    id: text(v.id, 200),
    heading: text(v.heading, 120),
    selector: text(v.selector, 500),
    tag: text(v.tag, 20),
    index: int(v.index),
    count: int(v.count),
    trail: (Array.isArray(v.trail) ? v.trail : []).map((t) => text(t, 120)).filter(Boolean).slice(0, 6),
    offset: int(v.offset),
    scroll: v.scroll && typeof v.scroll === 'object' ? { x: int(v.scroll.x) ?? 0, y: int(v.scroll.y) ?? 0 } : null,
    viewport: v.viewport && typeof v.viewport === 'object' ? { w: int(v.viewport.w), h: int(v.viewport.h) } : null,
    at: ['open', 'submit', 'pin'].includes(v.at) ? v.at : null,
  };
  if (!out.id && !out.heading && !out.selector && !out.scroll) return null;
  for (const k of Object.keys(out)) if (out[k] == null || (Array.isArray(out[k]) && !out[k].length)) delete out[k];
  return out;
}

const now = () => new Date().toISOString();
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const err = (status, message) => json({ error: message }, status);
const clip = (s, n) => String(s ?? '').slice(0, n);

// The activity log is a record, not the change itself: if writing it fails, the change still stands (no 500 that would
// make someone send the same feedback twice). Logged for Ops.
async function log(db, feedbackId, actor, action, detail = {}) {
  await soft(`activity log (${action})`, () => db.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(feedbackId, actor, action, JSON.stringify(detail), now()).run());
}

/** The fresh row and its attachment ids for Yondr Ops, or null if that read fails (Ops is told nothing then). */
async function forOps(env, id) {
  return soft('ops lookup', async () => {
    const item = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
    const { results } = await env.DB.prepare('SELECT id FROM attachments WHERE feedback_id = ? ORDER BY created_at').bind(id).all();
    return { item, att: results };
  }, null);
}

// implement_state is the one source of where an Implement stands; implement.state always shows the same value.
function implementInfo(state, info) {
  return info && state ? { ...info, state } : info;
}

function row(r) {
  if (!r) return r;
  const { section_json: sectionJson, implement_json: implementJson, validity_json: validityJson, anchor_json: anchorJson, ...rest } = r;
  const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
  return { ...rest, project: r.project || r.site, tags: JSON.parse(r.tags || '[]'), context: JSON.parse(r.context || '{}'), section: parse(sectionJson),
    implement: implementInfo(r.implement_state, parse(implementJson)), validity: parse(validityJson), anchor: parse(anchorJson), anchor_text: r.anchor_text || null };
}

function dataUrlToBytes(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(dataUrl || '');
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { type: m[1], bytes };
}

async function canSee(db, user, isAdmin, id) {
  const fb = await db.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
  if (!fb) return null;
  if (!isAdmin && fb.author_email !== user.email) return null;
  return fb;
}

// Pinned comments (README "Comments pinned to an asset"): besides the author and the feedback tool's admins, the
// admins and owners OF THE PORTAL an item belongs to see it (src/portals.js asks the portal, as the person). They may
// read it and its public replies, reply or ask a question, and mark it done or reopen it; nothing else.
// Returns { fb, via: 'admin' | 'own' | 'portal' } or null.
async function canSeeVia(env, request, user, isAdmin, id) {
  const fb = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
  if (!fb) return null;
  if (isAdmin) return { fb, via: 'admin' };
  if (fb.author_email === user.email) return { fb, via: 'own' };
  if (request && (await portalAccess(env, request, user, fb.project || fb.site)).seesAll) return { fb, via: 'portal' };
  // Asset review (src/workflow.js): the person a comment is assigned to; with the portal's review visibility "everyone"
  // (the default) every signed-in person reads, replies and reacts; someone @mentioned on the thread too.
  if (fb.assignee && fb.assignee === user.email && isAssetComment(fb)) return { fb, via: 'assignee' };
  if (isAssetComment(fb) && (await reviewVisibility(env, fb.project || fb.site)) === 'everyone') return { fb, via: 'everyone' };
  if (await isMentioned(env, id, user.email)) return { fb, via: 'mention' };
  return null;
}
/**
 * The signed-in person's own name from their session when the people directory has none (e.g. a real account on the
 * staging twin, which has no directory): their own avatar then shows their initials, not "?" (owner's review, 8 Dec 2026).
 */
function withOwnName(names, user) {
  if (user && user.email && user.name && (!names[user.email] || names[user.email] === shortName(''))) names[user.email] = shortName(user.name);
  return names;
}
/** The assignee as the asset review shows it (a name and avatar, never an email address). */
function assigneeOf(fb, user, names) {
  if (!fb.assignee) return { assignee_person: null, assigned_to_me: false };
  return { assignee_person: { name: fb.assignee === user.email ? 'You' : names[fb.assignee], ...avatarOf(fb.assignee, names[fb.assignee]) }, assigned_to_me: fb.assignee === user.email };
}
// What a portal's admins and owners may set on items of their portal (never an owner decision).
export const PORTAL_STATUSES = ['reviewing', 'done'];

// ---------------------------------------------------------------- handlers
async function createFeedback(req, env, user, ctx) {
  const b = await req.json().catch(() => null);
  if (!b || !clip(b.message, 10000).trim()) return err(400, 'Please describe your feedback.');
  const type = TYPES.includes(b.type) ? b.type : 'other';
  // Senders no longer choose how important it is (owner, 25 Dec 2026): it starts as normal and the AI rates it straight
  // after (src/severity.js); older widgets may still send a priority, which is ignored.
  const priority = 'normal';
  // `project` is new; older widgets sent only `site` (v1 | v2 | portal). `site` is kept equal to the project so the
  // old website Worker can still read every row during the switch-over.
  const project = cleanProject(b.project) || cleanProject(b.site) || 'general';
  const asset = cleanAsset(b.asset);
  const assetLabel = asset ? cleanAsset(b.assetLabel) : null;
  const topic = cleanTopic(b.topic);
  // The section the person was looking at arrives as `context.section` (widgets from 2026-12; older ones don't send
  // it). It is stored on its own, cleaned, in `section_json`.
  const context = b.context && typeof b.context === 'object' && !Array.isArray(b.context) ? { ...b.context } : {};
  const section = cleanSection(context.section);
  delete context.section;
  // A pinned comment (widgets from 2026-12): the exact spot on an asset (src/anchors.js). Optional; older widgets don't
  // send it, and such items are "general" comments.
  const anchor = cleanAnchor(b.anchor);
  if (asset && isPortal(project) && (await isFrozen(env, project, asset))) return err(409, FROZEN);
  const ts = now();
  const res = await env.DB.prepare(`INSERT INTO feedback (created_at, updated_at, author_email, site, project, asset, asset_label, url, path,
      page_title, type, priority, status, title, message, tags, context, section_json, topic, anchor_json, anchor_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, '[]', ?, ?, ?, ?, ?) RETURNING id`)
    .bind(ts, ts, user.email, project, project, asset, assetLabel, clip(b.url, 2000), clip(b.path, 1000), clip(b.pageTitle, 300), type, priority,
      clip(b.title, 200) || null, clip(b.message, 10000), JSON.stringify(context).slice(0, 20000), section ? JSON.stringify(section) : null, topic,
      anchor ? JSON.stringify(anchor) : null, anchor ? describeAnchor(anchor) : null).first();
  const id = res.id;
  const shots = (Array.isArray(b.screenshots) ? b.screenshots : []).slice(0, MAX_SHOTS);
  let n = 0;
  for (const s of shots) {
    const parsed = dataUrlToBytes(s && s.dataUrl);
    if (!parsed || parsed.bytes.length > MAX_SHOT_BYTES) continue;
    const aid = crypto.randomUUID();
    // The feedback itself is saved; a screenshot that can't be stored (after retries: same key, so idempotent) is
    // skipped rather than failing the submission and inviting a duplicate.
    const stored = await soft('screenshot upload', () => retryRead(() => env.SHOTS.put(`shot/${aid}`, parsed.bytes, { metadata: { type: parsed.type, feedback: id } })).then(() => true), false);
    if (!stored) continue;
    const linked = await soft('screenshot record', () => env.DB.prepare('INSERT INTO attachments (id, feedback_id, kind, content_type, width, height, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(aid, id, 'screenshot', parsed.type, s.width | 0, s.height | 0, parsed.bytes.length, ts).run().then(() => true), false);
    if (linked) n++;
  }
  if (n) await soft('attachment count', () => env.DB.prepare('UPDATE feedback SET attachment_count = ? WHERE id = ?').bind(n, id).run());
  // Asset review: colleagues @mentioned in the comment itself (they may see the thread and get one email).
  const mentions = cleanMentions(b.mentions, user.email, env.ALLOWED_EMAIL_DOMAINS);
  if (mentions.length) {
    const fresh = await soft('mentions', async () => addMentions(env, ctx, await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first(), user.email, mentions, null, clip(b.message, 600)), []);
    if (fresh.length) await log(env.DB, id, user.email, 'mentioned', { count: fresh.length });
  }
  await log(env.DB, id, user.email, 'created', { type, priority, screenshots: n, project, ...(asset ? { asset } : {}), ...(topic ? { topic } : {}), ...(anchor ? { anchor: describeAnchor(anchor) } : {}) });
  // Yondr Ops: auto-fix triage (+ an alert if critical). In the background; no personal data (src/ops.js).
  if (env.OPS_INGEST_TOKEN) {
    const o = await forOps(env, id);
    if (o && o.item) notifyOps(env, ctx, null, o.item, o.att);
  }
  // The AI rates how important it is, in the background (src/severity.js); an admin can overrule it.
  if (env.AI) ctx.waitUntil(rateSeverity(env, ctx, id).catch((e) => console.error('severity', e && e.message)));
  return json({ id, project, asset }, 201);
}

async function listFeedback(url, env, user, isAdmin) {
  const q = url.searchParams;
  const scope = q.get('scope') === 'all' && isAdmin ? 'all' : 'mine';
  const where = [];
  const args = [];
  if (scope === 'mine') { where.push('f.author_email = ?'); args.push(user.email); }
  for (const [key, col, allowed] of [['status', 'status', STATUSES], ['type', 'type', TYPES], ['priority', 'priority', PRIORITIES]]) {
    const vals = (q.get(key) || '').split(',').filter((v) => allowed.includes(v));
    if (vals.length) { where.push(`f.${col} IN (${vals.map(() => '?').join(',')})`); args.push(...vals); }
  }
  // `site` is the old name of `project` and still works as a filter.
  const projects = (q.get('project') || q.get('site') || '').split(',').map(cleanProject).filter(Boolean);
  if (projects.length) { where.push(`COALESCE(f.project, f.site) IN (${projects.map(() => '?').join(',')})`); args.push(...projects); }
  const topics = (q.get('topic') || '').split(',').map(cleanTopic).filter(Boolean);
  if (topics.length) { where.push(`f.topic IN (${topics.map(() => '?').join(',')})`); args.push(...topics); }
  if (q.has('asset')) {
    const asset = cleanAsset(q.get('asset'));
    if (asset) { where.push('f.asset = ?'); args.push(asset); } else where.push('f.asset IS NULL');
  }
  if (q.get('author')) { where.push('f.author_email = ?'); args.push(q.get('author').toLowerCase()); }
  if (q.get('assignee')) { where.push('f.assignee = ?'); args.push(q.get('assignee').toLowerCase()); }
  if (q.get('path')) { where.push('f.path = ?'); args.push(q.get('path')); }
  // Only what changed after a moment (the dashboard's refresh, 26 Dec 2026): an ISO time; anything else is ignored.
  const since = q.get('since');
  if (since && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(since)) { where.push('f.updated_at > ?'); args.push(since); }
  if (q.get('q')) {
    where.push('(f.message LIKE ? OR f.title LIKE ? OR f.path LIKE ? OR f.author_email LIKE ? OR f.asset LIKE ? OR f.asset_label LIKE ?)');
    const like = `%${q.get('q')}%`;
    args.push(like, like, like, like, like, like);
  }
  const sort = { new: 'f.created_at DESC', old: 'f.created_at ASC', votes: 'f.score DESC, f.created_at DESC',
    discussed: 'f.comment_count DESC, f.created_at DESC', updated: 'f.updated_at DESC',
    priority: "CASE f.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, f.created_at DESC" }[q.get('sort')] || 'f.created_at DESC';
  // Up to 1,000 for the dashboard's full list (it was 500, which would start cutting items off as feedback grows).
  const limit = Math.min(1000, Math.max(1, parseInt(q.get('limit') || '200', 10)));
  const sql = `SELECT f.*, (SELECT value FROM votes v WHERE v.feedback_id = f.id AND v.email = ?) AS my_vote
    FROM feedback f ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${sort} LIMIT ${limit}`;
  const { results } = await env.DB.prepare(sql).bind(user.email, ...args).all();
  return json({ items: results.map(row), scope });
}

async function getFeedback(id, env, user, isAdmin, request = null) {
  const seen = await canSeeVia(env, request, user, isAdmin, id);
  if (!seen) return err(404, 'Not found');
  const fb = seen.fb;
  const [att, com, vot, act] = await env.DB.batch([
    env.DB.prepare('SELECT id, kind, content_type, width, height, bytes, created_at FROM attachments WHERE feedback_id = ? ORDER BY created_at').bind(id),
    env.DB.prepare(`SELECT * FROM comments WHERE feedback_id = ? ${isAdmin ? '' : 'AND internal = 0'} ORDER BY created_at`).bind(id),
    env.DB.prepare('SELECT email, value, created_at FROM votes WHERE feedback_id = ? ORDER BY created_at').bind(id),
    env.DB.prepare('SELECT * FROM activity WHERE feedback_id = ? ORDER BY created_at').bind(id),
  ]);
  // Names from the people directory (never needed to show an email address in the threads on an asset).
  const names = withOwnName(await namesFor(env, [...new Set([user.email, fb.author_email, ...com.results.map((c) => c.author_email), ...(fb.assignee ? [fb.assignee] : [])])]), user);
  const nameOf = (e) => (e === user.email ? 'You' : e === 'yondr-ops' ? 'Yondr Ops' : names[e]);
  const [reactions, mentioned] = await Promise.all([reactionsFor(env, [id], user.email), mentionsFor(env, [id])]);
  const own = fb.author_email === user.email;
  const assetComment = isAssetComment(fb);
  const manage = seen.via === 'admin' || seen.via === 'portal' || (own && assetComment && (await portalAccess(env, request, user, fb.project || fb.site)).seesAll);
  const frozen = assetComment && (await isFrozen(env, fb.project || fb.site, fb.asset));
  return json({
    item: { ...row(fb), author_name: nameOf(fb.author_email), mine: own, author: avatarOf(fb.author_email, names[fb.author_email]),
      reactions: reactions[id], mentions: mentioned[id] || [], carried: carryList(fb.anchor_carry), ...assigneeOf(fb, user, names),
      // `assignee` stays the email address for the dashboard (admins); everyone else gets the name (assignee_person).
      assignee: isAdmin ? fb.assignee : null },
    attachments: att.results,
    comments: com.results.map((c) => ({ ...c, author_name: nameOf(c.author_email), author: avatarOf(c.author_email, names[c.author_email]) })),
    // How this person sees the item: 'admin' (feedback tool admin), 'own' (their own), 'portal' (an admin or owner of
    // the portal it belongs to); can_status: may mark it done or reopen it.
    // can_resolve: may resolve it (mark done) or reopen it: the portal's admins and owners, and the author for their own.
    access: { via: seen.via, can_status: seen.via === 'admin' || seen.via === 'portal' || (own && (await portalAccess(env, request, user, fb.project || fb.site)).seesAll),
      can_resolve: !frozen && (manage || own || fb.assignee === user.email),
      // Asset review (src/workflow.js): assign and set any state (manage); the assignee: In progress / Done. Frozen once published.
      can_assign: !frozen && assetComment && manage, can_set_state: !frozen && assetComment && (manage || fb.assignee === user.email || own), frozen },
    votes: isAdmin ? vot.results : vot.results.filter((v) => v.email === user.email),
    activity: isAdmin ? act.results.map((a) => ({ ...a, detail: JSON.parse(a.detail || '{}') })) : [],
  });
}

async function updateFeedback(id, req, env, user, isAdmin, ctx, isOwner = false) {
  const seen = await canSeeVia(env, req, user, isAdmin, id);
  if (!seen) return err(404, 'Not found');
  const fb = seen.fb;
  if (!isAdmin && isAssetComment(fb) && (await isFrozen(env, fb.project || fb.site, fb.asset))) return err(409, FROZEN);
  const b = await req.json().catch(() => ({}));
  const sets = [];
  const args = [];
  const changes = {};
  const own = fb.author_email === user.email;
  // A portal's admins and owners may mark items of their portal done or reopen them (PORTAL_STATUSES), nothing more.
  const portalManager = !isAdmin && ('status' in b || 'anchor' in b || 'carry_to' in b) && (seen.via === 'portal' || (own && (await portalAccess(env, req, user, fb.project || fb.site)).seesAll));
  // Asset review: the author may resolve their own open comment on a portal's asset, and reopen it once resolved
  // (src/review.js). Other feedback (about a site or tool) stays with the admins, as before.
  const assetComment = !!fb.asset && Object.prototype.hasOwnProperty.call(PORTALS, fb.project || fb.site);
  const ownResolve = own && assetComment && !isAdmin && !portalManager && 'status' in b && ((b.status === 'done' && !CLOSED.includes(fb.status)) || (b.status === 'reviewing' && fb.status === 'done'));
  const editable = isAdmin ? ['status', 'priority', 'type', 'topic', 'assignee', 'tags', 'title', 'message']
    : [...(own && fb.status === 'new' ? ['message', 'title', 'type'] : []), ...(portalManager || ownResolve ? ['status'] : [])];
  if (!isAdmin && (portalManager || ownResolve) && 'status' in b && !PORTAL_STATUSES.includes(b.status)) return err(403, 'You can mark it done or reopen it.');
  if (['mention', 'everyone', 'assignee'].includes(seen.via) && 'status' in b) return err(403, 'Only the author and the brand team can resolve this.');
  // Asset review: place a general comment on the asset (adds an anchor, never rewrites one), or carry a pinned thread
  // forward to a later version (the anchor stays as it was left). The author, the portal's admins and owners, admins.
  const placer = isAdmin || portalManager || own;
  if ('anchor' in b) {
    if (!placer) return err(403, 'Only the author and the brand team can place this comment.');
    if (fb.anchor_json) return err(409, 'This comment already has a spot.');
    const anchor = cleanAnchor(b.anchor);
    if (!anchor || anchor.surface !== fb.asset) return err(400, 'Choose a spot on this asset.');
    sets.push('anchor_json = ?', 'anchor_text = ?'); args.push(JSON.stringify(anchor), describeAnchor(anchor));
    changes.anchor = { from: null, to: describeAnchor(anchor) };
  }
  if ('carry_to' in b) {
    if (!placer) return err(403, 'Only the author and the brand team can carry this comment forward.');
    if (!fb.anchor_json || !validVersion(b.carry_to)) return err(400, 'Choose a version to carry it to.');
    let from = null;
    try { from = JSON.parse(fb.anchor_json).version || null; } catch { from = null; }
    const next = carryList(fb.anchor_carry, b.carry_to, from);
    sets.push('anchor_carry = ?'); args.push(JSON.stringify(next));
    changes.carried = { from: carryList(fb.anchor_carry), to: next };
  }
  for (const k of editable) {
    if (!(k in b)) continue;
    let v = b[k];
    if (k === 'status' && !STATUSES.includes(v)) continue;
    // Owner decisions (src/decisions.js): only owners set Later / Denied / Rejected / Already fixed; Implementing only
    // through Implement.
    if (k === 'status' && v !== fb.status && OWNER_ONLY.includes(v)) {
      if (v === 'implementing') return err(400, 'Use Implement to have the system build it.');
      if (!isOwner) return err(403, 'Only an owner can deny, park, reject or close an item as already fixed.');
    }
    if (k === 'priority' && !PRIORITIES.includes(v)) continue;
    if (k === 'type' && !TYPES.includes(v)) continue;
    if (k === 'topic') v = v ? cleanTopic(v) : null;
    if (k === 'topic' && b[k] && !v) continue;
    if (k === 'assignee') v = v ? String(v).toLowerCase().slice(0, 200) : null;
    if (k === 'tags') v = JSON.stringify((Array.isArray(v) ? v : []).map((t) => clip(t, 40).trim()).filter(Boolean).slice(0, 12));
    if (k === 'message' || k === 'title') v = clip(v, k === 'message' ? 10000 : 200);
    sets.push(`${k} = ?`); args.push(v);
    changes[k] = { from: k === 'tags' ? JSON.parse(fb.tags) : fb[k], to: k === 'tags' ? JSON.parse(v) : v };
  }
  // Critical is "really critical" only once an admin set or confirmed it (owner, 25 Dec 2026): an admin choosing Critical
  // (again) confirms it; any other priority change, or the author editing it, clears the confirmation.
  if ('priority' in b && editable.includes('priority') && PRIORITIES.includes(b.priority)) {
    const confirm = isAdmin && b.priority === 'critical';
    sets.push('priority_confirmed_by = ?', 'priority_confirmed_at = ?'); args.push(confirm ? user.email : null, confirm ? now() : null);
    // An admin's choice wins over the AI's rating from now on (src/severity.js won't rate it again).
    if (isAdmin) { sets.push("priority_source = 'admin'", 'priority_reason = NULL'); }
    if (confirm && fb.priority === 'critical' && !fb.priority_confirmed_at) changes.critical_confirmed = { from: false, to: true };
  }
  // "It still needs work" after a check (owner, 25 Dec 2026): admins keep the item open and the card says who and when.
  // Stored on the latest check (validity_json.followup); the next check starts fresh.
  if (isAdmin && b.validity_followup === 'needs_work' && fb.validity_json) {
    let vj = null; try { vj = JSON.parse(fb.validity_json); } catch { vj = null; }
    if (vj) { vj.followup = { by: user.email, at: now(), choice: 'needs_work' }; sets.push('validity_json = ?'); args.push(JSON.stringify(vj)); changes.validity_followup = { from: null, to: 'needs_work' }; }
  }
  if (!sets.length) return err(400, 'Nothing to change');
  await env.DB.prepare(`UPDATE feedback SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...args, now(), id).run();
  await log(env.DB, id, user.email, 'updated', changes);
  // A new type or priority can change what ops does with it (e.g. reclassified as a bug, or now critical); closing or
  // reopening an item can stop or restart an auto-fix (src/ops.js opsCallsFor).
  const o = await forOps(env, id);
  const next = o && o.item;
  if (env.OPS_INGEST_TOKEN && next) {
    const calls = opsCallsFor(fb, next);
    if (calls.triage || calls.status || calls.critical) notifyOps(env, ctx, fb, next, o.att);
  }
  // The author hears about a new status (src/notify.js: at most one email per item per hour; never for their own change).
  if ('status' in changes && next) await queueNotice(env, ctx, next, user.email, 'status', { from: fb.status, to: next.status });
  return getFeedback(id, env, user, isAdmin, req);
}

async function deleteFeedback(id, env, user, isAdmin, ctx) {
  const fb = await canSee(env.DB, user, isAdmin, id);
  if (!fb) return err(404, 'Not found');
  if (!isAdmin && !(fb.author_email === user.email && fb.status === 'new')) return err(403, 'Only new items can be withdrawn.');
  const { results } = await env.DB.prepare('SELECT id FROM attachments WHERE feedback_id = ?').bind(id).all();
  await env.DB.batch(['attachments', 'comments', 'votes'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE feedback_id = ?`).bind(id))
    .concat([env.DB.prepare('DELETE FROM feedback WHERE id = ?').bind(id)]));
  // Screenshots go after the rows (nothing points at them any more), in the background: a KV hiccup can't fail the
  // withdrawal. Deleting a missing key is harmless, so these are safe to retry.
  background(ctx, 'screenshot clean-up', () => Promise.all(results.map((a) => retryRead(() => env.SHOTS.delete(`shot/${a.id}`)))));
  await log(env.DB, id, user.email, 'deleted', { title: fb.title, message: clip(fb.message, 200) });
  // Ops stops a queued auto-fix for it (src/ops.js).
  if (env.OPS_INGEST_TOKEN) notifyOps(env, ctx, fb, null, results);
  return json({ ok: true });
}

async function addComment(id, req, env, user, isAdmin, ctx) {
  const seen = await canSeeVia(env, req, user, isAdmin, id);
  if (!seen) return err(404, 'Not found');
  const fb = seen.fb;
  if (!isAdmin && isAssetComment(fb) && (await isFrozen(env, fb.project || fb.site, fb.asset))) return err(409, FROZEN);
  const b = await req.json().catch(() => ({}));
  const body = clip(b.body, 5000).trim();
  if (!body) return err(400, 'Comment is empty');
  const internal = isAdmin && b.internal ? 1 : 0;
  // A follow-up question to the author (from anyone but the author; never an internal note).
  const kind = !internal && b.kind === 'question' && fb.author_email !== user.email ? 'question' : null;
  const c = await env.DB.prepare('INSERT INTO comments (feedback_id, author_email, body, internal, created_at, kind) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').bind(id, user.email, body, internal, now(), kind).first();
  await env.DB.prepare('UPDATE feedback SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?').bind(now(), id).run();
  await log(env.DB, id, user.email, internal ? 'noted' : kind ? 'asked' : 'commented', ['portal', 'mention', 'everyone', 'assignee'].includes(seen.via) ? { via: seen.via } : {});
  await queueNotice(env, ctx, fb, user.email, 'comment', { body, internal: !!internal, question: !!kind, ref: c && c.id });
  // Asset review: @mentions in a reply (never in an internal note).
  const mentions = internal ? [] : cleanMentions(b.mentions, user.email, env.ALLOWED_EMAIL_DOMAINS);
  if (mentions.length) await soft('mentions', () => addMentions(env, ctx, fb, user.email, mentions, c && c.id, body));
  return getFeedback(id, env, user, isAdmin, req);
}

async function vote(id, req, env, user, isAdmin) {
  let fb = await canSee(env.DB, user, isAdmin, id);
  // With "Staff can see everyone's feedback on a page" on, anyone may +1 (or take back their +1) instead of duplicating.
  const plusOnly = !fb && (await getSettings(env.DB)).page_visibility === 'staff';
  if (plusOnly) fb = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
  if (!fb) return err(404, 'Not found');
  const { value } = await req.json().catch(() => ({}));
  const v = value === 1 || (value === -1 && !plusOnly) ? value : 0;
  if (v) {
    await env.DB.prepare('INSERT INTO votes (feedback_id, email, value, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(feedback_id, email) DO UPDATE SET value = excluded.value, created_at = excluded.created_at')
      .bind(id, user.email, v, now()).run();
  } else {
    await env.DB.prepare('DELETE FROM votes WHERE feedback_id = ? AND email = ?').bind(id, user.email).run();
  }
  const s = await env.DB.prepare('SELECT COALESCE(SUM(value), 0) AS s FROM votes WHERE feedback_id = ?').bind(id).first();
  await env.DB.prepare('UPDATE feedback SET score = ? WHERE id = ?').bind(s.s, id).run();
  return json({ score: s.s, my_vote: v });
}

async function attachment(aid, env, user, isAdmin, request) {
  const a = await env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(aid).first();
  if (!a || !(await canSeeVia(env, request, user, isAdmin, a.feedback_id))) return err(404, 'Not found');
  const data = await retryRead(() => env.SHOTS.get(`shot/${aid}`, 'arrayBuffer'));
  if (!data) return err(404, 'Not found');
  return new Response(data, { headers: { 'content-type': a.content_type, 'cache-control': 'private, max-age=31536000, immutable' } });
}

async function stats(env) {
  const q = (sql) => env.DB.prepare(sql);
  const [total, byStatus, byType, bySite, byPriority, byDay, topPages, topVoted, people, recent, topAssets] = await env.DB.batch([
    q('SELECT COUNT(*) AS n, SUM(attachment_count) AS shots, SUM(comment_count) AS comments FROM feedback'),
    q('SELECT status AS k, COUNT(*) AS n FROM feedback GROUP BY status'),
    q('SELECT type AS k, COUNT(*) AS n FROM feedback GROUP BY type'),
    q('SELECT COALESCE(project, site) AS k, COUNT(*) AS n FROM feedback GROUP BY k'),
    q('SELECT priority AS k, COUNT(*) AS n FROM feedback GROUP BY priority'),
    q("SELECT substr(created_at, 1, 10) AS k, COUNT(*) AS n FROM feedback WHERE created_at >= date('now', '-29 days') GROUP BY k ORDER BY k"),
    q("SELECT COALESCE(project, site) || ' ' || path AS k, COUNT(*) AS n FROM feedback GROUP BY COALESCE(project, site), path ORDER BY n DESC LIMIT 8"),
    q(`SELECT id, title, message, score, type, status FROM feedback WHERE status NOT IN ${CLOSED_SQL} ORDER BY score DESC, comment_count DESC LIMIT 6`),
    q('SELECT author_email AS k, COUNT(*) AS n FROM feedback GROUP BY author_email ORDER BY n DESC'),
    q(`SELECT a.*, f.title, f.message FROM activity a LEFT JOIN feedback f ON f.id = a.feedback_id ORDER BY a.created_at DESC LIMIT 15`),
    q(`SELECT COALESCE(project, site) AS project, asset, MAX(asset_label) AS label, COUNT(*) AS n FROM feedback
       WHERE asset IS NOT NULL GROUP BY COALESCE(project, site), asset ORDER BY n DESC LIMIT 50`),
  ]);
  const kv = (r) => Object.fromEntries(r.results.map((x) => [x.k, x.n]));
  return json({
    total: total.results[0].n || 0, screenshots: total.results[0].shots || 0, comments: total.results[0].comments || 0,
    byStatus: kv(byStatus), byType: kv(byType), byProject: kv(bySite), bySite: kv(bySite), byPriority: kv(byPriority),
    byDay: byDay.results, topPages: topPages.results, topAssets: topAssets.results, topVoted: topVoted.results, people: people.results,
    recent: recent.results.map((a) => ({ ...a, detail: JSON.parse(a.detail || '{}') })),
  });
}

// ------------------------------------------------------------ everyone's feedback on a page (setting)
// GET feedback/page?project=&path=&asset=  Only with page_visibility = staff (src/settings.js); otherwise
// { enabled: false, items: [] }. Other people's items on the same page (or the same asset), newest open first, with the
// author's NAME from the directory (never an email address) and no screenshots, comments, assignee or page context.
export const PAGE_FIELDS = ['id', 'project', 'asset', 'asset_label', 'path', 'type', 'priority', 'status', 'title', 'score', 'comment_count', 'created_at'];
async function pageFeedback(url, env, user) {
  const settings = await getSettings(env.DB);
  if (settings.page_visibility !== 'staff') return json({ enabled: false, items: [] });
  const q = url.searchParams;
  const project = cleanProject(q.get('project'));
  if (!project) return err(400, 'project is required.');
  const asset = cleanAsset(q.get('asset'));
  const path = clip(q.get('path') || '', 1000);
  const where = ['COALESCE(f.project, f.site) = ?'];
  const args = [project];
  if (asset) { where.push('f.asset = ?'); args.push(asset); } else { where.push('f.path = ?', 'f.asset IS NULL'); args.push(path); }
  const { results } = await env.DB.prepare(`SELECT f.*, (SELECT value FROM votes v WHERE v.feedback_id = f.id AND v.email = ?) AS my_vote FROM feedback f
    WHERE ${where.join(' AND ')} ORDER BY CASE WHEN f.status IN ('done', 'wont_do') THEN 1 ELSE 0 END, f.score DESC, f.created_at DESC LIMIT 50`)
    .bind(user.email, ...args).all();
  const names = await namesFor(env, [...new Set(results.map((r) => r.author_email))]);
  return json({ enabled: true, items: results.map((r) => ({
    ...Object.fromEntries(PAGE_FIELDS.map((k) => [k, r[k]])),
    message: clip(r.message, 1000),
    mine: r.author_email === user.email,
    author_name: r.author_email === user.email ? 'You' : names[r.author_email],
    my_vote: r.my_vote || 0,
  })) });
}

// ------------------------------------------------------------ comments on an asset (pinned and general)
// GET annotations?project=&asset=<id>[,<id>…]  Every item about these assets that this person may see, oldest first:
// everyone's for the feedback tool's admins and for the portal's admins and owners (src/portals.js), otherwise only
// their own. Pinned items carry `anchor`; the others are general comments. Names, never email addresses.
// GET annotations/counts?project=&asset=a,b,c  { scope, counts: { <asset>: { total, open } } }: only for people who
// see everyone's comments (scope 'all'); otherwise { scope: 'own', counts: {} }.
const CLOSED = ['done', 'wont_do', 'later', 'rejected', 'already_fixed'];
export const ANNOTATION_FIELDS = ['id', 'project', 'asset', 'asset_label', 'type', 'priority', 'status', 'title', 'message', 'created_at', 'updated_at', 'anchor_text'];
async function annotationScope(url, env, user, isAdmin, request) {
  const q = url.searchParams;
  const project = cleanProject(q.get('project'));
  const assets = [...new Set((q.get('asset') || '').split(',').map(cleanAsset).filter(Boolean))].slice(0, 24);
  if (!project || !assets.length) return { error: err(400, 'project and asset are required.') };
  const portal = isAdmin ? { seesAll: false, role: null } : await portalAccess(env, request, user, project);
  // manage: may assign, set states and the review state; all: sees every comment (managers, or everyone when the
  // portal's review visibility is "everyone", the default; src/workflow.js).
  const manage = isAdmin || portal.seesAll;
  const visibility = await reviewVisibility(env, project);
  const all = manage || visibility === 'everyone';
  return { project, assets, all, manage, visibility, via: isAdmin ? 'admin' : portal.seesAll ? 'portal' : all ? 'everyone' : 'own', role: portal.role };
}
async function annotations(url, env, user, isAdmin, request, role = null) {
  const s = await annotationScope(url, env, user, isAdmin, request);
  if (s.error) return s.error;
  const where = [`COALESCE(f.project, f.site) = ?`, `f.asset IN (${s.assets.map(() => '?').join(',')})`];
  const args = [s.project, ...s.assets];
  // Everyone else: their own, and threads they were @mentioned in (asset review).
  if (!s.all) { where.push('(f.author_email = ? OR f.assignee = ? OR f.id IN (SELECT m.feedback_id FROM mentions m WHERE m.email = ?))'); args.push(user.email, user.email, user.email); }
  const { results } = await env.DB.prepare(`SELECT f.*,
      (SELECT COUNT(*) FROM comments c WHERE c.feedback_id = f.id AND c.internal = 0) AS replies,
      (SELECT c.kind || '|' || c.author_email FROM comments c WHERE c.feedback_id = f.id AND c.internal = 0 ORDER BY c.created_at DESC, c.id DESC LIMIT 1) AS last_reply
    FROM feedback f WHERE ${where.join(' AND ')} ORDER BY f.created_at ASC, f.id ASC LIMIT 500`).bind(...args).all();
  const names = withOwnName(await namesFor(env, [...new Set([user.email, ...results.map((r) => r.author_email), ...results.map((r) => r.assignee).filter(Boolean)])]), user);
  const ids = results.map((r) => r.id);
  const [reactions, mentioned] = await Promise.all([reactionsFor(env, ids, user.email), mentionsFor(env, ids)]);
  const items = results.map((r) => {
    const [lastKind, lastBy] = String(r.last_reply || '').split('|');
    let anchor = null;
    try { anchor = r.anchor_json ? JSON.parse(r.anchor_json) : null; } catch { anchor = null; }
    return {
      ...Object.fromEntries(ANNOTATION_FIELDS.map((k) => [k, r[k] ?? null])),
      project: r.project || r.site,
      anchor,
      open: !CLOSED.includes(r.status),
      replies: r.replies || 0,
      // The latest public reply is a question to the author that they haven't answered yet.
      awaiting_author: lastKind === 'question' && lastBy !== r.author_email,
      mine: r.author_email === user.email,
      author_name: r.author_email === user.email ? 'You' : names[r.author_email],
      // Asset review (src/review.js): the avatar, Agree / Disagree, who was @mentioned, versions it was carried to.
      author: avatarOf(r.author_email, names[r.author_email]),
      reactions: reactions[r.id],
      mentions: mentioned[r.id] || [],
      carried: carryList(r.anchor_carry),
      mentioned_me: r.author_email !== user.email && !s.all,
      ...assigneeOf(r, user, names),
      // Won't change: the reason the author sees.
      decision_reason: r.status === 'wont_do' ? r.decision_reason || null : null,
    };
  });
  // One asset: its review state for everyone; the digest of open comments only for those who see all of them.
  const one = s.assets.length === 1 ? s.assets[0] : null;
  const review = one ? await readReview(env, s.project, one, s.all) : null;
  const digest = one && s.all ? { ...countDigest(items), ai: review && review.digest ? review.digest.ai || null : null, at: review ? review.digest_at : null } : null;
  // can_publish: owners (of the portal, or of this tool) publish an Approved review (src/workflow.js).
  const canPublish = role === 'owner' || s.role === 'owner';
  // Review rounds (src/rounds.js): every round of this asset with its reviewers and counts.
  const rounds = one ? await readRounds(env, s.project, one, items, items.map((it, i) => ({ ...it, author_email: results[i].author_email })), user) : [];
  return json({ scope: s.all ? 'all' : 'own', visibility: s.visibility, via: s.via, can_manage: s.manage, can_publish: canPublish, frozen: !!(review && review.frozen),
    can_decide: role === 'owner', is_admin: isAdmin, review, digest, rounds, digest_me: await digestMe(env.DB, user.email),
    me: { name: names[user.email], ...avatarOf(user.email, names[user.email]) }, items });
}

// ------------------------------------------------------------ asset review (src/review.js)
// POST feedback/:id/reaction { value: 1 | -1 | 0 }  Agree / Disagree / take it back: anyone who can see the item.
async function react(id, req, env, user, isAdmin) {
  const seen = await canSeeVia(env, req, user, isAdmin, id);
  if (!seen) return err(404, 'Not found');
  const b = await req.json().catch(() => ({}));
  if (![1, -1, 0].includes(b.value)) return err(400, 'Send { value: 1 | -1 | 0 }.');
  if (!isAdmin && isAssetComment(seen.fb) && (await isFrozen(env, seen.fb.project || seen.fb.site, seen.fb.asset))) return err(409, FROZEN);
  const reactions = await setReaction(env, id, user.email, b.value);
  await log(env.DB, id, user.email, 'reacted', { value: b.value, ...(seen.via !== 'admin' && seen.via !== 'own' ? { via: seen.via } : {}) });
  return json({ id, reactions });
}
// POST feedback/:id/state { state: open | in_progress | done | wont_change, reason? }  (asset comments only)
async function setCommentState(id, req, env, user, isAdmin, ctx) {
  const seen = await canSeeVia(env, req, user, isAdmin, id);
  if (!seen) return err(404, 'Not found');
  const fb = seen.fb;
  if (!isAssetComment(fb)) return err(400, 'States are for comments on an asset; use the dashboard for other feedback.');
  if (!isAdmin && (await isFrozen(env, fb.project || fb.site, fb.asset))) return err(409, FROZEN);
  const b = await req.json().catch(() => ({}));
  const manage = isAdmin || seen.via === 'portal' || (await portalAccess(env, req, user, fb.project || fb.site)).seesAll;
  const problem = stateProblem({ manage, assignee: fb.assignee === user.email, author: fb.author_email === user.email }, fb.status, b.state, b.reason);
  if (problem) return err(problem[0], problem[1]);
  const to = statusFor(b.state, fb.status);
  const ts = now();
  const reason = b.state === 'wont_change' ? clip(b.reason, 2000).trim() : null;
  await env.DB.prepare(`UPDATE feedback SET status = ?, updated_at = ?${reason ? ', decision_reason = ?, decided_by = ?, decided_at = ?' : ''} WHERE id = ?`)
    .bind(...(reason ? [to, ts, reason, user.email, ts, id] : [to, ts, id])).run();
  if (reason) {
    // The author sees why, as a reply on the thread (and in their email).
    await env.DB.batch([
      env.DB.prepare('INSERT INTO comments (feedback_id, author_email, body, internal, created_at) VALUES (?, ?, ?, 0, ?)').bind(id, user.email, `Won’t change: ${reason}`, ts),
      env.DB.prepare('UPDATE feedback SET comment_count = comment_count + 1 WHERE id = ?').bind(id),
    ]);
    await queueNotice(env, ctx, fb, user.email, 'comment', { body: `Won’t change: ${reason}` }, { flush: false });
  }
  await log(env.DB, id, user.email, 'state', { from: fb.status, to, ...(reason ? { reason: clip(reason, 200) } : {}) });
  const next = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
  await queueNotice(env, ctx, next, user.email, 'status', { from: fb.status, to });
  if (env.OPS_INGEST_TOKEN) {
    const o = await forOps(env, id);
    if (o && o.item && opsCallsFor(fb, o.item).status) notifyOps(env, ctx, fb, o.item, o.att);
  }
  return getFeedback(id, env, user, isAdmin, req);
}
// POST feedback/:id/assign { email | null }  the tool's admins, the portal's admins and owners (asset comments only).
async function assignComment(id, req, env, user, isAdmin, ctx) {
  const seen = await canSeeVia(env, req, user, isAdmin, id);
  if (!seen) return err(404, 'Not found');
  const fb = seen.fb;
  if (!isAssetComment(fb)) return err(400, 'Assign site feedback in the dashboard.');
  if (!isAdmin && (await isFrozen(env, fb.project || fb.site, fb.asset))) return err(409, FROZEN);
  const manage = isAdmin || seen.via === 'portal' || (await portalAccess(env, req, user, fb.project || fb.site)).seesAll;
  if (!manage) return err(403, 'Only Brand admins and owners can assign comments.');
  const b = await req.json().catch(() => ({}));
  let to = null;
  if (b.email) {
    [to] = cleanMentions([b.email], null, env.ALLOWED_EMAIL_DOMAINS);
    if (!to) return err(400, 'Pick a Yondr colleague (a work email address).');
  }
  if ((fb.assignee || null) === to) return getFeedback(id, env, user, isAdmin, req);
  await env.DB.prepare('UPDATE feedback SET assignee = ?, updated_at = ? WHERE id = ?').bind(to, now(), id).run();
  await log(env.DB, id, user.email, 'assigned', { from: fb.assignee ? 'someone' : null, to: to ? 'someone' : null });
  if (to && to !== user.email) {
    const who = (await namesFor(env, [user.email]))[user.email];
    await queueNotice(env, ctx, { ...fb, assignee: to }, user.email, 'assigned', { to, by: who, body: clip(fb.message, 600) });
  }
  return getFeedback(id, env, user, isAdmin, req);
}
// GET reviews?project=&asset=   the asset's review state (everyone) and, for those who see everything, the digest.
// POST reviews { project, asset, state, summary?, version? }   admins, and the portal's admins and owners.
// POST reviews/digest { project, asset }   the digest again, with an AI sentence (same people).
async function reviews(req, env, user, isAdmin, sub, role = null, ctx = null) {
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : null;
  const u = new URL(req.url);
  const q = b ? new URLSearchParams({ project: String(b.project || ''), asset: String(b.asset || '') }) : u.searchParams;
  const s = await annotationScope({ searchParams: q }, env, user, isAdmin, req);
  if (s.error) return s.error;
  if (s.assets.length !== 1) return err(400, 'One asset at a time.');
  const asset = s.assets[0];
  if (req.method === 'GET' && !sub) return json({ review: await readReview(env, s.project, asset, s.all), can_set: s.manage });
  if (req.method !== 'POST') return err(405, 'Method not allowed');
  const isOwner = role === 'owner' || s.role === 'owner';
  const current = await readReview(env, s.project, asset, true);
  // Publish (owners, only when Approved; src/workflow.js): freezes the review; the portal then publishes the asset.
  if (sub === 'publish') {
    const { results: open } = await env.DB.prepare(`SELECT id, status, message FROM feedback WHERE COALESCE(project, site) = ? AND asset = ? AND status NOT IN ${CLOSED_SQL} ORDER BY id`).bind(s.project, asset).all();
    const openItems = open.map((o) => ({ id: o.id, status: o.status, message: clip(o.message, 140) }));
    const version = validVersion(b.version) ? b.version : null;
    const problem = publishProblem({ isOwner, review: current, openItems, force: b.force === true, version });
    if (problem) return json({ error: problem[1], ...(problem[2] || {}) }, problem[0]);
    await ensureRound(env, s.project, asset);
    await freezeReview(env, user, s.project, asset, { version: version || current.version, forced: openItems.length > 0, open: openItems.length });
    await publishRound(env, user, s.project, asset);
    return json({ review: await readReview(env, s.project, asset, true), published: true });
  }
  if (sub === 'reopen') {
    if (!isOwner) return err(403, 'Only owners can reopen a published review.');
    if (!current || current.state !== 'published') return err(409, 'Only a published review can be reopened.');
    await ensureRound(env, s.project, asset);
    await reopenReview(env, user, s.project, asset, validVersion(b.version) ? b.version : current.published_version);
    await reopenRound(env, user, s.project, asset, validVersion(b.version) ? b.version : current.published_version);
    return json({ review: await readReview(env, s.project, asset, true), can_set: true });
  }
  // A named reviewer's own decision on the current round (anyone named; src/rounds.js).
  if (sub === 'decision') {
    if (current && current.state === 'published') return err(409, FROZEN);
    const p = await decideRound(env, user, s.project, asset, b.decision, b.note);
    if (p) return err(p[0], p[1]);
    return json({ ok: true });
  }
  if (!s.manage) return err(403, 'Only Brand admins and owners can change the review state.');
  if (current && current.state === 'published') return err(409, FROZEN);
  // The current round's due date, "Require these reviewers to approve" and its reviewers.
  if (sub === 'round') {
    const p = await updateRound(env, user, s.project, asset, b, (list) => cleanMentions(list, null, env.ALLOWED_EMAIL_DOMAINS), ctx);
    if (p) return err(p[0], p[1]);
    return json({ ok: true });
  }
  if (sub === 'digest') {
    const { results } = await env.DB.prepare(`SELECT f.*, (SELECT c.kind || '|' || c.author_email FROM comments c WHERE c.feedback_id = f.id AND c.internal = 0 ORDER BY c.created_at DESC, c.id DESC LIMIT 1) AS last_reply
      FROM feedback f WHERE COALESCE(f.project, f.site) = ? AND f.asset = ? LIMIT 500`).bind(s.project, asset).all();
    const items = results.map((r) => {
      let anchor = null;
      try { anchor = r.anchor_json ? JSON.parse(r.anchor_json) : null; } catch { anchor = null; }
      const [k, by] = String(r.last_reply || '').split('|');
      return { status: r.status, type: r.type, message: r.message, anchor, awaiting_author: k === 'question' && by !== r.author_email };
    });
    return json({ digest: await writeDigest(env, s.project, asset, items) });
  }
  if (sub) return err(404, 'Not found');
  const clean = cleanReview(b);
  if (clean.error) return err(400, clean.error);
  // Rounds: an older review gets its round 1 first; a round may require its named reviewers' approval.
  const round = await ensureRound(env, s.project, asset);
  const problem = round ? approvalProblem(round, await reviewerRows(env, round.id), clean) : null;
  if (problem) return err(problem[0], problem[1]);
  await writeReview(env, user, s.project, asset, clean);
  await syncRound(env, user, s.project, asset, clean);
  return json({ review: await readReview(env, s.project, asset, true), can_set: true });
}
async function annotationCounts(url, env, user, isAdmin, request) {
  const s = await annotationScope(url, env, user, isAdmin, request);
  if (s.error) return s.error;
  if (!s.all) return json({ scope: 'own', counts: {} });
  const { results } = await env.DB.prepare(`SELECT asset, COUNT(*) AS total, SUM(CASE WHEN status IN (${CLOSED.map(() => '?').join(',')}) THEN 0 ELSE 1 END) AS open
    FROM feedback WHERE COALESCE(project, site) = ? AND asset IN (${s.assets.map(() => '?').join(',')}) GROUP BY asset`).bind(...CLOSED, s.project, ...s.assets).all();
  return json({ scope: 'all', counts: Object.fromEntries(results.map((r) => [r.asset, { total: r.total, open: r.open || 0 }])) });
}

// GET/PATCH me: who is signed in and their Email settings (handbook 06 "Email settings: each person chooses";
// src/notify.js). PATCH { asks?: now | twice, mentions?: now | hourly | daily | weekly | off, other?: off | daily |
// weekly, hour?: 'HH:00', day?: 0–6, working_days?: boolean }. Older bodies still work: { email_me } (Mentioned now/off),
// { digest } (Everything else daily/off), { summary: 'HH:MM' | null } (Everything else daily at that hour / off).
async function me(req, env, user, role) {
  if (req.method === 'PATCH') {
    const b = await req.json().catch(() => ({}));
    const body = { ...b };
    if (typeof b.email_me === 'boolean' && !('mentions' in b)) body.mentions = b.email_me;
    if ('summary' in b && !('other' in b)) {
      if (b.summary === null || b.summary === '') body.other = 'off';
      else { body.other = 'daily'; body.hour = b.summary; }
    }
    delete body.email_me; delete body.summary; delete body.digest;
    const { change, error } = cleanPrefs(body);
    if (error) return err(400, error);
    if (!Object.keys(change).length && typeof b.digest !== 'boolean') return err(400, 'Send one of: asks, mentions, other, hour, day, working_days.');
    if (Object.keys(change).length) await setPrefs(env.DB, user.email, change);
    if (!('other' in body) && typeof b.digest === 'boolean') await setDigest(env.DB, user.email, b.digest);
  } else if (req.method !== 'GET') return err(405, 'Method not allowed');
  // In parallel: the settings and this person's email choices (one row, src/notify.js prefsFor).
  const [settings, prefs] = await Promise.all([getSettings(env.DB), prefsFor(env.DB, user.email)]);
  return json({ email: user.email, name: user.name || null, role, isAdmin: !!role,
    email_me: prefs.email_me, digest: prefs.digest, emails_on: emailMode(env) !== 'off', page_visibility: settings.page_visibility,
    email_settings: { asks: prefs.asks, mentions: prefs.mentions, other: prefs.other, hour: prefs.hour, day: prefs.day, working_days: prefs.working_days,
      summary: prefs.summary, choices: { asks: ASK_MODES, mentions: MENTION_MODES, other: OTHER_MODES, hours: ROUNDUP_HOURS }, timezone: TZ, url: settingsUrl(env) } });
}

async function settingsRoute(req, env, user, role) {
  if (req.method === 'PATCH') {
    if (role !== 'owner') return err(403, 'Only an owner can change settings.');
    const b = await req.json().catch(() => ({}));
    for (const [k, val] of Object.entries(b || {})) {
      const v = validSetting(k, val);
      if (v.error) return err(400, v.error);
    }
    const before = await getSettings(env.DB);
    for (const [k, val] of Object.entries(b)) {
      if (before[k] === val) continue;
      await setSetting(env.DB, k, val, user.email);
      await log(env.DB, null, user.email, 'setting_changed', { key: k, from: before[k], to: val });
    }
  } else if (req.method !== 'GET') return err(405, 'Method not allowed');
  return json({ settings: await getSettings(env.DB), emails_on: emailMode(env) !== 'off', email_mode: emailMode(env) });
}

// ------------------------------------------------------------ AI summary
async function summarize(env, user) {
  if (!env.AI) return err(503, 'Workers AI is not configured.');
  const { results } = await env.DB.prepare(
    `SELECT id, COALESCE(project, site) AS project, asset, asset_label, path, type, priority, status, score, comment_count, title, message FROM feedback WHERE status NOT IN ${CLOSED_SQL} ORDER BY score DESC, created_at DESC LIMIT 150`).all();
  if (!results.length) return err(400, 'There is no open feedback to summarise yet.');
  const lines = results.map((f) => `#${f.id} [${f.project} ${f.asset ? 'asset ' + clip(f.asset_label || f.asset, 80) : f.path}] ${f.type}/${f.priority}/${f.status} votes:${f.score} comments:${f.comment_count} — ${clip((f.title ? f.title + ': ' : '') + f.message, 400).replace(/\s+/g, ' ')}`);
  const projects = [...new Set(results.map((f) => f.project))];
  const prompt = `You are helping the Yondr team decide what to work on next.
Below is internal feedback from Yondr staff. Each item names its project (v1 = the current website rebuilt, v2 = the website
redesign, v3 = a new website design concept, portal = the website in general, ads = the ad library, requests = marketing requests, cards = Christmas cards;
other names are other internal tools) and either the page path or the specific asset (an ad, a request, a design) it is about.
Group it into clear themes, judge impact (high/medium/low) from priority, votes, how many people raised it and how it affects visitors, and recommend concrete next steps.
Respond with ONLY valid JSON, no markdown, matching:
{"headline": string (one sentence overall read),
 "themes": [{"title": string, "summary": string (2-3 sentences), "impact": "high"|"medium"|"low", "recommendation": string, "item_ids": number[]}],
 "quick_wins": [{"text": string, "item_ids": number[]}],
 "open_questions": [{"text": string, "item_ids": number[]}],
 "sentiment": {${projects.map((p) => JSON.stringify(p) + ': string').join(', ')}} (one short read per project),
 "plan": [{"step": string (one concrete action), "why": string (one sentence), "project": string (one of the projects above), "effort": "small"|"medium"|"large", "item_ids": number[]}]}
Order themes by impact. Use at most 8 themes. The plan is the order to do the work in (at most 10 steps, most valuable first); every step cites the item ids it answers (at least one). Only cite item ids that appear below.

FEEDBACK:
${lines.join('\n')}`;
  const out = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
    messages: [{ role: 'user', content: prompt }], max_tokens: 2500, temperature: 0.2,
  });
  // Workers AI returns either { response } or an OpenAI-style { choices: [{ message: { content } }] }.
  const text = typeof out === 'string' ? out
    : out.response != null ? out.response
    : (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content) || '';
  let parsed;
  try {
    parsed = typeof text === 'object' ? text : JSON.parse(String(text).replace(/^[^{]*/, '').replace(/[^}]*$/, ''));
  } catch {
    return err(502, 'The AI summary could not be read. Please try again.');
  }
  parsed.plan = cleanPlan(parsed.plan, results);
  parsed.plan_state = { status: 'proposed', requests: [] };
  await env.DB.prepare('INSERT INTO summaries (created_at, created_by, item_count, content) VALUES (?, ?, ?, ?)')
    .bind(now(), user.email, results.length, JSON.stringify(parsed)).run();
  return latestSummary(env);
}

// The action plan (owner, 24 Dec 2026: "be provided an action plan for what needs to be done. I can agree to the plan,
// suggest modifications to the plan and then … export directions for an agent … and/or a report for humans"). It lives
// in the summary's content: plan (the steps) and plan_state ({ status: proposed | agreed, agreed_by, agreed_at,
// requests: [{ by, at, note }] }). Admins only, like the summary.
const EFFORTS = ['small', 'medium', 'large'];
export function cleanPlan(plan, items) {
  const ids = new Set((items || []).map((f) => f.id));
  return (Array.isArray(plan) ? plan : []).slice(0, 12).map((p) => ({
    step: clip(p && p.step, 300), why: clip(p && p.why, 400), project: clip(p && p.project, 40) || null,
    effort: EFFORTS.includes(p && p.effort) ? p.effort : 'medium',
    item_ids: (Array.isArray(p && p.item_ids) ? p.item_ids : []).map(Number).filter((n) => ids.has(n)).slice(0, 80),
  })).filter((p) => p.step);
}
async function summaryPlan(req, env, user) {
  const b = await req.json().catch(() => ({}));
  const s = await env.DB.prepare('SELECT * FROM summaries ORDER BY id DESC LIMIT 1').first();
  if (!s) return err(404, 'Summarise the feedback first.');
  const c = JSON.parse(s.content);
  const st = c.plan_state || { status: 'proposed', requests: [] };
  if (b.action === 'agree') {
    if (!(c.plan || []).length) return err(400, 'There is no plan to agree to.');
    Object.assign(st, { status: 'agreed', agreed_by: user.email, agreed_at: now() });
  } else if (b.action === 'revise') {
    const note = clip(b.note, 2000).trim();
    if (!note) return err(400, 'Say what should change in the plan.');
    if (!env.AI) return err(503, 'Workers AI is not configured.');
    const { results } = await env.DB.prepare(
      `SELECT id, COALESCE(project, site) AS project, asset, asset_label, path, type, priority, status, score, comment_count, title, message FROM feedback WHERE status NOT IN ${CLOSED_SQL} ORDER BY score DESC, created_at DESC LIMIT 150`).all();
    const lines = results.map((f) => `#${f.id} [${f.project} ${f.asset ? 'asset ' + clip(f.asset_label || f.asset, 80) : f.path}] ${f.type}/${f.priority} votes:${f.score} — ${clip((f.title ? f.title + ': ' : '') + f.message, 300).replace(/\s+/g, ' ')}`);
    const prompt = `You wrote this action plan for the Yondr team from their internal feedback:
${JSON.stringify(c.plan || [])}
The team lead asks for these changes:
${[...(st.requests || []).map((r) => r.note), note].map((n, i) => `${i + 1}. ${n}`).join('\n')}
Rewrite the plan to follow every request (the latest wins if they conflict). Respond with ONLY valid JSON, no markdown:
{"plan": [{"step": string, "why": string, "project": string, "effort": "small"|"medium"|"large", "item_ids": number[]}]}
At most 10 steps, in the order to do them; every step cites the item ids it answers (at least one). Only cite item ids that appear below.

FEEDBACK:
${lines.join('\n')}`;
    const out = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages: [{ role: 'user', content: prompt }], max_tokens: 1800, temperature: 0.2 });
    const text = typeof out === 'string' ? out : out.response != null ? out.response : (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content) || '';
    let parsed;
    try { parsed = typeof text === 'object' ? text : JSON.parse(String(text).replace(/^[^{]*/, '').replace(/[^}]*$/, '')); } catch { return err(502, 'The revised plan could not be read. Please try again.'); }
    const plan = cleanPlan(parsed.plan, results);
    if (!plan.length) return err(502, 'The revised plan came back empty. Please try again.');
    c.plan = plan;
    Object.assign(st, { status: 'proposed', agreed_by: null, agreed_at: null });
    st.requests = [...(st.requests || []), { by: user.email, at: now(), note }];
  } else return err(400, 'Unknown action.');
  c.plan_state = st;
  await env.DB.prepare('UPDATE summaries SET content = ? WHERE id = ?').bind(JSON.stringify(c), s.id).run();
  await log(env.DB, null, user.email, b.action === 'agree' ? 'plan_agreed' : 'plan_revised', { summary: s.id, steps: (c.plan || []).length });
  return latestSummary(env);
}

async function latestSummary(env) {
  const s = await env.DB.prepare('SELECT * FROM summaries ORDER BY id DESC LIMIT 1').first();
  return json({ summary: s ? { ...s, content: JSON.parse(s.content) } : null });
}

// ------------------------------------------------------------ admins
// The rules for changing the admins table, as [status, message] or null. Kept pure so tests can cover them.
//  - only @overyondr.com addresses;
//  - re-adding an existing owner (e.g. as "admin") would demote them: only an owner may change an owner's role;
//  - only an owner may remove an owner; nobody can remove themselves.
export function adminChangeProblem({ method, actorRole, actorEmail, targetEmail, targetRole }) {
  if (!/^[^@\s]+@overyondr\.com$/.test(targetEmail || '')) return [400, 'Admins must have an @overyondr.com email address.'];
  if (method === 'POST' && targetRole === 'owner' && actorRole !== 'owner') return [403, 'Only an owner can change an owner’s role.'];
  if (method === 'DELETE') {
    if (targetRole === 'owner' && actorRole !== 'owner') return [403, 'Only an owner can remove an owner.'];
    if (targetEmail === actorEmail) return [400, 'You can’t remove yourself.'];
  }
  return null;
}
async function admins(req, env, user, role) {
  if (req.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM admins ORDER BY role DESC, email').all();
    return json({ admins: results });
  }
  const b = await req.json().catch(() => ({}));
  const email = String(b.email || '').trim().toLowerCase();
  const problem = adminChangeProblem({ method: req.method, actorRole: role, actorEmail: user.email, targetEmail: email,
    targetRole: /^[^@\s]+@overyondr\.com$/.test(email) ? await roleOf(env.DB, email) : null });
  if (problem) return err(problem[0], problem[1]);
  // Never lock out: the last owner can't be demoted or removed.
  const targetIsOwner = (await roleOf(env.DB, email)) === 'owner';
  if (targetIsOwner && (req.method === 'DELETE' || b.role !== 'owner')) {
    const owners = (await env.DB.prepare("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner'").first()).n;
    if (owners <= 1) return err(409, 'This is the last owner. Make someone else an owner first.');
  }
  if (req.method === 'POST') {
    const newRole = b.role === 'owner' && role === 'owner' ? 'owner' : 'admin';
    await env.DB.prepare('INSERT INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET role = excluded.role')
      .bind(email, newRole, user.email, now()).run();
    await log(env.DB, null, user.email, 'admin_added', { email, role: newRole });
  } else if (req.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM admins WHERE email = ?').bind(email).run();
    await log(env.DB, null, user.email, 'admin_removed', { email });
  }
  return admins(new Request(req.url), env, user, role);
}

async function exportCsv(env) {
  const { results } = await env.DB.prepare('SELECT * FROM feedback ORDER BY id').all();
  const cols = ['id', 'created_at', 'author_email', 'project', 'asset', 'asset_label', 'path', 'url', 'type', 'priority', 'status', 'assignee', 'score', 'comment_count', 'attachment_count', 'title', 'message', 'tags', 'section', 'topic'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(','), ...results.map(row).map((r) => cols.map((c) => esc(c === 'tags' ? JSON.stringify(r.tags) : c === 'section' ? (r.section && (r.section.heading || r.section.id)) || '' : r[c])).join(','))].join('\r\n');
  return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="yondr-feedback-${now().slice(0, 10)}.csv"` } });
}

// ------------------------------------------------------------ router
export async function handleApi(request, env, path, user, ctx) {
  if (!env.DB || !env.SHOTS) return err(503, 'Feedback storage is not configured.');
  await ensureSchemaSoft(env.DB);
  const role = await retryRead(() => roleOf(env.DB, user.email));
  const url = new URL(request.url);
  const m = request.method;
  const seg = path.split('/').filter(Boolean); // e.g. ['feedback', '12', 'comments']

  // Emails that waited for their hour go out with any later request (at most once a minute; src/notify.js).
  maybeFlush(env, ctx);
  // Reads are retried briefly as a whole (every GET handler only reads), so a passing D1/KV hiccup isn't an error.
  // Changes are not retried here: a retry could apply them twice.
  if (m === 'GET' || m === 'HEAD') return retryRead(() => route(request, env, url, user, ctx, role, seg));
  return route(request, env, url, user, ctx, role, seg);
}

async function route(request, env, url, user, ctx, role, seg) {
  const m = request.method;
  const isAdmin = !!role;
  const adminOnly = (fn) => (isAdmin ? fn() : err(403, 'Admins only'));
  if (seg[0] === 'me' && seg.length === 1) return me(request, env, user, role);
  // The admin dashboard's tour (src/tour.js): which version this person has seen. CSRF is checked in src/index.js.
  if (seg[0] === 'tour' && seg.length === 1 && m === 'GET') return tourGet(env.DB, user.email, request.url).then((r) => json(r.body, r.status));
  if (seg[0] === 'tour' && seg.length === 1 && m === 'POST') return request.json().catch(() => null).then((b) => tourSave(env.DB, user.email, b)).then((r) => json(r.body, r.status));
  if (seg[0] === 'settings' && seg.length === 1) return adminOnly(() => settingsRoute(request, env, user, role));
  if (seg[0] === 'feedback' && seg[1] === 'page' && seg.length === 2 && m === 'GET') return pageFeedback(url, env, user);
  if (seg[0] === 'annotations' && seg.length === 1 && m === 'GET') return annotations(url, env, user, isAdmin, request, role);
  if (seg[0] === 'annotations' && seg[1] === 'counts' && seg.length === 2 && m === 'GET') return annotationCounts(url, env, user, isAdmin, request);
  if (seg[0] === 'reviews' && seg.length <= 2) return reviews(request, env, user, isAdmin, seg[1] || null, role, ctx);
  if (seg[0] === 'feedback' && seg.length === 1) {
    if (m === 'GET') return listFeedback(url, env, user, isAdmin);
    if (m === 'POST') return createFeedback(request, env, user, ctx);
  }
  if (seg[0] === 'feedback' && seg[1]) {
    const id = parseInt(seg[1], 10);
    if (!id) return err(404, 'Not found');
    if (seg.length === 2) {
      if (m === 'GET') return getFeedback(id, env, user, isAdmin, request);
      if (m === 'PATCH') return updateFeedback(id, request, env, user, isAdmin, ctx, role === 'owner');
      if (m === 'DELETE') return deleteFeedback(id, env, user, isAdmin, ctx);
    }
    if (seg[2] === 'comments' && m === 'POST') return addComment(id, request, env, user, isAdmin, ctx);
    if (seg[2] === 'vote' && m === 'POST') return vote(id, request, env, user, isAdmin);
    if (seg[2] === 'reaction' && seg.length === 3 && m === 'POST') return react(id, request, env, user, isAdmin);
    // Asset review, the human workflow (src/workflow.js): a comment's state, and who it is assigned to.
    if (seg[2] === 'state' && seg.length === 3 && m === 'POST') return setCommentState(id, request, env, user, isAdmin, ctx);
    if (seg[2] === 'assign' && seg.length === 3 && m === 'POST') return assignComment(id, request, env, user, isAdmin, ctx);
    // Owner decisions: Implement / Deny / Later / Reject / Reopen (owners only; src/decide.js).
    if (seg[2] === 'decision' && seg.length === 3 && m === 'POST') {
      if (role !== 'owner') return err(403, 'Only an owner can decide what happens to feedback.');
      return decide(id, request, env, user, ctx).then((r) => (r.error ? err(r.status, r.error) : getFeedback(id, env, user, isAdmin, request)));
    }
    // "Still valid?" on demand (admins and owners; src/decide.js).
    if (seg[2] === 'check' && seg.length === 3 && m === 'POST') {
      if (!isAdmin) return err(403, 'Admins only');
      return checkItem(id, env, user, ctx, request).then((r) => (r.error ? err(r.status, r.error) : getFeedback(id, env, user, isAdmin)));
    }
  }
  // Browser errors from embedding pages: anyone signed in may report; admins read (src/client-errors.js).
  if (seg[0] === 'client-errors' && seg.length === 1) {
    if (m === 'POST') return recordClientErrors(request, env, user, ctx);
    if (m === 'GET') return adminOnly(() => listClientErrors(url, env));
  }
  if (seg[0] === 'attachments' && seg[1] && m === 'GET') return attachment(seg[1], env, user, isAdmin, request);
  if (seg[0] === 'stats' && m === 'GET') return adminOnly(() => stats(env));
  // Owners: let the AI rate open items that nobody rated or set by hand yet (src/severity.js), a batch per call.
  if (seg[0] === 'severity' && seg[1] === 'rate-open' && m === 'POST') {
    if (role !== 'owner') return err(403, 'Only an owner can do this.');
    if (!env.AI) return err(503, 'Workers AI is not configured.');
    return json(await rateOpen(env, ctx, CLOSED_SQL));
  }
  if (seg[0] === 'summary' && seg[1] === 'plan' && m === 'POST') return adminOnly(() => summaryPlan(request, env, user));
  if (seg[0] === 'summary') return adminOnly(() => (m === 'POST' ? summarize(env, user) : latestSummary(env)));
  if (seg[0] === 'admins') return adminOnly(() => admins(request, env, user, role));
  // Roles from Yondr Ops (owners only; ./ops-roles.js).
  if (seg[0] === 'ops' && seg[1] === 'roles' && seg.length === 2) return opsRoles(request, env, user);
  if (seg[0] === 'export.csv' && m === 'GET') return adminOnly(() => exportCsv(env));
  return err(404, 'Not found');
}
