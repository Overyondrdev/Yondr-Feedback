// Per-project widget options (PROFILES in public/widget.js, between the yfb-profiles markers): lifted out and run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/widget.js', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('/* yfb-profiles:start'), src.indexOf('/* yfb-profiles:end */'));
const profileFor = new Function(body + '; return profileFor;')();
const STORED = ['bug', 'design', 'content', 'idea', 'question', 'praise', 'other'];
const api = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../public/admin.js', import.meta.url), 'utf8');

test('the server, the admin and Yondr Ops still know exactly the seven stored types', () => {
  assert.match(api, /const TYPES = \['bug', 'design', 'content', 'idea', 'question', 'praise', 'other'\];/);
});

test('other projects keep the default options', () => {
  for (const p of ['v1', 'v2', 'v3', 'portal', 'general', 'constructor', 'toString']) assert.equal(profileFor(p), null, p);
});

test('Marketing requests: own labels, every one stored as an existing type; "Something’s broken" is a bug', () => {
  const r = profileFor('requests');
  assert.ok(r.private);
  assert.deepEqual(r.types.map((t) => t[0]), STORED);
  assert.equal(r.types.find((t) => t[0] === 'bug')[1], 'Something’s broken');
  for (const t of r.types) assert.ok(t[1] && t[2] && t[3], t[0]);
});

