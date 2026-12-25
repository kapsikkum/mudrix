import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlDirection, textDirection } from '../src/util/textDirection.ts';

test('text runs the way of its first letter', () => {
  assert.equal(textDirection('Hello שלום'), 'ltr');
  assert.equal(textDirection('שלום Hello'), 'rtl');
  assert.equal(textDirection('12:30 – مرحبا'), 'rtl');
  assert.equal(textDirection('Привет'), 'ltr');
  assert.equal(textDirection('👍 123 !'), null);
});

test('tags and entities of HTML are not its text', () => {
  assert.equal(htmlDirection('<p class="a">&quot;שלום&quot;</p>'), 'rtl');
  assert.equal(htmlDirection('<b>Hi</b>'), 'ltr');
  assert.equal(htmlDirection('<br>'), null);
});
