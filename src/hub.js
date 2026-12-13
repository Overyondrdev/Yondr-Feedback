// The Yondr home's hub (overyondrdev.com, overyondr-website-v1 handbook 02 "Hub API"): what the feedback tool tells the
// Dev Portal about one person.
//
//   GET /api/hub/summary   { portal, role, unread, counts, needs_you: [item] (≤ 10) }
//   GET /api/hub/search?q= { results: [{ type, id, title, subtitle, url }] (≤ 8) }
//   item = { id, kind, title, url, stage, label, at, due?, from?, action? }
//
// What needs the person: asset review rounds where they are a named reviewer and haven't decided; feedback assigned to
// them; threads that @mention them (last 14 days, still open); and, for owners, the most urgent items waiting for an
// owner decision (the full count in counts.decisions).
//
// Reachable ONLY through the named entrypoint `Hub` (src/index.js exports it): Cloudflare routes the public hostname to
// the default export, so only a Worker with a service binding { entrypoint: "Hub" } can call it; the public /api/hub/*
// answers 404. The Dev Portal forwards the person's own yondr_session and nothing else. Read only.
import { currentUser, roleOf } from './auth.js';
import { ensureSchema } from './schema.js';

export const HUB_PREFIX = '/api/hub/';
const MAX = 10;
const CLOSED = "('done', 'wont_do', 'later', 'rejected', 'already_fixed')";
const UNDECIDED = "('new', 'reviewing', 'agreed', 'planned')";
const ADMIN = 'https://feedback.overyondrdev.com/admin#inbox';
// Where an asset under review lives, per project (asset review rounds). Unknown projects link to the dashboard.
const ASSET_PAGE = { assets: (id) => `https://assets.overyondrdev.com/a/${encodeURIComponent(id)}` };
const clip = (s, n = 90) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const itemTitle = (f) => clip(f.title || f.message);
const pageOf = (f) => clip(f.page_title || f.path || '', 40);

