import type { VerificationEmoji, VerificationFlow } from '@mudrix/core';
import type { SetStateAction } from 'jotai';
import type { EmojiVerificationState } from '@/app/store/atoms';

type EmojiVerificationSetter = (update: SetStateAction<EmojiVerificationState>) => void;

export type VerificationComparison =
  | { kind: 'emojis'; emojis: VerificationEmoji[] }
  | { kind: 'numbers'; numbers: [number, number, number] }
  | null;

function validDecimals(
  decimals: readonly number[] | undefined
): decimals is [number, number, number] {
  return (
    decimals !== undefined &&
    decimals.length === 3 &&
    decimals.every((n) => Number.isInteger(n) && n >= 1000 && n <= 9191)
  );
}

export function verificationComparison(
  emojis: VerificationEmoji[] | undefined,
  decimals: readonly number[] | undefined
): VerificationComparison {
  if (emojis && emojis.length > 0) return { kind: 'emojis', emojis };
  if (validDecimals(decimals)) return { kind: 'numbers', numbers: decimals };
  return null;
}

export function canConfirmVerification(
  emojis: VerificationEmoji[] | undefined,
  decimals: readonly number[] | undefined
): boolean {
  return verificationComparison(emojis, decimals) !== null;
}

let activeTeardown: (() => void) | null = null;

/** Stops the watcher of the verification the modal currently shows. */
export function stopSasVerification() {
  activeTeardown?.();
}

export function startSasVerification(
  request: VerificationFlow,
  setEmojiModal: EmojiVerificationSetter,
  incoming = false
): () => void {
  activeTeardown?.();
  let started = false;
  let accepted = false;
  let disposed = false;
  let subscription: ReturnType<VerificationFlow['watch']> | null = null;

  const cancel = (cancelCode?: string) => {
    setEmojiModal((prev) => {
      if (prev.request !== request) return prev;
      if (prev.phase === 'done' || prev.phase === 'cancelled') return prev;
      return { ...prev, phase: 'cancelled', cancelCode };
    });
  };

  const teardown = () => {
    if (disposed) return;
    disposed = true;
    subscription?.cancel();
    if (activeTeardown === teardown) activeTeardown = null;
  };
  activeTeardown = teardown;

  setEmojiModal({
    open: true,
    request,
    phase: 'waiting',
    otherUserId: request.otherUserId(),
  });

  subscription = request.watch((status) => {
    if (disposed) return;
    switch (status.state) {
      case 'ready':
        if (!started && !incoming) {
          started = true;
          request.startSas().catch(() => cancel());
        }
        return;
      case 'sasIncoming':
        if (!accepted) {
          accepted = true;
          request.acceptSas().catch(() => cancel());
        }
        return;
      case 'emojis':
        // Sent again when the other side confirms first, also while ours is on its way
        setEmojiModal((prev) => {
          if (prev.request !== request) return prev;
          if (prev.phase === 'confirmed') return prev;
          return { ...prev, phase: 'comparing', emojis: status.emojis, decimals: status.decimals };
        });
        return;
      case 'done':
        setEmojiModal((prev) => (prev.request === request ? { ...prev, phase: 'done' } : prev));
        teardown();
        return;
      case 'cancelled':
        cancel(status.code);
        teardown();
        return;
    }
  });
  if (disposed) subscription.cancel();

  return teardown;
}
