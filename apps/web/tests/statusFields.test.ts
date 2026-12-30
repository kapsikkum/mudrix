import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  editedStatus,
  parseCosmetics,
  parseStatusValue,
  statusToValue,
  statusWithLine,
  type ProfileStatus,
} from '../src/util/profileCosmetics.ts';

const OWN = 'io.github.kapsikkum.mudrix.status';
const OLDER = 'chat.mudrix.status';
const SHARED = 'org.matrix.msc4426.status';
const UPSTREAM = 'org.wizardchat.status';
const future = Date.now() + 3_600_000;

const lineOf = (raw: Record<string, unknown>) => {
  const status = parseCosmetics(raw).status;
  return status && [status.emoji, status.text].filter(Boolean).join(' ');
};

test('both expiry keys are read, and an expired status is hidden under either', () => {
  assert.equal(parseStatusValue({ text: 'a', expires: future })?.expiresAt, future);
  assert.equal(parseStatusValue({ text: 'a', expires_at: future })?.expiresAt, future);
  assert.equal(lineOf({ [OWN]: { text: 'a', expires: 1 } }), null);
  assert.equal(lineOf({ [OWN]: { text: 'a', expires_at: 1 } }), null);
});

test('the status is written under expires only', () => {
  const value = statusToValue({ emoji: '', text: 'a', mode: null, expiresAt: future });
  assert.deepEqual(value, { text: 'a', expires: future });
});

test('the first live status wins: Mudrix, shared, upstream', () => {
  const all = {
    [OWN]: { text: 'own' },
    [OLDER]: { text: 'older' },
    [SHARED]: { text: 'shared' },
    [UPSTREAM]: { text: 'upstream' },
  };
  assert.equal(lineOf(all), 'own');
  assert.equal(lineOf({ ...all, [OWN]: { text: 'own', expires: 1 } }), 'shared');
  assert.equal(lineOf({ ...all, [OWN]: { mode: 'dnd' } }), 'shared');
  // The older name counts only without the current one
  assert.equal(lineOf({ ...all, [OWN]: undefined }), 'older');
  assert.equal(lineOf({ [OWN]: { text: 'own', expires: 1 }, [OLDER]: { text: 'older' } }), null);
  assert.equal(
    lineOf({ ...all, [OWN]: undefined, [OLDER]: { text: 'x', expires_at: 1 } }),
    'shared'
  );
  const upstream = { [UPSTREAM]: { text: 'upstream' } };
  assert.equal(lineOf(upstream), 'upstream');
  assert.equal(lineOf({ [UPSTREAM]: { text: 'upstream', expires_at: 1 } }), null);
});

test('an own status with only an emoji counts, and the mode always comes from Mudrix', () => {
  assert.equal(lineOf({ [OWN]: { emoji: '🍜' }, [SHARED]: { text: 'shared' } }), '🍜');
  const withMode = parseCosmetics({
    [OWN]: { mode: 'dnd' },
    [UPSTREAM]: { text: 'up', mode: 'idle' },
  }).status;
  assert.equal(withMode?.text, 'up');
  assert.equal(withMode?.mode, 'dnd');
  assert.equal(withMode?.shared, true);
  assert.equal(parseCosmetics({ [UPSTREAM]: { text: 'up', mode: 'idle' } }).status?.mode, null);
});

test('a status left as it is stays marked as another client’s', () => {
  const current = parseCosmetics({ [SHARED]: { emoji: '🍜', text: 'Lunch' } }).status;
  const same = { emoji: '🍜', text: 'Lunch', mode: null, expiresAt: null } as const;
  assert.equal(editedStatus(current, same).shared, true);
  assert.equal(editedStatus(current, { ...same, mode: 'dnd' }).shared, true);
  assert.deepEqual(statusToValue(editedStatus(current, { ...same, mode: 'dnd' })), { mode: 'dnd' });
  assert.equal(editedStatus(current, { ...same, text: 'Dinner' }).shared, undefined);
  assert.equal(editedStatus(current, { ...same, expiresAt: future }).shared, undefined);
  assert.equal(editedStatus(null, same).shared, undefined);
});

test('the one-line editor keeps the mode and a clear leaves only the mode', () => {
  const current: ProfileStatus = { emoji: '🍜', text: 'Lunch', mode: 'dnd', expiresAt: null };
  const line = { text: 'Dinner', expiresAt: future };
  assert.deepEqual(statusWithLine(current, line), {
    emoji: '',
    text: 'Dinner',
    mode: 'dnd',
    expiresAt: future,
  });
  assert.deepEqual(statusToValue(statusWithLine(current, null)), { mode: 'dnd' });
  assert.equal(statusToValue(statusWithLine({ ...current, mode: null }, null)), null);
  assert.equal(statusWithLine(null, null), null);
  assert.equal(statusWithLine(null, line)?.mode, null);
});
