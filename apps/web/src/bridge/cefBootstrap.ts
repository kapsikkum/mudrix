import { invoke } from '@tauri-apps/api/core';
import { isLinuxDesktop } from './desktop';
import { applyCefImport, cefStoragePopulated, type CefImportEntry } from '@/core/cefImport';
import { setStoredUserId } from '@/const/accountStorage';

/**
 * Linux/CEF only (#436): before the app enumerates accounts or renders, ask the native
 * side whether the WebKitGTK account registry was already settled, and if not and this
 * CEF profile holds no accounts yet, import it (native validates the legacy file
 * read-only; `core/cefImport` re-validates and rolls back on failure). The native
 * durable marker is set only after a verified import, or when this profile was already
 * populated — so a later logout/reset here cannot resurrect the old sign-in. Every
 * failure is recoverable: startup proceeds exactly as it would without the import.
 */
export async function bootstrapCefAccounts(): Promise<void> {
  // Chromium's UA carries Chrome/; WebKitGTK's does not. The native commands also
  // refuse any caller that is not the main window on an app URL.
  if (!isLinuxDesktop || !/Chrome\//.test(navigator.userAgent)) return;
  try {
    const status = await invoke<{ done: boolean }>('cef_migration_status');
    if (status.done) return;
    if (cefStoragePopulated(localStorage)) {
      await invoke('cef_migration_mark_done').catch(() => {});
      return;
    }
    const payload = await invoke<{ entries: CefImportEntry[] }>('cef_migration_import');
    const active = applyCefImport(localStorage, payload.entries);
    if (!active) return;
    setStoredUserId(active);
    await invoke('cef_migration_mark_done').catch(() => {});
  } catch {
    // No marker was set by us: a later launch may retry once the source is fixed.
  }
}
