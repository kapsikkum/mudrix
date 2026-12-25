import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bareLink, prettifyUrl } from '../src/util/prettifyUrl.ts';

// The same cases as crates/core/src/link_label.rs: the phones shorten links with those rules
test('prettified links name the site and the start of the path', () => {
  for (const [link, label] of [
    ['https://www.example.org/', 'example.org'],
    ['https://example.org/about', 'example.org/about'],
    ['https://example.org/blog/post', 'example.org/blog/…'],
    ['https://example.org/watch?v=1', 'example.org/watch/…'],
    [
      'https://example.org/a-very-long-segment-that-goes-on',
      'example.org/a-very-long-segment-that…',
    ],
    ['https://example.org/%D0%BF%D1%80/x', 'example.org/пр/…'],
    ['https://example.org/%zz/x', 'example.org/%zz/…'],
    ['https://example.org@example.com/x', 'example.com/x'],
  ])
    assert.equal(prettifyUrl(link), label, link);
});

test('only web links are prettified, and a link is bare when its text is its address', () => {
  assert.equal(prettifyUrl('mailto:a@example.org'), null);
  assert.equal(prettifyUrl('http://[bad'), null);
  assert.equal(bareLink('Example.org/'), bareLink('https://example.org'));
  assert.notEqual(bareLink('our blog'), bareLink('https://example.org/blog'));
});
