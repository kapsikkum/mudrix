import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  nextUserProfileState,
  type UserProfileState,
} from '../src/app/store/atoms/userProfile.ts';

const rect = { top: 0, left: 0, width: 32, height: 32 };

function state(patch: Partial<UserProfileState>): UserProfileState {
  return { userId: '@alice:example.org', roomId: '!room:example.org', anchorRect: rect, ...patch };
}

test('opening with nothing open shows the next profile', () => {
  const next = state({});
  assert.equal(nextUserProfileState(null, next), next);
});

test('re-clicking the same user in the same room closes', () => {
  const current = state({});
  assert.equal(nextUserProfileState(current, state({})), null);
});

test('a missing room id and a null room id are the same context', () => {
  assert.equal(nextUserProfileState(state({ roomId: undefined }), state({ roomId: null })), null);
  assert.equal(nextUserProfileState(state({ roomId: null }), state({ roomId: undefined })), null);
});

test('the same user in another room replaces instead of closing', () => {
  const next = state({ roomId: '!other:example.org' });
  assert.equal(nextUserProfileState(state({}), next), next);
});

test('another user in the same room replaces instead of closing', () => {
  const next = state({ userId: '@bob:example.org' });
  assert.equal(nextUserProfileState(state({}), next), next);
});
