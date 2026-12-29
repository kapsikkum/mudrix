import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filterDms,
  isDmFilterActive,
  type DmFilterContext,
  type DmFilterable,
} from '../src/app/pages/client/dmFilter.ts';

interface Entry extends DmFilterable {
  archived?: boolean;
}

const entry = (fields: Partial<Entry> & Pick<Entry, 'roomId'>): Entry => ({
  partnerId: `@${fields.roomId}:example.org`,
  partnerName: fields.roomId,
  unread: { unread: false },
  ...fields,
});

const context = (overrides: Partial<DmFilterContext> = {}): DmFilterContext => ({
  favouriteRoomIds: new Set(),
  acceptedFriendIds: new Set(),
  ...overrides,
});

const ids = (entries: readonly Entry[]): string[] => entries.map((e) => e.roomId);

test('all keeps every DM in its incoming order, and an empty query narrows nothing', () => {
  const dms = [entry({ roomId: 'b' }), entry({ roomId: 'a' }), entry({ roomId: 'c' })];
  assert.deepEqual(ids(filterDms(dms, 'all', '', context())), ['b', 'a', 'c']);
  assert.deepEqual(ids(filterDms(dms, 'all', '   ', context())), ['b', 'a', 'c']);
});

test('unread keeps unread DMs, including one only marked unread by hand', () => {
  const dms = [
    entry({ roomId: 'read' }),
    // unread:true with no mentions is the manually marked-unread shape roomUnreadState gives.
    entry({ roomId: 'manual', unread: { unread: true } }),
    entry({ roomId: 'mentioned', unread: { unread: true } }),
  ];
  assert.deepEqual(ids(filterDms(dms, 'unread', '', context())), ['manual', 'mentioned']);
});

test('friends keeps only accepted friends, matched by partner id', () => {
  const accepted = new Set(['@amy:example.org']);
  const dms = [
    entry({ roomId: 'amy', partnerId: '@amy:example.org' }),
    // Incoming/outgoing requests and strangers are never in the accepted set.
    entry({ roomId: 'sent', partnerId: '@sent:example.org' }),
    entry({ roomId: 'incoming', partnerId: '@incoming:example.org' }),
    entry({ roomId: 'orphan', partnerId: '' }),
  ];
  assert.deepEqual(ids(filterDms(dms, 'friends', '', context({ acceptedFriendIds: accepted }))), [
    'amy',
  ]);
});

test('favourites keeps only favourite rooms, matched by room id', () => {
  const dms = [entry({ roomId: 'star' }), entry({ roomId: 'plain', partnerId: '@star' })];
  assert.deepEqual(
    ids(filterDms(dms, 'favourites', '', context({ favouriteRoomIds: new Set(['star']) }))),
    ['star']
  );
});

test('search matches partner name or id, ignoring case and surrounding space', () => {
  const dms = [
    entry({ roomId: '1', partnerName: 'Zoe Zimmer', partnerId: '@zoe:example.org' }),
    entry({ roomId: '2', partnerName: 'Amy', partnerId: '@amy:example.org' }),
  ];
  assert.deepEqual(ids(filterDms(dms, 'all', '  ZIMMER ', context())), ['1']);
  assert.deepEqual(ids(filterDms(dms, 'all', '@AMY:EXAMPLE', context())), ['2']);
  assert.deepEqual(ids(filterDms(dms, 'all', 'nobody-here', context())), []);
});

test('mode and search combine: both must match', () => {
  const dms = [
    entry({ roomId: 'hit', partnerName: 'Sam', unread: { unread: true } }),
    entry({ roomId: 'read-sam', partnerName: 'Sam' }),
    entry({ roomId: 'other', partnerName: 'Jo', unread: { unread: true } }),
  ];
  assert.deepEqual(ids(filterDms(dms, 'unread', 'sam', context())), ['hit']);
});

test('filtering active and archived separately keeps the archive split', () => {
  const active = [entry({ roomId: 'live', unread: { unread: true } }), entry({ roomId: 'quiet' })];
  const archived = [
    entry({ roomId: 'old-unread', unread: { unread: true }, archived: true }),
    entry({ roomId: 'old-read', archived: true }),
  ];
  assert.deepEqual(ids(filterDms(active, 'unread', '', context())), ['live']);
  assert.deepEqual(ids(filterDms(archived, 'unread', '', context())), ['old-unread']);
});

test('merged Home keeps every room: only the DM rows are filtered', () => {
  const rooms = [{ roomId: '!room-a' }, { roomId: '!room-b' }];
  const dms = [
    entry({ roomId: 'friend-dm', partnerId: '@amy:example.org' }),
    entry({ roomId: 'stranger-dm', partnerId: '@stranger:example.org' }),
  ];
  const merged = [
    ...rooms.map((room) => room.roomId),
    ...ids(
      filterDms(dms, 'friends', '', context({ acceptedFriendIds: new Set(['@amy:example.org']) }))
    ),
  ];
  assert.deepEqual(merged, ['!room-a', '!room-b', 'friend-dm']);
});

test('only a non-default mode or a nonblank query counts as an active filter', () => {
  assert.equal(isDmFilterActive('all', ''), false);
  assert.equal(isDmFilterActive('all', '   '), false);
  assert.equal(isDmFilterActive('unread', ''), true);
  assert.equal(isDmFilterActive('all', 'zoe'), true);
});
