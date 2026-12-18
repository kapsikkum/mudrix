import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isEmojiOnlyText, isEmojiOnlyTextFallback } from '../src/util/emojiOnly.ts';

test('emoji-presentation emoji are emoji-only', () => {
  assert.equal(isEmojiOnlyText('😀'), true);
  assert.equal(isEmojiOnlyText('😀🚀'), true);
  assert.equal(isEmojiOnlyText('😀 🚀\n🎉'), true);
  assert.equal(isEmojiOnlyText('🫩🪉'), true);
});

test('variation selector sequences are emoji-only', () => {
  assert.equal(isEmojiOnlyText('❤️'), true);
  assert.equal(isEmojiOnlyText('☺️'), true);
  assert.equal(isEmojiOnlyText('™️'), true);
  assert.equal(isEmojiOnlyText('©️'), true);
});

test('keycaps are emoji-only but their bare characters are not', () => {
  assert.equal(isEmojiOnlyText('1️⃣'), true);
  assert.equal(isEmojiOnlyText('#️⃣'), true);
  assert.equal(isEmojiOnlyText('*️⃣'), true);
  assert.equal(isEmojiOnlyText('1⃣'), true);
  assert.equal(isEmojiOnlyText('1'), false);
  assert.equal(isEmojiOnlyText('#'), false);
  assert.equal(isEmojiOnlyText('*'), false);
  assert.equal(isEmojiOnlyText('1 2 # *'), false);
});

test('ZWJ sequences, skin tones, flags and tag sequences are emoji-only', () => {
  assert.equal(isEmojiOnlyText('👨‍👩‍👧'), true);
  assert.equal(isEmojiOnlyText('👩🏽‍💻'), true);
  assert.equal(isEmojiOnlyText('👍🏽'), true);
  assert.equal(isEmojiOnlyText('🇫🇮'), true);
  assert.equal(isEmojiOnlyText('🏴󠁧󠁢󠁳󠁣󠁴󠁿'), true);
});

test('text mixed with emoji or symbols is not emoji-only', () => {
  assert.equal(isEmojiOnlyText('hello 😀'), false);
  assert.equal(isEmojiOnlyText('😀!'), false);
  assert.equal(isEmojiOnlyText('😀 1'), false);
  assert.equal(isEmojiOnlyText('❤'), false);
  assert.equal(isEmojiOnlyText('©'), false);
  assert.equal(isEmojiOnlyText('🇫'), false);
});

test('long runs of modified emoji followed by text stay normal size', () => {
  const mixed = '👍🏽'.repeat(500) + 'x';
  assert.equal(isEmojiOnlyText(mixed), false);
  assert.equal(isEmojiOnlyTextFallback(mixed), false);
});

test('the fallback matcher agrees with the RGI_Emoji matcher', () => {
  const samples = [
    '😀',
    '😀 🚀\n🎉',
    '🫩🪉',
    '❤️',
    '☺️',
    '™️',
    '1️⃣',
    '#️⃣',
    '1⃣',
    '1',
    '#',
    '1 2',
    '👨‍👩‍👧',
    '👩🏽‍💻',
    '👍🏽',
    '☝🏽',
    '🏽',
    '🇫🇮',
    '🇫🇮🇸🇪',
    '🏴󠁧󠁢󠁳󠁣󠁴󠁿',
    '🏳️‍🌈',
    '🕵️‍♂️',
    '😶‍🌫️',
    '❤',
    '©',
    '🇫',
    'hello 😀',
    '😀!',
    '😀 1',
  ];
  for (const sample of samples) {
    assert.equal(isEmojiOnlyTextFallback(sample), isEmojiOnlyText(sample), sample);
  }
});
