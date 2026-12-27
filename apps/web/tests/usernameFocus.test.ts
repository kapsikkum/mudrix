import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  usernameFocusIntent,
  type UsernameFocusState,
} from '../src/app/pages/auth/usernameFocus.ts';

const ready: UsernameFocusState = {
  formReady: true,
  editorOpen: false,
  editorUsed: false,
  coarsePointer: false,
  enterPending: false,
  initialGiven: false,
};

test('the first natural appearance of the form focuses the identifier on a desktop', () => {
  assert.equal(usernameFocusIntent(ready), 'initial');
});

test('a remount while the server editor is open never steals focus from the address box', () => {
  // Typing the first character of a new address can flip the checking state and remount
  // the fields; the rest of the address must keep landing in the server input.
  assert.equal(usernameFocusIntent({ ...ready, editorOpen: true }), null);
  assert.equal(usernameFocusIntent({ ...ready, editorOpen: true, editorUsed: true }), null);
  assert.equal(usernameFocusIntent({ ...ready, editorOpen: true, enterPending: true }), null);
});

test('after the editor was used, a late-arriving form does not steal focus (Done)', () => {
  assert.equal(usernameFocusIntent({ ...ready, editorUsed: true }), null);
});

test('Enter in the address box still moves focus, even on touch devices', () => {
  assert.equal(usernameFocusIntent({ ...ready, editorUsed: true, enterPending: true }), 'enter');
  assert.equal(usernameFocusIntent({ ...ready, coarsePointer: true, enterPending: true }), 'enter');
});

test('touch devices get no initial autofocus, and it is given only once', () => {
  assert.equal(usernameFocusIntent({ ...ready, coarsePointer: true }), null);
  assert.equal(usernameFocusIntent({ ...ready, initialGiven: true }), null);
});

test('nothing focuses while the form is not there', () => {
  assert.equal(usernameFocusIntent({ ...ready, formReady: false }), null);
  assert.equal(usernameFocusIntent({ ...ready, formReady: false, enterPending: true }), null);
});
