// The staging twin (https://staging-feedback.overyondrdev.com, `npm run deploy:staging`). Everything here is OFF
// unless the Worker runs with STAGING = "1", which only the `staging` environment in wrangler.jsonc sets
// (scripts/check-staging.mjs fails the build if the production config ever gets it). In production every /__staging/
// path is a plain 404 and the test sign-in below never runs.
//
// What staging adds (overyondr-website-v1 docs/PLATFORM.md §9):
//   - A test sign-in for the fictional people in ./test-people.js: a `yondr_test_session` cookie (this host only), signed
//     with a staging-only key pair and verified by the unchanged ./yondr-session.js given the staging PUBLIC key
//     (STAGING_TEST_JWK) instead of the real one. Production has no STAGING_TEST_JWK, and the kid never matches.
//   - Test sign-ins come from POST /__staging/test-login: (a) the end-to-end tests with a CI key (GitHub secret
//     STAGING_TEST_SESSION_KEY; only its SHA-256 is stored), or (b) an owner signed in for real (the staging secret
//     STAGING_OWNER_EMAILS) who wants to try the tool as someone else.
//   - POST /__staging/reset (CI key): empties the staging database and screenshots, recreates the test people (Ada
//     owner, Ben admin) and, with {"seed": true}, a few fictional items.
//   - Emails to authors go to the staging Outbox (/__staging/outbox), never to anyone's inbox. Nothing is sent to Ops.
//   - /__staging/test-page: a page with the widget on it (project `staging-test`), to try and test it.
//   - POST /__staging/ops-event (CI key or owner): pretend Yondr Ops reported an auto-fix (verified / reverted /
//     rejected) or an Implement's progress (event "progress", state) for an item, through the same code as the real
//     Ops call (src/opsync.js). Implement and "Still valid?" use a stand-in for Ops on staging (src/decisions.js,
//     src/decide.js): "vague" or short items get questions, "sign-in" is a forbidden area, "already fixed" / "page
//     changed" in the text give those check results.
//   - POST /__staging/seed-review (CI key or owner): the asset review demo on the Asset Library twin's sample flyer
//     (REVIEW_DEMO in ./test-people.js): pins, an area, an arrow, a highlight, a cluster, reactions, a question, a
//     mention, a resolved comment, comments on two versions and the review state "Changes requested".
//   - "Try it as someone else" from a portal's twin (e.g. staging-assets): an owner's form there posts here first with a
//     `return` address on a staging-* host, so both twins act as the same test person (src/staging.js test-login).
//   - A "STAGING · test data" ribbon on every page.
import { DEMO_PHRASES, REVIEW_DEMO, REVIEW_DEMO_B, TEST_EMAILS, TEST_PEOPLE, TEST_ITEMS, TEST_PROJECT, TEST_PATH } from './test-people.js';
import { cleanAnchor, describeAnchor } from './anchors.js';
import { STAGING_ORIGIN_RE } from './http.js';
import { loginUrl, readCookie, verifySession, yondrUser, SESSION_AUDIENCE, SESSION_ISSUER } from './yondr-session.js';
import { ensureSchema } from './schema.js';

export const TEST_COOKIE = 'yondr_test_session';
const TEST_SESSION_SECONDS = 2 * 3600;
const KEY_HEADER = 'x-staging-key';

export const isStaging = (env) => !!env && env.STAGING === '1';

// ------------------------------------------------------------------ test sign-in

/** The fictional test person signed in on staging, or null (always null in production). */
export async function stagingTestUser(request, env) {
  if (!isStaging(env) || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, TEST_COOKIE);
  if (!token) return null;
  // The same verification as a real session, against the staging test key instead of the Yondr sign-in's key.
  const user = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
  return user && TEST_EMAILS.includes(user.email) ? { email: user.email, name: user.name || null } : null;
}

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

/** A session token for a test person, signed with the staging-only private key (secret STAGING_TEST_PRIVATE_JWK). */
export async function mintTestSession(env, email) {
  if (!isStaging(env) || !env.STAGING_TEST_PRIVATE_JWK || !env.STAGING_TEST_JWK) throw new Error('test sign-in is not set up');
  const pub = JSON.parse(env.STAGING_TEST_JWK);
  const priv = JSON.parse(env.STAGING_TEST_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const person = Object.values(TEST_PEOPLE).find((p) => p.email === email);
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'ES256', typ: 'JWT', kid: pub.kid });
  const p = enc({ typ: 'session', iss: SESSION_ISSUER, aud: SESSION_AUDIENCE, email, name: person ? person.name : null, staging_test: true,
    iat: now, nbf: now, exp: now + TEST_SESSION_SECONDS });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

