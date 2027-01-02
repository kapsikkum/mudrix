import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  findGifLink,
  parseGifLink,
} from '../src/app/features/timeline/composer/gifProviders/links.ts';
import { gifShareLink } from '../src/app/features/timeline/composer/gifFavourites.ts';
import type { GifItem } from '../src/app/features/timeline/composer/gifProviders/types.ts';

const giphy = 'https://media.giphy.com/media/abc123XY/giphy.gif';
const klipy = 'https://media.klipy.com/files/funny.gif';

const item = (over: Partial<GifItem> = {}): GifItem => ({
  id: 'abc123XY',
  title: 'GIF',
  thumbUrl: giphy,
  sendUrl: giphy,
  width: 200,
  height: 150,
  provider: 'giphy',
  ...over,
});

test('a bare GIF link is still recognised on its own', () => {
  assert.deepEqual(findGifLink(giphy), {
    link: { provider: 'giphy', id: 'abc123XY' },
    url: giphy,
    bare: true,
  });
  assert.deepEqual(findGifLink(`<${giphy}>`), {
    link: { provider: 'giphy', id: 'abc123XY' },
    url: giphy,
    bare: true,
  });
});

test('one GIF link with words is found, and the words stay a normal message', () => {
  const found = findGifLink(`look at this ${giphy} please`);
  assert.deepEqual(found, {
    link: { provider: 'giphy', id: 'abc123XY' },
    url: giphy,
    bare: false,
  });
  assert.equal(parseGifLink(`look at this ${giphy} please`), null);
  assert.equal(findGifLink(`see ${klipy}.`)?.link.provider, 'klipy');
  assert.equal(findGifLink(`see ${klipy}.`)?.url, klipy);
});

test('one GIF link beside an ordinary link still becomes a GIF', () => {
  const found = findGifLink(`see https://example.org/page and ${giphy} too`);
  assert.equal(found?.link.provider, 'giphy');
  assert.equal(found?.bare, false);
});

test('messages with two GIF links or no GIF link are not embedded', () => {
  assert.equal(findGifLink(`${giphy} and ${klipy}`), null);
  assert.equal(findGifLink('just words https://example.org/nope.gif'), null);
  assert.equal(findGifLink('no links here'), null);
  assert.equal(parseGifLink('look at this https://example.org/nope'), null);
});

test('a GIF shares the same parseable link for insert and copy', () => {
  assert.equal(gifShareLink(item()), giphy);
  assert.deepEqual(parseGifLink(gifShareLink(item()) ?? ''), { provider: 'giphy', id: 'abc123XY' });
  // A provider URL the parser does not know falls back to the canonical GIPHY media link.
  const fallback = gifShareLink(item({ sendUrl: 'https://example.org/animated' }));
  assert.equal(fallback, giphy);
  assert.ok(parseGifLink(fallback ?? ''));
  assert.equal(gifShareLink(item({ provider: 'klipy', sendUrl: klipy })), klipy);
  assert.ok(parseGifLink(gifShareLink(item({ provider: 'klipy', sendUrl: klipy })) ?? ''));
});

test('homeserver favourites have no link to insert or copy', () => {
  assert.equal(
    gifShareLink(item({ sendUrl: 'mxc://example.org/abc', id: 'mxc://example.org/abc' })),
    null
  );
});
