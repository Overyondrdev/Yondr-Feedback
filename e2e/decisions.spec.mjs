// Owner decisions on staging, through the real UI (fictional items; staging's stand-in plays Yondr Ops):
//   Ada (owner) sees the four actions on each item → Deny (the reason as a reply; no email: news, not an ask) → Later with a reminder date (no
//   email, out of the Open list, under the Later filter) → Reject as a duplicate → Implement a vague item: the questions
//   appear in the admin, she answers, it is Implementing → the Ops simulator moves it to "Ready for your approval" and
//   live → Done. "Still valid?": Check now on an item that was already fixed → Already fixed, the author thanked.
//   Ben (admin) sees no decision buttons and gets 403 from the API. Layout check of the panels at 375 and 1280 px.
import { mkdirSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { P, TEST_PAGE, call, opsEvent, outbox, pageAs } from './helpers.mjs';
import { layoutProblems } from './layout.mjs';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.LAYOUT_SHOTS || '';
const ADMIN = { cards: '.card, .it, .tile, .person, .theme, .errrow, .shots button, [data-card]', tabStrip: { wide: 0, narrow: 0 } };
const ids = {};

async function shot(page, name, problems) {
  await page.waitForTimeout(400);
  if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${name}.png` }); }
  if (problems) for (const p of await layoutProblems(page, ADMIN)) problems.push(`${name}: ${p}`);
}
async function item(page, message, extra = {}) {
  const res = await call(page, 'POST', 'feedback', { project: 'staging-test', type: 'design', priority: 'normal', message, url: 'https://staging-feedback.overyondrdev.com' + TEST_PAGE,
    path: TEST_PAGE, pageTitle: 'Staging test page', context: { section: { id: 'first', heading: 'First section', selector: '#first' } }, ...extra });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).id;
}
const openItem = async (page, id) => {
  await page.goto(`/admin#item-${id}`);
  await expect(page.locator('aside.drawer')).toBeVisible();
  await expect(page.locator('.drawer .spinner')).toHaveCount(0);
};

test('setup: Cy leaves five fictional items', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(TEST_PAGE);
  ids.deny = await item(page, 'E2E decisions: please add a dark mode to the whole test page, with a toggle in the header.');
  ids.later = await item(page, 'E2E decisions: a short video on the first section would explain the product better than text.');
  ids.dup = await item(page, 'E2E decisions: the same dark mode request again, for the header and the footer of the page.');
  ids.vague = await item(page, 'E2E decisions: vague, make it nicer');
  ids.fixed = await item(page, 'E2E decisions: the second heading said "Secton"; it was already fixed since.', { type: 'content' });
  await page.context().close();
});

test('admins see no decision buttons and the API refuses them (403)', async ({ browser }) => {
  const page = await pageAs(browser, P.admin);
  await openItem(page, ids.deny);
  await expect(page.locator('.drawer .decide')).toHaveCount(0);
  for (const body of [{ action: 'implement' }, { action: 'deny' }, { action: 'later' }, { action: 'reject', category: 'spam' }]) {
    expect((await call(page, 'POST', `feedback/${ids.deny}/decision`, body)).status(), body.action).toBe(403);
  }
  await page.context().close();
});

test('the owner sees the four actions; Deny tells the author kindly, in the app', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await page.goto('/admin#inbox');
  const row = page.locator('.itw', { has: page.locator(`button.it[data-id="${ids.deny}"]`) });
  for (const name of ['Implement', 'Later', 'Deny', 'Reject']) await expect(row.getByRole('button', { name, exact: true })).toBeVisible();
  await shot(page, '1-inbox-four-actions');
  await row.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deny: we won’t do this' })).toBeVisible();
  await page.getByLabel('Reason for the author (optional; they’ll see it)').fill('We’re keeping one light theme for launch, but thank you for the idea!');
  await shot(page, '2-deny-panel');
  await page.locator('.panel').getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(page.locator('.drawer .decided')).toContainText('Denied');
  // The author reads it under My feedback; a decision asks nothing of them, so no email (the email rule).
  const { comments } = await (await call(page, 'GET', `feedback/${ids.deny}`)).json();
  expect(comments.some((c) => c.body.includes('one light theme for launch'))).toBe(true);
  expect((await outbox()).some((m) => m.subject.includes(`#${ids.deny}`))).toBe(false);
  await page.context().close();
});

test('Later parks it with a reminder date: no email, out of Open, under Later', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await openItem(page, ids.later);
  await page.locator('.drawer .decide').getByRole('button', { name: 'Later', exact: true }).click();
  await page.getByRole('button', { name: 'In a month' }).click();
  await page.locator('.panel').getByRole('button', { name: 'Park it' }).click();
  await expect(page.locator('.drawer .decided')).toContainText('reminder on');
  const { item: it } = await (await call(page, 'GET', `feedback/${ids.later}`)).json();
  expect(it.status).toBe('later');
  expect(it.remind_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await page.keyboard.press('Escape');
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^Open/ }).click();
  await expect(page.locator(`button.it[data-id="${ids.later}"]`)).toHaveCount(0);
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^Later/ }).click();
  await expect(page.locator(`button.it[data-id="${ids.later}"]`)).toBeVisible();
  expect((await outbox()).some((m) => m.subject.includes(`#${ids.later}`))).toBe(false);
  await page.context().close();
});

