import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoomRoles } from '@mudrix/core';
import { roleForLevel, roleLabel, tagColorOf } from '../src/app/features/room/roles.ts';

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key}:${JSON.stringify(options)}` : key;

const roles: RoomRoles = {
  tags: [
    { level: 100, name: 'Boss', defaultRole: null, color: '#ff0000', icon: null },
    {
      level: 50,
      name: 'Helper',
      defaultRole: null,
      color: null,
      icon: { key: '🛡', isImage: false },
    },
  ],
  hasEvent: true,
  canEdit: false,
  hasCreators: false,
  users: [
    {
      userId: '@boss:x',
      role: {
        level: 100,
        name: 'Boss',
        defaultRole: null,
        exact: true,
        color: '#ff0000',
        icon: null,
      },
    },
  ],
  defaultRole: { level: 0, name: null, defaultRole: null, exact: false, color: null, icon: null },
};

test('a level between two tags takes the lower tag without its icon', () => {
  const role = roleForLevel(roles, 75);
  assert.equal(role.name, 'Helper');
  assert.equal(role.exact, false);
  assert.equal(role.icon, null);
  assert.equal(roleLabel(role, t), 'room.members.roleAtLevel:{"role":"Helper","level":75}');
});

test('an exact level keeps its icon and plain name', () => {
  const role = roleForLevel(roles, 50);
  assert.deepEqual(role.icon, { key: '🛡', isImage: false });
  assert.equal(roleLabel(role, t), 'Helper');
});

test('a level below every tag falls back to its number', () => {
  assert.equal(roleLabel(roleForLevel(roles, 10), t), 'room.members.levelFallback:{"level":10}');
});

test('creators without a tag are founders', () => {
  assert.equal(roleLabel(roleForLevel(roles, null), t), 'room.members.founder');
});

test('tag colours only come from a room that has the event', () => {
  assert.equal(tagColorOf(roles, '@boss:x'), '#ff0000');
  assert.equal(tagColorOf(roles, '@someone:x'), undefined);
  assert.equal(tagColorOf({ ...roles, hasEvent: false }, '@boss:x'), undefined);
  assert.equal(tagColorOf(undefined, '@boss:x'), undefined);
});
