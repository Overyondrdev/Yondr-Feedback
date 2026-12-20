// The main journey through the real UI, one person at a time:
//   Cy (staff) sends feedback from a page with the widget (type, part, no screenshot) → Ben (admin) triages it in the
//   admin (filters, status, owner, reply) → Cy sees it under My feedback (no email: news, not an ask) → Ben asks Cy a
//   question → Cy gets one email (staging Outbox; the email rule) → Yondr Ops
//   verifies a fix (simulated with the real code) → Done with the automatic comment → Ada (owner) turns on "Staff can
//   see everyone's feedback on a page" → Dee sees Cy's item under "On this page" (a name, no email) and adds +1 →
//   Cy changes Email settings (Mentioned off, a weekly roundup of everything else; Asked to act is never off).
import { test, expect } from '@playwright/test';
import { P, TEST_PAGE, call, opsEvent, outbox, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const MESSAGE = 'E2E: the Approve button on the approvals screen does nothing when clicked.';
let itemId;

test('staff send feedback from the widget: type, part, no screenshot', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(TEST_PAGE + '?project=requests');
  await page.getByRole('button', { name: 'Give feedback' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Yondr feedback' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Something’s broken' }).click();
  await panel.locator('#yfb-topic').selectOption('approvals');
  await panel.getByLabel('Your feedback').fill(MESSAGE);
  await panel.getByRole('button', { name: /Send feedback/ }).click();
  await expect(panel.getByText('Thank you!')).toBeVisible();
  const text = await panel.getByText(/Feedback #\d+ is with the team/).textContent();
  itemId = Number(/#(\d+)/.exec(text)[1]);

  const res = await call(page, 'GET', `feedback/${itemId}`);
  expect(res.status()).toBe(200);
  const { item } = await res.json();
  expect(item).toMatchObject({ project: 'requests', type: 'bug', topic: 'approvals', status: 'new', attachment_count: 0, path: TEST_PAGE });
  await page.context().close();
});

test('an admin triages it: filters, status, owner and a reply', async ({ browser }) => {
  const page = await pageAs(browser, P.admin);
  await page.goto('/admin#inbox');
  await expect(page).toHaveTitle(/\[STAGING\]/);
  await expect(page.getByRole('note', { name: 'Staging' })).toBeVisible();
  await page.getByRole('combobox', { name: 'All projects' }).selectOption('requests');
  await page.getByRole('combobox', { name: 'Any type' }).selectOption('bug');
  const row = page.locator(`button.it[data-id="${itemId}"]`);
  await expect(row).toBeVisible();
  await row.click();
  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('reviewing');
  await expect(page.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue('reviewing');
  const owner = page.getByRole('combobox', { name: 'Owner', exact: true });
  await owner.fill(P.other);
  await owner.press('Enter');
  await page.getByRole('textbox', { name: 'Comment' }).fill('Thanks, we can reproduce it. Looking at it now.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Thanks, we can reproduce it.')).toBeVisible();
  // The status filter finds it under "In review" and not under "New".
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Any status' }).selectOption('reviewing');
  await expect(page.locator(`button.it[data-id="${itemId}"]`)).toBeVisible();
  await page.getByRole('combobox', { name: 'Any status' }).selectOption('new');
  await expect(page.locator(`button.it[data-id="${itemId}"]`)).toHaveCount(0);

  const { item } = await (await call(page, 'GET', `feedback/${itemId}`)).json();
  expect(item).toMatchObject({ status: 'reviewing', assignee: P.other });
  await page.context().close();
});

test('the author sees the update under My feedback, with no email; a question to them is emailed once (Outbox)', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(TEST_PAGE + '?project=requests');
  await page.getByRole('button', { name: 'Give feedback' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Yondr feedback' });
  await panel.getByRole('tab', { name: /My feedback/ }).click();
  await panel.getByRole('button', { name: /Everywhere/ }).click();
  const item = panel.locator('button.item', { hasText: 'Approve button' });
  await expect(item.getByText('In review')).toBeVisible();
  await item.click();
  await expect(panel.getByText('Thanks, we can reproduce it.')).toBeVisible();
  // A status change and a reply need nothing from Cy: in the app only (the email rule).
  const mine = (m) => m.to_email === P.staff && m.text.includes(MESSAGE.slice(0, 40));
  expect((await outbox()).filter(mine).length).toBe(0);

  // A question does: emailed right away, with why, the button and the settings link.
  const ben = await pageAs(browser, P.admin);
  expect((await call(ben, 'POST', `feedback/${itemId}/comments`, { body: 'Which browser were you using?', kind: 'question' })).status()).toBe(200);
  await ben.context().close();
  await expect.poll(async () => (await outbox()).filter(mine).length).toBe(1);
  const mail = (await outbox()).find(mine);
  expect(mail.subject.startsWith(`Please answer: a question about your feedback #${itemId} “E2E: the Approve button`)).toBe(true);
  expect(mail.text).toContain('Which browser were you using?');
  expect(mail.text).toContain("You're getting this because");
  expect(mail.text).toMatch(/Email settings: https:\/\/staging-feedback\.overyondrdev\.com\/email/);
  expect(mail.reply_to).toBe(P.admin);
  expect(JSON.parse(mail.headers)['List-Unsubscribe']).toBe('<https://staging-feedback.overyondrdev.com/email>');
  await page.context().close();
});

test('Yondr Ops verifies a fix: Done with the automatic comment', async ({ browser }) => {
  const r = await opsEvent(itemId, 'verified');
  expect(r.status).toBe('done');
  const page = await pageAs(browser, P.staff);
  await page.goto(TEST_PAGE + '?project=requests');
  await page.getByRole('button', { name: 'Give feedback' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Yondr feedback' });
  await panel.getByRole('tab', { name: /My feedback/ }).click();
  await panel.getByRole('button', { name: /Everywhere/ }).click();
  await panel.locator('button.item', { hasText: 'Approve button' }).click();
  await expect(panel.getByText(/Fixed automatically — live since/)).toBeVisible();
  await expect(panel.locator('.cmt .who', { hasText: 'Yondr Ops' }).getByText('Automatic')).toBeVisible();
  const { item } = await (await call(page, 'GET', `feedback/${itemId}`)).json();
  expect(item.status).toBe('done');
  await page.context().close();
});

test('owner setting: staff see everyone’s feedback on a page, with names only, and can +1', async ({ browser }) => {
  // Off by default: no "On this page" tab.
  const dee = await pageAs(browser, P.other);
  await dee.goto(TEST_PAGE + '?project=requests');
  await dee.getByRole('button', { name: 'Give feedback' }).first().click();
  let panel = dee.getByRole('dialog', { name: 'Yondr feedback' });
  await expect(panel.getByRole('tab', { name: 'My feedback' })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'On this page' })).toHaveCount(0);

  const ada = await pageAs(browser, P.owner);
  await ada.goto('/admin#people');
  const box = ada.getByLabel(/Staff can see everyone’s feedback on a page/);
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(ada.getByText('Staff now see everyone’s feedback on a page')).toBeVisible();
  await ada.context().close();

  await dee.reload();
  await dee.getByRole('button', { name: 'Give feedback' }).first().click();
  panel = dee.getByRole('dialog', { name: 'Yondr feedback' });
  await panel.getByRole('tab', { name: 'On this page' }).click();
  const card = panel.locator('.pg', { hasText: 'Approve button' });
  await expect(card).toBeVisible();
  await expect(card.getByText(/Cy S\./)).toBeVisible();
  await expect(card).not.toContainText('@');
  await card.getByRole('button', { name: /\+1: me too/ }).click();
  await expect(card.getByRole('button', { name: /Remove your \+1 \(1\)/ })).toHaveAttribute('aria-pressed', 'true');
  // Details stay private: Dee can't open Cy's item.
  expect((await call(dee, 'GET', `feedback/${itemId}`)).status()).toBe(404);
  await dee.context().close();
});

test('Email settings in the widget: three choices, roundup time only when a roundup is picked; the /email page shows the same', async ({ browser }) => {
  const page = await pageAs(browser, P.staff);
  await page.goto(TEST_PAGE + '?project=requests');
  await page.getByRole('button', { name: 'Give feedback' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Yondr feedback' });
  await panel.getByRole('tab', { name: /My feedback/ }).click();
  await expect(panel.getByRole('heading', { name: 'Email settings' })).toBeVisible();
  await expect(panel.getByLabel(/Asked to act/)).toHaveValue('now');
  await expect(panel.locator('#yfb-em-asks option')).toHaveCount(2); // never off
  await expect(panel.getByLabel(/^Mentioned/)).toHaveValue('now');
  await expect(panel.getByLabel(/^Everything else/)).toHaveValue('off');
  await expect(panel.getByLabel(/Roundup time/)).toHaveCount(0);
  await panel.getByLabel(/^Mentioned/).selectOption('off');
  await expect(page.getByText('Email settings saved')).toBeVisible();
  await panel.getByLabel(/^Everything else/).selectOption('weekly');
  await expect(panel.getByLabel(/Roundup time/)).toBeVisible();
  await panel.getByLabel(/Roundup time/).selectOption('16:00');
  await expect(panel.getByLabel(/Weekly on/)).toHaveValue('1');
  await panel.getByLabel(/Weekly on/).selectOption('3');
  await expect(panel.getByLabel(/Only on working days/)).toBeChecked();
  // Each change saves on its own: wait until the last one has landed before reading them back.
  await expect.poll(async () => (await (await call(page, 'GET', 'me')).json()).email_settings).toMatchObject({ asks: 'now', mentions: 'off', other: 'weekly', hour: '16:00', day: 3, working_days: true });
  const me = await (await call(page, 'GET', 'me')).json();
  expect(me.email_me).toBe(false);
  await page.goto('/email');
  await expect(page.getByRole('heading', { name: 'Email settings' })).toBeVisible();
  // /email is Your profile: the header first (photo or initials, name, email and role).
  await expect(page.locator('#profile .y-av')).toBeVisible();
  await expect(page.locator('#pf-who')).toContainText(P.staff);
  await expect(page.getByLabel(/^Mentioned/)).toHaveValue('off');
  await expect(page.getByLabel(/^Everything else/)).toHaveValue('weekly');
  await expect(page.getByLabel(/Roundup time/)).toHaveValue('16:00');
  await expect(page.getByLabel(/Weekly roundup on/)).toHaveValue('3');
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 375)).toBe(true);
  await page.getByLabel(/^Everything else/).selectOption('off');
  await expect(page.getByText('Saved. Changes apply to the next email.')).toBeVisible();
  await expect(page.getByLabel(/Roundup time/)).toHaveCount(0);
  await page.getByLabel(/^Mentioned/).selectOption('now');
  await page.context().close();
});

test('Asset Library feedback about one asset: the admin shows it and links to the asset', async ({ browser }) => {
  const staff = await pageAs(browser, P.staff);
  const url = 'https://staging-assets.overyondrdev.com/a/smpdeckedu/sample-deck-school-introduction';
  const r = await call(staff, 'POST', 'feedback', { project: 'assets', asset: 'smpdeckedu', assetLabel: 'Sample deck: School introduction', type: 'content',
    priority: 'normal', message: 'e2e: the deck title needs updating', url, path: '/a/smpdeckedu/sample-deck-school-introduction', pageTitle: 'Asset Library', context: {}, screenshots: [] });
  expect(r.status()).toBe(201);
  const id = (await r.json()).id;
  await staff.context().close();
  const page = await pageAs(browser, P.admin);
  await page.goto('/admin#inbox');
  const row = page.locator(`button.it[data-id="${id}"]`);
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.locator('dd b', { hasText: 'Sample deck: School introduction' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the asset' })).toHaveAttribute('href', 'https://staging-assets.overyondrdev.com/a/smpdeckedu');
  await page.context().close();
});
