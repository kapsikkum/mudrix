//! One-time WebKitGTK -> CEF local-storage import on Linux (#436).
//!
//! The account registry (`mudrix.accounts`, plus the active-account pointer) lives in the
//! webview's local storage, which is a different format per engine: SQLite under app data
//! for WebKitGTK (`localstorage/tauri_localhost_0.localstorage`), LevelDB inside the CEF
//! profile for Chromium. Switching engines therefore started CEF signed out even though
//! the core stores were untouched (Podman evidence: `/tmp/opencode/mudrix-cef-podman-migration/RESULTS.md`).
//!
//! Shape of the fix, Linux/CEF only (this module is not compiled elsewhere):
//!
//! - The frontend calls these commands from the main window only, before it enumerates
//!   accounts or renders. The native side re-checks that the caller is the main window
//!   on one of the app's own URLs before doing anything.
//! - `cef_migration_import` reads the exact legacy WebKit file read-only (`ItemTable`,
//!   UTF-16LE values), validates the stored accounts structurally (values stay opaque:
//!   nothing is logged, exported, or written to a new file), and returns only an
//!   allowlist of keys: the effective accounts entry, the active pointer, and safe
//!   Mudrix preferences (global keys, plus `::userId`-scoped keys for imported users).
//!   The frontend re-validates, writes them into its own (CEF) local storage, verifies,
//!   and rolls its own writes back on any failure. The WebKit profile is never modified.
//! - Before any entry is returned, every imported account's store location must
//!   already exist in the current build's store root (`crate::store_dir`: app
//!   data in release, app data/dev in debug) as a real directory containing a
//!   `*.sqlite3` file — metadata only, no store database is read. The evidence
//!   baseline mixed a debug WebKit build with a release CEF build: their roots
//!   differ, and importing there would make the core create a fresh store and
//!   lose the encrypted history. Mismatched roots (or a missing/symlinked
//!   store) are rejected whole: no credentials transferred, no marker, and the
//!   matching build can still import on a later launch. The supported pairing
//!   is therefore release-to-release; a debug binary serving its bundled
//!   `tauri://localhost` origin also qualifies, but the Vite dev loop
//!   (`http://localhost:5190`, accepted by `is_app_url` for ordinary dev
//!   commands) never does — see `trusted_caller`.
//! - A durable marker (`cef-account-migration.json` in the app data directory, written
//!   atomically with mode 0600) records that the import question is settled. It is
//!   written after a verified import, or when the CEF profile already held accounts
//!   (so a later logout there cannot resurrect the WebKit sign-in). A malformed source
//!   writes nothing and no marker: startup proceeds signed out and a later launch (after
//!   the source is fixed, or after rolling back to WebKit) can retry. A marker that
//!   exists but cannot be read or parsed counts as done (fail closed, no resurrection).
//! - The CEF profile is **never moved** by this code. `start_cef()` runs before the
//!   single-instance hand-over, so another (possibly still running, unpublished
//!   spike) instance may hold the cache profile; renaming it from under that
//!   instance would corrupt its session. A populated legacy cache profile therefore
//!   stays authoritative and untouched, and only a fresh profile (no legacy cache
//!   profile) starts in the persistent XDG data directory. `cef_cache_path` is a
//!   pure, read-only choice: the main process and every CEF helper process compute
//!   exactly the same path from the same filesystem state, with no writes.
//! - Debug builds (`debug_assertions`, e.g. a built debug binary serving
//!   `tauri://localhost`) get their own profile under `dev/cef` — mirroring the
//!   `dev` store root — and **never** read the populated release primary or legacy
//!   cache profile, so the two flavours cannot share or clobber one account
//!   registry (their core stores and migration markers already split by `dev/`).
//!   Release resolution above is unchanged for existing users. The import itself
//!   is unaffected in debug: the same read-only legacy WebKit file in app data is
//!   the source, and imported stores are still checked against this build's store
//!   root (`dev` in debug) — only the destination profile differs.
//! - Source side effects, stated plainly: the SQLite open is read-only and issues
//!   no checkpoint, so no database page or logical row changes. But if the legacy
//!   database is in WAL mode with uncheckpointed frames, SQLite may create or
//!   update the sibling `-shm`/`-wal` recovery files to read them (app-owned
//!   directory). If that is impossible the open fails and the import is simply
//!   unavailable that launch. There is no write-back: token refreshes made while
//!   running CEF stay in CEF storage, so rolling back to a WebKit build later
//!   presents the older registry as it was — signing in there may need a fresh
//!   login, exactly as a stale session would. The marker only ever blocks the
//!   import; it never blocks a fresh sign-in in CEF, including after a full
//!   logout or profile reset (which leaves the app signed out until then).

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::Manager as _;

/// The one legacy file read, exactly: WebKitGTK's local storage for `tauri://localhost`.
const LEGACY_FILE: &str = "tauri_localhost_0.localstorage";
const MARKER_FILE: &str = "cef-account-migration.json";
const MARKER_CONTENT: &str = "{\"version\":1,\"state\":\"done\"}\n";

const MAX_SOURCE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ROWS: usize = 1024;
const MAX_VALUE_BYTES: usize = 1024 * 1024;
const MAX_VALUE_CHARS: usize = 262_144;
const MAX_TOTAL_BYTES: usize = 8 * 1024 * 1024;

const ACCOUNTS_KEY: &str = "mudrix.accounts";
const UPSTREAM_ACCOUNTS_KEY: &str = "wizardchat.accounts";
const UPSTREAM_SINGLE_ACCOUNT_KEY: &str = "wizardchat.account";
const ACTIVE_ACCOUNT_KEY: &str = "wz_active_account";

