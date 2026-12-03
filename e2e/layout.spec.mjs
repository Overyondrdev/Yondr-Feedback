// Layout check (e2e/layout.mjs, the same helper as the Asset Library's and the ad library's) at phone, tablet and
// desktop widths: no horizontal scroll, no text on a screenshot or preview inside a card, no clipped headings, labels
// or buttons, and the feedback tab never covering what you read or press. Owner rule (handbook 13): previews and text
// never overlap; pages leave room for the feedback tab.
//   - the admin dashboard (every view, an item with a screenshot and page/section/asset context, the lightbox), as an
//     admin and an owner; the "Admins only" page for staff;
//   - the widget itself (inside its Shadow DOM) on the staging test page: the tab, the open panel and its tabs, a
//     screenshot in the panel, and with data-toolbar="website" the toolbar and the tour.
//   LAYOUT_WIDTHS=1024,1440 to check other widths; LAYOUT_SHOTS=<dir> also saves a screenshot of each state (audits).
import { mkdirSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { P, TEST_PAGE, call, pageAs } from './helpers.mjs';
import { layoutProblems } from './layout.mjs';

const WIDTHS = (process.env.LAYOUT_WIDTHS || '375,768,1280').split(',').map(Number);
const SHOTS = process.env.LAYOUT_SHOTS || '';
const viewportFor = (width) => ({ viewport: { width, height: width < 700 ? 800 : 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });

// The admin has no feedback tab of its own (no strip to keep free); its cards are items, tiles and screenshots.
const ADMIN = { cards: '.card, .it, .tile, .person, .theme, .errrow, .shots button, [data-card]', tabStrip: { wide: 0, narrow: 0 } };
// Inside the widget: screenshot thumbnails (their edit/remove buttons sit on the image on purpose) and list items.
const WIDGET = { root: '#yondr-feedback', cards: '.shot, .item, .about, [data-card]', overlays: '.acts, [data-overlay]' };

async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await expect(page.locator('.boot, .spinner')).toHaveCount(0);
  await page.evaluate(() => Promise.all([...document.images].map((i) => (i.loading = 'eager', i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(450); // panel and drawer slide-in
}

async function check(page, label, problems, opts) {
  await settle(page);
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png` });
  }
  for (const p of await layoutProblems(page, opts)) problems.push(`${label}: ${p}`);
}

/** A small PNG screenshot made in the page (a canvas), as the widget would send it. */
const fakeShot = (page) => page.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 1200; c.height = 760;
  const x = c.getContext('2d'); x.fillStyle = '#1c300b'; x.fillRect(0, 0, 1200, 760); x.fillStyle = '#daff6b'; x.fillRect(80, 80, 600, 120);
  return { dataUrl: c.toDataURL('image/png'), width: 1200, height: 760 };
});

const MARK = 'Layout check: the preview card';
/** The setup item's id (looked up each time, so a failing test doesn't stop the next one). */
async function itemId(page) {
  const res = await call(page, 'GET', 'feedback?scope=all');
  const { items } = await res.json();
  const it = items.find((i) => i.message.startsWith(MARK));
  expect(it, 'the setup item').toBeTruthy();
  return it.id;
}
test('setup: an item with a screenshot, a long message and page, section and asset context', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(TEST_PAGE);
  const res = await call(page, 'POST', 'feedback', {
    type: 'design', priority: 'normal', project: 'staging-test',
    message: MARK + ' on the campaigns page overlaps its caption at tablet width, and the long headline wraps under the download button. '.repeat(3),
    url: page.url(), path: TEST_PAGE, pageTitle: 'A deliberately long page title for the staging test page, to see how it wraps in the admin',
    asset: 'a-very-long-asset-identifier-0123456789', assetLabel: 'Back to School 2027 · Inline Rectangle 300×250 · Pouch still (a long asset label)',
    context: { viewport: { w: 1280, h: 900, dpr: 1 }, scroll: { x: 0, y: 0 }, section: { id: 'second', heading: 'Secton two: a heading long enough to wrap onto a second line in the drawer', selector: '#second' } },
    screenshots: [await fakeShot(page)],
  });
  expect(res.status(), await res.text()).toBe(201);
  await page.context().close();
});

for (const width of WIDTHS) {
  test(`admin layout is clean at ${width}px`, async ({ browser }) => {
    const problems = [];
    for (const who of ['admin', 'owner']) {
      const page = await pageAs(browser, P[who], viewportFor(width));
      const at = (name) => `admin ${name} at ${width}px (${who})`;
      for (const view of ['overview', 'inbox', 'board', 'themes', 'errors', 'people']) {
        await page.goto(`/admin#${view}`);
        await check(page, at(view), problems, ADMIN);
      }
      // The item with a screenshot and its context, then the screenshot enlarged.
      await page.goto('/admin#inbox');
      await settle(page);
      await page.locator(`button.it[data-id="${await itemId(page)}"]`).click();
      await expect(page.locator('aside.drawer')).toBeVisible();
      await expect(page.locator('.drawer .shots img')).toBeVisible();
      await check(page, at('item'), problems, ADMIN);
      await page.locator('.drawer .shots button').first().click();
      await expect(page.locator('.lightbox')).toBeVisible();
      await check(page, at('screenshot'), problems, ADMIN);
      await page.context().close();
    }
    const staff = await pageAs(browser, P.staff, viewportFor(width));
    await staff.goto('/admin');
    await check(staff, `admin "admins only" at ${width}px (staff)`, problems, ADMIN);
    await staff.context().close();
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test(`widget layout is clean at ${width}px`, async ({ browser }) => {
    const problems = [];
    const page = await pageAs(browser, P.staff, viewportFor(width));
    const at = (name) => `widget ${name} at ${width}px`;
    const both = async (name) => { await check(page, at(name) + ' (page)', problems); await check(page, at(name), problems, WIDGET); };
    await page.goto(TEST_PAGE);
    await both('tab');
    await page.getByRole('button', { name: 'Give feedback' }).first().click();
    const panel = page.getByRole('dialog', { name: 'Yondr feedback' });
    await expect(panel).toBeVisible();
    await both('panel');
    // A screenshot attached in the panel (its thumbnail with edit/remove buttons).
    const shot = await fakeShot(page);
    await panel.locator('input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(shot.dataUrl.split(',')[1], 'base64') });
    await expect(panel.locator('.shot img')).toBeVisible();
    await panel.getByLabel('Your feedback').fill('A long message to fill the box. '.repeat(12));
    await both('panel with a screenshot');
    await panel.getByRole('tab', { name: /My feedback/ }).click();
    await panel.getByRole('button', { name: /Everywhere/ }).click().catch(() => {});
    await both('my feedback');
    await page.context().close();

    // The website toolbar and the tour (data-toolbar="website"); a first visit starts the tour.
    const site = await pageAs(browser, P.staff, viewportFor(width));
    await site.goto(TEST_PAGE + '?toolbar=website');
    const card = site.locator('#yondr-feedback .tcard');
    if (await card.waitFor({ timeout: 8000 }).then(() => true, () => false)) {
      for (let i = 1; i <= 8; i++) {
        await check(site, at(`tour step ${i}`), problems, WIDGET);
        const next = card.getByRole('button', { name: /^(Next|Start|Continue|Show me)/ });
        if (!(await next.first().isVisible().catch(() => false))) break;
        await next.first().dispatchEvent('click'); // the staging ribbon sits above the tour card's buttons at some widths
        await site.waitForTimeout(600);
      }
      await site.keyboard.press('Escape');
    }
    await site.goto(TEST_PAGE + '?toolbar=website');
    await site.locator('#yondr-feedback .tcard').waitFor({ state: 'detached', timeout: 3000 }).catch(() => site.keyboard.press('Escape'));
    await check(site, at('toolbar') + ' (page)', problems);
    await check(site, at('toolbar'), problems, WIDGET);
    await site.context().close();
    expect(problems, problems.join('\n')).toEqual([]);
  });
}
