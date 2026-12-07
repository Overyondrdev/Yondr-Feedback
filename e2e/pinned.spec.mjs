// Comments pinned to an asset (README "Comments pinned to an asset"), through the real widget on the staging test page
// (?annotate=1: a fictional two-page flyer marked with data-yfb-annotate and a data-yfb-comments list):
// Cy pins a comment on page 1 at a spot → it is at that spot after a reload → Dee can't see it → Ben (feedback admin)
// sees both and asks Cy a question → Cy sees the question and answers → Ada finds the spot in the master dashboard and
// its link opens the page with the pin highlighted. Then the layout at 375, 768 and 1280 px, with the composer open.
import { expect, test } from '@playwright/test';
import { P, TEST_PAGE, call, pageAs } from './helpers.mjs';
import { layoutProblems } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const PAGE = TEST_PAGE + '?annotate=1';
const SPOT = { x: 0.3, y: 0.2 };
const pins = (page) => page.locator('#yondr-feedback-pins .pin[data-id]');
const surface = (page, n) => page.locator(`img[data-yfb-annotate="sample-flyer"][data-yfb-page="${n}"]`);

async function pinAt(page, n, spot, text) {
  await page.locator('[data-yfb-comments] [data-add]').click();
  await surface(page, n).scrollIntoViewIfNeeded();
  const box = await surface(page, n).boundingBox();
  await page.mouse.click(box.x + box.width * spot.x, box.y + box.height * spot.y);
  await page.getByLabel('Your comment').fill(text);
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.getByText('Comment pinned').first()).toBeVisible();
}
/** Where a pin's centre is on its page, as 0..1. */
async function pinSpot(page, pin, n) {
  const b = await pin.boundingBox();
  const s = await surface(page, n).boundingBox();
  return { x: (b.x + b.width / 2 - s.x) / s.width, y: (b.y + b.height / 2 - s.y) / s.height };
}

let cyId;
test('a person pins a comment on page 1, and it is at the same spot after a reload', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(PAGE);
  await expect(page.locator('[data-yfb-comments]')).toContainText('No comments yet');
  await pinAt(page, 1, SPOT, 'Cy: the headline is too close to the edge here');
  await expect(pins(page)).toHaveCount(1);
  await page.reload();
  await expect(pins(page)).toHaveCount(1);
  const at = await pinSpot(page, pins(page).first(), 1);
  expect(Math.abs(at.x - SPOT.x)).toBeLessThan(0.01);
  expect(Math.abs(at.y - SPOT.y)).toBeLessThan(0.01);
  await expect(pins(page).first()).toHaveAttribute('aria-label', /^Comment 1 by You: Cy: the headline/);
  const { items } = await (await call(page, 'GET', 'annotations?project=staging-test&asset=sample-flyer')).json();
  expect(items[0].anchor_text).toMatch(/^Page 1, top-left \(30%, 20%\)$/);
  cyId = items[0].id;
  await page.context().close();
});

test('someone else can\'t see it, and pins their own', async ({ browser }) => {
  const page = await pageAs(browser, P.other);
  await page.goto(PAGE);
  await expect(page.locator('[data-yfb-comments]')).toContainText('No comments yet');
  await expect(pins(page)).toHaveCount(0);
  expect((await call(page, 'GET', `feedback/${cyId}`)).status()).toBe(404);
  await pinAt(page, 2, { x: 0.7, y: 0.85 }, 'Dee: the footer text is hard to read');
  await expect(pins(page)).toHaveCount(1);
  await page.context().close();
});

test('an admin sees both and asks a follow-up question in the pin\'s thread', async ({ browser }) => {
  const page = await pageAs(browser, P.admin);
  await page.goto(PAGE);
  await expect(pins(page)).toHaveCount(2);
  await expect(page.locator('[data-yfb-comments]')).toContainText('Everyone’s comments');
  await pins(page).filter({ hasText: '1' }).first().click();
  const pop = page.locator('#yondr-feedback-pins .pop');
  await expect(pop).toContainText('Cy: the headline is too close');
  await pop.getByRole('button', { name: 'Ask a question' }).click();
  await pop.locator('textarea').fill('How much space would you like: a little, or a lot?');
  await pop.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(pop.locator('.cm')).toContainText('Question');
  // Hide pins hides them; the list stays.
  await page.getByRole('button', { name: 'Hide pins' }).click();
  await expect(pins(page).first()).toBeHidden();
  await page.getByRole('button', { name: 'Show pins' }).click();
  await expect(pins(page).first()).toBeVisible();
  await page.context().close();
});

test('the author sees the question on the asset and answers it', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(PAGE);
  const entry = page.locator('[data-yfb-comments] .ent');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Question for you');
  await entry.click(); // the keyboard path: the list entry highlights the pin and opens its thread
  await expect(pins(page).first()).toHaveClass(/hl/);
  const pop = page.locator('#yondr-feedback-pins .pop');
  await expect(pop).toContainText('How much space would you like');
  await expect(pop).toContainText('There’s a question for you');
  await pop.locator('textarea').fill('A lot: at least the width of the logo.');
  await pop.getByRole('button', { name: 'Send answer' }).click();
  await expect(pop.locator('.cm').last()).toContainText('A lot');
  await expect(entry).not.toContainText('Question for you');
  await page.context().close();
});

test('the owner finds the spot in the master dashboard; its link opens the page with the pin highlighted', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto(`/admin#item-${cyId}`);
  const spot = page.locator('dd').filter({ hasText: 'Page 1, top-left (30%, 20%)' });
  await expect(spot).toBeVisible();
  await expect(spot.locator('.spot-thumb .spot-dot')).toBeVisible();
  const link = spot.getByRole('link', { name: /Open on the asset/ });
  await expect(link).toHaveAttribute('href', new RegExp(`/__staging/test-page\\?annotate=1&comment=${cyId}$`));
  await page.goto(await link.getAttribute('href'));
  await expect(page.locator(`#yondr-feedback-pins .pin[data-id="${cyId}"]`)).toHaveClass(/hl/);
  await expect(page.locator('#yondr-feedback-pins .pop')).toContainText('A lot: at least the width');
  await page.context().close();
});

for (const width of [375, 768, 1280]) {
  test(`layout with pins, the list and the composer at ${width}px`, async ({ browser }) => {
    const page = await pageAs(browser, P.admin, { viewport: { width, height: width < 700 ? 800 : 900 } });
    await page.goto(PAGE);
    await expect(pins(page)).toHaveCount(2);
    expect(await layoutProblems(page)).toEqual([]);
    await page.locator('[data-yfb-comments] [data-add]').click();
    await surface(page, 1).scrollIntoViewIfNeeded();
    const box = await surface(page, 1).boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    const pop = page.locator('#yondr-feedback-pins .pop');
    await expect(pop).toBeVisible();
    if (width < 700) await expect(pop).toHaveClass(/sheet/);
    const b = await pop.boundingBox();
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await pop.getByRole('button', { name: 'Cancel' }).first().click();
    await expect(pop).toHaveCount(0);
    await page.context().close();
  });
}
