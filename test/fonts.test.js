// The brand fonts (Exposure, Milling; 205TF) for the admin dashboard: served from the read-only YONDR_FONTS bucket at
// /fonts/*, only to a signed-in person, only known files, same-origin only (src/yondr-fonts.js; overyondr-website-v1
// handbook 13 "Brand type"). The public widget never loads them from here: it names the families first and falls back.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { YONDR_FONT_FILES } from '../src/yondr-fonts.js';
import { FILES } from '../src/static.generated.js';
import { fakeKV, legacyDb } from './helpers.js';

const STAFF = 'cy.staff@overyondr.com';
const BASE = 'https://feedback.overyondrdev.com';
const FONT = '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2';

const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function session(email) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 3600, email, name: 'Test' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

/** A read-only R2 bucket holding the font files (four bytes each). */
function fontBucket() {
  const m = new Map(YONDR_FONT_FILES.map((f) => [f.slice(1), new Uint8Array([119, 79, 70, 50])]));
  return { async get(key) { const b = m.get(key); return b ? { size: b.byteLength, body: new Response(b).body, httpEtag: `"${b.byteLength}"` } : null; } };
}

let env;
beforeEach(() => {
  resetSchemaCache();
  env = { DB: legacyDb(), SHOTS: fakeKV(), YONDR_FONTS: fontBucket(), YONDR_AUTH_PUBLIC_JWK: JSON.stringify(pub), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
});

async function call(path, { method = 'GET', as = STAFF, origin } = {}) {
  const h = {};
  if (as) h.cookie = `yondr_session=${await session(as)}`;
  if (origin) h.origin = origin;
  return worker.fetch(new Request(BASE + path, { method, headers: h, redirect: 'manual' }), env);
}

test('signed in: a brand font, same-origin only, cached privately for good, never as an attachment', async () => {
  const res = await call(FONT, { origin: 'https://v1.overyondrdev.com' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'font/woff2');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'never offered to the pages that embed the widget');
  assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(res.headers.get('content-disposition'), null);
  assert.equal((await res.arrayBuffer()).byteLength, 4);
});

test('signed out: the sign-in redirect, never the font', async () => {
  const res = await call(FONT, { as: null });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^https:\/\/auth\.overyondrdev\.com\/login/);
});

test('unknown files, other methods and a missing bucket answer 404 (or 405)', async () => {
  assert.equal((await call('/fonts/205tf-milling-other.woff2')).status, 404);
  assert.equal((await call('/fonts/')).status, 404);
  assert.equal((await call('/brand/fonts/205tf-milling-triplex1mm-98ffbd27.woff2', { as: null })).status, 404, 'never under the public /brand/');
  assert.equal((await call(FONT, { method: 'POST' })).status, 405);
  delete env.YONDR_FONTS;
  assert.equal((await call(FONT)).status, 404);
});

test('the admin loads the shared type stylesheet first; every font it names is one the Worker serves', async () => {
  const page = await (await call('/admin')).text();
  const type = page.indexOf('<link rel="stylesheet" href="/yondr-type.css?v=');
  assert.ok(type > 0 && type < page.indexOf('<link rel="stylesheet" href="/admin.css?v='));
  const css = await call('/yondr-type.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.equal((await call('/yondr-type.css', { as: null })).status, 302, 'signed in only, like the fonts');
  const urls = [...(await css.text()).matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 10);
  for (const u of urls) assert.ok(YONDR_FONT_FILES.includes(u), u);
  // No 205TF file is bundled into the Worker (public/ is bundled): they come from R2 only.
  assert.deepEqual(Object.keys(FILES).filter((p) => /(milling|205tf|exposure)/i.test(p)), []);
});

test('the public widget names the brand families first and never loads them from this origin', async () => {
  const js = await (await call('/widget.js', { as: null })).text();
  assert.match(js, /--sans:"Yondr Milling","YFB Inter Tight"/);
  assert.match(js, /--serif:"Yondr Exposure","YFB Fraunces"/);
  assert.doesNotMatch(js, /\/fonts\/205tf/);
});
