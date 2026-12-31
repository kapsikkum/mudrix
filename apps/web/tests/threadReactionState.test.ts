import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withOwnReaction } from '@/app/pages/client/threadReactionState';

const ME = '@me:example.org';
const reactions = [
  { key: '👍', count: 2, mine: false, senders: ['@a:example.org', '@b:example.org'] },
  { key: '🎉', count: 1, mine: true, senders: [ME] },
];

test('joins a reaction others sent', () => {
  const [thumb] = withOwnReaction(reactions, '👍', true, ME);
  assert.deepEqual(
    [thumb.count, thumb.mine, thumb.senders],
    [3, true, ['@a:example.org', '@b:example.org', ME]]
  );
});

test('adds a new reaction', () => {
  assert.deepEqual(withOwnReaction(reactions, '❤️', true, ME)[2], {
    key: '❤️',
    count: 1,
    mine: true,
    senders: [ME],
  });
});

test('drops a reaction nobody has any more', () => {
  assert.deepEqual(
    withOwnReaction(reactions, '🎉', false, ME).map((r) => r.key),
    ['👍']
  );
});

test('keeps the count when it is already that way', () => {
  assert.deepEqual(withOwnReaction(reactions, '🎉', true, ME), reactions);
});
