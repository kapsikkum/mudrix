import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canOpenProfileFor,
  isFullUserId,
  typedProfileUserId,
} from '../src/app/pages/client/addFriendSearch.ts';

const ME = '@me:example.org';

test('typedProfileUserId accepts a full Matrix ID, trimmed', () => {
  assert.equal(typedProfileUserId('@alice:example.org', ME), '@alice:example.org');
  assert.equal(typedProfileUserId('  @alice:example.org  ', ME), '@alice:example.org');
  assert.equal(typedProfileUserId('@alice:example.org:8448', ME), '@alice:example.org:8448');
});

test('typedProfileUserId rejects names and partial IDs', () => {
  assert.equal(typedProfileUserId('alice', ME), null);
  assert.equal(typedProfileUserId('@alice', ME), null);
  assert.equal(typedProfileUserId('@alice:', ME), null);
  assert.equal(typedProfileUserId('@:example.org', ME), null);
  assert.equal(typedProfileUserId('alice:example.org', ME), null);
  assert.equal(typedProfileUserId('@alice bob:example.org', ME), null);
  assert.equal(typedProfileUserId('', ME), null);
  assert.equal(typedProfileUserId('   ', ME), null);
});

test('typedProfileUserId never resolves to ourselves', () => {
  assert.equal(typedProfileUserId(ME, ME), null);
  assert.equal(typedProfileUserId('@other:example.org', ME), '@other:example.org');
  // With no known own id yet, a well-formed ID is still usable.
  assert.equal(typedProfileUserId('@alice:example.org', null), '@alice:example.org');
  assert.equal(typedProfileUserId('@alice:example.org', undefined), '@alice:example.org');
});

test('isFullUserId covers the shared shape checks', () => {
  assert.equal(isFullUserId('@alice:example.org'), true);
  assert.equal(isFullUserId('alice'), false);
  assert.equal(isFullUserId('@alice:'), false);
  assert.equal(isFullUserId('@:example.org'), false);
  assert.equal(isFullUserId('@alice:exa mple.org'), false);
});

test('canOpenProfileFor allows others, refuses self and empty ids', () => {
  assert.equal(canOpenProfileFor('@alice:example.org', ME), true);
  assert.equal(canOpenProfileFor(ME, ME), false);
  assert.equal(canOpenProfileFor('', ME), false);
  assert.equal(canOpenProfileFor(null, ME), false);
  assert.equal(canOpenProfileFor(undefined, ME), false);
  assert.equal(canOpenProfileFor('@alice:example.org', null), true);
  assert.equal(canOpenProfileFor('@alice:example.org', undefined), true);
});
