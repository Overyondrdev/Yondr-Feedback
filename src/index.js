// yondr-feedback: the Yondr feedback tool on https://feedback.overyondrdev.com.
//   /widget.js        the embeddable widget (public; any *.overyondrdev.com site adds it with one script tag)
//   /brand/*          logos and brand fonts the widget and admin use (public, CORS *)
//   /admin            the admin dashboard (sign-in required; non-admins see "Admins only")
//   /fonts/*          the licensed brand fonts (Exposure, Milling) from R2 for the admin, signed in only, same-origin
//                     only (./yondr-fonts.js); never offered to the widget's embedding pages
//   /api/*            the feedback API (sign-in required; CORS + CSRF rules in ./http.js)
//   POST /api/ops/*   Yondr Ops, server to server: X-Ops-Token instead of a sign-in, plus the CSRF rule (./opsync.js)
//   GET /api/ops/health  Yondr Ops' deep check: X-Ops-Token only, { ok, db_ms } (./opsync.js)
//   /email            Email settings (sign-in required; any signed-in person; every email's footer links here)
//   /unsubscribe?t=   one-click unsubscribe from an email (NO sign-in: mail apps call it without cookies; the HMAC-signed
//                     token is the permission and can only turn one optional kind off for the person it names;
//                     GET shows a button, POST turns it off; ./notify.js unsubscribeRoute)
//   /__staging/*      the staging twin's tools (STAGING = "1" only; a plain 404 in production; ./staging.js)
// Every other request needs a valid Yondr sign-in (yondr_session cookie): pages redirect to the sign-in page,
// the API answers 401 JSON. Static files are bundled into the script (src/static.generated.js, from public/).
import { handleApi } from './api.js';
import { currentUser } from './auth.js';
import { corsHeaders, csrfProblem, preflight, withHeaders } from './http.js';
import { FILES } from './static.generated.js';
import { loginUrl } from './yondr-session.js';
import { applyOpsEvent, hasOpsToken, opsFlush, opsHealth, OPS_ROUTES } from './opsync.js';
import { ensureSchema } from './schema.js';
import { isStaging, stagingRoute, withRibbon } from './staging.js';
import { serveFont } from './yondr-fonts.js';
import { HUB_PREFIX } from './hub.js';
import { unsubscribeRoute } from './notify.js';

/**
 * Does the browser's If-None-Match name this ETag? Cloudflare turns a strong ETag into a weak one (W/"…") when it
 * compresses a response, and the browser sends that back, so compare without the W/ (RFC 9110 weak comparison; a list
 * or * allowed). An exact string match never matched a compressed file: every revalidation downloaded it again.
 */
