import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_GALLERY_ITEMS,
  splitGalleries,
} from '../src/app/features/timeline/composer/galleryBatch.ts';

const item = (type: string) => ({ file: { type } });
const photos = (count: number) => Array.from({ length: count }, () => item('image/png'));

test('photos and videos share a gallery, everything else is sent on its own', () => {
  const photo = item('image/jpeg');
  const video = item('video/mp4');
  const svg = item('image/svg+xml');
  const pdf = item('application/pdf');
  const { galleries, singles } = splitGalleries([photo, pdf, video, svg]);
  assert.deepEqual(galleries, [[photo, video]]);
  assert.deepEqual(singles, [pdf, svg]);
});

test('one photo is not a gallery', () => {
  const { galleries, singles } = splitGalleries([item('image/png'), item('text/plain')]);
  assert.equal(galleries.length, 0);
  assert.equal(singles.length, 2);
});

test('a long set is split, and a single one left over is an ordinary photo', () => {
  const two = splitGalleries(photos(MAX_GALLERY_ITEMS + 2));
  assert.deepEqual(
    two.galleries.map((g) => g.length),
    [MAX_GALLERY_ITEMS, 2]
  );
  assert.equal(two.singles.length, 0);
  const one = splitGalleries(photos(MAX_GALLERY_ITEMS + 1));
  assert.equal(one.galleries.length, 1);
  assert.equal(one.singles.length, 1);
});
