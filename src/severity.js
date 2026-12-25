// How important a piece of feedback is (owner, 25 Dec 2026: "Regular people shouldn't select the severity of the issue.
// That's not for them to determine" … "add the AI tools"). The person sending feedback no longer chooses a priority;
// Workers AI reads each new item and sets low / normal / high / critical with a one-line reason. An admin can always
// overrule it in the dashboard (then priority_source = 'admin'). Critical from the AI still asks an admin to confirm it
// before it shows as Critical (priority_confirmed_at, src/api.js).
//
// Columns (src/schema.js ADDED_COLUMNS): priority_source 'ai' | 'admin' | NULL (NULL = the sender's choice from before
// 25 Dec 2026, or not rated yet), priority_reason (the AI's one line).
import { notifyOps } from './ops.js';

async function forOps(env, id) {
  try {
    const item = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first();
    const { results } = await env.DB.prepare('SELECT id FROM attachments WHERE feedback_id = ? ORDER BY created_at').bind(id).all();
    return { item, att: results };
  } catch { return null; }
}

export const SEVERITY_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const LEVELS = ['low', 'normal', 'high', 'critical'];
export const RATE_BATCH = 12; // open items an owner's "Rate with AI" click handles at once

// The guide the AI uses. It is the platform's working definition until the owner changes it (README "Priority").
export const SEVERITY_GUIDE = `Rate how urgent this internal feedback is for the Yondr team, from what it says. Levels:
- critical: something is broken or wrong in a way that harms people now and needs fixing today: a page, form, sign-in or download that does not work for many people; data, money, legal or security exposure; wrong facts or claims on a public page.
- high: a main task is hard or blocked for some people, or a clear mistake people will notice (broken link on a key page, wrong text, an asset that cannot be used as intended).
- normal: a real issue or a reasonable request that can wait for the normal queue (layout, wording, small bugs, most design comments).
- low: cosmetic or minor, a matter of taste, praise, or a nice-to-have idea.
Judge the problem, not the tone: shouting or "URGENT" does not make it critical. When unsure between two levels, choose the lower one.`;

/** The AI's answer → { priority, reason } or null. Pure. */
export function parseSeverity(out) {
  const text = typeof out === 'string' ? out : out && out.response != null ? out.response
    : (out && out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content) || '';
  let v = text;
  if (typeof text !== 'object') {
    try { v = JSON.parse(String(text).replace(/^[^{]*/, '').replace(/[^}]*$/, '')); } catch { return null; }
  }
  const priority = String((v && v.priority) || '').toLowerCase();
  if (!LEVELS.includes(priority)) return null;
  const reason = String((v && v.reason) || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return { priority, reason: reason || null };
}

export function severityPrompt(item) {
  const where = item.asset ? `an asset in the ${item.project} tool ("${String(item.asset_label || item.asset).slice(0, 80)}")` : `${item.project} page ${String(item.path || '/').slice(0, 200)}`;
  return `${SEVERITY_GUIDE}

Feedback (${item.type}) on ${where}:
${String((item.title ? item.title + ': ' : '') + (item.message || '')).replace(/\s+/g, ' ').slice(0, 1500)}

Respond with ONLY JSON: {"priority": "low"|"normal"|"high"|"critical", "reason": string (one short sentence, plain words, why this level)}`;
}

/**
 * Rate one item and store it, unless an admin has set the priority meanwhile. Returns the rating or null.
 * `ai` can be passed by tests; otherwise env.AI.
 */
export async function rateSeverity(env, ctx, id, { ai = null } = {}) {
  const run = ai || (env.AI && ((p) => env.AI.run(SEVERITY_MODEL, { messages: [{ role: 'user', content: p }], max_tokens: 160, temperature: 0 })));
  if (!run) return null;
  const item = await env.DB.prepare('SELECT id, project, site, asset, asset_label, path, type, title, message, priority, priority_source FROM feedback WHERE id = ?').bind(id).first();
  if (!item || item.priority_source === 'admin') return null;
  let r = null;
  try { r = parseSeverity(await run(severityPrompt({ ...item, project: item.project || item.site }))); } catch { r = null; }
  if (!r) return null;
  const now = new Date().toISOString();
  // Only if nobody changed it by hand in the meantime; a new rating clears an old confirmation of Critical.
  const res = await env.DB.prepare(`UPDATE feedback SET priority = ?, priority_source = 'ai', priority_reason = ?, priority_confirmed_by = NULL,
      priority_confirmed_at = NULL, updated_at = ? WHERE id = ? AND (priority_source IS NULL OR priority_source = 'ai')`).bind(r.priority, r.reason, now, id).run();
  if (!(res.meta && res.meta.changes)) return null;
  await env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, 'ai', 'priority_rated', JSON.stringify({ from: item.priority, to: r.priority, reason: r.reason }), now).run();
  // Rated critical: Yondr Ops hears about it straight away (its feedback_critical alert); an admin then confirms it.
  if (r.priority === 'critical' && item.priority !== 'critical' && env.OPS_INGEST_TOKEN) {
    const o = await forOps(env, id);
    if (o && o.item) notifyOps(env, ctx, { ...o.item, priority: item.priority }, o.item, o.att);
  }
  return r;
}

/** Owners: rate open items nobody has rated or set by hand yet, a batch at a time. */
export async function rateOpen(env, ctx, closedSql) {
  const { results } = await env.DB.prepare(`SELECT id FROM feedback WHERE status NOT IN ${closedSql} AND priority_source IS NULL ORDER BY id DESC LIMIT ?`).bind(RATE_BATCH).all();
  let rated = 0;
  for (const r of results) if (await rateSeverity(env, ctx, r.id)) rated++;
  const left = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE status NOT IN ${closedSql} AND priority_source IS NULL`).first()).n;
  return { rated, left };
}
