import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mayAutofocusUsername } from '../src/app/pages/auth/initialFocus.ts';

const base = {
  settled: false,
  hasPassword: true,
  coarsePointer: false,
  pickerOpen: false,
  focusHeldElsewhere: false,
};

test('landing on the form may focus username once', () => {
  assert.equal(mayAutofocusUsername(base), true);
});

test('never twice: a settled form leaves focus alone', () => {
  assert.equal(mayAutofocusUsername({ ...base, settled: true }), false);
});

test('#432: typing in the open server editor keeps focus in the address box', () => {
  // The username field mounts when the first keystroke makes the typed address
  // incomplete (capabilities drop out); it must not take focus from the open editor.
  assert.equal(mayAutofocusUsername({ ...base, pickerOpen: true }), false);
  assert.equal(
    mayAutofocusUsername({ ...base, pickerOpen: true, focusHeldElsewhere: true }),
    false
  );
});

test('focus held anywhere else (server box, Change button) is never taken', () => {
  assert.equal(mayAutofocusUsername({ ...base, focusHeldElsewhere: true }), false);
});

test('no password form, no autofocus; coarse pointers stay unfocused', () => {
  assert.equal(mayAutofocusUsername({ ...base, hasPassword: false }), false);
  assert.equal(mayAutofocusUsername({ ...base, coarsePointer: true }), false);
});