export async function hubSummary(env, user) {
  const db = env.DB;
  const role = await roleOf(db, user.email);
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const [rounds, assigned, mentions] = await Promise.all([
    db.prepare(`SELECT r.project, r.asset, r.number, r.due_at, r.created_by, r.created_at, a.summary FROM round_reviewers rr
        JOIN review_rounds r ON r.id = rr.round_id LEFT JOIN asset_reviews a ON a.project = r.project AND a.asset = r.asset
       WHERE rr.email = ? AND rr.decision = 'pending' AND r.state = 'in_review' AND r.closed_at IS NULL
       ORDER BY COALESCE(r.due_at, '9999'), r.created_at LIMIT 20`).bind(user.email).all(),
    db.prepare(`SELECT id, title, message, page_title, path, priority, status, author_email, updated_at FROM feedback
       WHERE assignee = ? AND status NOT IN ${CLOSED} ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, updated_at DESC LIMIT 20`).bind(user.email).all(),
    db.prepare(`SELECT f.id, f.title, f.message, f.page_title, f.path, f.url, m.by_email, m.created_at FROM mentions m JOIN feedback f ON f.id = m.feedback_id
       WHERE m.email = ? AND m.created_at >= ? AND f.status NOT IN ${CLOSED} ORDER BY m.created_at DESC LIMIT 10`).bind(user.email, since).all(),
  ]);
  const needs = [];
  for (const r of rounds.results) {
    const page = ASSET_PAGE[r.project];
    needs.push({ id: `round-${r.project}-${r.asset}-${r.number}`, kind: 'asset_round', title: clip(r.summary) || 'An asset to review', url: page ? page(r.asset) : ADMIN,
      stage: 'review', label: `Review round ${r.number}`, action: 'Review', at: r.created_at, due: r.due_at || null, from: r.created_by });
  }
  for (const f of assigned.results)
    needs.push({ id: `feedback-${f.id}`, kind: 'feedback_assigned', title: itemTitle(f), url: ADMIN, stage: 'off', label: `Feedback${pageOf(f) ? ' · ' + pageOf(f) : ''}`,
      action: 'Open', at: f.updated_at, from: f.author_email, priority: f.priority });
  const seen = new Set(needs.map((n) => n.id));
  for (const m of mentions.results) {
    if (seen.has(`feedback-${m.id}`)) continue;
    needs.push({ id: `mention-${m.id}`, kind: 'mention', title: itemTitle(m), url: m.url && /^https:\/\/[a-z0-9.-]+\.overyondrdev\.com\//.test(m.url) ? m.url : ADMIN, stage: 'review',
      label: 'You were mentioned', action: 'Reply', at: m.created_at, from: m.by_email });
  }
  const counts = { rounds: rounds.results.length, assigned: assigned.results.length, mentions: mentions.results.length };
  if (role === 'owner') {
    const n = await db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE status IN ${UNDECIDED}`).first();
    counts.decisions = (n && n.n) || 0;
    const { results } = await db.prepare(`SELECT id, title, message, page_title, path, priority, author_email, created_at FROM feedback
       WHERE status IN ${UNDECIDED} AND priority IN ('critical', 'high') ORDER BY CASE priority WHEN 'critical' THEN 0 ELSE 1 END, created_at LIMIT 3`).all();
    for (const f of results) if (!seen.has(`feedback-${f.id}`))
      needs.push({ id: `decide-${f.id}`, kind: 'decision', title: itemTitle(f), url: ADMIN, stage: 'off', label: `Waiting for your decision · ${f.priority}`, action: 'Decide', at: f.created_at, from: f.author_email });
  }
  counts.needs_you = needs.length;
  return { portal: 'feedback', role: role || null, unread: 0, counts, needs_you: needs.slice(0, MAX) };
}

/** Feedback items whose title or message match: admins and owners search everything, everyone else their own items. */
export async function hubSearch(env, user, q) {
  const text = String(q || '').trim().slice(0, 100);
  if (text.length < 2) return { results: [] };
  const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const admin = !!(await roleOf(env.DB, user.email));
  const { results } = await env.DB.prepare(`SELECT id, title, message, page_title, path, status, url FROM feedback
     WHERE (title LIKE ?1 ESCAPE '\\' OR message LIKE ?1 ESCAPE '\\') AND (?2 = 1 OR author_email = ?3 OR assignee = ?3)
     ORDER BY updated_at DESC LIMIT 8`).bind(like, admin ? 1 : 0, user.email).all();
  return { results: results.map((f) => ({ type: 'feedback', id: String(f.id), title: itemTitle(f), url: admin ? ADMIN : f.url && /^https:\/\/[a-z0-9.-]+\.overyondrdev\.com\//.test(f.url) ? f.url : ADMIN,
    subtitle: `Feedback #${f.id}${pageOf(f) ? ' · ' + pageOf(f) : ''} · ${f.status.replace('_', ' ')}` })) };
}

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-content-type-options': 'nosniff', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } });

/** The `Hub` entrypoint: sign-in from the forwarded cookie, GET on two paths only, everything else 404. */
export async function hubFetch(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET' || !['/api/hub/summary', '/api/hub/search'].includes(url.pathname)) return answer({ error: 'Not found.' }, 404);
  try {
    const user = await currentUser(request, env).catch(() => null);
    if (!user) return answer({ error: 'Please sign in with your Yondr Google account.' }, 401);
    await ensureSchema(env.DB);
    if (url.pathname === '/api/hub/summary') return answer(await hubSummary(env, user));
    return answer(await hubSearch(env, user, url.searchParams.get('q') || ''));
  } catch (e) {
    console.error('hub failed', url.pathname, e && e.stack);
    return answer({ error: 'Something went wrong.' }, 500);
  }
}

export const Hub = { fetch: (request, env) => hubFetch(request, env) };
