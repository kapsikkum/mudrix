import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeRecentEmoji } from '../src/app/hooks/recentEmojiData.ts';

test('an entry that is only an image address becomes a picture with a short name', () => {
  assert.deepEqual(
    mergeRecentEmoji({ recent_emoji: [{ emoji: 'mxc://a/b', total: 2 }, { emoji: '👍' }] }, null),
    [
      { emoji: ':b:', label: 'b', url: 'mxc://a/b', total: 2 },
      { emoji: '👍', label: '', total: 1 },
    ]
  );
});

test('an address counts for the emoji that already has that picture', () => {
  const cat = { emoji: ':cat:', label: 'cat', url: 'mxc://a/b', total: 1 };
  for (const list of [
    [{ emoji: 'mxc://a/b', total: 3 }, cat],
    [cat, { emoji: 'mxc://a/b', total: 3 }],
  ]) {
    assert.deepEqual(mergeRecentEmoji({ recent_emoji: list }, null), [{ ...cat, total: 3 }]);
  }
});

test('an address in both lists, or on another server under the same name, shows once', () => {
  const merged = mergeRecentEmoji(
    {
      recent_emoji: [
        { emoji: 'mxc://a/b', total: 1 },
        { emoji: 'mxc://c/b', total: 1 },
      ],
    },
    { recent_emoji: [['mxc://a/b', 4]] }
  );
  assert.deepEqual(merged, [{ emoji: ':b:', label: 'b', url: 'mxc://a/b', total: 4 }]);
});

test('an address without a media id is left out', () => {
  assert.deepEqual(mergeRecentEmoji({ recent_emoji: [{ emoji: 'mxc://' }] }, null), []);
});
