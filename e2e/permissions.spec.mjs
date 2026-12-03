// Permissions on staging (UI and API), signed out, staging-only CORS, and "the live tool refuses a test session".
import { test, expect, request as pwRequest } from '@playwright/test';
import { BASE, LIVE, P, TEST_PAGE, api, call, pageAs, signInAs } from './helpers.mjs';

const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};

test('signed out: pages go to the sign-in page, the API answers 401, staging tools need a key', async () => {
  const ctx = await api({ maxRedirects: 0 });
  const admin = await ctx.get('/admin', { maxRedirects: 0 });
  expect(admin.status()).toBe(302);
  expect(admin.headers().location).toMatch(/^https:\/\/auth\.overyondrdev\.com\/login\?return=/);
  expect((await ctx.get('/api/me')).status()).toBe(401);
  expect((await ctx.post('/__staging/reset', { data: {} })).status()).toBe(403);
  expect((await ctx.post('/__staging/test-login', { data: { as: P.staff } })).status()).toBe(403);
  expect((await ctx.post('/api/ops/autofix', { data: {} })).status()).toBe(401);
  await ctx.dispose();
});

test('staff: no admin dashboard, no admin API, no one else’s feedback, no settings', async ({ browser }) => {
  const dee = await pageAs(browser, P.other);
  const own = await call(dee, 'POST', 'feedback', { project: 'staging-test', type: 'idea', message: 'E2E: Dee’s own idea', url: BASE + TEST_PAGE, path: TEST_PAGE });
  expect(own.status()).toBe(201);
  const deeId = (await own.json()).id;
  await dee.goto('/admin');
  await expect(dee.getByRole('heading', { name: 'Admins only' })).toBeVisible();
  for (const path of ['stats', 'admins', 'settings', 'client-errors', 'export.csv']) expect((await call(dee, 'GET', path)).status(), path).toBe(403);
  expect((await call(dee, 'PATCH', 'settings', { page_visibility: 'staff' })).status()).toBe(403);
  expect((await call(dee, 'PATCH', `feedback/${deeId}`, { status: 'done' })).status()).toBe(400); // staff can't set status
  await dee.context().close();

  const cy = await pageAs(browser, P.staff);
  expect((await call(cy, 'GET', `feedback/${deeId}`)).status()).toBe(404);
  expect((await call(cy, 'DELETE', `feedback/${deeId}`)).status()).toBe(404);
  const mine = await (await call(cy, 'GET', 'feedback?scope=all')).json();
  expect(mine.scope).toBe('mine');
  expect(mine.items.every((i) => !String(i.message).includes('Dee’s own idea'))).toBe(true);
  await cy.context().close();

  const ben = await pageAs(browser, P.admin);
  expect((await call(ben, 'GET', `feedback/${deeId}`)).status()).toBe(200);
  expect((await call(ben, 'PATCH', 'settings', { page_visibility: 'own' })).status()).toBe(403); // owners only
  await ben.context().close();
});

test('CSRF and staging-only CORS', async ({ browser }) => {
  const cy = await pageAs(browser, P.staff);
  const req = cy.context().request;
  const noHeader = await req.fetch('/api/feedback', { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json' }, data: '{"message":"x"}' });
  expect(noHeader.status()).toBe(403);
  const live = await req.fetch('/api/feedback', { method: 'POST', headers: { origin: 'https://requests.overyondrdev.com', 'x-yondr-feedback': '1', 'content-type': 'application/json' }, data: '{"message":"x"}' });
  expect(live.status()).toBe(403);
  const pre = await req.fetch('/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://staging-requests.overyondrdev.com', 'access-control-request-method': 'POST' } });
  expect(pre.status()).toBe(204);
  expect(pre.headers()['access-control-allow-origin']).toBe('https://staging-requests.overyondrdev.com');
  const preLive = await req.fetch('/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://requests.overyondrdev.com', 'access-control-request-method': 'POST' } });
  expect(preLive.status()).toBe(403);
  await cy.context().close();
});

test('the live tool refuses a staging test session', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  await signInAs(context, P.owner);
  const token = (await context.cookies()).find((c) => c.name === 'yondr_test_session').value;
  await context.close();
  const live = await pwRequest.newContext({ baseURL: LIVE, ...proxy });
  for (const cookie of [`yondr_session=${token}`, `yondr_test_session=${token}`]) {
    expect((await live.get('/api/me', { headers: { cookie } })).status(), cookie.split('=')[0]).toBe(401);
  }
  expect([401, 404]).toContain((await live.post('/__staging/test-login', { data: { as: P.owner } })).status()); // never a session
  await live.dispose();
});
