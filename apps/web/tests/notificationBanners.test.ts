import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveNotificationBanners } from '../src/util/notificationBanners.ts';

test('desktop always shows notification banners regardless of the stored value', () => {
  assert.equal(effectiveNotificationBanners(false, true), true);
  assert.equal(effectiveNotificationBanners(true, true), true);
  assert.equal(effectiveNotificationBanners(undefined, true), true);
});

test('a browser keeps its stored banner preference', () => {
  assert.equal(effectiveNotificationBanners(true, false), true);
  assert.equal(effectiveNotificationBanners(false, false), false);
  assert.equal(effectiveNotificationBanners(undefined, false), false);
});
