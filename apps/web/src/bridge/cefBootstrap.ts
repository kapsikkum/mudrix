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
 * (a genuinely empty profile) are bounded by a timeout for the same reason: a wedged
 * invoke degrades to this launch starting without the import, as a failed import
 * already does, never to a loader that never resolves.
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
  try {
    const status = await withTimeout(
      invoke<{ done: boolean }>('cef_migration_status'),
      MIGRATION_IPC_TIMEOUT_MS,
      'cef migration'
    );
    if (status.done) {
      rememberSettled();
      return;
    }
    if (cefStoragePopulated(localStorage)) {
      markDoneInBackground();
      return;
    }
    const payload = await withTimeout(
      invoke<{ entries: CefImportEntry[] }>('cef_migration_import'),
      MIGRATION_IPC_TIMEOUT_MS,
      'cef migration'
    );
    const active = applyCefImport(localStorage, payload.entries);
    if (!active) return;
    setStoredUserId(active);
    await withTimeout(invoke('cef_migration_mark_done'), MIGRATION_IPC_TIMEOUT_MS, 'cef migration')
      .then(rememberSettled)
      .catch(() => {});
  } catch (error) {
    // No marker was set by us: a later launch may retry once the source is fixed.
    // A timeout is worth a log line: it means the invoke wedged (#437), not that
    // the legacy source was missing or malformed.
    if (error instanceof Error && error.message.includes('timed out'))
      console.warn('[cef] migration check timed out; starting without it', error);
  }
}
