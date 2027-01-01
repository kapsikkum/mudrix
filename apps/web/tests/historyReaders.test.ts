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

test('an unknown history value falls back to the most private label', () => {
  const unknown = 'somethingNew' as HistoryReaders;
  assert.equal(historyReadersLabelKey(unknown), 'room.header.historyMembers');
  assert.equal(historyReadersIcon(unknown), 'eye-slash');
});

test('history labels do not promise encrypted messages are readable', () => {
  const en = JSON.parse(
    readFileSync(new URL('../../../packages/i18n/locales/en.json', import.meta.url), 'utf8')
  );
  const header = en.room.header;
  for (const key of ['historyAnyone', 'historyNewMembers']) {
    assert.match(header[key], /encrypted messages still need keys/i);
  }
  assert.match(header.historyMembers, /can't read earlier history/i);
});
