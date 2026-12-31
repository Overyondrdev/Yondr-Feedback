// Who sees everyone's comments on a portal's assets (owner's request, 7 Dec 2026: "Admins and owners see everyones
// feedback. Regular users see their own feedback and any followup questions … People see their feedback based on their
// login and the permissions that have been given per subdomain portal"). README "Comments pinned to an asset".
//
// The feedback tool asks the PORTAL the feedback belongs to, as the person: over a service binding to that portal's
// Worker, forwarding ONLY the caller's own Yondr session cookie (on staging also the staging test session), the same
// pattern Yondr Ops uses for roles. No shared secret or token. The portal answers { role } for that session; the role is
// mapped to "sees all" here. Cached per person for 60 s. Anything else (no binding, a timeout, an error, an unknown
// role) means "own only": the safe answer.
import { retryRead } from './resilience.js';

/**
 * project id → how to ask that portal. Add a portal: a service binding in wrangler.jsonc (production → its Worker,
 * env.staging → its staging twin), its own `GET <path>` answering `{ role }` for the signed-in person, and a line here.
 */
export const PORTALS = {
  // Asset Library (Overyondrdev/asset-library): Brand admins, owners and Reviewers see everyone's comments (Reviewers
  // review assets in review, so they see what others said; owner, 31 Dec 2026).
  assets: { binding: 'ASSET_LIBRARY', origin: 'https://assets.overyondrdev.com', path: '/api/ops/my-role', seesAll: ['reviewer', 'admin', 'owner'] },
};

export const TTL_MS = 60_000;
export const FAIL_TTL_MS = 10_000;
const TIMEOUT_MS = 2_500;
const cache = new Map();
/** For tests. */
export function resetPortalCache() { cache.clear(); }

/** The Cookie header to forward: only the Yondr session (and, on staging, the staging test session). Pure. */
export function forwardCookie(cookieHeader, staging = false) {
  const names = staging ? ['yondr_session', 'yondr_test_session'] : ['yondr_session'];
  return String(cookieHeader || '').split(/;\s*/).filter((c) => names.includes(c.split('=')[0].trim())).join('; ');
}

/**
 * Does this person see everyone's feedback in this project? `{ seesAll, role, source }`; source: 'portal' (asked),
 * 'none' (no portal for this project), 'unreachable' (fell back to own only).
 */
export async function portalAccess(env, request, user, project, nowMs = Date.now()) {
  const cfg = Object.prototype.hasOwnProperty.call(PORTALS, project) ? PORTALS[project] : null;
  if (!cfg || !user || !user.email) return { seesAll: false, role: null, source: 'none' };
  const key = `${project}:${user.email}`;
  const hit = cache.get(key);
  if (hit && nowMs < hit.until) return hit.value;
  const binding = env[cfg.binding];
  const cookie = forwardCookie(request && request.headers.get('cookie'), env.STAGING === '1');
  let value = { seesAll: false, role: null, source: 'unreachable' };
  if (binding && typeof binding.fetch === 'function' && cookie) {
    try {
      const res = await retryRead(async () => {
        const r = await binding.fetch(new Request(cfg.origin + cfg.path, { headers: { cookie, accept: 'application/json', 'user-agent': 'yondr-feedback' }, signal: AbortSignal.timeout(TIMEOUT_MS) }));
        if (r.status >= 500) throw new Error(`portal ${project} answered ${r.status}`);
        return r;
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        const role = typeof body.role === 'string' ? body.role : null;
        value = { seesAll: !!role && cfg.seesAll.includes(role), role, source: 'portal' };
      } else value = { seesAll: false, role: null, source: 'portal' };
    } catch (e) {
      console.error('portal role lookup failed; own only', project, e && e.message);
    }
  }
  cache.set(key, { until: nowMs + (value.source === 'portal' ? TTL_MS : FAIL_TTL_MS), value });
  return value;
}
