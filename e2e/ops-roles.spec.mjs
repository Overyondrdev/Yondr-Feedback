// Roles from Yondr Ops (src/ops-roles.js) on staging: the requests Ops sends (the person's own session, the CSRF header,
// Origin https://ops.overyondrdev.com). Ops has no staging twin, so this plays Ops.
import { test, expect } from '@playwright/test';
import { P, api, pageAs } from './helpers.mjs';

const OPS = 'https://ops.overyondrdev.com';
const ops = (page, method, data) => page.context().request.fetch('/api/ops/roles', {
  method, headers: { origin: OPS, 'x-yondr-feedback': '1', 'content-type': 'application/json' }, data: data === undefined ? undefined : JSON.stringify(data) });

test('signed out: 401', async () => {
  const ctx = await api();
  expect((await ctx.get('/api/ops/roles')).status()).toBe(401);
  await ctx.dispose();
});

test('an admin (not an owner) gets 403 through the Ops path', async ({ browser }) => {
  const ben = await pageAs(browser, P.admin);
  expect((await ops(ben, 'GET')).status()).toBe(403);
  expect((await ops(ben, 'PUT', { email: P.staff, role: 'admin' })).status()).toBe(403);
  await ben.context().close();
});

test('an owner grants and removes a role, audited via Ops; never locks out', async ({ browser }) => {
  const ada = await pageAs(browser, P.owner);
  const list = await (await ops(ada, 'GET')).json();
  expect(list.roles.map((r) => r.id)).toEqual(['admin', 'owner']);
  expect(list.people.find((p) => p.email === P.owner).role).toBe('owner');

  const set = await ops(ada, 'PUT', { email: P.staff, role: 'admin' });
  expect(set.status()).toBe(200);
  expect((await set.json()).people.find((p) => p.email === P.staff).role).toBe('admin');
  const own = await ops(ada, 'PUT', { email: P.owner, role: 'admin' });
  expect(own.status()).toBe(403);
  const off = await ops(ada, 'PUT', { email: P.staff, role: null });
  expect(off.status()).toBe(200);
  expect((await off.json()).people.some((p) => p.email === P.staff)).toBe(false);
  // Without the CSRF header: refused.
  const bare = await ada.context().request.fetch('/api/ops/roles', { method: 'PUT', headers: { origin: OPS, 'content-type': 'application/json' }, data: JSON.stringify({ email: P.staff, role: 'admin' }) });
  expect(bare.status()).toBe(403);
  await ada.context().close();
});
