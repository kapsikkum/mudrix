import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  getPermissionGroups,
  permissionGroupLabelKey,
  permissionRowLabelKey,
} from '@/app/features/room/roomsettings/permissionMatrix';
import { SPACE_SETTINGS_INDEX } from '@/app/features/room/roomsettings/searchIndex';

const en: unknown = JSON.parse(
  readFileSync(new URL('../../../packages/i18n/locales/en.json', import.meta.url), 'utf8')
);

function lookup(key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      en
    );
}

function labelKeys(isSpace: boolean): string[] {
  return getPermissionGroups(isSpace).flatMap((group) => [
    permissionGroupLabelKey(group.id, isSpace),
    ...group.rows.map((row) => permissionRowLabelKey(row.id, isSpace)),
  ]);
}

test('a space names no room in its permission labels', () => {
  const keys = labelKeys(true);
  assert.ok(keys.length > 0);
  for (const key of keys) {
    const label = lookup(key);
    assert.equal(typeof label, 'string', `${key} is missing from en.json`);
    assert.doesNotMatch(label as string, /room/i, `${key} says "${String(label)}"`);
  }
});

test('a space asks before saving without naming a room', () => {
  const message = lookup('space.settings.permissions.confirmMessage');
  assert.equal(typeof message, 'string');
  assert.doesNotMatch(message as string, /room/i);
});

test('a room keeps its own permission labels', () => {
  for (const group of getPermissionGroups(false)) {
    const groupKey = permissionGroupLabelKey(group.id, false);
    assert.equal(groupKey, `room.settings.permissions.groups.${group.id}`);
    assert.equal(typeof lookup(groupKey), 'string', `${groupKey} is missing from en.json`);
    for (const row of group.rows) {
      const rowKey = permissionRowLabelKey(row.id, false);
      assert.equal(rowKey, `room.settings.permissions.rows.${row.id}`);
      assert.equal(typeof lookup(rowKey), 'string', `${rowKey} is missing from en.json`);
    }
  }
});

test("a space's settings search finds its permissions by the labels the page shows", () => {
  const indexed = SPACE_SETTINGS_INDEX.filter(([tab]) => tab === 'permissions').map(
    ([, key]) => key
  );
  for (const key of labelKeys(true)) {
    assert.ok(indexed.includes(key), `${key} is not in the space settings search`);
  }
});