export function etagMatches(header, etag) {
  if (!header || !etag) return false;
  const bare = (t) => t.trim().replace(/^W\//, '');
  return header.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}

// The Yondr home's hub API (src/hub.js) lives on the binding-only entrypoint `Hub`: only a Worker with a service binding
// { entrypoint: "Hub" } reaches it; on the public host /api/hub/* is a plain 404.
export { Hub } from './hub.js';

const PUBLIC_FILE = /^\/(widget\.js|robots\.txt|brand\/[\w./-]+)$/;
const COMMON = {
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'strict-origin-when-cross-origin',
};
// auth.overyondrdev.com: the shared Yondr people picker (people-picker.js and its /api/people directory lookup).
const PEOPLE = 'https://auth.overyondrdev.com';
const ADMIN_CSP = `default-src 'none'; script-src 'self' ${PEOPLE}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://lh3.googleusercontent.com; ` +
  `font-src 'self'; connect-src 'self' ${PEOPLE}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;

// The admin's own files, served after the sign-in: its app, the brand type and the UI kit with the portal icon map
// (handbook 13 "UI kit", "Portal icons").
const ADMIN_FILES = ['/email.js', '/admin.js', '/admin.css', '/yondr-type.css', '/yondr-ui.css', '/yondr-shell.js', '/yondr-avatar.js', '/yondr-icons.js', '/yondr-icons.css', '/yondr-tour.js', '/yondr-tour.css'];

/** Cache policy per bundled file. */
export function cacheControl(path) {
  if (path === '/widget.js') return 'public, max-age=300';                    // embedders pick up changes within 5 min
  if (path.startsWith('/brand/')) return 'public, max-age=2592000';          // logos and fonts: 30 days
  if (path === '/admin.html' || path === '/email.html') return 'private, no-cache';                     // always revalidate; refs carry ?v=hash
  if (ADMIN_FILES.includes(path)) return 'private, max-age=31536000, immutable';
  return 'public, max-age=86400';
}

const bytesCache = new Map();
function body(path, f) {
  if (f.text != null) return f.text;
  if (!bytesCache.has(path)) bytesCache.set(path, Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)));
  return bytesCache.get(path);
}

function serveFile(request, path) {
  const f = FILES[path];
  if (!f) return notFound();
  const headers = { ...COMMON, 'content-type': f.type, 'cache-control': cacheControl(path), etag: f.etag };
  if (PUBLIC_FILE.test(path)) {
    // Fonts are fetched in CORS mode by the pages that embed the widget; no credentials involved.
    headers['access-control-allow-origin'] = '*';
    headers['cross-origin-resource-policy'] = 'cross-origin';
  }
  if (path.endsWith('.html')) { headers['content-security-policy'] = ADMIN_CSP; headers['x-frame-options'] = 'DENY'; }
  if (etagMatches(request.headers.get('if-none-match'), f.etag)) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : body(path, f), { headers });
}

function notFound() {
  return new Response('Not found', { status: 404, headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
function jsonError(status, error, extra = {}) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { ...COMMON, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

async function api(request, env, url, user, ctx) {
  const cors = corsHeaders(request, env);
  const problem = csrfProblem(request, env);
  if (problem) return jsonError(403, problem, cors);
  try {
    const res = await handleApi(request, env, url.pathname.slice('/api/'.length), user, ctx);
    return withHeaders(res, { ...COMMON, ...cors });
  } catch (e) {
    console.error('api error', request.method, url.pathname, e && e.stack);
    return jsonError(500, 'Something went wrong. Please try again.', cors);
  }
}

// The last line of defence: an unexpected error is a calm message with "Try again", never a bare 500 from the runtime.
const ERROR_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Please try again · Yondr Feedback</title><style>body{font-family:system-ui,sans-serif;background:#f6f4ef;color:#12271f;margin:0;display:grid;place-items:center;min-height:100vh;padding:16px}
main{max-width:28rem}a{display:inline-block;margin-top:12px;padding:10px 18px;border-radius:999px;background:#12271f;color:#fff;text-decoration:none}a:focus-visible{outline:3px solid #9bb38a;outline-offset:2px}</style></head>
<body><main><h1>Something went wrong for a moment</h1><p>Your feedback is safe. Please try again in a few seconds.</p><a href="">Try again</a></main></body></html>`;
export function errorResponse(request) {
  const wantsJson = new URL(request.url).pathname.startsWith('/api/') || request.method !== 'GET';
  if (wantsJson) return jsonError(500, 'Something went wrong. Please try again.', { 'retry-after': '2' });
  return new Response(ERROR_PAGE, { status: 500, headers: { ...COMMON, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", 'retry-after': '2' } });
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (e) {
      console.error('unhandled', request.method, new URL(request.url).pathname, e && e.stack);
      return errorResponse(request);
    }
  },
};

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const isApi = path.startsWith('/api/');

  if (path.startsWith(HUB_PREFIX)) return notFound();
  if (isApi && request.method === 'OPTIONS') return preflight(request, env);
  if ((request.method === 'GET' || request.method === 'HEAD') && PUBLIC_FILE.test(path)) return serveFile(request, path);

  // Yondr Ops (server to server over its service binding): the shared token, never a sign-in cookie.
  if (OPS_ROUTES.has(`${request.method} ${path}`)) {
    if (!(await hasOpsToken(request, env))) return jsonError(401, 'Missing or wrong X-Ops-Token.');
    const problem = csrfProblem(request, env);
    if (problem) return jsonError(403, problem);
    try {
      // The health probe measures the database alone: no schema check, no other work.
      if (path === '/api/ops/health') {
        const r = await opsHealth(env);
        return new Response(JSON.stringify(r.body), { status: r.status, headers: { ...COMMON, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
      }
      await ensureSchema(env.DB);
      const r = path === '/api/ops/autofix' ? await applyOpsEvent(env, ctx, await request.json().catch(() => null)) : await opsFlush(env);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { ...COMMON, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    } catch (e) {
      console.error('ops route failed', path, e && e.stack);
      return jsonError(500, 'Something went wrong.');
    }
  }

  // One-click unsubscribe (RFC 8058): the signed token instead of a sign-in; changes one person's optional emails only.
  if (path === '/unsubscribe') {
    await ensureSchema(env.DB);
    return withHeaders(await unsubscribeRoute(request, env), COMMON);
  }

  const user = await currentUser(request, env).catch(() => null);

  // The staging twin's tools (test sign-in, reset, outbox, test page). A plain 404 in production: ./staging.js.
  if (path === '/__staging' || path.startsWith('/__staging/')) {
    const res = await stagingRoute(request, env, url, user ? user.email : null, { ctx, opsEvent: applyOpsEvent });
    return withHeaders(res, COMMON);
  }

  if (!user) {
    if (!isApi && (request.method === 'GET' || request.method === 'HEAD'))
      return new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } });
    return jsonError(401, 'Please sign in with your Yondr Google account.', isApi ? corsHeaders(request, env) : {});
  }

  if (isApi) return api(request, env, url, user, ctx);
  if (request.method !== 'GET' && request.method !== 'HEAD') return jsonError(405, 'Method not allowed');
  if (path === '/' || path === '/admin/' || path === '/index.html') return Response.redirect(new URL('/admin', url).toString(), 302);
  if (path === '/admin') {
    const res = serveFile(request, '/admin.html');
    // Staging only: the "STAGING · test data" ribbon (and [STAGING] in the tab title).
    return isStaging(env) && res.status === 200 ? withRibbon(res) : res;
  }
  if (path === '/email') {
    const res = serveFile(request, '/email.html');
    return isStaging(env) && res.status === 200 ? withRibbon(res) : res;
  }
  if (ADMIN_FILES.includes(path)) return serveFile(request, path);
  // The brand fonts: only here, after the sign-in, same-origin (no CORS); never public (handbook 13 "Brand type").
  if (path.startsWith('/fonts/')) return (await serveFont(request, env, { signedIn: !!user })) || notFound();
  return notFound();
}
