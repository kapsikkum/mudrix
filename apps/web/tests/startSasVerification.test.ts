import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VerificationFlow, VerificationStatus } from '@mudrix/core';
import type { EmojiVerificationState } from '../src/app/store/atoms/ui.ts';
import {
  canConfirmVerification,
  startSasVerification,
  stopSasVerification,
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
  const setter: Parameters<typeof startSasVerification>[1] = (update) => {
    state = typeof update === 'function' ? update(state) : update;
  };
  const flow = (startSas?: () => Promise<void>) => {
    let emit: (status: VerificationStatus) => void = () => {};
    let cancelCount = 0;
    let startSasCount = 0;
    const request = {
      otherUserId: () => '@robin:example.org',
      watch: (listener: typeof emit) => {
        emit = listener;
        return {
          cancel() {
            cancelCount += 1;
          },
        };
      },
      startSas: async () => {
        startSasCount += 1;
        await startSas?.();
      },
      acceptSas: async () => {},
    } as unknown as VerificationFlow;
    return {
      request,
      emit: (status: VerificationStatus) => emit(status),
      cancelCount: () => cancelCount,
      startSasCount: () => startSasCount,
    };
  };
  return {
    flow,
    start: (request: VerificationFlow, incoming = false) =>
      startSasVerification(request, setter, incoming),
    get: () => state,
    confirmHere: () => (state = { ...state, phase: 'confirmed' }),
  };
}

test('confirming here is not verified until the other side confirms too', () => {
  const h = setup();
  const flow = h.flow();
  h.start(flow.request);
  flow.emit(emojis);
  assert.equal(h.get().phase, 'comparing');
  h.confirmHere();
  // The other side confirming resends the emojis, which must not ask again
  flow.emit(emojis);
  flow.emit({ state: 'confirmed' });
  assert.equal(h.get().phase, 'confirmed');
  flow.emit({ state: 'done' });
  assert.equal(h.get().phase, 'done');
});

test('a refusal after confirming here is shown, with its reason', () => {
  const h = setup();
  const flow = h.flow();
  h.start(flow.request);
  flow.emit(emojis);
  h.confirmHere();
  flow.emit({ state: 'cancelled', code: 'm.key_mismatch', reason: '', byUs: false });
  assert.equal(h.get().phase, 'cancelled');
  assert.equal(h.get().cancelCode, 'm.key_mismatch');
});

test('the three numbers are passed on when there are no emojis', () => {
  const h = setup();
  const flow = h.flow();
  h.start(flow.request);
  flow.emit(numbers);
  assert.equal(h.get().phase, 'comparing');
  assert.deepEqual(h.get().emojis, []);
  assert.deepEqual(h.get().decimals, [1234, 5678, 9012]);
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

test('an older flow cannot change a newer verification', () => {
  const h = setup();
  const older = h.flow();
  h.start(older.request);
  older.emit(emojis);

  const newer = h.flow();
  h.start(newer.request);
  assert.equal(h.get().request, newer.request);
  assert.equal(h.get().phase, 'waiting');
  assert.equal(older.cancelCount(), 1);

  older.emit(numbers);
  assert.equal(h.get().phase, 'waiting');
  assert.equal(h.get().emojis, undefined);
  older.emit({ state: 'done' });
  assert.equal(h.get().phase, 'waiting');
  older.emit({ state: 'cancelled', code: 'm.user', reason: '', byUs: false });
  assert.equal(h.get().phase, 'waiting');

  newer.emit(numbers);
  assert.equal(h.get().phase, 'comparing');
  assert.deepEqual(h.get().decimals, [1234, 5678, 9012]);
  older.emit({ state: 'done' });
  older.emit({ state: 'cancelled', code: 'm.user', reason: '', byUs: false });
  assert.equal(h.get().phase, 'comparing');
  assert.equal(h.get().request, newer.request);
});

test('a failed start from a replaced flow is ignored', async () => {
  const h = setup();
  let rejectStart: (reason: Error) => void = () => {};
  const older = h.flow(() => new Promise<void>((_, reject) => (rejectStart = reject)));
  h.start(older.request);
  older.emit({ state: 'ready' });
  assert.equal(older.startSasCount(), 1);

  const newer = h.flow();
  h.start(newer.request);
  rejectStart(new Error('gone'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.get().phase, 'waiting');
  assert.equal(h.get().request, newer.request);
});

test('the watch stops when the flow ends or the window closes', () => {
  const h = setup();
  const done = h.flow();
  h.start(done.request);
  done.emit({ state: 'done' });
  assert.equal(done.cancelCount(), 1);
  done.emit(emojis);
  assert.equal(h.get().phase, 'done');

  const cancelled = h.flow();
  h.start(cancelled.request);
  cancelled.emit({ state: 'cancelled', code: 'm.user', reason: '', byUs: false });
  assert.equal(cancelled.cancelCount(), 1);

  const tornDown = h.flow();
  const teardown = h.start(tornDown.request);
  teardown();
  assert.equal(tornDown.cancelCount(), 1);

  const closed = h.flow();
  h.start(closed.request);
  stopSasVerification();
  assert.equal(closed.cancelCount(), 1);
  closed.emit(emojis);
  assert.equal(h.get().phase, 'waiting');

  const next = h.flow();
  h.start(next.request);
  next.emit(emojis);
  assert.equal(h.get().phase, 'comparing');
  assert.equal(h.get().request, next.request);
});
