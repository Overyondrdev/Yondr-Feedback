// Asset review (README "Asset review") on the staging twin, through the API the Asset Library's review viewer uses.
// The viewer itself (avatars, composer, threads, toolbar, versions, phones, keyboard) is tested end to end in the
// Asset Library (asset-library e2e/review.spec.mjs); here: the demo seed, who sees what, Agree / Disagree, @mentions
// (the colleague can then see the thread and gets one email in the Outbox), resolving your own, the review state and
// digest, and "Try it as someone else" coming from a portal's staging twin. Fictional people and comments only.
import { expect, test } from '@playwright/test';
import { api, call, flush, KEY, outbox, P, pageAs } from './helpers.mjs';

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
  expect(Object.keys(ids)).toHaveLength(63); // 60 on the first demo (three rounds), 3 on the second
});

test('who sees what: everyone sees everyone\'s comments (the default); with "own", a Viewer sees their own, mentioned and assigned', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  const all = await (await call(bea, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(all.scope).toBe('all');
  expect(all.items).toHaveLength(60);
  expect(all.review.state).toBe('in_review');
  // Review rounds (src/rounds.js): three, the current one due with six reviewers; no email addresses.
  expect(all.rounds.map((r) => [r.number, r.state, r.current])).toEqual([[1, 'changes_requested', false], [2, 'changes_requested', false], [3, 'in_review', true]]);
  expect(all.rounds[2].reviewers).toHaveLength(6);
  expect(all.rounds[2].decided).toBe(3);
  expect(all.rounds[2].due_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(all.rounds[0].counts.open).toBe(0);
  expect(all.can_manage).toBe(true);
  expect(all.can_publish).toBe(false); // Brand admins approve; owners publish
  expect(all.digest.text).toMatch(/^\d+ open: /);
  expect(JSON.stringify(all)).not.toMatch(/@overyondr\.com/);
  const head = all.items.find((i) => i.id === ids.headline);
  expect(head.author).toMatchObject({ initials: 'VV' });
  expect(head.reactions.agree).toBe(3);
  await bea.context().close();

  const val = await pageAs(browser, P.assetViewer);
  const every = await (await call(val, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(every.visibility).toBe('everyone');
  expect(every.items).toHaveLength(60);
  expect(every.can_manage).toBe(false);
  expect((await call(val, 'GET', `feedback/${ids.date}`)).status()).toBe(200);
  // The owner switches to "own" (the later hierarchy): Val sees her own and the comment assigned to her.
  const ada = await pageAs(browser, P.owner);
  expect((await call(ada, 'PATCH', 'settings', { review_visibility_assets: 'own' })).status()).toBe(200);
  const own = await (await call(val, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(own.scope).toBe('own');
  expect(own.items.map((i) => i.id)).toEqual(expect.arrayContaining([ids.headline, ids.qr, ids.typo]));
  expect(own.items.every((i) => i.mine || i.assigned_to_me)).toBe(true);
  expect(own.items.find((i) => i.id === ids.qr).assigned_to_me).toBe(true);
  expect((await call(val, 'GET', `feedback/${ids.date}`)).status()).toBe(404);
  expect((await call(val, 'POST', `feedback/${ids.date}/reaction`, { value: 1 })).status()).toBe(404);
  expect((await call(ada, 'PATCH', 'settings', { review_visibility_assets: 'everyone' })).status()).toBe(200);
  await ada.context().close();
  // A thread Colin was mentioned in is his to see and answer.
  await val.context().close();
  const colin = await pageAs(browser, P.assetContributor);
  const c = await (await call(colin, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(c.items.map((i) => i.id)).toContain(ids.phone);
  // (it is also assigned to him, which comes first)
  expect((await (await call(colin, 'GET', `feedback/${ids.phone}`)).json()).access.via).toBe('assignee');
  await colin.context().close();
});

// Owner's review, 8 Dec 2026: "I can't reply to someone else's comment". The real owners are owners of the Asset Library
// but not of this tool: Lee is the same, so the cross-tool path (this tool asks the library's my-role as the person) is
// what is tested. (The Asset Library's e2e/review.spec.mjs does the same with real clicks in its viewer.)
test('an owner of the library who is not an owner here manages, replies to someone else\'s comment and may publish', async ({ browser }) => {
  const lee = await pageAs(browser, P.assetLibOwner);
  const all = await (await call(lee, 'GET', 'annotations?project=assets&asset=smprevdemo')).json();
  expect(all.via).toBe('portal');
  expect(all.can_manage).toBe(true);
  expect(all.can_publish).toBe(true);
  expect(all.is_admin).toBe(false);
  const t = await (await call(lee, 'GET', `feedback/${ids.school}`)).json();
  expect(t.item.mine).toBe(false);
  expect(t.access).toMatchObject({ via: 'portal', can_assign: true, frozen: false });
  const r = await call(lee, 'POST', `feedback/${ids.school}/comments`, { body: 'Replying as a library owner.' });
  expect(r.status()).toBe(200);
  expect((await r.json()).comments.map((c) => c.body)).toContain('Replying as a library owner.');
  await lee.context().close();
});

test('review rounds: a named reviewer decides; the brand team sets the due date and "require approval"; the digest preference', async ({ browser }) => {
  const colin = await pageAs(browser, P.assetContributor);
  const body = { project: 'assets', asset: 'smprevdemo' };
  expect((await call(colin, 'POST', 'reviews/decision', { ...body, decision: 'approved' })).status()).toBe(200);
  let r = (await (await call(colin, 'GET', 'annotations?project=assets&asset=smprevdemo')).json()).rounds[2];
  expect(r.reviewers.find((x) => x.me)).toMatchObject({ name: 'You', decision: 'approved' });
  expect(r.decided).toBe(4);
  expect((await call(colin, 'POST', 'reviews/round', { ...body, require_reviewers: true })).status()).toBe(403);
  expect((await (await call(colin, 'PATCH', 'me', { digest: true })).json()).digest).toBe(true);
  expect((await (await call(colin, 'PATCH', 'me', { digest: false })).json()).digest).toBe(false);
  await colin.context().close();
  const lee = await pageAs(browser, P.assetLibOwner);
  expect((await call(lee, 'POST', 'reviews/round', { ...body, require_reviewers: true, due_at: '2026-12-31' })).status()).toBe(200);
  const held = await call(lee, 'POST', 'reviews', { ...body, state: 'approved', version: 'vsmprevdemo3' });
  expect(held.status()).toBe(409);
  expect((await held.json()).error).toMatch(/every named reviewer/);
  expect((await call(lee, 'POST', 'reviews/round', { ...body, require_reviewers: false })).status()).toBe(200);
  r = (await (await call(lee, 'GET', 'annotations?project=assets&asset=smprevdemo')).json()).rounds[2];
  expect(r).toMatchObject({ due_at: '2026-12-31', require_reviewers: false });
  await lee.context().close();
});

test('Agree / Disagree, an @mention that emails the colleague once, and the author resolving their own', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  const r = await (await call(bea, 'POST', `feedback/${ids.weight}/reaction`, { value: -1 })).json();
  expect(r.reactions.mine).toBe(-1);
  expect(r.reactions.people.some((p) => p.name === 'You' && p.value === -1)).toBe(true);
  const reply = await call(bea, 'POST', `feedback/${ids.clear}/comments`, { body: 'Val, can you check the clear space with the printer?', mentions: [P.assetViewer] });
  expect(reply.status()).toBe(200);
  await bea.context().close();
  // A mention waits 10 minutes (the email rule): nothing yet; then one email, with a one-click unsubscribe.
  const mentioned = (m) => m.to_email === P.assetViewer && /mentioned you on Sample flyer: Review demo/.test(m.subject);
  expect((await outbox()).filter(mentioned).length).toBe(0);
  await flush(11);
  await expect.poll(async () => (await outbox()).filter(mentioned).length).toBe(1);
  const mail = (await outbox()).find(mentioned);
  expect(JSON.parse(mail.headers)['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  expect(mail.text).toContain(`${ASSETS}/a/smprevdemo?comment=${ids.clear}`);

  const val = await pageAs(browser, P.assetViewer);
  // With visibility "everyone" she sees it anyway (with "own" the mention would let her: unit-tested); not hers to resolve.
  expect((await (await call(val, 'GET', `feedback/${ids.clear}`)).json()).access.via).toBe('everyone');
  expect((await call(val, 'PATCH', `feedback/${ids.clear}`, { status: 'done' })).status()).toBe(403);
  const done = await (await call(val, 'PATCH', `feedback/${ids.headline}`, { status: 'done' })).json();
  // The author's own comment; another person's isn't theirs to resolve.
  expect((await call(val, 'PATCH', `feedback/${ids.date}`, { status: 'done' })).status()).toBe(403);
  expect(done.item.status).toBe('done');
  expect((await (await call(val, 'PATCH', `feedback/${ids.headline}`, { status: 'reviewing' })).json()).item.status).toBe('reviewing');
  expect((await call(val, 'POST', 'reviews', { project: 'assets', asset: 'smprevdemo', state: 'approved' })).status()).toBe(403);
  await val.context().close();
});

test('assign and states: the brand team assigns (the assignee is emailed), the assignee moves it on, Won\'t change needs a reason', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  expect((await call(bea, 'POST', `feedback/${ids.date}/assign`, { email: P.assetContributor })).status()).toBe(200);
  await expect.poll(async () => (await outbox()).filter((m) => m.to_email === P.assetContributor && /^Please handle: a comment on .* assigned to you/.test(m.subject)).length).toBe(1);
  expect((await call(bea, 'POST', `feedback/${ids.overall}/state`, { state: 'wont_change' })).status()).toBe(400);
  expect((await (await call(bea, 'POST', `feedback/${ids.overall}/state`, { state: 'wont_change', reason: 'Keeping this layout.' })).json()).item.status).toBe('wont_do');
  await bea.context().close();
  const colin = await pageAs(browser, P.assetContributor);
  expect((await call(colin, 'POST', `feedback/${ids.headline}/state`, { state: 'in_progress' })).status()).toBe(403);
  expect((await call(colin, 'POST', `feedback/${ids.date}/assign`, { email: P.assetContributor })).status()).toBe(403);
  expect((await (await call(colin, 'POST', `feedback/${ids.date}/state`, { state: 'in_progress' })).json()).item.status).toBe('in_progress');
  expect((await (await call(colin, 'POST', `feedback/${ids.date}/state`, { state: 'done' })).json()).item.status).toBe('done');
  await colin.context().close();
});

test('Publish: only owners, only when Approved, open comments need force; the record is frozen and audited; Reopen', async ({ browser }) => {
  const bea = await pageAs(browser, P.assetAdmin);
  const body = { project: 'assets', asset: 'smprevdemo', version: 'vsmprevdemo3' };
  expect((await call(bea, 'POST', 'reviews/publish', body)).status()).toBe(403);
  // In review: not publishable yet. Bea approves round 3.
  expect((await call(bea, 'POST', 'reviews', { ...body, state: 'approved' })).status()).toBe(200);
  await bea.context().close();
  const oscar = await pageAs(browser, P.assetOwner);
  const blocked = await call(oscar, 'POST', 'reviews/publish', body);
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).open.length).toBeGreaterThan(0);
  const p = await (await call(oscar, 'POST', 'reviews/publish', { ...body, force: true })).json();
  expect(p.review).toMatchObject({ state: 'published', published_version: 'vsmprevdemo3', publish_forced: true });
  const bea2 = await pageAs(browser, P.assetAdmin); // the tool's own admins may still tidy the archive; everyone else can't
  expect((await call(bea2, 'POST', `feedback/${ids.headline}/comments`, { body: 'late' })).status()).toBe(409);
  await bea2.context().close();
  expect((await call(oscar, 'POST', 'reviews', { project: 'assets', asset: 'smprevdemo', state: 'in_review' })).status()).toBe(409);
  const r = await (await call(oscar, 'POST', 'reviews/reopen', body)).json();
  expect(r.review.state).toBe('in_review');
  expect(r.review.published_by_name).toBe('Oscar O.');
  // The second demo asset can't be published: it is in Changes requested.
  expect((await call(oscar, 'POST', 'reviews/publish', { project: 'assets', asset: 'smprevdemob', force: true })).status()).toBe(409);
  await oscar.context().close();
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
