import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractUrls } from '../src/util/extractFirstUrl.ts';
import { isGenericPreview } from '../src/util/genericPreview.ts';
import { MAX_PREVIEW_LINKS, previewLinks } from '../src/util/previewLinks.ts';

const urlsOf = (text: string) => previewLinks(extractUrls(text)).map((link) => link.url);

test('every link of a supported service gets a card', () => {
  const links = previewLinks(
    extractUrls(
      'https://x.com/wind0ws_vista/status/2137594129123045858?R5=\n\nhttps://x.com/tsingiskaani/status/2137599939085521203?AN='
    )
  );
  assert.deepEqual(
    links.map((link) => [new URL(link.url).pathname.split('/')[1], link.repeat]),
    [
      ['wind0ws_vista', false],
      ['tsingiskaani', true],
    ]
  );
});

test('an ordinary link gets one only when it comes first', () => {
  assert.deepEqual(urlsOf('https://a.example https://b.example https://x.com/jack/status/20'), [
    'https://a.example',
    'https://x.com/jack/status/20',
  ]);
  assert.deepEqual(urlsOf('https://x.com/jack/status/20 https://a.example'), [
    'https://x.com/jack/status/20',
  ]);
});

test('two spellings of one post are one card', () => {
  assert.deepEqual(
    urlsOf(
      'https://x.com/jack/status/20?s=20 https://twitter.com/jack/status/20 https://fxtwitter.com/jack/status/20 https://x.com/jack/status/20/photo/1'
    ),
    ['https://x.com/jack/status/20?s=20']
  );
});

test('different services each ask, and the number of cards is capped', () => {
  const mixed = previewLinks([
    'https://x.com/jack/status/20',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://x.com/jack/status/21',
  ]);
  assert.deepEqual(
    mixed.map((link) => link.repeat),
    [false, false, true]
  );
  const many = Array.from({ length: 12 }, (_, i) => `https://x.com/jack/status/${i + 20}`);
  assert.equal(previewLinks(many).length, MAX_PREVIEW_LINKS);
  assert.deepEqual(previewLinks([]), []);
});

test('a preview that only names the site or its login page is left out', () => {
  const generic = (title: string | null, siteName: string | null, url: string, service: 'x') =>
    isGenericPreview({ title, siteName }, url, service);
  const post = 'https://x.com/jack/status/20';
  for (const title of ['X', 'x.com', 'Twitter', 'X (formerly Twitter)', 'Log in to X', null, ' ']) {
    assert.equal(generic(title, null, post, 'x'), true, String(title));
  }
  assert.equal(
    isGenericPreview(
      { title: 'JavaScript is not available.', siteName: 'X (formerly Twitter)' },
      post,
      'x'
    ),
    true
  );
  for (const [title, url, service] of [
    ['Instagram', 'https://www.instagram.com/p/CabcDEF_123/', 'instagram'],
    ['Facebook – log in or sign up', 'https://www.facebook.com/zuck/posts/1', 'facebook'],
    ['TikTok - Make Your Day', 'https://www.tiktok.com/@a/video/6718335390845095173', 'tiktok'],
    ['Just a moment...', 'https://makerworld.com/en/models/1', 'makerworld'],
    ['Reddit - Please wait for verification', 'https://redd.it/abc123', 'reddit'],
  ] as const) {
    assert.equal(isGenericPreview({ title, siteName: null }, url, service), true, title);
  }
  for (const [title, url, service] of [
    ['jack on X: "just setting up my twttr"', post, 'x'],
    ['A cat in a box : r/aww', 'https://redd.it/abc123', 'reddit'],
    ['Colonel EH Taylor Bourbon Sign', 'https://makerworld.com/en/models/1', 'makerworld'],
    [
      'How I fixed the bug where nobody could sign in to our app for three whole days',
      'https://www.linkedin.com/posts/a',
      'linkedin',
    ],
  ] as const) {
    assert.equal(isGenericPreview({ title, siteName: null }, url, service), false, title);
  }
});
