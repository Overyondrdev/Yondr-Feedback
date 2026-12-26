// The action plan after an AI summary (owner, 24 Dec 2026): the summary carries a plan; an admin agrees to it or asks for
// changes (the plan is rewritten and the request kept); only admins; only item ids that exist.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { resetNameCache } from '../src/people.js';
import { cleanPlan } from '../src/api.js';
import { fakeD1, fakeKV } from './helpers.js';

const OWNER = 'ada.owner@overyondr.com';
const STAFF = 'cy.staff@overyondr.com';
const BASE = 'https://feedback.overyondrdev.com';
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}
let env; let prompts; let reply;
beforeEach(async () => {
  resetSchemaCache(); resetNameCache();
  prompts = [];
  env = { DB: fakeD1(), SHOTS: fakeKV(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
  env.AI = { async run(_m, o) { prompts.push(o.messages[0].content); return { response: JSON.stringify(reply) }; } };
  await applySchema(env.DB);
  env.DB.sqlite.prepare("INSERT INTO admins (email, role, added_by, added_at) VALUES (?, 'owner', 'seed', 'x')").run(OWNER);
});
async function call(path, { method = 'GET', as = OWNER, body } = {}) {
  const h = { cookie: `yondr_session=${await session(as)}`, origin: BASE };
  if (method !== 'GET') h['x-yondr-feedback'] = '1';
  if (body) h['content-type'] = 'application/json';
  const res = await worker.fetch(new Request(BASE + '/api/' + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const item = (message) => call('feedback', { method: 'POST', as: STAFF, body: { project: 'v2', path: '/about', type: 'bug', message } });

test('cleanPlan: steps kept tidy, effort defaulted, only real item ids', () => {
  const plan = cleanPlan([{ step: 'Fix the menu', why: 'Visitors get stuck', project: 'v2', effort: 'small', item_ids: [1, 2, 99] }, { step: '' }, { step: 'Rewrite the hero', effort: 'huge', item_ids: ['2'] }], [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(plan, [{ step: 'Fix the menu', why: 'Visitors get stuck', project: 'v2', effort: 'small', item_ids: [1, 2] }, { step: 'Rewrite the hero', why: '', project: null, effort: 'medium', item_ids: [2] }]);
});

test('summary → plan proposed; ask for changes (rewritten, request kept); agree; staff are refused', async () => {
  const a = (await item('The menu does not open on mobile')).data.id;
  const b = (await item('Hero text is hard to read')).data.id;
  reply = { headline: 'Two fixes', themes: [], quick_wins: [], open_questions: [], sentiment: {}, plan: [{ step: 'Fix the mobile menu', why: 'Blocks navigation', project: 'v2', effort: 'small', item_ids: [a] }] };
  let r = await call('summary', { method: 'POST' });
  assert.equal(r.status, 200);
  assert.ok(prompts.some((p) => /"plan": \[\{"step"/.test(p)));
  assert.equal(r.data.summary.content.plan.length, 1);
  assert.equal(r.data.summary.content.plan_state.status, 'proposed');
  reply = { plan: [{ step: 'Raise the hero text contrast', why: 'Readability', project: 'v2', effort: 'small', item_ids: [b] }, { step: 'Fix the mobile menu', why: 'Blocks navigation', project: 'v2', effort: 'small', item_ids: [a] }] };
  r = await call('summary/plan', { method: 'POST', body: { action: 'revise', note: 'Do the contrast fix first' } });
  assert.equal(r.status, 200);
  assert.match(prompts[prompts.length - 1], /Do the contrast fix first/);
  assert.equal(r.data.summary.content.plan[0].step, 'Raise the hero text contrast');
  assert.equal(r.data.summary.content.plan_state.requests[0].note, 'Do the contrast fix first');
  assert.equal(r.data.summary.content.plan_state.status, 'proposed');
  r = await call('summary/plan', { method: 'POST', body: { action: 'agree' } });
  assert.equal(r.data.summary.content.plan_state.status, 'agreed');
  assert.equal(r.data.summary.content.plan_state.agreed_by, OWNER);
  assert.equal((await call('summary/plan', { method: 'POST', as: STAFF, body: { action: 'agree' } })).status, 403);
  assert.equal((await call('summary/plan', { method: 'POST', body: { action: 'revise', note: '' } })).status, 400);
});

test('list: since returns only what changed after that moment (the dashboard refresh); a bad value is ignored', async () => {
  const a = (await item('First')).data.id;
  const mid = new Date(Date.now() + 5).toISOString();
  await new Promise((r) => setTimeout(r, 15));
  const b = (await item('Second')).data.id;
  const since = await call('feedback?scope=all&since=' + encodeURIComponent(mid));
  assert.deepEqual(since.data.items.map((i) => i.id), [b]);
  const all = await call('feedback?scope=all&since=not-a-date');
  assert.deepEqual(all.data.items.map((i) => i.id).sort(), [a, b].sort());
});
