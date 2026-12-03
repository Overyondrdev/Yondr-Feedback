// People's names for the widget's "On this page" tab (src/settings.js page_visibility = staff): never an email address.
// Names come from the Yondr people directory (KV `yondr-directory`, owned by the sign-in Worker yondr-auth, key
// `directory:v1` = { updated, people: [{ name, email, title, active }] }), bound READ ONLY as DIRECTORY: only `get`
// here (scripts/check.mjs fails on anything that writes it). On staging the fictional test people's names are used.
import { TEST_PEOPLE } from './test-people.js';
import { isStaging } from './staging.js';

const TTL_MS = 10 * 60_000;
let cache = { at: 0, map: null };

/** A first name and last initial ("Cy S."), or a stand-in when the person isn't in the directory. Pure. */
export function shortName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'A colleague';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

async function directoryMap(env, nowMs) {
  if (isStaging(env)) return new Map(Object.values(TEST_PEOPLE).map((p) => [p.email, p.name]));
  if (cache.map && nowMs - cache.at < TTL_MS) return cache.map;
  const map = new Map();
  try {
    const data = env.DIRECTORY ? await env.DIRECTORY.get('directory:v1', 'json') : null;
    for (const p of (data && data.people) || []) if (p && p.email && p.name) map.set(String(p.email).toLowerCase(), String(p.name));
  } catch (e) {
    console.error('directory read failed', e && e.message);
  }
  cache = { at: nowMs, map };
  return map;
}

/** email → display name for the given addresses. */
export async function namesFor(env, emails, nowMs = Date.now()) {
  const map = await directoryMap(env, nowMs);
  return Object.fromEntries(emails.map((e) => [e, shortName(map.get(String(e).toLowerCase()))]));
}

/** For tests. */
export function resetNameCache() { cache = { at: 0, map: null }; }
