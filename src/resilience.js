// Calm handling of brief hiccups. On 4 Dec 2026 the Asset Library answered 500 because D1 said "internal error" for a
// moment during its schema check. The same rules apply here:
//   - essential reads retry briefly (retryRead);
//   - non-essential side effects (audit log, notifications, stats, clean-up) never fail the request (soft, background);
//   - writes are never retried blindly: only idempotent ones (same key, same row) may go through retryRead.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run fn; if it throws, try again (tries in all) after 100 ms, 400 ms… Only for reads or idempotent writes. */
export async function retryRead(fn, { tries = 3, wait = sleep, base = 100 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await wait(base * i * i);
    }
  }
}

/** Await a non-essential step; log and carry on if it fails. Returns fallback then. */
export async function soft(label, fn, fallback = undefined) {
  try {
    return await fn();
  } catch (e) {
    console.error(`${label} failed; carrying on`, e && (e.message || e));
    return fallback;
  }
}

/** Run a non-essential step after the response (ctx.waitUntil); errors are logged, never thrown. */
export function background(ctx, label, fn) {
  const p = soft(label, fn);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
  return p;
}
