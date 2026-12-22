import assert from 'node:assert/strict';
import { test } from 'node:test';
import { belongsToInputMethod } from '../src/util/composition.ts';

const key = (name: string, isComposing: boolean, keyCode: number) =>
  belongsToInputMethod({ key: name, isComposing, keyCode });

test('keys that work an input method stay out of the app', () => {
  assert.equal(key('Enter', true, 13), true);
  assert.equal(key('Enter', false, 229), true);
  assert.equal(key('Escape', true, 27), true);
});

test('ordinary keys pass, and so does typing on a phone keyboard', () => {
  assert.equal(key('Enter', false, 13), false);
  assert.equal(key('Unidentified', false, 229), false);
  assert.equal(key('a', true, 65), false);
});
