// Asset review (README "Asset review") on the staging twin, through the API the Asset Library's review viewer uses.
// The viewer itself (avatars, composer, threads, toolbar, versions, phones, keyboard) is tested end to end in the
// Asset Library (asset-library e2e/review.spec.mjs); here: the demo seed, who sees what, Agree / Disagree, @mentions
// (the colleague can then see the thread and gets one email in the Outbox), resolving your own, the review state and
// digest, and "Try it as someone else" coming from a portal's staging twin. Fictional people and comments only.
import { expect, test } from '@playwright/test';
import { api, call, KEY, outbox, P, pageAs } from './helpers.mjs';

const ASSETS = 'https://staging-assets.overyondrdev.com';
test.describe.configure({ mode: 'serial' });

let ids;
test('the review demo: fictional comments, a stack, shapes, a question, a mention, two versions and the review state', async () => {
  const ctx = await api();
  expect((await ctx.post('/__staging/seed-review', { data: {} })).status()).toBe(403);
  const r = await ctx.post('/__staging/seed-review', { headers: { 'x-staging-key': KEY }, data: {} });
  expect(r.status()).toBe(200);
  ids = (await r.json()).ids;
  await ctx.dispose();
  expect(Object.keys(ids)).toHaveLength(11);
});

test('who sees what: the Brand admin everything (asked of the Asset Library as the person); a Viewer only their own', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  const all = await (await call(bea, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(all.scope).toBe('all');
  expect(all.items).toHaveLength(11);
  expect(all.review.state).toBe('changes_requested');
  expect(all.digest.text).toMatch(/^\d+ open: /);
  expect(JSON.stringify(all)).not.toMatch(/@overyondr\.com/);
  const head = all.items.find((i) => i.id === ids.headline);
  expect(head.author).toMatchObject({ initials: 'VV' });
  expect(head.reactions.agree).toBe(3);
  await bea.context().close();

  const val = await pageAs(browser, P.assetViewer);
  const own = await (await call(val, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(own.scope).toBe('own');
  expect(own.items.map((i) => i.id).sort()).toEqual([ids.headline, ids.typo].sort());
  expect(own.digest).toBeNull();
  expect(own.review.state).toBe('changes_requested');
  expect((await call(val, 'GET', `feedback/${ids.date}`)).status()).toBe(404);
  expect((await call(val, 'POST', `feedback/${ids.date}/reaction`, { value: 1 })).status()).toBe(404);
  // A thread Colin was mentioned in is his to see and answer.
  await val.context().close();
  const colin = await pageAs(browser, P.assetContributor);
  const c = await (await call(colin, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(c.items.map((i) => i.id)).toContain(ids.phone);
  expect((await (await call(colin, 'GET', `feedback/${ids.phone}`)).json()).access.via).toBe('mention');
  await colin.context().close();
});

test('Agree / Disagree, an @mention that emails the colleague once, and the author resolving their own', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  const r = await (await call(bea, 'POST', `feedback/${ids.weight}/reaction`, { value: -1 })).json();
  expect(r.reactions.mine).toBe(-1);
  expect(r.reactions.people.some((p) => p.name === 'You' && p.value === -1)).toBe(true);
  const reply = await call(bea, 'POST', `feedback/${ids.qr}/comments`, { body: 'Val, can you check the print margins with the printer?', mentions: [P.assetViewer] });
  expect(reply.status()).toBe(200);
  await bea.context().close();
  await expect.poll(async () => (await outbox()).filter((m) => m.to_email === P.assetViewer && /mentioned you on Sample flyer: Review demo/.test(m.subject)).length).toBe(1);
  const mail = (await outbox()).find((m) => m.to_email === P.assetViewer);
  expect(mail.text).toContain(`${ASSETS}/a/smprevdemo?comment=${ids.qr}`);

  const val = await pageAs(browser, P.assetViewer);
  expect((await (await call(val, 'GET', `feedback/${ids.qr}`)).json()).access.via).toBe('mention');
  expect((await call(val, 'PATCH', `feedback/${ids.qr}`, { status: 'done' })).status()).toBe(403);
  const done = await (await call(val, 'PATCH', `feedback/${ids.headline}`, { status: 'done' })).json();
  expect(done.item.status).toBe('done');
  expect((await (await call(val, 'PATCH', `feedback/${ids.headline}`, { status: 'reviewing' })).json()).item.status).toBe('reviewing');
  expect((await call(val, 'POST', 'reviews', { project: 'assets', asset: 'smprevdemo', state: 'approved' })).status()).toBe(403);
  await val.context().close();
});

test('the review state and the digest: only the brand team changes them; the digest has counts without names', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  const s = await (await call(bea, 'POST', 'reviews', { project: 'assets', asset: 'smprevdemo', state: 'in_review', summary: 'Second round.' })).json();
  expect(s.review).toMatchObject({ state: 'in_review', label: 'In review', summary: 'Second round.' });
  const d = await call(bea, 'POST', 'reviews/digest', { project: 'assets', asset: 'smprevdemo' });
  expect(d.status()).toBe(200);
  const digest = (await d.json()).digest;
  expect(digest.open).toBeGreaterThan(5);
  expect(JSON.stringify(digest)).not.toMatch(/Val|Bea|Colin|Oscar|@overyondr/);
  await bea.context().close();
});

test('"Try it as someone else" from the Asset Library twin: refused without a real owner session; staging-only return addresses', async () => {
  const ctx = await api();
  const r = await ctx.post('/__staging/test-login', { headers: { origin: ASSETS }, form: { as: P.assetViewer, return: `${ASSETS}/__staging/continue?as=${P.assetViewer}` } });
  expect(r.status()).toBe(403);
  await ctx.dispose();
});
