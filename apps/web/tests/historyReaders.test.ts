import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { HistoryReaders } from '@mudrix/core';
import {
  historyReadersIcon,
  historyReadersLabelKey,
} from '../src/app/features/timeline/historyReaders.ts';

test('history readers map to their icon and label', () => {
  assert.equal(historyReadersLabelKey('anyone'), 'room.header.historyAnyone');
  assert.equal(historyReadersLabelKey('newMembers'), 'room.header.historyNewMembers');
  assert.equal(historyReadersLabelKey('members'), 'room.header.historyMembers');
  assert.equal(historyReadersIcon('anyone'), 'eye');
  assert.equal(historyReadersIcon('newMembers'), 'clock-counter-clockwise');
  assert.equal(historyReadersIcon('members'), 'eye-slash');
});

test('an unknown history value falls back to the shared Matrix default', () => {
  const unknown = 'somethingNew' as HistoryReaders;
  assert.equal(historyReadersLabelKey(unknown), 'room.header.historyNewMembers');
  assert.equal(historyReadersIcon(unknown), 'clock-counter-clockwise');
});

test('history labels describe the policy at send time without promising encrypted history', () => {
  const en = JSON.parse(
    readFileSync(new URL('../../../packages/i18n/locales/en.json', import.meta.url), 'utf8')
  );
  const header = en.room.header;
  for (const key of ['historyAnyone', 'historyNewMembers', 'historyMembers']) {
    assert.match(header[key], /messages sent with this setting/i);
    assert.match(header[key], /earlier messages keep their setting/i);
    assert.match(header[key], /encrypted messages still need keys/i);
  }
  assert.match(header.historyMembers, /invite or join/i);
  assert.doesNotMatch(header.historyMembers, /can't read earlier history/i);
});

test('history chip labels are concise while the full explanation stays available', () => {
  const en = JSON.parse(
    readFileSync(new URL('../../../packages/i18n/locales/en.json', import.meta.url), 'utf8')
  );
  const header = en.room.header;
  assert.equal(header.historyNewMembersShort, 'New members see history');
  assert.equal(header.historyAnyoneShort, 'Anyone can read history');
  assert.equal(header.historyMembersShort, 'Members see history after joining');
  for (const key of ['historyAnyone', 'historyNewMembers', 'historyMembers']) {
    assert.ok(header[`${key}Short`].length < header[key].length);
    assert.doesNotMatch(header[`${key}Short`], /;/);
  }
});
