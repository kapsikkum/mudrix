import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TFunction } from 'i18next';
import type { LiveLocationView } from '@mudrix/core';
import {
  liveLocationStatus,
  openStreetMapUrl,
} from '../src/app/features/timeline/message/liveLocationText.ts';
import { computeMessagePermissions } from '../src/app/features/timeline/message/permissions.ts';
import type { EventEntry } from '../src/app/features/timeline/message/entry.ts';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key} ${String(opts.time ?? opts.count)}` : key) as unknown as TFunction;

const share = (change: Partial<LiveLocationView> = {}): LiveLocationView => ({
  eventId: '$share',
  userId: '@ash:x',
  userName: 'Ash',
  isOwn: false,
  startedAt: 0,
  until: new Date(2027, 0, 1, 14, 35).getTime(),
  ended: false,
  place: null,
  ...change,
});
const now = new Date(2027, 0, 1, 14, 0).getTime();

test('a share says until when it runs and waits for its first place', () => {
  const [until, place] = liveLocationStatus(share(), now, t, 'en-GB');
  assert.equal(until, 'timeline.liveLocation.until 14:35');
  assert.equal(place, 'timeline.liveLocation.waiting');
});

test('the age of the last place shows, and never lies in the future', () => {
  const at = (timestamp: number) =>
    liveLocationStatus(
      share({ place: { latitude: 1, longitude: 2, timestamp } }),
      now,
      t,
      'en-GB'
    )[1];
  assert.match(at(Date.now() - 5 * 60_000), /minutesAgo 5$/);
  assert.match(at(Date.now() + 60 * 60_000), /justNow$/);
});

test('a share that ends on another day says which', () => {
  const until = new Date(2027, 0, 2, 1, 0).getTime();
  const [line] = liveLocationStatus(share({ until }), now, t, 'en-GB');
  assert.match(line, /Jan|dateToday|dateYesterday/);
  assert.match(line, /01:00$/);
});

test('a share that is over says nothing more', () => {
  assert.deepEqual(liveLocationStatus(share({ ended: true }), now, t, 'en-GB'), []);
});

test('the map link holds both coordinates', () => {
  assert.equal(
    openStreetMapUrl(-33.8, 151.2),
    'https://www.openstreetmap.org/?mlat=-33.8&mlon=151.2#map=16/-33.8/151.2'
  );
});

test('a live location takes no replies', () => {
  const room = {
    canPin: true,
    canSendMessage: true,
    canReact: true,
    canRedactOwn: true,
    canRedactOthers: false,
  };
  const entry = (type: string) => ({ eventId: '$e', content: { type } }) as unknown as EventEntry;
  assert.equal(computeMessagePermissions(entry('liveLocation'), room).canReply, false);
  assert.equal(computeMessagePermissions(entry('location'), room).canReply, true);
});
