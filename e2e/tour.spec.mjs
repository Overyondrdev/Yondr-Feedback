// The feedback admin's tour (yondr-tour.js; handbook 13 "Tours"), against staging with fresh test people (global-setup
// resets staging, which empties tour_progress): first visit shows it once; Skip counts as seen; "Tour" replays it; a new
// step after a version bump comes back once as a mini tour; owners get the decisions step, admins "Open an item"; the
// phone bottom card. TOUR_SHOTS=dir saves 2x screenshots.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { call, P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.TOUR_SHOTS;
async function shot(page, name, el) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await (el || page).screenshot({ path: join(SHOTS, `${name}.png`) });
}
const card = (page) => page.locator('.yt-card');
const title = (page) => page.locator('.yt-title');
const BUMP = () => {
  let real;
  Object.defineProperty(window, 'YondrTour', {
    configurable: true,
    get() { return real; },
    set(v) {
      const create = v.create;
      real = { ...v, create: (cfg) => create({ ...cfg, version: cfg.version + 1,
        steps: [...cfg.steps, { id: 'e2e-new', target: '.y-sb-search', title: 'Something new', body: 'A new feature, shown once to people who saw the tour.', since: cfg.version + 1, major: false }] }) };
    },
  });
};
const progress = async (page) => (await (await page.context().request.get('/api/tour?tour=feedback')).json());

test.beforeAll(async ({ browser }) => {
  // Something in the Inbox, so the decisions step has a row to point at.
  const page = await pageAs(browser, P.staff);
  await page.goto('/admin');
  const res = await call(page, 'POST', 'feedback', { project: 'staging-test', type: 'design', priority: 'normal', message: 'Tour test: the heading wraps oddly at 375 px.',
    url: 'https://staging-feedback.overyondrdev.com/__staging/test-page', path: '/__staging/test-page', pageTitle: 'Staging test page' });
  expect(res.status(), await res.text()).toBe(201);
  await page.context().close();
});

test('owner, first visit: the full tour once, with the decisions step; back where it started; not again', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { tour: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/admin#overview');
  await expect(page.getByRole('dialog', { name: 'Everything people sent' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('1 of 4');
  await expect(page.locator('[data-yt-next]')).toBeFocused();
  const ring = await page.locator('.yt-ring').evaluate((e) => getComputedStyle(e).boxShadow);
  expect(ring).toContain('rgb(28, 48, 11)');
  expect(ring).not.toMatch(/218, 255, 107/);
  await shot(page, 'feedback-step1-1280');
  await shot(page, 'feedback-highlight', page.locator('[data-y-id="inbox"]'));
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Decide in one click');
  await expect(page).toHaveURL(/#inbox/);
  await shot(page, 'feedback-step2-1280');
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('See the flow');
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('Find any item');
  await card(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#overview/);
  // Saved in the background (the tour never waits for the network).
  await expect.poll(async () => (await progress(page)).completed_at, { timeout: 10_000 }).toBeTruthy();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('admin: Skip counts as seen; "Tour" replays it with "Open an item", not the owner decisions', async ({ browser }) => {
  const page = await pageAs(browser, P.admin, { tour: true });
  await page.goto('/admin');
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.locator('[data-y-id="tour"]').click();
  await expect(page.getByRole('dialog', { name: 'Everything people sent' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('Open an item');
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('a new step after a version bump: a mini tour of that step, once', async ({ browser }) => {
  const page = await pageAs(browser, P.admin, { tour: true });
  await page.context().addInitScript(BUMP);
  await page.goto('/admin');
  await expect(page.getByRole('dialog', { name: 'Something new' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('New · 1 of 1');
  await card(page).getByRole('button', { name: 'Got it', exact: true }).click();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBe(2);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('phone: a bottom card, no sideways scroll', async ({ browser }) => {
  const page = await pageAs(browser, P.assetOwner, { tour: true, viewport: { width: 375, height: 812 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/admin');
  await expect(card(page)).toBeVisible();
  const box = await card(page).boundingBox();
  expect(box.y + box.height).toBeGreaterThan(812 - 60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await shot(page, 'feedback-phone-375');
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});
