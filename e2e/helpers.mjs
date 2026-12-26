// Shared by the end-to-end tests. Test people come from src/test-people.js (fictional; staging only).
import { expect, request as pwRequest } from '@playwright/test';
import { TEST_PEOPLE } from '../src/test-people.js';

export const BASE = (process.env.STAGING_URL || 'https://staging-feedback.overyondrdev.com').replace(/\/+$/, '');
// Never run against the live tool: these tests empty the database they run against.
if (!/^https:\/\/staging-[\w-]+\.overyondrdev\.com$/.test(BASE)) throw new Error(`e2e: ${BASE} is not a staging host`);
export const KEY = process.env.STAGING_TEST_SESSION_KEY || '';
if (!KEY) throw new Error('e2e: set STAGING_TEST_SESSION_KEY (a staging CI key; README "Staging")');
export const LIVE = 'https://feedback.overyondrdev.com';
export const TEST_PAGE = '/__staging/test-page';

export const P = Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email]));
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const launch = process.env.E2E_CHROME ? { launchOptions: { executablePath: process.env.E2E_CHROME } } : {};
export { launch };

/** An API client outside any browser (setup, reset, outbox). */
export const api = (opts = {}) => pwRequest.newContext({ baseURL: BASE, ...proxy, ...opts });

async function staging(method, path, data) {
  const ctx = await api();
  const res = await ctx.fetch(path, { method, headers: { 'x-staging-key': KEY }, data });
  const body = await res.text();
  await ctx.dispose();
  if (!res.ok()) throw new Error(`${path} failed: ${res.status()} ${body}`);
  return JSON.parse(body);
}
// One end-to-end run at a time on this staging twin (26 Dec 2026): the Asset Library's review suite uses it too, and a
// reset by one wiped the other's data mid-run. Claim before the run (wait while someone else holds it), release after.
export const RUN_OWNER = `yondr-feedback ${process.env.GITHUB_RUN_ID || 'local'}-${process.pid}`;
export async function claimLock(owner = RUN_OWNER, { waitMinutes = 25 } = {}) {
  const until = Date.now() + waitMinutes * 60_000;
  for (;;) {
    const ctx = await api();
    const res = await ctx.post('/__staging/lock', { headers: { 'x-staging-key': KEY }, data: { owner, minutes: 30 } });
    const body = await res.json().catch(() => ({}));
    await ctx.dispose();
    if (res.ok()) return body;
    if (res.status() !== 423) throw new Error(`/__staging/lock failed: ${res.status()} ${JSON.stringify(body)}`);
    if (Date.now() > until) throw new Error(`Staging is busy: ${body.held_by} holds it until ${body.until}.`);
    console.log(`staging busy (${body.held_by}, until ${body.until}); waiting…`);
    await new Promise((r) => setTimeout(r, 20_000));
  }
}
export async function releaseLock(owner = RUN_OWNER) {
  const ctx = await api();
  await ctx.post('/__staging/unlock', { headers: { 'x-staging-key': KEY }, data: { owner } }).catch(() => {});
  await ctx.dispose();
}
/** Empty staging and recreate the test people (Ada owner, Ben admin) and, with seed, the sample items. */
export const reset = (seed = false) => staging('POST', '/__staging/reset', { seed });
/** Emails the tool would have sent (newest first). */
export const outbox = async () => (await staging('GET', '/__staging/outbox.json')).emails;
/** Send waiting emails as if `minutes` later (a mention waits 10 minutes; the hour per item). Same code as the real flush. */
export const flush = (minutes) => staging('POST', '/__staging/flush', { minutes });
/** Pretend Yondr Ops reported an auto-fix event for an item (same code as the real Ops call). */
export const opsEvent = (feedbackId, event, extra = {}) => staging('POST', '/__staging/ops-event', { feedback_id: feedbackId, event, ...extra });

/** Sign a browser context in as a test person (sets the staging-only test session cookie). */
export async function signInAs(context, email) {
  await context.clearCookies();
  const res = await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as: email } });
  expect(res.status(), `test sign-in as ${email}`).toBe(200);
}

/** A new page signed in as this person. `tour: true` lets the admin's first-visit tour show (off otherwise). */
export async function pageAs(browser, email, { tour = false, ...options } = {}) {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 }, ...proxy, ...options });
  if (!tour) await context.addInitScript(() => { try { localStorage.setItem('yondr-tour.off', '1'); } catch { /* ignore */ } });
  await signInAs(context, email);
  return context.newPage();
}

/** A JSON call from a signed-in page's context, as the widget sends it (Origin + CSRF header). */
export const call = (page, method, path, data) =>
  page.context().request.fetch('/api/' + path, { method, headers: { origin: BASE, 'x-yondr-feedback': '1', 'content-type': 'application/json' },
    data: data === undefined ? undefined : JSON.stringify(data) });