export const sha256 = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Is this request carrying a valid (unrevoked) CI key? */
export async function hasCiKey(request, env) {
  if (!isStaging(env)) return false;
  const key = request.headers.get(KEY_HEADER) || '';
  if (key.length < 32) return false;
  await stagingTables(env);
  const hash = await sha256(key);
  const row = await env.DB.prepare('SELECT hash FROM staging_test_keys WHERE hash = ? AND revoked_at IS NULL').bind(hash).first();
  if (!row) return false;
  await env.DB.prepare('UPDATE staging_test_keys SET last_used_at = ? WHERE hash = ?').bind(new Date().toISOString(), hash).run();
  return true;
}

/** The staging owners: the staging-only secret STAGING_OWNER_EMAILS (comma-separated). Never in production. */
export const stagingOwners = (env) => String(env.STAGING_OWNER_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

/** An owner signed in with their real Yondr account (never a test session). */
async function realOwner(request, env) {
  const user = await yondrUser(request, env);
  return user && stagingOwners(env).includes(user.email) ? user.email : null;
}

const sameOrigin = (request, url) => {
  const origin = request.headers.get('origin');
  try { return !!origin && new URL(origin).host === url.host; } catch { return false; }
};

// ------------------------------------------------------------------ staging-only tables (never in production)

let tablesReady = false;
export async function stagingTables(env) {
  if (tablesReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_test_keys (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, to_email TEXT NOT NULL, subject TEXT NOT NULL,
      text TEXT NOT NULL, created_at TEXT NOT NULL)`),
    // One end-to-end run at a time (26 Dec 2026): this staging twin is shared by its own suite and the Asset Library's
    // review suite; a reset by one wiped the other's data mid-run. Kept across resets.
    env.DB.prepare('CREATE TABLE IF NOT EXISTS staging_e2e_lock (id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT NOT NULL, until TEXT NOT NULL)'),
  ]);
  // Added for the email rule (20 Dec 2026): the headers (List-Unsubscribe) and Reply-To each email would carry.
  for (const col of ['headers', 'reply_to', 'html']) {
    try { await env.DB.prepare(`ALTER TABLE staging_outbox ADD COLUMN ${col} TEXT`).run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }
  }
  tablesReady = true;
}
/** For tests: forget that the staging tables exist. */
export function resetStagingCache() { tablesReady = false; }

/** Staging's "email": kept in the Outbox table, shown at /__staging/outbox. Called by src/notify.js on staging only. */
export async function outboxSend(env, { to, subject, text, html, headers, replyTo }) {
  if (!isStaging(env)) throw new Error('the outbox exists on staging only');
  await stagingTables(env);
  await env.DB.prepare('INSERT INTO staging_outbox (to_email, subject, text, created_at, headers, reply_to, html) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(to, subject, text, new Date().toISOString(), headers ? JSON.stringify(headers) : null, replyTo || null, html || null).run();
}

// ------------------------------------------------------------------ reset and seed

async function emptyScreenshots(env) {
  if (!env.SHOTS || typeof env.SHOTS.list !== 'function') return 0;
  let n = 0;
  let cursor;
  do {
    const page = await env.SHOTS.list({ prefix: 'shot/', cursor });
    await Promise.all(page.keys.map((k) => env.SHOTS.delete(k.name)));
    n += page.keys.length;
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return n;
}

/** Empty every table (not the CI keys), the screenshots, recreate the test people; optionally the fictional items. */
export async function resetStaging(env, { seed = false } = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  await ensureSchema(env.DB);
  await stagingTables(env);
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'staging_test_keys', 'staging_e2e_lock')",
  ).all();
  await env.DB.batch([
    ...results.map((t) => env.DB.prepare(`DELETE FROM "${t.name.replace(/"/g, '')}"`)),
    env.DB.prepare("DELETE FROM sqlite_sequence WHERE name <> 'staging_test_keys'"),
  ]);
  const shots = await emptyScreenshots(env);
  const ts = new Date().toISOString();
  const people = Object.values(TEST_PEOPLE);
  await env.DB.batch(people.filter((p) => p.role).map((p) =>
    env.DB.prepare('INSERT INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?)').bind(p.email, p.role, 'staging-reset', ts)));
  const items = seed ? await seedItems(env) : 0;
  return { people: people.length, items, screenshots_removed: shots };
}

async function seedItems(env) {
  const ts = new Date().toISOString();
  const url = 'https://staging-feedback.overyondrdev.com' + TEST_PATH;
  for (const it of TEST_ITEMS) {
    const by = TEST_PEOPLE[it.by].email;
    const row = await env.DB.prepare(`INSERT INTO feedback (created_at, updated_at, author_email, site, project, url, path, page_title, type, priority,
        status, title, message, tags, context) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '{}') RETURNING id`)
      .bind(ts, ts, by, TEST_PROJECT, TEST_PROJECT, url, TEST_PATH, 'Staging test page', it.type, it.priority, it.status, it.title, it.message).first();
    await env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(row.id, by, 'created', JSON.stringify({ type: it.type, priority: it.priority, project: TEST_PROJECT, seed: true }), ts).run();
    if (it.reply) {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO comments (feedback_id, author_email, body, internal, created_at) VALUES (?, ?, ?, 0, ?)').bind(row.id, TEST_PEOPLE[it.reply.by].email, it.reply.body, ts),
        env.DB.prepare('UPDATE feedback SET comment_count = 1 WHERE id = ?').bind(row.id),
      ]);
    }
  }
  return TEST_ITEMS.length;
}

