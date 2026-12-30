import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VerificationFlow, VerificationStatus } from '@mudrix/core';
import type { EmojiVerificationState } from '../src/app/store/atoms/ui.ts';
import {
  canConfirmVerification,
  startSasVerification,
  verificationComparison,
} from '../src/app/features/device/startSasVerification.ts';

const emoji = { symbol: '🐶', description: 'Dog' };
const emojis = {
  state: 'emojis',
  emojis: [emoji],
  decimals: [1234, 5678, 9012],
} as VerificationStatus;
const numbers = {
  state: 'emojis',
  emojis: [],
  decimals: [1234, 5678, 9012],
} as VerificationStatus;

function setup() {
  let state: EmojiVerificationState = { open: false, phase: 'waiting' };
  let emit: (status: VerificationStatus) => void = () => {};
  const request = {
    otherUserId: () => '@robin:example.org',
    watch: (listener: typeof emit) => {
      emit = listener;
      return { cancel() {} };
    },
    startSas: async () => {},
    acceptSas: async () => {},
  } as unknown as VerificationFlow;
  startSasVerification(request, (update) => {
    state = typeof update === 'function' ? update(state) : update;
  });
  return {
    emit: (status: VerificationStatus) => emit(status),
    get: () => state,
    confirmHere: () => (state = { ...state, phase: 'confirmed' }),
  };
}

test('confirming here is not verified until the other side confirms too', () => {
  const flow = setup();
  flow.emit(emojis);
  assert.equal(flow.get().phase, 'comparing');
  flow.confirmHere();
  // The other side confirming resends the emojis, which must not ask again
  flow.emit(emojis);
  flow.emit({ state: 'confirmed' });
  assert.equal(flow.get().phase, 'confirmed');
  flow.emit({ state: 'done' });
  assert.equal(flow.get().phase, 'done');
});

test('a refusal after confirming here is shown, with its reason', () => {
  const flow = setup();
  flow.emit(emojis);
  flow.confirmHere();
  flow.emit({ state: 'cancelled', code: 'm.key_mismatch', reason: '', byUs: false });
  assert.equal(flow.get().phase, 'cancelled');
  assert.equal(flow.get().cancelCode, 'm.key_mismatch');
});

test('the three numbers are passed on when there are no emojis', () => {
  const flow = setup();
  flow.emit(numbers);
  assert.equal(flow.get().phase, 'comparing');
  assert.deepEqual(flow.get().emojis, []);
  assert.deepEqual(flow.get().decimals, [1234, 5678, 9012]);
});

test('nothing to compare cannot be confirmed', () => {
  assert.equal(canConfirmVerification([emoji], []), true);
  assert.equal(canConfirmVerification([], [1234, 5678, 9012]), true);
  assert.equal(canConfirmVerification([], []), false);
  assert.equal(canConfirmVerification([], undefined), false);
  assert.equal(canConfirmVerification([], [1, 2, 3]), false);
  assert.equal(canConfirmVerification([], [1234, 5678]), false);
  assert.equal(canConfirmVerification([], [999, 1234, 5678]), false);
  assert.equal(canConfirmVerification([], [1234, 5678, 9192]), false);
  assert.equal(verificationComparison([], []), null);
});