/// Preference keys copied verbatim when present. Deliberately excludes anything that
/// carries key material beyond the account registry itself (e.g. encrypted-GIF file
/// descriptors) and anything not scoped to this app.
const GLOBAL_KEYS: &[&str] = &[
    ACCOUNTS_KEY,
    UPSTREAM_ACCOUNTS_KEY,
    UPSTREAM_SINGLE_ACCOUNT_KEY,
    ACTIVE_ACCOUNT_KEY,
    "wz_preferences",
    "wz_theme",
    "wz_custom_themes",
    "wz_message_layout",
    "wz_message_layout_mobile",
    "wz_language",
    "mudrix.mirrorRtl",
    "wz_last_homeserver",
    "wz_keybinds",
    "wz_sidebar_view",
    "wz_space_order",
    "wz_pinned_subspaces",
    "wz_closed_nav_categories",
    "wz_open_lobby_categories",
    "wz_members_panel",
    "wz_room_list_width",
    "wz_thread_panel_width",
    "wz_members_panel_width",
    "wz_widgets_panel_width",
    "wz_call_devices",
    "wz_spellcheck_words",
    "mudrix.updates.prereleases",
];

/// Base keys other code scopes per account as `base::userId`; only imported users qualify.
const SCOPED_PREFIXES: &[&str] = &[
    "wz_current_space",
    "wz_last_rooms",
    "wz_whats_new_seen",
    "wz_custom_status",
    "wz_presence_support",
    "wz_space_children",
    "wz_autojoin_done",
    "wz_gif_recent",
];

const ERR: &str = "cef account migration unavailable";

#[derive(Serialize)]
pub struct MigrationStatus {
    pub done: bool,
}

#[derive(Serialize)]
pub struct ImportEntry {
    pub key: String,
    pub value: String,
}

#[derive(Serialize)]
pub struct MigrationImport {
    pub entries: Vec<ImportEntry>,
}

/// The app data directory is the only base ever used: no caller-supplied path exists.
fn source_db_path(app_data: &Path) -> PathBuf {
    app_data.join("localstorage").join(LEGACY_FILE)
}

fn marker_path(store_dir: &Path) -> PathBuf {
    store_dir.join(MARKER_FILE)
}

/// Only the main window on the app's own built origin may use these commands:
/// exact label, scheme `tauri`, host `localhost`, no port — in every build,
/// including debug. Migration credentials are never exposed to the loopback
/// Vite origin (`http://localhost:5190`) that `crate::is_app_url` accepts for
/// ordinary dev commands; this Linux/CEF-only module never runs where the
/// app origin is anything else.
fn trusted_caller(label: &str, url: &tauri::Url) -> bool {
    label == crate::MAIN_WINDOW
        && url.scheme() == "tauri"
        && url.host_str() == Some("localhost")
        && url.port().is_none()
}

fn trusted_main(window: &crate::rt::WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| ERR.to_string())?;
    if trusted_caller(window.label(), &url) {
        Ok(())
    } else {
        Err(ERR.into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Marker {
    Absent,
    Done,
}

const MAX_MARKER_BYTES: u64 = 4096;

/// An existing marker that is not a bounded regular file, or cannot be read,
/// counts as done: never resurrect. Metadata is checked before any read, and the
/// read itself is capped, so a planted huge/special file costs nothing.
fn marker_state(path: &Path) -> Marker {
    use std::io::Read as _;
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Marker::Absent,
        Err(_) => return Marker::Done,
    };
    if !meta.file_type().is_file() || meta.len() > MAX_MARKER_BYTES {
        return Marker::Done;
    }
    match std::fs::File::open(path) {
        Ok(mut file) => {
            let mut buf = [0u8; 4096];
            let _ = file.read(&mut buf);
            Marker::Done
        }
        Err(_) => Marker::Done,
    }
}

static TMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Atomic replace via a fresh temp file in the same directory, then rename: a
/// crash mid-write leaves either the old marker or none, never a torn one. The
/// temp file is created with `create_new` under an unguessable-enough name
/// (pid + wall-clock nanos + counter), so a pre-planted symlink at a guessed
/// path is never truncated or followed; only a temp file we created is ever
/// unlinked, and rename replaces a symlink destination itself rather than its
/// target.
fn write_marker(path: &Path) -> Result<(), String> {
    use std::io::Write as _;
    let parent = path.parent().ok_or_else(|| ERR.to_string())?;
    std::fs::create_dir_all(parent).map_err(|_| ERR.to_string())?;
    // Refuse a symlinked/non-directory parent rather than writing through it.
    match std::fs::symlink_metadata(parent) {
        Ok(meta) if meta.file_type().is_dir() => {}
        _ => return Err(ERR.into()),
    }
    let mut created: Option<PathBuf> = None;
    for _ in 0..8 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let n = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = parent.join(format!(
            ".cef-migration-{}-{nanos}-{n}.tmp",
            std::process::id()
        ));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        match opts.open(&tmp) {
            Ok(mut file) => {
                let written = file
                    .write_all(MARKER_CONTENT.as_bytes())
                    .and_then(|()| file.sync_all());
                drop(file);
                if written.is_err() {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(ERR.into());
                }
                created = Some(tmp);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(ERR.into()),
        }
    }
    let tmp = created.ok_or_else(|| ERR.to_string())?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err(ERR.into());
    }
    #[cfg(unix)]
    if let Ok(dir) = std::fs::File::open(parent) {
        let _ = dir.sync_all();
    }
    Ok(())
}

