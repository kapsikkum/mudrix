import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractFirstUrl } from '../src/util/extractFirstUrl.ts';
import { findUrls, linkifyParts } from '../src/util/findUrls.ts';

const urls = (text: string) => findUrls(text).map((found) => found.url);

test('a sentence keeps its own punctuation', () => {
  assert.deepEqual(urls('See https://example.org/a. And https://example.org/b, or https://c.d!'), [
    'https://example.org/a',
    'https://example.org/b',
    'https://c.d',
  ]);
  assert.deepEqual(urls('Really https://example.org/?q=1?!'), ['https://example.org/?q=1']);
});

test('brackets inside a link stay, brackets around it do not', () => {
  assert.deepEqual(urls('https://en.wikipedia.org/wiki/Mud_(disambiguation)'), [
    'https://en.wikipedia.org/wiki/Mud_(disambiguation)',
  ]);
  assert.deepEqual(urls('(see https://en.wikipedia.org/wiki/Mud_(film)).'), [
    'https://en.wikipedia.org/wiki/Mud_(film)',
  ]);
  assert.deepEqual(urls('(https://example.org)'), ['https://example.org']);
  assert.deepEqual(urls('[https://example.org/a]'), ['https://example.org/a']);
});

test('offsets point at the link in the text', () => {
  const text = 'go to https://example.org/a.';
  const [found] = findUrls(text);
  assert.equal(text.slice(found.start, found.end), found.url);
});

test('only http and https count, and a bare scheme is not a link', () => {
  assert.deepEqual(urls('javascript:alert(1) ftp://a.b https:// x'), []);
});

test('the first previewable link skips matrix.to', () => {
  assert.equal(
    extractFirstUrl('https://matrix.to/#/@a:b.c https://example.org/x_(y).'),
    'https://example.org/x_(y)'
  );
  assert.equal(extractFirstUrl('nothing here'), null);
});

test('profile text is split around the same links', () => {
  assert.deepEqual(linkifyParts('me: https://example.org/a.'), [
    { type: 'text', text: 'me: ' },
    { type: 'link', text: 'https://example.org/a', href: 'https://example.org/a' },
    { type: 'text', text: '.' },
  ]);
});
