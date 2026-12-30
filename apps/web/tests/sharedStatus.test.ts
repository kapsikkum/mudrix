import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCosmetics, parseSharedStatus, statusToValue } from '../src/util/profileCosmetics.ts';

const SHARED = 'org.matrix.msc4426.status';
const OWN = 'io.github.kapsikkum.mudrix.status';
const lunch = { emoji: '🍜', text: 'Lunch' };

test('the shared status shows when Mudrix has no text of its own', () => {
  const alone = parseCosmetics({ [SHARED]: lunch }).status;
  assert.deepEqual(alone, { ...lunch, mode: null, expiresAt: null, shared: true });

  const withMode = parseCosmetics({ [SHARED]: lunch, [OWN]: { mode: 'dnd' } }).status;
  assert.equal(withMode?.text, 'Lunch');
  assert.equal(withMode?.mode, 'dnd');

  assert.equal(parseCosmetics({ [SHARED]: lunch, [OWN]: { text: 'Own' } }).status?.text, 'Own');
  const expired = { text: 'Old', expires: 1 };
  assert.equal(parseCosmetics({ [SHARED]: lunch, [OWN]: expired }).status?.text, 'Lunch');
});

test('a lone emoji is stored as the text too, and a filled-in one is not shown', () => {
  const lone = parseSharedStatus({ emoji: '🍜', text: '🍜' });
  assert.deepEqual([lone?.emoji, lone?.text], ['🍜', '']);
  const filled = parseSharedStatus({ emoji: '💬', text: 'Lunch', 'org.wizardchat.no_emoji': true });
  assert.deepEqual([filled?.emoji, filled?.text], ['', 'Lunch']);
});

test('an empty or expired shared status is dropped', () => {
  assert.equal(parseSharedStatus('Lunch'), null);
  assert.equal(parseSharedStatus({ text: ' ' }), null);
  const until = { ...lunch, 'org.wizardchat.expires_at': 100 };
  assert.equal(parseSharedStatus(until, 100), null);
  assert.equal(parseSharedStatus(until, 99)?.expiresAt, 100);
});

test('only the mode of a shared status is written back', () => {
  const status = parseCosmetics({ [SHARED]: lunch }).status;
  assert.equal(statusToValue(status), null);
  assert.deepEqual(statusToValue(status && { ...status, mode: 'idle' }), { mode: 'idle' });
});