// ------------------------------------------------------------------ pages

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

const STYLE = `body{margin:0;background:#FAFBF7;color:#1E1E1E;font:16px/1.5 'Inter Tight',Arial,sans-serif}
main{max-width:880px;margin:0 auto;padding:24px 16px 96px}
h1{font:500 30px/1.2 Fraunces,Georgia,serif;color:#1C300B;margin:8px 0 12px}
h2{font:500 21px/1.3 Fraunces,Georgia,serif;color:#1C300B;margin:28px 0 8px}
a{color:#1C300B}
section{background:#fff;border:1px solid #E7ECDF;border-radius:12px;padding:14px 16px;margin:12px 0;min-height:120px}
.card{background:#fff;border:1px solid #E7ECDF;border-radius:12px;padding:14px 16px;margin:10px 0;overflow-wrap:anywhere}
.muted{color:#4F6B35;font-size:14px}
pre{white-space:pre-wrap;font:14px/1.45 ui-monospace,Menlo,monospace;margin:8px 0 0}
button{font:600 15px/1 'Inter Tight',Arial,sans-serif;background:#1C300B;color:#F4F9D1;border:0;border-radius:999px;padding:11px 18px;cursor:pointer}
button.alt{background:#DAFF6B;color:#1C300B}
button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #9DAE7E;outline-offset:2px}
input{font:inherit;padding:9px 12px;border:1px solid #9DAE7E;border-radius:8px;max-width:100%}
code.key{display:block;padding:12px;background:#F4F9D1;border-radius:8px;font-size:15px;user-select:all;overflow-wrap:anywhere}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
form{margin:0}`;

/** The ribbon on every staging page, so nobody mistakes it for the live tool. */
export const RIBBON =
  '<div role="note" aria-label="Staging" style="position:fixed;z-index:2147483646;left:50%;bottom:10px;transform:translateX(-50%);max-width:calc(100% - 24px);box-sizing:border-box;background:#B3261E;color:#fff;font:700 13px/1.3 Arial,sans-serif;letter-spacing:.04em;padding:7px 14px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);text-align:center">STAGING · test data, not the live feedback tool · <a href="/__staging/" style="color:#fff">Staging tools</a></div>';

// The test page can carry another project's widget options (e.g. ?project=requests for its types and "Which part?").
export const TEST_PAGE_PROJECTS = [TEST_PROJECT, 'requests', 'ads', 'cards', 'v1'];

function page(title, body, { status = 200, widget = false, toolbar = false } = {}) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>[STAGING] ${esc(title)} · Feedback</title><style>${STYLE}</style></head><body>${RIBBON}
<main><p class="muted"><a href="/admin">Feedback admin (staging)</a> · <a href="${TEST_PATH}">Test page</a> · <a href="/__staging/outbox">Outbox</a> · <a href="/__staging/">Staging tools</a></p>${body}</main>
${widget ? `<script src="/widget.js" data-project="${esc(widget)}"${toolbar ? ' data-toolbar="website"' : ''} defer></script>` : ''}</body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
}

// A fictional two-page "flyer" (drawn here, no real asset) marked for pinned comments: data-yfb-annotate on each page
// image and a data-yfb-comments list (README "Comments pinned to an asset"). The test page's ?annotate=1.
export const SAMPLE_SURFACE = 'sample-flyer';
function flyerPage(n) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="850" height="1100" viewBox="0 0 850 1100"><rect width="850" height="1100" fill="#f4f9d1"/>` +
    `<rect x="0" y="0" width="850" height="300" fill="#1c300b"/><text x="60" y="180" font-family="Georgia" font-size="72" fill="#daff6b">Sample flyer</text>` +
    `<text x="60" y="400" font-family="Arial" font-size="40" fill="#1e1e1e">Page ${n} of 2 (fictional)</text>` +
    `<rect x="60" y="480" width="730" height="360" rx="24" fill="#9dae7e"/><text x="60" y="960" font-family="Arial" font-size="30" fill="#4f6b35">Pin a comment anywhere on this page.</text></svg>`;
  return `<figure style="margin:0;flex:1 1 260px;max-width:420px"><img src="data:image/svg+xml;base64,${btoa(svg)}" alt="Sample flyer, page ${n} of 2" width="850" height="1100"
  style="display:block;width:100%;height:auto;border:1px solid #d3d6c8;border-radius:8px" data-yfb-annotate="${SAMPLE_SURFACE}" data-yfb-page="${n}" data-yfb-version="sample-v1"
  data-yfb-asset-label="Sample flyer (fictional)"><figcaption class="muted">Page ${n} of 2</figcaption></figure>`;
}
function sampleFlyer() {
  return `<section id="flyer"><h2>Sample flyer</h2><p>Pin a comment on the exact spot: <strong>Comment on this</strong>, then click or drag on a page.</p>
