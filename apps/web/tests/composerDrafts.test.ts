import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from 'jotai';
import { composerDraftsAtom } from '../src/app/store/atoms/composerDrafts.ts';

const room = '!shared:example.org';
const draft = [{ type: 'paragraph' as const, children: [{ text: 'not sent yet' }] }];

test('a draft stays while its session lasts, whether or not a composer is open', () => {
  const store = createStore();
  const close = store.sub(composerDraftsAtom, () => {});
  store.get(composerDraftsAtom).set(room, draft);
  close();
  assert.equal(store.get(composerDraftsAtom).get(room), draft);
});

test('the next account does not see it in the same room', () => {
  const first = createStore();
  const second = createStore();
  first.get(composerDraftsAtom).set(room, draft);
  assert.equal(second.get(composerDraftsAtom).has(room), false);

  // A late write from the composer that is closing stays with its own account
  first.get(composerDraftsAtom).set('!late:example.org', draft);
  assert.equal(second.get(composerDraftsAtom).size, 0);
});