test('Marketing requests: topics are valid ids, unique, and named the same in the admin', () => {
  const r = profileFor('requests');
  const ids = r.topics.map((t) => t[0]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [id, label] of r.topics) {
    assert.match(id, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.ok(admin.includes(`${/-/.test(id) ? `'${id}'` : id}: '${label}'`), `admin label for ${id}`);
  }
});

test('Marketing requests: the route gives a screen name and a topic, never anything but the route', () => {
  const route = profileFor('requests').route;
  const topics = new Set(profileFor('requests').topics.map((t) => t[0]));
  const cases = {
    '/': ['Home', 'lists'],
    '/new': ['New request', 'new-request'],
    '/new/paid-ads': ['New request · paid-ads', 'new-request'],
    '/requests/mr-12/edit': ['Edit MR-12', 'new-request'],
    '/requests/MR-311': ['Request MR-311', 'request-page'],
    '/requests': ['My requests', 'lists'],
    '/approvals': ['Approvals', 'approvals'],
    '/queue': ['Work queue', 'queue'],
    '/reports': ['Reports', 'reports'],
    '/admin': ['People & routing', 'admin'],
    '/admin/types': ['People & routing · Routing', 'admin'],
    '/admin/audit': ['People & routing · Audit log', 'admin'],
    '/settings': ['Settings', 'settings'],
    '/help': ['Help', null],
    '/something/else': ['Marketing requests', null],
    '/new/<script>': ['Marketing requests', null],
  };
  for (const [path, [screen, topic]] of Object.entries(cases)) {
    assert.deepEqual(route(path), { screen, topic }, path);
    if (topic) assert.ok(topics.has(topic), topic);
  }
});

test('Christmas cards: private, own labels stored as existing types, topics named the same in the admin', () => {
  const r = profileFor('cards');
  assert.ok(r.private, 'the pages show client names and addresses: route only');
  assert.deepEqual(r.types.map((t) => t[0]), STORED);
  assert.equal(r.types.find((t) => t[0] === 'bug')[1], 'Something’s broken');
  const ids = r.topics.map((t) => t[0]);
  assert.deepEqual(ids, ['my-list', 'add-client', 'admin-list', 'verification', 'export', 'settings', 'digital-card', 'other']);
  for (const [id, label] of r.topics) {
    assert.match(id, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.ok(admin.includes(`${/-/.test(id) ? `'${id}'` : id}: '${label}'`), `admin label for ${id}`);
  }
});

test('Christmas cards: the route gives a screen name and a topic', () => {
  const route = profileFor('cards').route;
  const cases = {
    '/': ['My list', 'my-list'],
    '/list': ['My list', 'my-list'],
    '/admin': ['Card team admin', 'admin-list'],
    '/admin/': ['Card team admin', 'admin-list'],
    '/closed-preview': ['Send the digital card', 'digital-card'],
    '/holiday': ['Christmas cards', null],
    '/x?q=Client%20Name': ['Christmas cards', null],
  };
  for (const [path, [screen, topic]] of Object.entries(cases)) assert.deepEqual(route(path), { screen, topic }, path);
});

test('Ad library: own labels stored as the seven types, not private, topics named the same in the admin', () => {
  const a = profileFor('ads');
  assert.ok(!a.private);
  assert.deepEqual(a.types.map((t) => t[0]), STORED);
  assert.equal(a.types.find((t) => t[0] === 'bug')[1], 'Something’s broken');
  const ids = a.topics.map((t) => t[0]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [id, label] of a.topics) {
    assert.match(id, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.ok(admin.includes(`${id}: '${label}'`), `admin label for ${id}`);
  }
});

test('Ad library: the route gives a screen name and a topic', () => {
  const route = profileFor('ads').route;
  const topics = new Set(profileFor('ads').topics.map((t) => t[0]));
  const cases = {
    '/': ['Campaigns', 'campaigns'],
    '/people': ['People', 'people'],
    '/help': ['Help', null],
    '/c/harvard-study-2026': ['Campaign harvard-study-2026 · Overview', 'campaigns'],
    '/c/harvard-study-2026/ads': ['Campaign harvard-study-2026 · Ads', 'ads'],
    '/c/harvard-study-2026/edit': ['Campaign harvard-study-2026 · Edit copy', 'editor'],
    '/c/harvard-study-2026/copy': ['Campaign harvard-study-2026 · Copy & specs', 'downloads'],
    '/c/harvard-study-2026/files/': ['Campaign harvard-study-2026 · Files', 'files'],
    '/c/harvard-study-2026/placements': ['Campaign harvard-study-2026 · Placements', 'placements'],
    '/c/<script>': ['Ad library', null],
    '/elsewhere': ['Ad library', null],
  };
  for (const [path, [screen, topic]] of Object.entries(cases)) {
    assert.deepEqual(route(path), { screen, topic }, path);
    if (topic) assert.ok(topics.has(topic), topic);
  }
});

test('Asset Library: own labels stored as the seven types, not private, topics named the same in the admin', () => {
  const a = profileFor('assets');
  assert.ok(!a.private);
  assert.deepEqual(a.types.map((t) => t[0]), STORED);
  const ids = a.topics.map((t) => t[0]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [id, label] of a.topics) {
    assert.match(id, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.ok(admin.includes(`${id}: '${label}'`), `admin label for ${id}`);
  }
});

test('Asset Library: the route gives a screen name and a topic', () => {
  const route = profileFor('assets').route;
  const topics = new Set(profileFor('assets').topics.map((t) => t[0]));
  const cases = {
    '/': ['Home', 'browse'],
    '/search': ['Search', 'browse'],
    '/c/logos': ['Category logos', 'browse'],
    '/collections': ['Collections', 'collections'],
    '/collections/yondr-wordmark': ['Collection yondr-wordmark', 'collections'],
    '/a/wmdarkgreen': ['Asset wmdarkgreen', 'asset'],
    '/downloads': ['My downloads', 'download'],
    '/requests': ['Requests', 'requests'],
    '/upload/': ['Upload', 'upload'],
    '/manage': ['Review & manage', 'review'],
    '/insights': ['Insights', 'insights'],
    '/people': ['People & roles', 'people'],
    '/settings': ['Settings & usage', 'settings'],
    '/a/<script>': ['Asset Library', null],
    '/elsewhere': ['Asset Library', null],
  };
  for (const [path, [screen, topic]] of Object.entries(cases)) {
    assert.deepEqual(route(path), { screen, topic }, path);
    if (topic) assert.ok(topics.has(topic), topic);
  }
});
