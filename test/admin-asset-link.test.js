// The admin's "Open the asset" link (Asset Library items) is built by a pure function between markers in
// public/admin.js; this test lifts it out and runs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/admin.js', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('/* yfb-asset:start'), src.indexOf('/* yfb-asset:end */'));
const { assetLinkOf } = new Function(body + '; return { assetLinkOf };')();

test('Asset Library items link to the asset on the host the feedback came from', () => {
  assert.equal(assetLinkOf({ project: 'assets', asset: 'smpdeckedu', url: 'https://assets.overyondrdev.com/a/smpdeckedu/sample-deck' }), 'https://assets.overyondrdev.com/a/smpdeckedu');
  assert.equal(assetLinkOf({ project: 'assets', asset: 'x1', url: 'https://staging-assets.overyondrdev.com/c/logos' }), 'https://staging-assets.overyondrdev.com/a/x1');
  assert.equal(assetLinkOf({ site: 'assets', asset: 'a b', url: 'https://assets.overyondrdev.com/' }), 'https://assets.overyondrdev.com/a/a%20b');
});

test('no link without an asset, for other tools, or from another host', () => {
  assert.equal(assetLinkOf({ project: 'assets', asset: null, url: 'https://assets.overyondrdev.com/' }), null);
  assert.equal(assetLinkOf({ project: 'ads', asset: 'ad-1', url: 'https://ads.overyondrdev.com/' }), null);
  assert.equal(assetLinkOf({ project: 'assets', asset: 'x', url: 'https://evil.example/a/x' }), null);
  assert.equal(assetLinkOf({ project: 'assets', asset: 'x', url: 'http://assets.overyondrdev.com/' }), null);
  assert.equal(assetLinkOf({ project: 'assets', asset: 'x', url: 'not a url' }), null);
});