fn app_data_dir(app: &crate::rt::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|_| ERR.to_string())
}

#[tauri::command]
pub fn cef_migration_status(
    window: crate::rt::WebviewWindow,
    app: crate::rt::AppHandle,
) -> Result<MigrationStatus, String> {
    trusted_main(&window)?;
    let dir = crate::store_dir(&app).map_err(|_| ERR.to_string())?;
    Ok(MigrationStatus {
        done: marker_state(&marker_path(&dir)) == Marker::Done,
    })
}

#[tauri::command]
pub fn cef_migration_mark_done(
    window: crate::rt::WebviewWindow,
    app: crate::rt::AppHandle,
) -> Result<(), String> {
    trusted_main(&window)?;
    let dir = crate::store_dir(&app).map_err(|_| ERR.to_string())?;
    write_marker(&marker_path(&dir))
}

/// Reads the legacy WebKit local-storage SQLite file, read-only, if it is a plain
/// regular file within bounds. Size and the 16-byte SQLite header are checked
/// before opening, and the query itself bounds key/value lengths and row count,
/// so no oversized value is ever transferred into an allocation here. The open
/// is read-only with no checkpoint (see the module doc for the WAL `-shm`/`-wal`
/// recovery files SQLite may still touch beside the source).
fn read_legacy_rows(path: &Path) -> Result<BTreeMap<String, Vec<u8>>, String> {
    use std::io::Read as _;
    let meta = std::fs::symlink_metadata(path).map_err(|_| ERR.to_string())?;
    if !meta.file_type().is_file() || meta.len() > MAX_SOURCE_BYTES {
        return Err(ERR.into());
    }
    {
        let mut header = [0u8; 16];
        let mut file = std::fs::File::open(path).map_err(|_| ERR.to_string())?;
        file.read_exact(&mut header).map_err(|_| ERR.to_string())?;
        if &header != b"SQLite format 3\0" {
            return Err(ERR.into());
        }
    }
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| ERR.to_string())?;
    conn.execute_batch("PRAGMA query_only = ON;")
        .map_err(|_| ERR.to_string())?;
    let sql = format!(
        "SELECT key, value FROM ItemTable \
         WHERE length(key) BETWEEN 1 AND 512 AND length(value) <= {MAX_VALUE_BYTES} \
         LIMIT {}",
        MAX_ROWS + 1
    );
    let mut stmt = conn.prepare(&sql).map_err(|_| ERR.to_string())?;
    let mut rows = stmt.query([]).map_err(|_| ERR.to_string())?;
    let mut out: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut total = 0usize;
    while let Some(row) = rows.next().map_err(|_| ERR.to_string())? {
        let key: String = row.get(0).map_err(|_| ERR.to_string())?;
        let value: Vec<u8> = row.get(1).map_err(|_| ERR.to_string())?;
        total += value.len();
        if out.len() >= MAX_ROWS || value.len() > MAX_VALUE_BYTES || total > MAX_TOTAL_BYTES {
            return Err(ERR.into());
        }
        if out.insert(key, value).is_some() {
            return Err(ERR.into());
        }
    }
    Ok(out)
}

/// WebKitGTK stores local-storage values as UTF-16LE blobs.
fn decode_webkit_value(bytes: &[u8]) -> Result<String, String> {
    if bytes.len() % 2 != 0 {
        return Err(ERR.into());
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    let value = String::from_utf16(&units).map_err(|_| ERR.to_string())?;
    if value.contains('\0') || value.chars().count() > MAX_VALUE_CHARS {
        return Err(ERR.into());
    }
    Ok(value)
}

fn valid_user_id(user_id: &str) -> bool {
    let Some((local, server)) = user_id.strip_prefix('@').and_then(|s| s.split_once(':')) else {
        return false;
    };
    !local.is_empty()
        && !server.is_empty()
        && !local.chars().any(|c| c.is_whitespace() || c == '@')
        && !server.chars().any(char::is_whitespace)
}

fn req_str<'a>(
    obj: &'a serde_json::Map<String, serde_json::Value>,
    key: &str,
) -> Result<&'a str, String> {
    obj.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ERR.to_string())
}

fn opt_str(obj: &serde_json::Map<String, serde_json::Value>, key: &str) -> Result<(), String> {
    match obj.get(key) {
        None | Some(serde_json::Value::Null) | Some(serde_json::Value::String(_)) => Ok(()),
        Some(_) => Err(ERR.into()),
    }
}

/// Structural check of one stored account; returns (user id, store location).
/// Field values beyond shape (tokens, passphrases) are never inspected further
/// or exposed.
fn validate_account(value: &serde_json::Value) -> Result<(String, String), String> {
    let obj = value.as_object().ok_or_else(|| ERR.to_string())?;
    let session = obj
        .get("session")
        .and_then(|v| v.as_object())
        .ok_or_else(|| ERR.to_string())?;
    let user_id = req_str(session, "userId")?;
    if !valid_user_id(user_id) {
        return Err(ERR.into());
    }
    req_str(session, "accessToken")?;
    req_str(session, "deviceId")?;
    let homeserver = req_str(session, "homeserverUrl")?;
    let url = url::Url::parse(homeserver).map_err(|_| ERR.to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
        return Err(ERR.into());
    }
    opt_str(session, "refreshToken")?;
    opt_str(session, "oauthClientId")?;
    let store = obj
        .get("store")
        .and_then(|v| v.as_object())
        .ok_or_else(|| ERR.to_string())?;
    let location = req_str(store, "location")?;
    if !crate::is_store_location(location) {
        return Err(ERR.into());
    }
    match store.get("passphrase") {
        None | Some(serde_json::Value::Null) => {}
        Some(serde_json::Value::String(p)) if !p.is_empty() => {}
        _ => return Err(ERR.into()),
    }
    Ok((user_id.to_string(), location.to_string()))
}

