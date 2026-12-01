// The admin's "Open at this spot" link is built by a pure function between markers in public/admin.js; this test
// lifts it out and runs it on new items (with a section), old items (scroll only) and items with a pinned element.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/admin.js', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('/* yfb-spot:start'), src.indexOf('/* yfb-spot:end */'));
const { spotOf, sectionName } = new Function(body + '; return { spotOf, sectionName };')();
const at = (url) => JSON.parse(decodeURIComponent(url.split('#yfb-at=')[1]));

test('new items: the section id and selector, plus the scroll position as a fallback', () => {
  const s = spotOf({ url: 'https://v1.overyondrdev.com/?x=1#top', context: { scroll: { y: 10 } },
    section: { id: 'how', selector: 'main > section:nth-of-type(3)', heading: 'How it works', scroll: { x: 0, y: 2140 } } });
  assert.equal(s.exact, true);
  assert.ok(s.url.startsWith('https://v1.overyondrdev.com/?x=1#yfb-at='), 'the old fragment is replaced, the query kept');
  assert.deepEqual(at(s.url), { id: 'how', s: 'main > section:nth-of-type(3)', y: 2140 });
});

test('a pinned element wins over the section', () => {
  const s = spotOf({ url: 'https://ads.overyondrdev.com/a', context: { pinned: { selector: '#logo', rect: { y: 900 } } }, section: { id: 'hero' } });
  assert.deepEqual(at(s.url), { s: '#logo', y: 780 });
});

test('old items: scroll position only, or just the page', () => {
  assert.deepEqual(at(spotOf({ url: 'https://v1.overyondrdev.com/about', context: { scroll: { x: 0, y: 900 } }, section: null }).url), { y: 900 });
  assert.deepEqual(spotOf({ url: 'https://v1.overyondrdev.com/about', context: { scroll: { x: 0, y: 0 } } }), { url: 'https://v1.overyondrdev.com/about', exact: false });
  assert.deepEqual(spotOf({ url: 'https://v1.overyondrdev.com/', context: {} }), { url: 'https://v1.overyondrdev.com/', exact: false });
  assert.deepEqual(spotOf({ url: 'javascript:alert(1)', context: { scroll: { y: 5 } } }), { url: null, exact: false });
  assert.equal(spotOf({ url: 'u' }).url, null);
});

test('section names', () => {
  assert.equal(sectionName({ section: { heading: 'Pricing', index: 2, count: 5 } }), 'Pricing');
  assert.equal(sectionName({ section: { index: 2, count: 5 } }), 'Section 2 of 5');
  assert.equal(sectionName({ section: { id: 'faq' } }), '#faq');
  assert.equal(sectionName({ section: null }), '');
  assert.equal(sectionName({}), '');
});
