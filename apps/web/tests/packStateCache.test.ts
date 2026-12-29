import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySavedState,
  cachedStateEvents,
  expireStateEvents,
  knownStateEvents,
  type StateEntry,
} from '../src/app/hooks/packStateCache.ts';

const ROOM = '!a:example.org';
const TYPES = ['im.ponies.room_emotes', 'm.room.image_pack'];
const entry = (key: string, type = TYPES[0]): StateEntry => [type, key, { pack: { name: key } }];

function server(answer: () => Promise<StateEntry[]>) {
  const asked: string[] = [];
  return {
    asked,
    stateEventsOfTypes: (roomId: string) => {
      asked.push(roomId);
      return answer();
    },
  };
}

const keys = (events: StateEntry[] | undefined) => events?.map(([, key]) => key);

test('a saved pack shows without asking the server again', async () => {
  const client = server(async () => [entry('old')]);
  await cachedStateEvents(client, ROOM, TYPES);
  applySavedState(client, ROOM, 'new', { pack: {} }, TYPES);
  assert.deepEqual(keys(await cachedStateEvents(client, ROOM, TYPES)), ['old', 'new', 'new']);
  assert.equal(client.asked.length, 1);
});

test('a read that began before the save does not hold the saved pack back', async () => {
  let answer = async () => [entry('old')];
  const client = server(() => answer());
  await cachedStateEvents(client, ROOM, TYPES);
  expireStateEvents(client, { roomId: ROOM });
  let finish: (events: StateEntry[]) => void = () => {};
  answer = () => new Promise((resolve) => (finish = resolve));
  const slow = cachedStateEvents(client, ROOM, TYPES);
  applySavedState(client, ROOM, 'new', { pack: {} }, TYPES);
  assert.ok(keys(await cachedStateEvents(client, ROOM, TYPES))?.includes('new'));
  finish([entry('old')]);
  await slow;
  assert.ok(keys(knownStateEvents(client, ROOM, TYPES))?.includes('new'));
});

test('saving a pack again replaces it', async () => {
  const client = server(async () => [entry('a'), entry('a', TYPES[1])]);
  await cachedStateEvents(client, ROOM, TYPES);
  applySavedState(client, ROOM, 'a', { images: {} }, TYPES);
  assert.deepEqual(await cachedStateEvents(client, ROOM, TYPES), [
    [TYPES[0], 'a', { images: {} }],
    [TYPES[1], 'a', { images: {} }],
  ]);
});

test('only the room that changed is read again', async () => {
  const client = server(async () => [entry('a')]);
  await cachedStateEvents(client, ROOM, TYPES);
  await cachedStateEvents(client, '!b:example.org', TYPES);
  assert.equal(expireStateEvents(client, { roomId: ROOM }), true);
  await cachedStateEvents(client, ROOM, TYPES);
  await cachedStateEvents(client, '!b:example.org', TYPES);
  assert.deepEqual(client.asked, [ROOM, '!b:example.org', ROOM]);
});

test('a recent read is not old enough to refresh', async () => {
  const client = server(async () => []);
  await cachedStateEvents(client, ROOM, TYPES);
  assert.equal(expireStateEvents(client, { olderThanMs: 30_000 }), false);
});

test('a failed read keeps the packs already known, and is tried again', async () => {
  let fail = false;
  const client = server(async () => {
    if (fail) throw new Error('offline');
    return [entry('a')];
  });
  await cachedStateEvents(client, ROOM, TYPES);
  fail = true;
  expireStateEvents(client);
  assert.deepEqual(keys(await cachedStateEvents(client, ROOM, TYPES)), ['a']);
  await cachedStateEvents(client, ROOM, TYPES);
  assert.equal(client.asked.length, 3);
});

test('a first read that fails reports it', async () => {
  const client = server(async () => {
    throw new Error('offline');
  });
  await assert.rejects(cachedStateEvents(client, ROOM, TYPES), /offline/);
});