struct ValidatedAccounts {
    user_ids: BTreeSet<String>,
    active: String,
    store_locations: BTreeSet<String>,
}

fn validate_accounts_state(
    raw: &str,
    wz_active: Option<&str>,
) -> Result<ValidatedAccounts, String> {
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|_| ERR.to_string())?;
    let obj = value.as_object().ok_or_else(|| ERR.to_string())?;
    let accounts = obj
        .get("accounts")
        .and_then(|v| v.as_object())
        .filter(|a| !a.is_empty())
        .ok_or_else(|| ERR.to_string())?;
    let mut user_ids = BTreeSet::new();
    let mut store_locations = BTreeSet::new();
    for (key, account) in accounts {
        let (user_id, location) = validate_account(account)?;
        if user_id != *key {
            return Err(ERR.into());
        }
        user_ids.insert(key.clone());
        store_locations.insert(location);
    }
    let from_active = match obj.get("active") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(active)) if user_ids.contains(active) => {
            Some(active.clone())
        }
        Some(serde_json::Value::String(_)) => None,
        Some(_) => return Err(ERR.into()),
    };
    let from_wz = wz_active.filter(|active| user_ids.contains(*active));
    let active = from_active
        .or_else(|| from_wz.map(str::to_string))
        .ok_or_else(|| ERR.to_string())?;
    Ok(ValidatedAccounts {
        user_ids,
        active,
        store_locations,
    })
}

fn allowed_key(key: &str, user_ids: &BTreeSet<String>) -> bool {
    if GLOBAL_KEYS.contains(&key) {
        return true;
    }
    // OAuth client registrations for this app's homeservers (identifiers, not secrets;
    // the session itself carries its own).
    if key.starts_with("wz_oidc_client_id_") {
        return true;
    }
    if let Some((base, user_id)) = key.split_once("::") {
        return SCOPED_PREFIXES.contains(&base) && user_ids.contains(user_id);
    }
    if let Some(user_id) = key.strip_prefix("mudrix.userFlagSet2.") {
        return user_ids.contains(user_id);
    }
    false
}

/// Builds the exact entries the frontend may write, or fails without side
/// effects; also returns every imported account's store location so the caller
/// can verify those stores exist in the current build's store root first.
fn build_import(
    rows: &BTreeMap<String, Vec<u8>>,
) -> Result<(Vec<ImportEntry>, BTreeSet<String>), String> {
    let source_key = [
        ACCOUNTS_KEY,
        UPSTREAM_ACCOUNTS_KEY,
        UPSTREAM_SINGLE_ACCOUNT_KEY,
    ]
    .into_iter()
    .find(|key| rows.contains_key(*key))
    .ok_or_else(|| ERR.to_string())?;
    let source_raw = rows
        .get(source_key)
        .ok_or_else(|| ERR.to_string())
        .and_then(|bytes| decode_webkit_value(bytes))?;
    let wz_active = rows
        .get(ACTIVE_ACCOUNT_KEY)
        .and_then(|bytes| decode_webkit_value(bytes).ok());
    let validated = if source_key == UPSTREAM_SINGLE_ACCOUNT_KEY {
        let value: serde_json::Value =
            serde_json::from_str(&source_raw).map_err(|_| ERR.to_string())?;
        let (user_id, location) = validate_account(&value)?;
        ValidatedAccounts {
            user_ids: BTreeSet::from([user_id.clone()]),
            active: user_id,
            store_locations: BTreeSet::from([location]),
        }
    } else {
        validate_accounts_state(&source_raw, wz_active.as_deref())?
    };

    let mut entries: BTreeMap<String, String> = BTreeMap::new();
    entries.insert(source_key.to_string(), source_raw);
    entries.insert(ACTIVE_ACCOUNT_KEY.to_string(), validated.active.clone());
    for (key, bytes) in rows {
        // Exactly one registry entry is imported (the effective source); the other
        // registry keys are stale alternates, never co-imported.
        let is_registry_key = [
            ACCOUNTS_KEY,
            UPSTREAM_ACCOUNTS_KEY,
            UPSTREAM_SINGLE_ACCOUNT_KEY,
        ]
        .contains(&key.as_str());
        if key == source_key
            || key == ACTIVE_ACCOUNT_KEY
            || is_registry_key
            || !allowed_key(key, &validated.user_ids)
        {
            continue;
        }
        entries.insert(key.clone(), decode_webkit_value(bytes)?);
    }
    Ok((
        entries
            .into_iter()
            .map(|(key, value)| ImportEntry { key, value })
            .collect(),
        validated.store_locations,
    ))
}

fn import_entries(rows: &BTreeMap<String, Vec<u8>>) -> Result<Vec<ImportEntry>, String> {
    build_import(rows).map(|(entries, _locations)| entries)
}

