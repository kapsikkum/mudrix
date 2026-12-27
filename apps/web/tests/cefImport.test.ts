import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyCefImport,
  CEF_SETTLED_KEY,
  cefMigrationCheckNeeded,
  cefMigrationSettled,
  cefStoragePopulated,
  type CefImportEntry,
} from '../src/core/cefImport.ts';
import { ACCOUNTS_KEY, readAccountsState, type KeyValueStore } from '../src/core/accountsState.ts';
import { STORAGE_KEY_ACTIVE_ACCOUNT } from '../src/const/storageKeys.ts';

function memory(
  initial: Record<string, string> = {},
  failOnKey?: string
): KeyValueStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (key === failOnKey) throw new Error('quota');
      data.set(key, value);
    },
    removeItem: (key) => void data.delete(key),
  };
}

const STORE = 'mudrix-123e4567-e89b-42d3-a456-426614174000';
const account = (userId: string) => ({
  session: {
    userId,
    accessToken: 'synthetic-token',
    deviceId: 'SYNTHETIC',
    homeserverUrl: 'https://example.invalid',
  },
  store: { location: STORE, passphrase: 'synthetic-passphrase' },
});

const state = (active: string | null, userIds: string[]) =>
  JSON.stringify({
    active,
    accounts: Object.fromEntries(userIds.map((id) => [id, account(id)])),
  });

const entry = (key: string, value: string): CefImportEntry => ({ key, value });

test('valid multi-account import lands, preserving the active pointer', () => {
  const raw = state('@b:x.invalid', ['@a:x.invalid', '@b:x.invalid']);
  const storage = memory();
  const active = applyCefImport(storage, [
    entry(ACCOUNTS_KEY, raw),
    entry(STORAGE_KEY_ACTIVE_ACCOUNT, '@b:x.invalid'),
    entry('wz_preferences', '{}'),
    entry('wz_custom_status::@a:x.invalid', '{}'),
    entry('wz_custom_status::@other:x.invalid', '{}'),
    entry('wz_gif_favourite_files::@a:x.invalid', 'secret-shaped'),
    entry('unrelated_key', 'dropped'),
  ]);
  assert.equal(active, '@b:x.invalid');
  assert.deepEqual(readAccountsState(storage), JSON.parse(raw));
  assert.equal(storage.data.get('wz_preferences'), '{}');
  assert.equal(storage.data.get('wz_custom_status::@a:x.invalid'), '{}');
  assert.equal(storage.data.has('wz_custom_status::@other:x.invalid'), false);
  assert.equal(storage.data.has('wz_gif_favourite_files::@a:x.invalid'), false);
  assert.equal(storage.data.has('unrelated_key'), false);
});

test('never overwrites a populated CEF profile', () => {
  const existing = state('@a:x.invalid', ['@a:x.invalid']);
  const storage = memory({ [ACCOUNTS_KEY]: existing });
  assert.equal(cefStoragePopulated(storage), true);
  assert.equal(
    applyCefImport(storage, [entry(ACCOUNTS_KEY, state('@b:x.invalid', ['@b:x.invalid']))]),
    null
  );
  assert.equal(storage.data.get(ACCOUNTS_KEY), existing);
});

test('malformed sources write nothing', () => {
  for (const bad of [
    '{not json',
    state('@gone:x.invalid', ['@a:x.invalid']),
    state('@a:x.invalid', []),
    JSON.stringify({
      active: '@a:x.invalid',
      accounts: {
        '@a:x.invalid': {
          session: { userId: '@a:x.invalid' },
          store: { location: STORE },
        },
      },
    }),
    JSON.stringify({
      active: '@a:x.invalid',
      accounts: {
        '@a:x.invalid': { ...account('@a:x.invalid'), store: { location: '../escape' } },
      },
    }),
  ]) {
    const storage = memory();
    assert.equal(applyCefImport(storage, [entry(ACCOUNTS_KEY, bad)]), null);
    assert.equal(storage.data.size, 0);
  }
});

test('a write failure rolls back to the prior storage', () => {
  const storage = memory({ wz_preferences: 'before' }, 'wz_theme');
  const active = applyCefImport(storage, [
    entry(ACCOUNTS_KEY, state('@a:x.invalid', ['@a:x.invalid'])),
    entry('wz_preferences', 'after'),
    entry('wz_theme', '{}'),
  ]);
  assert.equal(active, null);
  assert.equal(storage.data.get('wz_preferences'), 'before');
  assert.equal(storage.data.has(ACCOUNTS_KEY), false);
  assert.equal(storage.data.has(STORAGE_KEY_ACTIVE_ACCOUNT), false);
});

test('empty registry (signed out everywhere) writes nothing', () => {
  const storage = memory();
  assert.equal(
    applyCefImport(storage, [entry(ACCOUNTS_KEY, '{"active":null,"accounts":{}}')]),
    null
  );
  assert.equal(storage.data.size, 0);
});

test('allowlist mismatch: stale registry and foreign active pointer are refused', () => {
  const stale = state('@stale:x.invalid', ['@stale:x.invalid']);
  const storage = memory();
  const active = applyCefImport(storage, [
    entry(ACCOUNTS_KEY, state('@a:x.invalid', ['@a:x.invalid'])),
    entry('wizardchat.accounts', stale),
  ]);
  assert.equal(active, '@a:x.invalid');
  assert.equal(storage.data.has('wizardchat.accounts'), false);

  const mismatched = memory();
  assert.equal(
    applyCefImport(mismatched, [
      entry(ACCOUNTS_KEY, state('@a:x.invalid', ['@a:x.invalid'])),
      entry(STORAGE_KEY_ACTIVE_ACCOUNT, '@other:x.invalid'),
    ]),
    null
  );
  assert.equal(mismatched.data.size, 0);
});

test('active pointer repairs from the wz key only when consistent', () => {
  const storage = memory();
  const active = applyCefImport(storage, [
    entry(ACCOUNTS_KEY, state(null, ['@a:x.invalid'])),
    entry(STORAGE_KEY_ACTIVE_ACCOUNT, '@a:x.invalid'),
  ]);
  assert.equal(active, '@a:x.invalid');
  assert.equal(storage.data.get(STORAGE_KEY_ACTIVE_ACCOUNT), '@a:x.invalid');
});

test('settled migration marker is explicit and does not populate the account registry', () => {
  const storage = memory();
  assert.equal(cefMigrationSettled(storage), false);
  storage.setItem(CEF_SETTLED_KEY, '1');
  assert.equal(cefMigrationSettled(storage), true);
  assert.equal(cefStoragePopulated(storage), false);
  assert.match(CEF_SETTLED_KEY, /^mudrix\.cef/);
});

test('only an unverified, unpopulated profile needs the native migration check', () => {
  // A fresh profile: the check (and a possible import) must run before rendering.
  assert.equal(cefMigrationCheckNeeded(memory()), true);

  // The empty registry a logout leaves behind: no import can happen, so a
  // hard-navigation document must not gate first render on the native check (#437).
  const loggedOut = memory({ [ACCOUNTS_KEY]: '{"active":null,"accounts":{}}' });
  assert.equal(cefStoragePopulated(loggedOut), true);
  assert.equal(cefMigrationCheckNeeded(loggedOut), false);

  // A populated profile with accounts, and a settled-but-empty one, likewise skip it.
  const signedIn = memory({ [ACCOUNTS_KEY]: state('@a:x.invalid', ['@a:x.invalid']) });
  assert.equal(cefMigrationCheckNeeded(signedIn), false);
  assert.equal(cefMigrationCheckNeeded(memory({ [CEF_SETTLED_KEY]: '1' })), false);
});