test('Reject as a duplicate: a category, a kind reply', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await openItem(page, ids.dup);
  await page.locator('.drawer .decide').getByRole('button', { name: 'Reject', exact: true }).click();
  await page.getByRole('radio', { name: 'Duplicate' }).check();
  await page.getByLabel('Duplicate of #').fill(String(ids.deny));
  await shot(page, '3-reject-panel');
  await page.locator('.panel').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(page.locator('.drawer .decided')).toContainText(`Duplicate of #${ids.deny}`);
  await page.context().close();
});

test('Implement a vague item: questions in the admin → answers → Implementing → ready for approval → live', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await openItem(page, ids.vague);
  await page.locator('.drawer .decide').getByRole('button', { name: 'Implement', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Implement: a few questions' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'What should change?' })).toBeVisible();
  // The "Still valid?" result in plain words (#53): it still needs doing, with Close it / It still needs work.
  await expect(page.locator('.drawer .validity')).toContainText('still needs doing');
  await expect(page.locator('.drawer .validity').getByRole('button', { name: 'It still needs work' })).toBeVisible();
  await shot(page, '4-implement-questions');
  await page.getByRole('radio', { name: 'The spacing' }).check();
  await page.getByRole('textbox', { name: /Your own answer to: How should it look/ }).fill('Same spacing as the second section');
  await page.getByRole('checkbox', { name: 'Yes, that’s it' }).check();
  await page.getByRole('button', { name: 'Build it' }).click();
  await expect(page.locator('.drawer .steps li[aria-current="step"]')).toHaveText('Queued');
  await shot(page, '5-progress-queued');
  let { item: it } = await (await call(page, 'GET', `feedback/${ids.vague}`)).json();
  expect(it.status).toBe('implementing');
  expect(it.implement.answers.map((a) => a.answer)).toEqual(['The spacing', 'Same spacing as the second section']);
  await opsEvent(ids.vague, 'progress', { state: 'building' });
  await opsEvent(ids.vague, 'progress', { state: 'awaiting_approval' });
  await openItem(page, ids.vague);
  await expect(page.locator('.drawer .steps li[aria-current="step"]')).toHaveText('Ready for your approval');
  await expect(page.getByRole('link', { name: /Review and approve in Ops/ })).toBeVisible();
  await shot(page, '6-progress-ready-for-approval');
  await opsEvent(ids.vague, 'verified');
  await openItem(page, ids.vague);
  await expect(page.locator('.drawer .steps li[aria-current="step"]')).toHaveText('Live');
  ({ item: it } = await (await call(page, 'GET', `feedback/${ids.vague}`)).json());
  expect(it.status).toBe('done');
  await shot(page, '7-progress-live');
  await page.context().close();
});

test('Still valid? Check now → Already fixed, out of review, the author thanked; reopen works', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  await openItem(page, ids.fixed);
  await page.locator('.drawer .validity').getByRole('button', { name: 'Check now' }).click();
  await expect(page.locator('.drawer .decided')).toContainText('Already fixed');
  await expect(page.locator('.drawer .validity')).toContainText('looks fixed');
  await expect(page.locator('.drawer .validity')).toContainText('Checked');
  await shot(page, '8-still-valid-fixed');
  expect((await outbox()).some((m) => m.subject.includes(`#${ids.fixed}`))).toBe(false); // thanked in the app
  await page.keyboard.press('Escape');
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^Already fixed/ }).click();
  await expect(page.locator(`button.it[data-id="${ids.fixed}"]`)).toBeVisible();
  await page.context().close();
});

for (const width of [375, 1280]) {
  test(`decision panels are clean at ${width}px`, async ({ browser }) => {
    const problems = [];
    const page = await pageAs(browser, P.owner, { viewport: { width, height: width < 700 ? 800 : 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const id = await item(page, `E2E decisions layout at ${width}px: vague, make the first section nicer`);
    await page.goto('/admin#inbox');
    await expect(page.locator('.spinner')).toHaveCount(0);
    await shot(page, `9-inbox-${width}`, problems);
    for (const panel of ['Later', 'Deny', 'Reject']) {
      await openItem(page, id);
      await page.locator('.drawer .decide').getByRole('button', { name: panel, exact: true }).click();
      await shot(page, `9-${panel.toLowerCase()}-${width}`, problems);
    }
    await openItem(page, id);
    await page.locator('.drawer .decide').getByRole('button', { name: 'Implement', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Build it' })).toBeVisible();
    await shot(page, `9-questions-${width}`, problems);
    expect(problems, problems.join('\n')).toEqual([]);
    await page.context().close();
  });
}
