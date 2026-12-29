import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VerificationFlow, VerificationStatus } from '@mudrix/core';
import type { EmojiVerificationState } from '../src/app/store/atoms/ui.ts';
import { startSasVerification } from '../src/app/features/device/startSasVerification.ts';

const emojis = { state: 'emojis', emojis: [], decimals: [1, 2, 3] } as VerificationStatus;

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
