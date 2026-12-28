# CEF account migration (Linux, #436)

Switching the Linux desktop app from WebKitGTK to CEF left the app signed out:
the account registry (`mudrix.accounts` in local storage) lives in a different
per-engine store. The core stores never changed. This migration imports the
registry once, before the app enumerates accounts, and then never again.

## What happens

1. On Linux CEF only, at startup the frontend asks the native side whether the
   migration is already settled (`cef_migration_status`). The native commands
   accept only the main window on one of the app's own URLs, and take no paths
   or keys from the caller. A profile that already holds an account registry
   (including the empty one a logout leaves) or has verified the marker does
   not wait on this check before first render: no import can happen there, so
   the marker write runs in the background and is retried on a later launch.
   A hard 3.5 s total deadline in `cefBootstrap.ts` caps the sequential
   status+import pair (each call also keeps its own 3 s timeout), so a wedged
   invoke starts the app without the import (and retries next launch) instead of
   leaving the loading screen up forever (#437). Past the deadline nothing is
   applied this launch, so startup awaits the bootstrap outright.
2. If this CEF profile already holds an account registry, it is left untouched
   and the settled marker is written (so logging out here later cannot
   resurrect the old WebKit sign-in).
3. Otherwise the native side reads exactly one file, read-only:
   `<app data>/localstorage/tauri_localhost_0.localstorage` (WebKitGTK's store
   for `tauri://localhost`). It validates the stored accounts structurally and
   returns only an allowlist of entries — the effective accounts entry, the
   active-account pointer, and safe Mudrix preferences (including
   `::userId`-scoped keys for imported accounts). Nothing is logged, exported,
   or written to a new file; the WebKit profile is never modified, so rolling
   back to a WebKit build still signs in.
4. The frontend re-validates, writes the entries into its own local storage,
   verifies the result, and rolls its own writes back on any failure. Only a
   verified import (or the already-populated case above) sets the marker; that
   write runs in the background (3 s timeout) without delaying first render.
   Before returning anything, the native side also checks that every imported
   account's store already exists in _this_ build's store root (app data in
   release, app data/dev in debug) as a real directory containing a `.sqlite3`
   file. Stores are rooted differently per build profile, so a debug-WebKit
   registry opened by a release CEF build (and vice versa) is rejected whole:
   no credentials transferred, no fresh empty store created over the encrypted
   history, no marker — the matching build imports later. The supported
   pairing is release-to-release; a debug binary serving its bundled
   `tauri://localhost` origin also qualifies, but the Vite dev loop
   (`http://localhost:5190`) never receives migration credentials, in any
   build profile. The check is metadata-only; no store database is read.
5. The marker is `cef-account-migration.json` in the build's store root
   (atomic write, mode 0600). A malformed source sets no marker and writes
   nothing: the app starts signed out, and a later launch can retry. A marker
   that exists but is unreadable counts as settled (fail closed).
6. The main process and helpers choose a CEF profile without moving it:
   another instance may still have it open during startup. Release builds use
   `$XDG_DATA_HOME/chat.mudrix.desktop/cef`. If that directory is empty and
   `$XDG_CACHE_HOME/chat.mudrix.desktop/cef` holds an earlier profile, they
   keep using the earlier profile in place. Debug builds always use
   `$XDG_DATA_HOME/chat.mudrix.desktop/dev/cef` so the account registry stays
   with its own stores and migration marker.

### Side effects and rollback, plainly

- The legacy file is opened read-only with no checkpoint, so no database
  page changes. If it is in WAL mode with uncheckpointed frames, SQLite may
  still create/update the sibling `-shm`/`-wal` recovery files beside it to
  read them (same app-owned directory). If that is impossible, the import
  fails that launch and startup proceeds signed out.
- There is no write-back. Token refreshes made under CEF stay in CEF storage;
  rolling back to a WebKit build presents the registry as it was at import
  time, which may no longer restore a session — a fresh sign-in there is
  then required, as with any stale session. The core stores themselves are
  shared and untouched by the import either way.
- The marker blocks only the import, never a fresh sign-in. After a full
  logout in CEF (or a profile reset) the app stays signed out — the intended
  no-resurrection behavior — until the user signs in again in CEF.
- An empty registry in the legacy profile (signed out everywhere there) is
  not importable: with no marker set, a later launch retries, so signing in
  under WebKit again and relaunching CEF still imports.

Web, non-Linux, and old WebKit builds are unaffected: the commands exist only
in the Linux build, and the frontend runs the bootstrap only on Linux desktop
with a Chromium user agent.

## Validation

Synthetic tests (no real account data):

```sh
cd apps/web && node --import ./tests/register.mjs --test tests/cefImport.test.ts
# Total-deadline behaviour (over-budget pair, wedged IPC, background marker);
# also runs under plain `npm test`
cd apps/web && node --import ./tests/register.mjs --test tests/cefBootstrap.test.ts
# Rust: cargo test -p mudrix-desktop cef_migration  (covers decoding, validation,
# allowlist, marker, profile-path and store-root decisions against synthetic fixtures)
```

Manual gate still required before this is called done (needs a CEF build; not
run where this was written):

1. WebKit: sign in (synthetic/test server), quit. Hash the WebKit local-storage
   file and the core stores.
2. CEF, same XDG directories: starts signed in on the same account/server with
   no login request; the WebKit database main file is byte-identical afterwards
   (sibling `-wal`/`-shm` recovery files may be touched by SQLite, nothing else).
3. Roll back to WebKit: still signed in. Relaunch CEF: still signed in, and the
   accounts in CEF-local storage are the imported ones (settings still work).
4. In CEF: sign out fully, relaunch — stays signed out (no resurrection).
   Clear the CEF profile directory, relaunch — still signed out (marker lives
   in app data, not the profile).
5. Fresh CEF profile signs in first, then the WebKit profile is restored:
   relaunch keeps the CEF sign-in (populated profiles are never overwritten).
6. Corrupt the legacy file (synthetic copy only): CEF starts signed out, no
   marker is written, the corrupt file is unchanged, and fixing it lets the
   next launch import.
7. Store-root pairing: sign in under a _release_ WebKit build, then launch
   the release CEF build — import succeeds (gate 2). Then the mismatch case:
   a registry whose stores live only under `dev/` (debug WebKit) opened by a
   release CEF build must stay signed out, transfer nothing, write no marker,
   and create no new `mudrix-<uuid>` directory under the release root (the
   encrypted history is only reachable from the matching build).
8. Pre-existing cache profile from an earlier CEF build, with a second
   instance already running: launching again hands over to the running
   instance and the cache profile is untouched (not renamed — check inode/
   contents). With no profile anywhere, the new profile appears under the
   data directory.
9. Debug/release isolation: with a populated release CEF profile (and a
   populated legacy cache profile), launch a built debug CEF binary on
   `tauri://localhost` — it starts from its own empty `dev/cef` profile
   (signed out), creates nothing under the release primary or legacy cache
   profile, and signing in there does not change the registry the release
   build sees next launch (and vice versa). A debug-WebKit registry still
   imports into the debug CEF build exactly as before (same legacy file,
   stores checked under `dev/`).
10. Slow native answers (synthetic delay only): with the status check taking
    ~2.4 s and the import ~1.6 s — each inside its own timeout, together past
    the 3.5 s total — CEF starts signed out at 3.5 s and never switches account
    afterwards; removing the delay imports normally on the next launch.
