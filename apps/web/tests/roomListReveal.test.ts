import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roomRowIndex, type RevealRow } from '../src/app/pages/client/roomListReveal.ts';

const dmRows: RevealRow[] = [
  { kind: 'dm', entry: { roomId: '!juno' } },
  { kind: 'archived' },
  { kind: 'dm', entry: { roomId: '!old' } },
];

const spaceRows: RevealRow[] = [
  { kind: 'header', item: { roomId: '!space' } },
  { kind: 'room', item: { roomId: '!general' } },
  { kind: 'section' },
  { kind: 'header', item: { roomId: '!sub' } },
  { kind: 'room', item: { roomId: '!deep' } },
];

const homeRows: RevealRow[] = [
  { kind: 'header' },
  { kind: 'room', entry: { roomId: '!lobby' } },
  { kind: 'archived' },
  { kind: 'dm', entry: { roomId: '!juno' } },
];

test('a direct chat is found in the Direct Messages list, archived ones included', () => {
  assert.equal(roomRowIndex('dms', dmRows, '!juno'), 0);
  assert.equal(roomRowIndex('dms', dmRows, '!old'), 2);
});

test('a room is found in a space list past the headers above it', () => {
  assert.equal(roomRowIndex('space', spaceRows, '!general'), 1);
  assert.equal(roomRowIndex('space', spaceRows, '!deep'), 4);
});

test('Home finds rooms and the direct chats listed with them', () => {
  assert.equal(roomRowIndex('home', homeRows, '!lobby'), 1);
  assert.equal(roomRowIndex('home', homeRows, '!juno'), 3);
});

test('a room missing from the list gives -1', () => {
  assert.equal(roomRowIndex('dms', dmRows, '!lobby'), -1);
  assert.equal(roomRowIndex('space', spaceRows, '!lobby'), -1);
  assert.equal(roomRowIndex('home', homeRows, '!general'), -1);
  assert.equal(roomRowIndex('home', [], '!lobby'), -1);
});

test('no open room gives -1', () => {
  assert.equal(roomRowIndex('home', homeRows, null), -1);
  assert.equal(roomRowIndex('home', homeRows, ''), -1);
});

test('a sub-space header is not a match for its own space id', () => {
  assert.equal(roomRowIndex('space', spaceRows, '!space'), -1);
  assert.equal(roomRowIndex('space', spaceRows, '!sub'), -1);
});
