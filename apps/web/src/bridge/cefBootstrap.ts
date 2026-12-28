import { invoke } from '@tauri-apps/api/core';
import { isLinuxDesktop } from './desktop';
import {
  applyCefImport,
  cefMigrationCheckNeeded,
  CEF_SETTLED_KEY,
  cefMigrationSettled,
  cefStoragePopulated,
  type CefImportEntry,
} from '@/core/cefImport';
import { withTimeout } from '@/core/rpc/runtime';
import { setStoredUserId } from '@/const/accountStorage';

/** Native migration IPC is local and fast; anything past this is wedged, not slow (#437) */
const MIGRATION_IPC_TIMEOUT_MS = 3000;

/** Hard total for the sequential status+import pair, owned here (not raced in main). */
export const CEF_MIGRATION_TOTAL_TIMEOUT_MS = 3500;

/**
 * Linux/CEF only (#436): before the app enumerates accounts or renders, ask the native
 * side whether the WebKitGTK account registry was already settled, and if not and this
 * CEF profile holds no accounts yet, import it (native validates the legacy file
 * read-only; `core/cefImport` re-validates and rolls back on failure). The native
 * durable marker is set only after a verified import, or when this profile was already
 * populated — so a later logout/reset here cannot resurrect the old sign-in. Every
 * failure is recoverable: startup proceeds exactly as it would without the import.
 *
 * Two cases never wait on that IPC before first render (#437). A profile that already
 * verified the marker (`mudrix.cefMigrationSettled`) needs nothing. A profile that
 * already holds an account registry — every document after a sign-in, sign-out or
 * account switch, including the empty registry a logout leaves behind — can never be
 * imported into, so only the best-effort marker write remains, and it runs in the
 * background (retried on a later launch) instead of gating `createRoot`: on CEF
 * hard-navigation documents a Tauri invoke can pend indefinitely, which left the
 * loading shell up forever while an external relaunch worked. The remaining invokes
 * (a genuinely empty profile) share the total deadline below — each call bounded by
 * min(3 s, remaining) — so this resolves within budget with no account mutation
 * after it, and `main.tsx` awaits it outright. The marker after a verified import
 * is background too: the imported registry reads as populated next launch, which
 * retries the marker there, never a second import.
 */
export async function bootstrapCefAccounts(): Promise<void> {
  // Chromium's UA carries Chrome/; WebKitGTK's does not. The native commands also
  // refuse any caller that is not the main window on an app URL.
  if (!isLinuxDesktop || !/Chrome\//.test(navigator.userAgent)) return;
  const rememberSettled = () => {
    try {
      localStorage.setItem(CEF_SETTLED_KEY, '1');
    } catch {
      // The durable native marker still decides future launches.
    }
  };
  const markDoneInBackground = () => {
    void withTimeout(invoke('cef_migration_mark_done'), MIGRATION_IPC_TIMEOUT_MS, 'cef migration')
      .then(rememberSettled)
      .catch(() => {});
  };
  let checkNeeded = true;
  try {
    checkNeeded = cefMigrationCheckNeeded(localStorage);
  } catch {
    // Storage unavailable: fall through to the native check.
  }
  if (!checkNeeded) {
    try {
      if (!cefMigrationSettled(localStorage)) markDoneInBackground();
    } catch {
      // The local flag is only an optimisation; the marker is retried next launch.
    }
    return;
  }
  // One total deadline: min(3s, remaining) per call, timer race for clocks whose
  // monotonic reading lags their timers, monotonic check for a stalled event loop.
  // Past it: no invoke, no commit, no marker — the next launch retries.
  const monotonicNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const startedAt = monotonicNow();
  const remainingMs = () => CEF_MIGRATION_TOTAL_TIMEOUT_MS - (monotonicNow() - startedAt);
  const timedOut = () =>
    new Error(`cef migration timed out after ${CEF_MIGRATION_TOTAL_TIMEOUT_MS} ms`);
  let rejectDeadline: (error: Error) => void = () => {};
  const deadline = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject;
  });
  void deadline.catch(() => {});
  const deadlineTimer = setTimeout(
    () => rejectDeadline(timedOut()),
    CEF_MIGRATION_TOTAL_TIMEOUT_MS
  );
  const bounded = <T>(work: Promise<T>): Promise<T> => {
    const ms = Math.min(MIGRATION_IPC_TIMEOUT_MS, remainingMs());
    if (ms <= 0) throw timedOut();
    return Promise.race([withTimeout(work, ms, 'cef migration'), deadline]);
  };
  try {
    const status = await bounded(invoke<{ done: boolean }>('cef_migration_status'));
    if (status.done) {
      rememberSettled();
      return;
    }
    if (cefStoragePopulated(localStorage)) {
      markDoneInBackground();
      return;
    }
    if (remainingMs() <= 0) return;
    const payload = await bounded(invoke<{ entries: CefImportEntry[] }>('cef_migration_import'));
    if (remainingMs() <= 0) return;
    // Commit, in-budget and pre-render only; marker background (see doc comment).
    const active = applyCefImport(localStorage, payload.entries);
    if (!active) return;
    setStoredUserId(active);
    markDoneInBackground();
  } catch (error) {
    // No marker was set by us: a later launch may retry once the source is fixed.
    // A timeout is worth a log line: it means the invoke wedged (#437), not that
    // the legacy source was missing or malformed.
    if (error instanceof Error && error.message.includes('timed out'))
      console.warn('[cef] migration check timed out; starting without it', error);
  } finally {
    clearTimeout(deadlineTimer);
  }
}