/// Whether `location` names an existing store in `root`: a real directory
/// (never a symlink, never a traversal — re-checked here) containing at least
/// one regular, non-symlink `*.sqlite3` file. Metadata only: no store database
/// is ever opened or read by the migration (the WebKit registry file is the
/// only database read anywhere in this module). An empty or missing directory
/// means the core would create a fresh store at this root — which would lose
/// the encrypted history a registry entry points at — so it counts absent.
fn store_present(root: &Path, location: &str) -> bool {
    if !crate::is_store_location(location) {
        return false;
    }
    let dir = root.join(location);
    match std::fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_dir() => {}
        _ => return false,
    }
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return false;
    };
    for entry in entries.take(128) {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name();
        if !name.to_string_lossy().ends_with(".sqlite3") {
            continue;
        }
        if entry
            .path()
            .symlink_metadata()
            .is_ok_and(|meta| meta.file_type().is_file())
        {
            return true;
        }
    }
    false
}

fn stores_present(root: &Path, locations: &BTreeSet<String>) -> bool {
    !locations.is_empty()
        && locations
            .iter()
            .all(|location| store_present(root, location))
}

#[tauri::command]
pub fn cef_migration_import(
    window: crate::rt::WebviewWindow,
    app: crate::rt::AppHandle,
) -> Result<MigrationImport, String> {
    trusted_main(&window)?;
    let store_dir = crate::store_dir(&app).map_err(|_| ERR.to_string())?;
    if marker_state(&marker_path(&store_dir)) == Marker::Done {
        return Err(ERR.into());
    }
    let path = source_db_path(&app_data_dir(&app)?);
    let rows = read_legacy_rows(&path)?;
    let (entries, locations) = build_import(&rows)?;
    // Every imported account must already have its store in *this* build's
    // store root (`crate::store_dir`: app data, or app data/dev in debug).
    // A debug-WebKit registry imported by a release CEF (or vice versa) points
    // at stores under the other root; handing those credentials over would
    // make the core create a fresh, empty store and lose the encrypted
    // history. Reject instead: no entries leave this process, no marker is
    // set by the caller, and the matching build can still import later.
    if !stores_present(&store_dir, &locations) {
        return Err(ERR.into());
    }
    Ok(MigrationImport { entries })
}

/// Populated means a real directory (never a symlink) with at least one entry.
fn dir_populated(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_dir() => {
            std::fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_some())
        }
        _ => false,
    }
}

fn xdg_dir(var: &str, fallback_suffix: &str) -> Option<PathBuf> {
    match std::env::var_os(var) {
        Some(dir) if Path::new(&dir).is_absolute() => Some(PathBuf::from(dir)),
        _ => std::env::var_os("HOME").map(|home| Path::new(&home).join(fallback_suffix)),
    }
}

/// Picks the release CEF profile path without ever writing to the filesystem,
/// so the main process and every helper process independently compute the
/// identical answer and a second launch racing the single-instance hand-over
/// cannot rename a profile the first instance may be holding. A populated data
/// profile is authoritative; otherwise a populated legacy cache profile stays
/// in use exactly where the unpublished spike builds put it (untouched — CEF
/// itself keeps using it); only with no populated profile anywhere does a
/// fresh one start under persistent XDG data. Symlinked directories never
/// count as populated, so a planted link cannot claim either slot. Release
/// resolution only: debug builds never reach the legacy fallback (see
/// `cef_profile_path`).
pub(crate) fn resolve_cef_path(primary: &Path, legacy: Option<&Path>) -> PathBuf {
    if dir_populated(primary) {
        return primary.to_path_buf();
    }
    if let Some(legacy) = legacy.filter(|path| dir_populated(path)) {
        return legacy.to_path_buf();
    }
    primary.to_path_buf()
}

/// The CEF profile path for one build flavour, as a pure function of the app
/// data directory and the legacy cache profile (synthetic-dir tested; no
/// environment access here, no writes).
///
/// Debug builds are isolated under `dev/cef`, mirroring `crate::store_dir`:
/// the release primary and the legacy cache profile are never candidates, so
/// a debug binary can neither inherit nor overwrite the installed app's
/// account registry (the `legacy_cache` argument is ignored). Release builds
/// keep the historical resolution in `resolve_cef_path` unchanged.
fn cef_profile_path(app_data: &Path, legacy_cache: Option<&Path>, debug: bool) -> PathBuf {
    if debug {
        return app_data.join("dev").join("cef");
    }
    resolve_cef_path(&app_data.join("cef"), legacy_cache)
}