<div style="display:flex;flex-wrap:wrap;gap:16px">${flyerPage(1)}${flyerPage(2)}</div>
<div data-yfb-comments="${SAMPLE_SURFACE}" style="margin-top:16px;max-width:860px"></div></section>`;
}

/** Add the ribbon to an HTML response (staging only). */
export async function withRibbon(res) {
  if (!(res.headers.get('content-type') || '').includes('text/html') || !res.body) return res;
  const html = await res.text();
  if (html.includes('aria-label="Staging"')) return new Response(html, res);
  const out = html.replace(/<title>/i, '<title>[STAGING] ').replace(/<body([^>]*)>/i, (m) => m + RIBBON);
  const headers = new Headers(res.headers);
  headers.delete('etag');
  headers.delete('content-length');
  return new Response(out, { status: res.status, headers });
}

/** A request from one of the portals' staging twins (https://staging-*.overyondrdev.com, not this host). */
function stagingTwinOrigin(request) {
  const origin = request.headers.get('origin') || '';
  return STAGING_ORIGIN_RE.test(origin) && new URL(origin).host !== new URL(request.url).host;
}
/** Where to go after a form: a `return` address on a staging-* host, or this host's own page. Pure. */
export function returnTo(ret, fallback) {
  try {
    const u = new URL(String(ret || ''));
    return STAGING_ORIGIN_RE.test(u.origin) && u.protocol === 'https:' ? u.toString() : fallback;
  } catch { return fallback; }
}

// ------------------------------------------------------------------ the asset review demo
/**
 * The generated part of the demo (D.generated: how many per version): fictional comments spread over both pages,
 * deterministic. Older rounds' comments are resolved (a few Won't change); the current round has open ones, some
 * assigned to Colin (bulk-resolvable), some In progress, and questions waiting for an answer. Pure.
 */
export function generatedItems(D) {
  const out = [];
  if (!D.generated) return out;
  const people = ['assetViewer', 'assetContributor', 'assetAdmin', 'assetOwner', 'staff', 'other', 'assetLibOwner', 'admin'];
  const types = ['design', 'content', 'design', 'idea', 'content', 'praise'];
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const versions = Object.keys(D.generated);
  versions.forEach((on, vi) => {
    const current = on === D.current;
    const daysAgo = (versions.length - 1 - vi) * 3;
    for (let k = 0; k < D.generated[on]; k++) {
      const by = people[Math.floor(rnd() * people.length)];
      const page = rnd() < 0.55 ? 1 : 2;
      const x = Math.round((0.08 + rnd() * 0.84) * 1000) / 1000;
      const y = Math.round((0.06 + rnd() * 0.86) * 1000) / 1000;
      let status = 'done'; let assignee = null; let replies = [];
      if (!current) status = rnd() < 0.15 ? 'wont_do' : on === 'v2' && k < 2 ? 'new' : 'done';
      else {
        const r = k % 6;
        status = r === 0 ? 'in_progress' : r === 5 ? 'done' : 'new';
        if (r === 1 || r === 2 || r === 0) assignee = 'assetContributor';
        if (r === 3) replies = [{ by: by === 'assetAdmin' ? 'assetOwner' : 'assetAdmin', kind: 'question', body: 'Which version of this did you mean, the one on the left or the right?' }];
      }
      const reason = status === 'wont_do' ? 'This follows the school flyer template.' : null;
      out.push({ key: `g-${on}-${k + 1}`, by, on, page, x, y, type: types[Math.floor(rnd() * types.length)], status, assignee, replies, reason,
        message: DEMO_PHRASES[Math.floor(rnd() * DEMO_PHRASES.length)], ageMin: daysAgo * 1440 + 60 + k * 23 });
    }
  });
  return out;
}

export const DEMO_ASSETS_BASE = 'https://staging-assets.overyondrdev.com';
const DEMO_AR = 0.7725; // the sample flyer's pages are 1,236 × 1,600

/** Replace the review demos' comments (only those on their sample assets) with the fictional ones in REVIEW_DEMO(_B). */
export async function seedReview(env, opts = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  await ensureSchema(env.DB);
  const a = await seedOneReview(env, REVIEW_DEMO, opts);
  const b = await seedOneReview(env, REVIEW_DEMO_B, opts);
  return { ...a, ids: { ...a.ids, ...b.ids }, second: { asset: b.asset, items: b.items } };
}
async function seedOneReview(env, D, { assetsBase = DEMO_ASSETS_BASE, nowMs = Date.now() } = {}) {
  const base = /^https:\/\/staging-[a-z0-9-]+\.overyondrdev\.com$/.test(assetsBase) ? assetsBase : DEMO_ASSETS_BASE;
  const { results: old } = await env.DB.prepare("SELECT id FROM feedback WHERE project = 'assets' AND asset = ?").bind(D.asset).all();
  for (const o of old) {
    await env.DB.batch(['comments', 'votes', 'activity', 'mentions', 'author_notices'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE feedback_id = ?`).bind(o.id))
      .concat([env.DB.prepare('DELETE FROM feedback WHERE id = ?').bind(o.id)]));
  }
  await env.DB.prepare("DELETE FROM asset_reviews WHERE project = 'assets' AND asset = ?").bind(D.asset).run();
  // Staging only: the demo's review rounds and their reviewers go too (src/rounds.js).
  const { results: oldRounds } = await env.DB.prepare("SELECT id FROM review_rounds WHERE project = 'assets' AND asset = ?").bind(D.asset).all();
  for (const r of oldRounds) await env.DB.prepare('DELETE FROM round_reviewers WHERE round_id = ?').bind(r.id).run();
  await env.DB.prepare("DELETE FROM review_rounds WHERE project = 'assets' AND asset = ?").bind(D.asset).run();
  const email = (k) => TEST_PEOPLE[k].email;
  const url = base + D.path;
  const ids = {};
  let n = 0;
  const items = [...D.items, ...generatedItems(D)];
  for (const it of items) {
    n++;
    // Older rounds' comments are older (days ago); the current round's within the last day.
    const at = new Date(nowMs - (it.ageMin || (items.length - n + 2) * 17) * 60_000).toISOString();
    const version = it.on ? D[it.on] : null;
    const anchor = it.on ? cleanAnchor({ surface: D.asset, page: it.page, x: it.x, y: it.y, w: it.w, h: it.h, shape: it.shape, x2: it.x2, y2: it.y2, points: it.points,
      version, ar: DEMO_AR, label: `Page ${it.page}` }) : null;
    const carry = (it.carry || []).map((v) => D[v]);
    const row = await env.DB.prepare(`INSERT INTO feedback (created_at, updated_at, author_email, site, project, asset, asset_label, url, path, page_title, type, priority,
        status, message, tags, context, anchor_json, anchor_text, anchor_carry, assignee, decision_reason, decided_by, decided_at)
        VALUES (?, ?, ?, 'assets', 'assets', ?, ?, ?, ?, ?, ?, 'normal', ?, ?, '[]', '{}', ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .bind(at, at, email(it.by), D.asset, D.label, url, D.path, `${D.label} · Asset Library`, it.type, it.status, it.message,
        anchor ? JSON.stringify(anchor) : null, anchor ? describeAnchor(anchor) : null, carry.length ? JSON.stringify(carry) : null,
        it.assignee ? email(it.assignee) : null, it.reason || null, it.reason ? email(it.reasonBy || 'assetAdmin') : null, it.reason ? at : null).first();
    ids[it.key] = row.id;
    const stmts = [env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(row.id, email(it.by), 'created', JSON.stringify({ type: it.type, project: 'assets', asset: D.asset, seed: 'review-demo' }), at)];
    let score = 0;
    for (const [who, v] of Object.entries(it.reactions || {})) {
      score += v;
      stmts.push(env.DB.prepare('INSERT INTO votes (feedback_id, email, value, created_at) VALUES (?, ?, ?, ?)').bind(row.id, email(who), v, at));
    }
    const replies = [...(it.replies || []), ...(it.reason ? [{ by: it.reasonBy || 'assetAdmin', body: `Won’t change: ${it.reason}` }] : [])];
    replies.forEach((r, i) => {
      const rat = new Date(Date.parse(at) + (i + 1) * 9 * 60_000).toISOString();
      stmts.push(env.DB.prepare('INSERT INTO comments (feedback_id, author_email, body, internal, created_at, kind) VALUES (?, ?, ?, 0, ?, ?)').bind(row.id, email(r.by), r.body, rat, r.kind || null));
    });
    for (const m of it.mentions || []) stmts.push(env.DB.prepare('INSERT INTO mentions (feedback_id, email, by_email, comment_id, created_at) VALUES (?, ?, ?, NULL, ?)').bind(row.id, email(m), email(it.by), at));
    stmts.push(env.DB.prepare('UPDATE feedback SET score = ?, comment_count = ? WHERE id = ?').bind(score, replies.length, row.id));
    await env.DB.batch(stmts);
  }
  const rv = D.review;
  const rat = new Date(nowMs - 20 * 60_000).toISOString();
  await env.DB.prepare(`INSERT INTO asset_reviews (project, asset, state, summary, version, updated_by, updated_at, approved_by, approved_at) VALUES ('assets', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(D.asset, rv.state, rv.summary, D[D.current], email(rv.by), rat, rv.state === 'approved' ? email(rv.by) : null, rv.state === 'approved' ? rat : null).run();
  // Review rounds: one per version, with named reviewers and their decisions (src/rounds.js).
  let number = 0;
  for (const R of D.rounds || []) {
    number++;
    const created = new Date(nowMs - ((R.daysAgo ?? 0) + 1) * 86_400_000).toISOString();
    const last = number === D.rounds.length;
    const closed = last ? null : new Date(nowMs - (R.daysAgo ?? 0) * 86_400_000).toISOString();
    const due = R.dueInDays ? new Date(nowMs + R.dueInDays * 86_400_000).toISOString().slice(0, 10) : null;
    const row = await env.DB.prepare(`INSERT INTO review_rounds (project, asset, number, version, state, due_at, require_reviewers, summary, created_by, created_at, updated_by, updated_at, closed_at, outcome)
      VALUES ('assets', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).bind(D.asset, number, D[R.on], R.state, due, last ? rv.summary : R.summary || null, email(R.by), created, email(R.by),
      closed || rat, closed, last ? null : R.state).first();
    await env.DB.batch(Object.entries(R.reviewers || {}).map(([who, decision], i) => env.DB.prepare(`INSERT INTO round_reviewers (round_id, email, decision, added_by, added_at, decided_at)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(row.id, email(who), decision, email(R.by), created, decision === 'pending' ? null : new Date(Date.parse(created) + (i + 1) * 3_600_000).toISOString())));
  }
  return { asset: D.asset, items: items.length, ids };
}

const testCookie = (value, maxAge) => `${TEST_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

/**
 * Every /__staging/ path. `signedIn` is who is signed in (test or real person), or null. 404 in production.
 * `opsEvent(env, ctx, body)` applies a pretend Ops report (src/opsync.js; passed in to keep this file free of the API).
 */
export async function stagingRoute(request, env, url, signedIn, { ctx, opsEvent } = {}) {
  if (!isStaging(env) || !env.DB) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  await ensureSchema(env.DB);
  await stagingTables(env);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  const form = (request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded');
  const body = async () => (form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({})));

  if (path === '/__staging/test-login' && method === 'POST') {
    const b = await body();
    const as = String(b.as || '').trim().toLowerCase();
    // An owner may also come from a portal's staging twin (its "Try it as someone else"), with a `return` address there.
    const allowed = (await hasCiKey(request, env)) || ((sameOrigin(request, url) || stagingTwinOrigin(request)) && !!(await realOwner(request, env)));
    if (!allowed) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    if (!TEST_EMAILS.includes(as)) return json({ error: 'Not a staging test person.', people: TEST_EMAILS }, 400);
    const cookie = testCookie(await mintTestSession(env, as), TEST_SESSION_SECONDS);
    if (form) return new Response(null, { status: 303, headers: { location: returnTo(b.return, '/admin'), 'set-cookie': cookie, 'cache-control': 'no-store' } });
    return json({ ok: true, email: as, expires_in: TEST_SESSION_SECONDS }, 200, { 'set-cookie': cookie });
  }
  if (path === '/__staging/test-logout' && method === 'POST') {
    if (!sameOrigin(request, url) && !stagingTwinOrigin(request) && !(await hasCiKey(request, env))) return json({ error: 'Request blocked.' }, 403);
    const b = await body();
    return new Response(null, { status: 303, headers: { location: returnTo(b.return, '/__staging/'), 'set-cookie': testCookie('', 0), 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/seed-review' && method === 'POST') {
    const owner = sameOrigin(request, url) ? await realOwner(request, env) : null;
    if (!owner && !(await hasCiKey(request, env))) return json({ error: 'Only an owner or a CI key can do this.' }, 403);
    const b = await body();
    const r = await seedReview(env, { assetsBase: String(b.assets_base || DEMO_ASSETS_BASE) });
    if (form) return new Response(null, { status: 303, headers: { location: '/__staging/', 'cache-control': 'no-store' } });
    return json({ ok: true, ...r });
  }
  // The end-to-end lock (CI key): claim it before a run (free, expired or already yours → 200; held → 423 with who and
  // until when), release it after. A crashed run's lock expires by itself (30 minutes at most).
  if ((path === '/__staging/lock' || path === '/__staging/unlock') && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await body();
    const owner = String(b.owner || '').trim().slice(0, 120);
    if (!owner) return json({ error: 'Say who is running (owner).' }, 400);
    if (path === '/__staging/unlock') {
      await env.DB.prepare('DELETE FROM staging_e2e_lock WHERE id = 1 AND owner = ?').bind(owner).run();
      return json({ ok: true });
    }
    const minutes = Math.min(30, Math.max(1, Number(b.minutes) || 20));
    const now = new Date();
    const until = new Date(now.getTime() + minutes * 60_000).toISOString();
    await env.DB.prepare(`INSERT INTO staging_e2e_lock (id, owner, until) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, until = excluded.until WHERE staging_e2e_lock.until < ? OR staging_e2e_lock.owner = excluded.owner`)
      .bind(owner, until, now.toISOString()).run();
    const held = await env.DB.prepare('SELECT owner, until FROM staging_e2e_lock WHERE id = 1').first();
    if (held && held.owner === owner) return json({ ok: true, owner, until: held.until });
    return json({ ok: false, held_by: held && held.owner, until: held && held.until }, 423);
  }
  if (path === '/__staging/reset' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await body();
    return json({ ok: true, ...(await resetStaging(env, { seed: !!b.seed })) });
  }
  if (path === '/__staging/seed' && method === 'POST') {
    const owner = sameOrigin(request, url) ? await realOwner(request, env) : null;
    if (!owner && !(await hasCiKey(request, env))) return json({ error: 'Only an owner or a CI key can do this.' }, 403);
    await resetStaging(env, { seed: true });
    if (form) return new Response(null, { status: 303, headers: { location: '/__staging/', 'cache-control': 'no-store' } });
    return json({ ok: true });
  }
  if (path === '/__staging/ops-event' && method === 'POST') {
    const ci = await hasCiKey(request, env);
    const owner = !ci && sameOrigin(request, url) ? await realOwner(request, env) : null;
    if (!ci && !owner) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    const b = await body();
    const r = await opsEvent(env, ctx, { feedback_id: Number(b.feedback_id), autofix_id: Number(b.autofix_id) || 9000 + Number(b.feedback_id),
      event: String(b.event || ''), live_since: b.live_since || new Date().toISOString(),
      // Implement's progress (Queued → Building → Ready for your approval → Publishing; failed), as Ops reports it.
      ...(b.state ? { state: String(b.state) } : {}), ...(b.event === 'progress' ? { kind: 'implement' } : {}) });
    if (form) return new Response(null, { status: 303, headers: { location: '/__staging/', 'cache-control': 'no-store' } });
    return json(r.body, r.status);
  }
  // Send what is waiting as if it were `minutes` later (mentions wait 10 minutes; the hour per item): the e2e tests can't
  // wait. Same code as the real flush (src/notify.js flushNotices); CI key only.
  if (path === '/__staging/flush' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await body();
    const minutes = Math.max(0, Math.min(24 * 60, Number(b.minutes) || 0));
    const { flushNotices } = await import('./notify.js');
    return json(await flushNotices(env, { nowMs: Date.now() + minutes * 60_000 }));
  }
  if (path === '/__staging/outbox.json' && method === 'GET') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const { results } = await env.DB.prepare('SELECT * FROM staging_outbox ORDER BY id DESC LIMIT 100').all();
    return json({ emails: results });
  }

  // Everything else needs a sign-in (real or test), like the rest of the tool.
  if (!signedIn) return method === 'GET'
    ? new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } })
    : json({ error: 'Please sign in.' }, 401);

  if (path === TEST_PATH && method === 'GET') {
    const project = TEST_PAGE_PROJECTS.includes(url.searchParams.get('project')) ? url.searchParams.get('project') : TEST_PROJECT;
    // ?toolbar=website: the website preview toolbar and tour (data-toolbar="website"), as on v1/v2.overyondrdev.com.
    const toolbar = url.searchParams.get('toolbar') === 'website';
    return page('Test page', `<h1>Staging test page</h1>
<p>A page with the feedback widget on it (project <strong>${esc(project)}</strong>; try <a href="?project=requests">requests</a> for its own types and
“Which part?”, or <a href="?toolbar=website">the website toolbar and tour</a>). Use <strong>Give feedback</strong> on the side of the page.
Feedback sent here stays on staging.</p>
<section id="first"><h2>First section</h2><p>Some text to give feedback about.</p></section>
<section id="second"><h2>Secton two</h2><p>A heading with a typo, for testing.</p></section>
<section id="third"><h2>Third section</h2><p>More text.</p></section>
${url.searchParams.get('annotate') === '1' ? sampleFlyer() : '<p class="muted"><a href="?annotate=1">Try comments pinned to a sample flyer</a></p>'}`, { widget: project, toolbar });
  }
  if (path === '/__staging/outbox' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM staging_outbox ORDER BY id DESC LIMIT 100').all();
    return page('Outbox', `<h1>Outbox</h1><p>Emails the tool would have sent (newest first). On staging nothing is emailed.</p>
${results.length ? results.map((m) => `<div class="card"><strong>${esc(m.subject)}</strong><div class="muted">To ${esc(m.to_email)} · ${esc(m.created_at.replace('T', ' ').slice(0, 16))} UTC${m.reply_to ? ` · Reply-To ${esc(m.reply_to)}` : ''}</div><pre>${esc(m.text)}</pre>${m.headers ? `<div class="muted">${esc(m.headers)}</div>` : ''}</div>`).join('') : '<p class="muted">Nothing yet.</p>'}`);
  }

  const owner = await realOwner(request, env);
  if (path === '/__staging/keys' && method === 'POST') {
    if (!owner || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can do this.' }, 403);
    const b = Object.fromEntries(await request.formData());
    if (b.revoke) {
      await env.DB.prepare('UPDATE staging_test_keys SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL').bind(new Date().toISOString(), String(b.revoke)).run();
      return new Response(null, { status: 303, headers: { location: '/__staging/' } });
    }
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    const key = 'stgkey_' + b64u(raw);
    const label = String(b.label || 'GitHub Actions').slice(0, 80);
    await env.DB.prepare('INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, ?, ?, ?)').bind(await sha256(key), label, owner, new Date().toISOString()).run();
    return page('New CI key', `<h1>Your new CI key</h1>
<p>Copy it now: it is shown <strong>only once</strong> and only its fingerprint is stored. Don't paste it into chat or email.</p>
<code class="key">${esc(key)}</code>
<h2>Add it to GitHub (one time)</h2>
<ol><li>Open <a href="https://github.com/Overyondrdev/yondr-feedback/settings/secrets/actions/new" rel="noreferrer" target="_blank">github.com/Overyondrdev/yondr-feedback → Settings → Secrets and variables → Actions → New repository secret</a>.</li>
<li>Name: <strong>STAGING_TEST_SESSION_KEY</strong></li><li>Secret: paste the key above, then <strong>Add secret</strong>.</li></ol>
<p>The end-to-end tests run against staging from then on. Revoke a key any time on the <a href="/__staging/">staging tools</a> page.</p>`);
  }
  if (path === '/__staging' && method === 'GET') {
    const keys = owner ? (await env.DB.prepare('SELECT hash, label, created_at, last_used_at FROM staging_test_keys WHERE revoked_at IS NULL ORDER BY created_at DESC').all()).results : [];
    const acting = !!(await stagingTestUser(request, env));
    return page('Staging tools', `<h1>Staging: Feedback tool</h1>
<p>This is the <strong>staging twin</strong> of the feedback tool: the next version of the code, with fictional people and feedback.
Try changes here before they go live. Nothing here touches live feedback, and nothing is sent to Yondr Ops or emailed.</p>
<p class="muted">You are signed in as <strong>${esc(signedIn)}</strong>${acting ? ' (a staging test person)' : ''}.</p>
${acting ? `<form method="post" action="/__staging/test-logout"><button type="submit" class="alt">Stop acting as ${esc(signedIn)}</button></form>` : ''}
<p><a href="${TEST_PATH}">Open the test page with the widget</a> · <a href="/admin">Open the admin</a> · <a href="/__staging/outbox">Outbox (emails to authors)</a></p>
${owner ? `<h2>Try it as someone else</h2><p>Sign in as one of the fictional test people (for 2 hours, on staging only).</p>
<div class="row">${Object.values(TEST_PEOPLE).map((p) => `<form method="post" action="/__staging/test-login"><input type="hidden" name="as" value="${esc(p.email)}"><button type="submit">${esc(p.name)} · ${esc(p.role || 'staff')}</button></form>`).join('')}</div>
<h2>Pretend Yondr Ops fixed something</h2><p>What happens to a feedback item when its automatic fix is verified, reverted or rejected.</p>
<form method="post" action="/__staging/ops-event" class="row"><label for="fid">Item #</label><input id="fid" name="feedback_id" inputmode="numeric" size="5" required>
<label for="ev">Event</label><select id="ev" name="event"><option value="verified">Fix verified (live)</option><option value="reverted">Fix reverted</option><option value="rejected">Fix rejected by an owner</option><option value="progress">Implement progress (choose the state)</option></select>
<label for="st">State</label><select id="st" name="state"><option value="">—</option><option value="building">Building</option><option value="awaiting_approval">Ready for approval</option><option value="publishing">Publishing</option><option value="failed">Failed</option></select><button type="submit">Send</button></form>
<h2>Sample data</h2><form method="post" action="/__staging/seed"><button type="submit" class="alt">Start again with the sample feedback</button></form>
<p>The asset review demo on the Asset Library twin (<a href="${DEMO_ASSETS_BASE}${REVIEW_DEMO.path}">${esc(REVIEW_DEMO.label)}</a>): fictional comments, reactions, a question and the review state.</p>
<form method="post" action="/__staging/seed-review"><button type="submit" class="alt">Start the asset review demo again</button></form>
<h2>CI keys for the end-to-end tests</h2>
<p>The automatic tests sign in as the test people with a CI key, kept as the GitHub secret <strong>STAGING_TEST_SESSION_KEY</strong>.</p>
${keys.map((k) => `<div class="card row"><span><strong>${esc(k.label)}</strong> · created ${esc(k.created_at.slice(0, 10))} · last used ${esc(k.last_used_at ? k.last_used_at.replace('T', ' ').slice(0, 16) : 'never')}</span><form method="post" action="/__staging/keys"><input type="hidden" name="revoke" value="${esc(k.hash)}"><button type="submit" class="alt">Revoke</button></form></div>`).join('')}
<form method="post" action="/__staging/keys" class="row"><label for="label">Label</label><input id="label" name="label" value="GitHub Actions" maxlength="80"><button type="submit">Create a CI key</button></form>`
    : '<p class="muted">Owners signed in with their own account also see the test sign-in, the Ops simulator and the CI key tools here.</p>'}`);
  }
  return json({ error: 'Not found' }, 404);
}