pub(crate) fn cef_cache_path() -> Option<PathBuf> {
    let app_data = xdg_dir("XDG_DATA_HOME", ".local/share")?.join("chat.mudrix.desktop");
    // The legacy cache fallback is release-only: a debug build must never
    // adopt a profile written by a release (or spike) build.
    let legacy = if cfg!(debug_assertions) {
        None
    } else {
        xdg_dir("XDG_CACHE_HOME", ".cache").map(|dir| dir.join("chat.mudrix.desktop").join("cef"))
    };
    Some(cef_profile_path(
        &app_data,
        legacy.as_deref(),
        cfg!(debug_assertions),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir() -> PathBuf {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "mudrix-cef-migration-test-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    fn utf16(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect()
    }

    const STORE: &str = "mudrix-123e4567-e89b-42d3-a456-426614174000";

    fn account(user_id: &str) -> serde_json::Value {
        serde_json::json!({
            "session": {
                "userId": user_id,
                "accessToken": "synthetic-token",
                "deviceId": "SYNTHETIC",
                "homeserverUrl": "https://example.invalid"
            },
            "store": { "location": STORE, "passphrase": "synthetic-passphrase" }
        })
    }

    fn rows(pairs: &[(&str, &str)]) -> BTreeMap<String, Vec<u8>> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), utf16(v)))
            .collect()
    }

    #[test]
    fn source_path_is_exactly_the_legacy_file() {
        let path = source_db_path(Path::new("/data/chat.mudrix.desktop"));
        assert_eq!(
            path,
            Path::new("/data/chat.mudrix.desktop/localstorage/tauri_localhost_0.localstorage")
        );
    }

    #[test]
    fn decodes_utf16le_and_rejects_malformed() {
        assert_eq!(decode_webkit_value(&utf16("héllo 😀")).unwrap(), "héllo 😀");
        assert!(decode_webkit_value(&[0x61]).is_err()); // odd length
        assert!(decode_webkit_value(&[0x00, 0xD8]).is_err()); // unpaired surrogate
        assert!(decode_webkit_value(&utf16("a\0b")).is_err()); // NUL
    }

    #[test]
    fn valid_multi_account_import_preserves_active_pointer() {
        let state = serde_json::json!({
            "active": "@b:x.invalid",
            "accounts": {
                "@a:x.invalid": account("@a:x.invalid"),
                "@b:x.invalid": account("@b:x.invalid")
            }
        })
        .to_string();
        let map = rows(&[
            (ACCOUNTS_KEY, &state),
            (ACTIVE_ACCOUNT_KEY, "@b:x.invalid"),
            ("wz_preferences", "{}"),
            ("wz_custom_status::@a:x.invalid", "{}"),
            ("wz_custom_status::@other:x.invalid", "{}"),
            ("wz_gif_favourite_files::@a:x.invalid", "secret-shaped"),
            ("unrelated_key", "dropped"),
        ]);
        let entries = import_entries(&map).expect("valid import");
        let keys: Vec<&str> = entries.iter().map(|e| e.key.as_str()).collect();
        assert!(keys.contains(&ACCOUNTS_KEY));
        assert!(keys.contains(&"wz_preferences"));
        assert!(keys.contains(&"wz_custom_status::@a:x.invalid"));
        assert!(!keys.contains(&"wz_custom_status::@other:x.invalid"));
        assert!(!keys.contains(&"wz_gif_favourite_files::@a:x.invalid"));
        assert!(!keys.contains(&"unrelated_key"));
        let active = entries
            .iter()
            .find(|e| e.key == ACTIVE_ACCOUNT_KEY)
            .unwrap();
        assert_eq!(active.value, "@b:x.invalid");
        let stored: serde_json::Value = serde_json::from_str(
            &entries
                .iter()
                .find(|e| e.key == ACCOUNTS_KEY)
                .unwrap()
                .value,
        )
        .unwrap();
        assert_eq!(stored["active"], "@b:x.invalid");
        assert_eq!(stored["accounts"].as_object().unwrap().len(), 2);
    }

    #[test]
    fn active_pointer_repairs_from_wz_key_only_when_consistent() {
        let state = serde_json::json!({
            "active": null,
            "accounts": { "@a:x.invalid": account("@a:x.invalid") }
        })
        .to_string();
        let map = rows(&[(ACCOUNTS_KEY, &state), (ACTIVE_ACCOUNT_KEY, "@a:x.invalid")]);
        let entries = import_entries(&map).expect("repairable");
        assert_eq!(
            entries
                .iter()
                .find(|e| e.key == ACTIVE_ACCOUNT_KEY)
                .unwrap()
                .value,
            "@a:x.invalid"
        );
        // Dangling active with no consistent fallback is malformed, not a migration.
        let bad = serde_json::json!({
            "active": "@gone:x.invalid",
            "accounts": { "@a:x.invalid": account("@a:x.invalid") }
        })
        .to_string();
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, &bad)])).is_err());
    }

    #[test]
    fn malformed_sources_fail() {
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, "{not json")])).is_err());
        let no_token = serde_json::json!({
            "active": "@a:x.invalid",
            "accounts": { "@a:x.invalid": { "session": { "userId": "@a:x.invalid" }, "store": { "location": STORE } } }
        })
        .to_string();
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, &no_token)])).is_err());
        let traversal = serde_json::json!({
            "active": "@a:x.invalid",
            "accounts": { "@a:x.invalid": {
                "session": account("@a:x.invalid")["session"],
                "store": { "location": "../escape" }
            } }
        })
        .to_string();
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, &traversal)])).is_err());
        let mismatch = serde_json::json!({
            "active": "@a:x.invalid",
            "accounts": { "@a:x.invalid": account("@b:x.invalid") }
        })
        .to_string();
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, &mismatch)])).is_err());
        assert!(import_entries(&rows(&[("wz_preferences", "{}")])).is_err());
    }

    #[test]
    fn legacy_single_account_imports_as_active() {
        let single = account("@a:x.invalid").to_string();
        let entries =
            import_entries(&rows(&[(UPSTREAM_SINGLE_ACCOUNT_KEY, &single)])).expect("legacy");
        assert_eq!(
            entries
                .iter()
                .find(|e| e.key == ACTIVE_ACCOUNT_KEY)
                .unwrap()
                .value,
            "@a:x.invalid"
        );
    }

    #[test]
    fn marker_roundtrip_and_corrupt_counts_as_done() {
        let dir = temp_dir();
        let path = marker_path(&dir);
        assert_eq!(marker_state(&path), Marker::Absent);
        write_marker(&path).expect("write marker");
        assert_eq!(marker_state(&path), Marker::Done);
        std::fs::write(&path, b"garbage").expect("corrupt marker");
        assert_eq!(marker_state(&path), Marker::Done);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cef_path_never_moves_and_is_deterministic() {
        let base = temp_dir();
        let primary = base.join("data/cef");
        let legacy = base.join("cache/cef");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("profile-file"), b"x").unwrap();

        // Populated legacy profile stays authoritative and byte-for-byte in place:
        // resolving twice (main process, then a helper process) agrees, creates
        // nothing, and moves nothing — safe before single-instance hand-over.
        assert_eq!(resolve_cef_path(&primary, Some(&legacy)), legacy);
        assert_eq!(resolve_cef_path(&primary, Some(&legacy)), legacy);
        assert!(legacy.join("profile-file").exists());
        assert!(!primary.exists());

        // Populated primary wins; the legacy profile is still left alone.
        std::fs::create_dir_all(&primary).unwrap();
        std::fs::write(primary.join("data-file"), b"y").unwrap();
        assert_eq!(resolve_cef_path(&primary, Some(&legacy)), primary);
        assert!(legacy.join("profile-file").exists());

        // No populated profile anywhere: fresh primary, same answer every time.
        let base2 = temp_dir();
        let primary2 = base2.join("data/cef");
        let legacy2 = base2.join("cache/cef");
        assert_eq!(resolve_cef_path(&primary2, Some(&legacy2)), primary2);
        assert_eq!(resolve_cef_path(&primary2, None), primary2);
        assert!(!primary2.exists() && !legacy2.exists());
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&base2);
    }

    #[cfg(unix)]
    #[test]
    fn cef_path_ignores_symlinked_profiles() {
        let base = temp_dir();
        let real = base.join("real");
        std::fs::create_dir_all(&real).unwrap();
        std::fs::write(real.join("f"), b"x").unwrap();
        let link = base.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let primary = base.join("data/cef");
        // A symlinked legacy dir never claims the slot; fresh primary is chosen.
        assert_eq!(resolve_cef_path(&primary, Some(&link)), primary);
        assert!(real.join("f").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn debug_profile_is_isolated_from_release_and_legacy_profiles() {
        // Both release candidate profiles populated: debug still gets its own
        // dev/cef path (a pure choice — nothing created, nothing moved), and
        // release resolution is unchanged (populated primary wins).
        let base = temp_dir();
        let app_data = base.join("data/chat.mudrix.desktop");
        let release = app_data.join("cef");
        let legacy = base.join("cache/chat.mudrix.desktop/cef");
        for dir in [&release, &legacy] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("profile-file"), b"x").unwrap();
        }
        let debug = cef_profile_path(&app_data, Some(&legacy), true);
        assert_eq!(debug, app_data.join("dev").join("cef"));
        assert!(!debug.exists());
        assert_eq!(cef_profile_path(&app_data, Some(&legacy), false), release);

        // No populated release primary: release falls back to the populated
        // legacy cache profile, debug remains isolated from both.
        let base2 = temp_dir();
        let app_data2 = base2.join("data/chat.mudrix.desktop");
        let legacy2 = base2.join("cache/chat.mudrix.desktop/cef");
        std::fs::create_dir_all(&legacy2).unwrap();
        std::fs::write(legacy2.join("profile-file"), b"x").unwrap();
        assert_eq!(cef_profile_path(&app_data2, Some(&legacy2), false), legacy2);
        assert_eq!(
            cef_profile_path(&app_data2, Some(&legacy2), true),
            app_data2.join("dev").join("cef")
        );

        // Neither release tree was touched, and no dev profile was created.
        assert!(release.join("profile-file").exists());
        assert!(legacy.join("profile-file").exists());
        assert!(legacy2.join("profile-file").exists());
        assert!(!app_data.join("dev").exists());
        assert!(!app_data2.join("dev").exists());
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&base2);
    }

    #[test]
    fn trusted_caller_requires_main_label_and_app_origin() {
        let url = |s: &str| tauri::Url::parse(s).expect("url");
        assert!(trusted_caller("main", &url("tauri://localhost/index.html")));
        assert!(!trusted_caller(
            "popout",
            &url("tauri://localhost/index.html")
        ));
        assert!(!trusted_caller(
            "main",
            &url("https://localhost/index.html")
        ));
        assert!(!trusted_caller(
            "main",
            &url("tauri://localhost.evil/index.html")
        ));
        assert!(!trusted_caller(
            "main",
            &url("tauri://localhost:5190/index.html")
        ));
        assert!(!trusted_caller(
            "main",
            &url("http://tauri.localhost/index.html")
        ));
        // Even in debug builds the Vite dev origin never receives credentials.
        assert!(!trusted_caller(
            "main",
            &url("http://localhost:5190/index.html")
        ));
    }

    #[test]
    fn store_presence_absent_vs_present_and_wrong_root() {
        let base = temp_dir();
        // Emulate the two roots: release (app data) and debug (app data/dev).
        let release_root = base.join("data");
        let debug_root = release_root.join("dev");
        let store = STORE.to_string();
        assert!(!store_present(&release_root, &store));
        assert!(!stores_present(
            &release_root,
            &BTreeSet::from([store.clone()])
        ));

        // The evidence-baseline shape: store exists only under the debug root.
        let debug_store = debug_root.join(&store);
        std::fs::create_dir_all(&debug_store).unwrap();
        assert!(!store_present(&debug_root, &store)); // empty dir: absent
        std::fs::write(debug_store.join("notes.txt"), b"x").unwrap();
        assert!(!store_present(&debug_root, &store)); // no sqlite: absent
        std::fs::write(debug_store.join("matrix-sdk-state.sqlite3"), b"").unwrap();
        assert!(store_present(&debug_root, &store)); // present in its own root
        assert!(!store_present(&release_root, &store)); // wrong root: absent

        // Present in the release root too: both roots now qualify on their own,
        // and a traversal-shaped location never qualifies anywhere.
        let release_store = release_root.join(&store);
        std::fs::create_dir_all(&release_store).unwrap();
        std::fs::write(release_store.join("matrix-sdk-crypto.sqlite3"), b"").unwrap();
        assert!(stores_present(
            &release_root,
            &BTreeSet::from([store.clone()])
        ));
        assert!(!store_present(&release_root, "../escape"));
        assert!(!stores_present(
            &release_root,
            &BTreeSet::from([
                store.clone(),
                "mudrix-123e4567-e89b-42d3-a456-426614174001".to_string()
            ])
        ));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn store_presence_rejects_symlinks() {
        let base = temp_dir();
        let root = base.join("data");
        let real_store = base.join("elsewhere");
        std::fs::create_dir_all(&real_store).unwrap();
        std::fs::write(real_store.join("matrix-sdk-state.sqlite3"), b"").unwrap();
        std::fs::create_dir_all(&root).unwrap();
        std::os::unix::fs::symlink(&real_store, root.join(STORE)).unwrap();
        assert!(!store_present(&root, STORE)); // symlinked store dir
                                               // A real dir whose only sqlite file is a symlink also counts absent.
        let real_file = base.join("real.sqlite3");
        std::fs::write(&real_file, b"").unwrap();
        let dir_store = root.join("mudrix-123e4567-e89b-42d3-a456-426614174002");
        std::fs::create_dir_all(&dir_store).unwrap();
        std::os::unix::fs::symlink(&real_file, dir_store.join("matrix-sdk-state.sqlite3")).unwrap();
        assert!(!store_present(
            &root,
            "mudrix-123e4567-e89b-42d3-a456-426614174002"
        ));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn empty_registry_after_logout_is_not_imported() {
        // Signed out everywhere in the legacy profile: an empty accounts object
        // (what logout leaves behind) must fail like any malformed source —
        // no marker is implied by this layer, and nothing is imported.
        let logged_out = r#"{"active":null,"accounts":{}}"#;
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, logged_out)])).is_err());
        let gone = r#"{"active":"@a:x.invalid","accounts":{}}"#;
        assert!(import_entries(&rows(&[(ACCOUNTS_KEY, gone)])).is_err());
    }

    #[test]
    fn allowlist_mismatch_fails_and_registries_are_exclusive() {
        let good = serde_json::json!({
            "active": "@a:x.invalid",
            "accounts": { "@a:x.invalid": account("@a:x.invalid") }
        })
        .to_string();
        // An allowlisted key whose value does not decode fails the whole import.
        let mut map = rows(&[(ACCOUNTS_KEY, &good)]);
        map.insert("wz_preferences".to_string(), vec![0x61]);
        assert!(import_entries(&map).is_err());
        // A second, stale registry must not be co-imported alongside the source.
        let stale = serde_json::json!({
            "active": "@stale:x.invalid",
            "accounts": { "@stale:x.invalid": account("@stale:x.invalid") }
        })
        .to_string();
        let map = rows(&[(ACCOUNTS_KEY, &good), (UPSTREAM_ACCOUNTS_KEY, &stale)]);
        let entries = import_entries(&map).expect("effective source only");
        let keys: Vec<&str> = entries.iter().map(|e| e.key.as_str()).collect();
        assert!(keys.contains(&ACCOUNTS_KEY));
        assert!(!keys.contains(&UPSTREAM_ACCOUNTS_KEY));
    }

    #[test]
    fn marker_symlink_and_oversize_count_as_done_and_write_never_follows() {
        let dir = temp_dir();
        // Oversized regular file: done, without trusting its contents.
        let big = dir.join("big-marker");
        std::fs::write(&big, vec![b'x'; 8192]).unwrap();
        assert_eq!(marker_state(&big), Marker::Done);
        #[cfg(unix)]
        {
            // Symlink at the marker path: done, and writing the marker replaces
            // the link itself (rename) without touching its target.
            let victim = dir.join("victim");
            std::fs::write(&victim, b"keep me").unwrap();
            let link = dir.join("link-marker");
            std::os::unix::fs::symlink(&victim, &link).unwrap();
            assert_eq!(marker_state(&link), Marker::Done);
            write_marker(&link).expect("write marker over symlink");
            assert_eq!(std::fs::read(&victim).unwrap(), b"keep me");
            assert!(!std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(marker_state(&link), Marker::Done);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_rows_roundtrip_and_bounds() {
        let dir = temp_dir();
        let path = dir.join("tauri_localhost_0.localstorage");
        {
            let conn = rusqlite::Connection::open(&path).expect("create db");
            conn.execute(
                "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL)",
                [],
            )
            .unwrap();
            let mut stmt = conn
                .prepare("INSERT INTO ItemTable (key, value) VALUES (?1, ?2)")
                .unwrap();
            stmt.execute(rusqlite::params!["wz_preferences", utf16("{}")])
                .unwrap();
            stmt.execute(rusqlite::params![
                "wz_oversized",
                vec![0u8; MAX_VALUE_BYTES + 1]
            ])
            .unwrap();
        }
        let read = read_legacy_rows(&path).expect("read synthetic db");
        assert_eq!(read.get("wz_preferences"), Some(&utf16("{}")));
        // Oversized values are bounded out by the query, never allocated here.
        assert!(!read.contains_key("wz_oversized"));
        // Not a database at all, and a missing file, both fail closed.
        let bogus = dir.join("bogus");
        std::fs::write(&bogus, b"not sqlite at all.....").unwrap();
        assert!(read_legacy_rows(&bogus).is_err());
        assert!(read_legacy_rows(&dir.join("missing")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
