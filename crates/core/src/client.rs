use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use matrix_sdk::{
    authentication::{
        matrix::MatrixSession,
        oauth::{ClientId, OAuthSession, UserSession},
        SessionTokens,
    },
    config::RequestConfig,
    cross_process_lock::CrossProcessLockConfig,
    encryption::{BackupDownloadStrategy, EncryptionSettings},
    media::{MediaFormat, MediaRequestParameters, MediaThumbnailSettings},
    ruma::{
        api::client::media::get_content_thumbnail::v3::Method,
        events::{
            push_rules::PushRulesEventContent, room::MediaSource, GlobalAccountDataEventType,
        },
        OwnedDeviceId, OwnedMxcUri, OwnedRoomId, OwnedUserId, TransactionId, UInt,
    },
    store::RoomLoadSettings,
    Client, ClientBuilder, SessionMeta, ThreadingSupport,
};
use matrix_sdk_ui::{
    room_list_service,
    spaces::SpaceService,
    sync_service::{self, SyncService},
};
use serde::Serialize;
use serde_json::Value;

use crate::{
    auth::LoginIdentifier,
    media_download::{media_too_large, MAX_MEDIA_BYTES},
    Error, Result, Session, StoreConfig,
};

/// Events the room list keeps per room from sync. The SDK's default of one never reaches a
/// room's read marker, so unread counts would only see one message.
const ROOM_LIST_TIMELINE_LIMIT: u32 = 20;

/// The crypto database in a store folder. The name is the SDK's (`matrix-sdk-sqlite` keeps it
/// private); `the_sdk_creates_the_crypto_database_when_it_builds_a_store` fails if an upgrade
/// renames it.
#[cfg(not(target_arch = "wasm32"))]
const CRYPTO_DATABASE: &str = "matrix-sdk-crypto.sqlite3";

/// Whether a store that should hold this session's crypto database lacks it. Restoring over an
/// empty store makes the SDK create a new Olm account and publish its device keys over the
/// session's own at the next sync, so a restore must refuse instead. Only a file that is
/// certainly absent counts: any other error is left for the SDK to report.
#[cfg(not(target_arch = "wasm32"))]
fn crypto_store_missing(store: &StoreConfig) -> bool {
    if store.location.is_empty() {
        return false;
    }
    let path = std::path::Path::new(&store.location).join(CRYPTO_DATABASE);
    matches!(std::fs::metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

/// The `server` argument as the SDK builder wants it: a server name (`matrix.org`) or a
/// homeserver URL, without a trailing slash. HTTPS is always allowed. Plain `http://` is allowed
/// for a development build and for a homeserver on a private network (a LAN or loopback address),
/// where self-hosting over http is normal; a public `http://` server is refused because it would
/// send the account's tokens in the clear. Other schemes are refused.
pub(crate) fn normalize_homeserver(server: &str) -> Result<String> {
    let trimmed = server.trim().trim_end_matches('/');
    let Some((scheme, _)) = trimmed.split_once("://") else {
        if trimmed.is_empty() || trimmed.ends_with(':') {
            return Err(Error::Homeserver("the homeserver address is empty".into()));
        }
        // A bare server name; the SDK resolves it over https
        return Ok(trimmed.to_owned());
    };
    let https = scheme.eq_ignore_ascii_case("https");
    let http = scheme.eq_ignore_ascii_case("http");
    let allowed = https || (http && (cfg!(debug_assertions) || is_private_http_host(trimmed)));
    if !allowed {
        return Err(Error::Homeserver(format!(
            "unsupported homeserver URL {scheme}://; use https://"
        )));
    }
    Ok(trimmed.to_owned())
}

/// Whether an `http://` URL points into a local network (a self-hosted homeserver), where
/// cleartext is the accepted trade-off. A public host is not one of these.
fn is_private_http_host(server: &str) -> bool {
    let Ok(url) = url::Url::parse(server) else {
        return false;
    };
    match url.host() {
        Some(url::Host::Domain(name)) => {
            let name = name.to_ascii_lowercase();
            name == "localhost" || name.ends_with(".localhost") || name.ends_with(".local")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        Some(url::Host::Ipv6(ip)) => {
            ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
        }
        None => false,
    }
}

/// The homeserver URL of an **existing** session, which must keep restoring: users who signed in
/// before the HTTPS-only rule (including anyone on a LAN or a server they typed as `http://`) must
/// not be signed out by an update. The scheme is checked, but `http` is not refused here; new
/// sign-ins still go through [`normalize_homeserver`].
pub(crate) fn normalize_restored_homeserver(homeserver_url: &str) -> Result<String> {
    let trimmed = homeserver_url.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.ends_with(':') {
        return Err(Error::Homeserver(
            "the stored homeserver address is empty".into(),
        ));
    }
    let Some((scheme, _)) = trimmed.split_once("://") else {
        return Ok(trimmed.to_owned());
    };
    if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
        return Ok(trimmed.to_owned());
    }
    Err(Error::Homeserver(format!(
        "unsupported stored homeserver URL {scheme}://"
    )))
}

/// The state of the background sync, as shown to the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SyncState {
    Idle,
    Running,
    Offline,
    Error,
    Terminated,
}

impl From<&sync_service::State> for SyncState {
    fn from(state: &sync_service::State) -> Self {
        match state {
            sync_service::State::Idle => SyncState::Idle,
            sync_service::State::Running => SyncState::Running,
            sync_service::State::Offline => SyncState::Offline,
            sync_service::State::Error(_) => SyncState::Error,
            sync_service::State::Terminated => SyncState::Terminated,
        }
    }
}

/// How far the account's data has loaded, for the loading screen and for anything that must
/// not act on an empty state (like pushing local settings over the account's)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum LoadState {
    /// Nothing to show yet
    Loading,
    /// What this device stored from earlier syncs is there; the server hasn't answered yet
    Cached,
    /// The server answered the first sync
    Synced,
}

fn same_tokens(a: &SessionTokens, b: &SessionTokens) -> bool {
    a.access_token == b.access_token && a.refresh_token == b.refresh_token
}

/// Whether adopting another instance's tokens should resume a sync that a proven token
/// rejection stopped: only when the rejection gate was actually set, the adopted pair differs
/// from the current one, the adopted pair was loaded (on the refresh-lock path; elsewhere the
/// restarted sync's own refresh reloads it), and sync is still wanted — an explicit
/// [`MudrixClient::stop_sync`] or a sync that was never started must not be undone by adoption.
fn adopt_resumes_sync(
    was_rejected: bool,
    tokens_changed: bool,
    tokens_loaded: bool,
    sync_wanted: bool,
) -> bool {
    was_rejected && tokens_changed && tokens_loaded && sync_wanted
}

/// Which token sets a restore tries, in order (#442). A token file stamped for this session
/// (`adopted`) wins over the saved session, with the saved tokens as the fallback when the
/// adopted pair is proven rejected. A legacy unowned file (`legacy`) is never adopted
/// outright: the saved tokens go first, and the legacy pair is only the fallback when they
/// are proven rejected (an older build may have refreshed since the session was saved).
pub(crate) fn restore_candidates(
    saved: SessionTokens,
    adopted: Option<SessionTokens>,
    legacy: Option<SessionTokens>,
) -> Vec<SessionTokens> {
    match adopted {
        Some(adopted) if !same_tokens(&adopted, &saved) => vec![adopted, saved],
        Some(adopted) => vec![adopted],
        None => match legacy {
            Some(legacy) if !same_tokens(&legacy, &saved) => vec![saved, legacy],
            _ => vec![saved],
        },
    }
}

/// Whether a terminal sync-service state carries a proven token rejection (the SDK's own
/// offline-mode supervisor only stops for a hard `M_UNKNOWN_TOKEN`; a 403 refresh rejection
/// loops between offline and running forever, #442).
fn sync_state_token_rejected(state: &sync_service::State) -> bool {
    let sync_service::State::Error(error) = state else {
        return false;
    };
    let inner: &matrix_sdk::Error = match &**error {
        sync_service::Error::RoomList(room_list_service::Error::SlidingSync(error)) => error,
        sync_service::Error::EncryptionSync(
            matrix_sdk_ui::encryption_sync_service::Error::SlidingSync(error),
        ) => error,
        _ => return false,
    };
    match inner {
        matrix_sdk::Error::Http(http) => crate::auth::proven_token_rejection(http),
        _ => false,
    }
}

fn has_synced(state: &room_list_service::State) -> bool {
    use room_list_service::State::*;
    match state {
        SettingUp | Recovering | Running => true,
        Error { from } | Terminated { from } => matches!(**from, Recovering | Running),
        Init => false,
    }
}

/// A signed-in Matrix account. One per account; apps with several accounts create several.
pub struct MudrixClient {
    client: Client,
    restored: bool,
    /// Restored for one room only (`StoreConfig::push_room`), so the others aren't loaded
    single_room: bool,
    /// The newest tokens another instance on the same store refreshed (another browser tab)
    shared_tokens: Arc<Mutex<Option<SessionTokens>>>,
    /// The server has *provenly* rejected this session's tokens (see
    /// `crate::auth::proven_token_rejection`): sync must not retry against them (#442), and
    /// `watch_session` reports the session invalid (or superseded, when another process
    /// already stored newer tokens) instead of waiting for a broadcast that may never come.
    pub(crate) token_rejected: Arc<AtomicBool>,
    /// Wakes `watch_session` when `token_rejected` is set outside its broadcast loop.
    pub(crate) token_fatal: tokio::sync::broadcast::Sender<()>,
    /// Where those shared tokens live on disk, for clients restored or signed in with a
    /// passphrase-protected store; the file is deleted on logout so the ended session's tokens
    /// can't be adopted by a later restore on the same store. There is no token file on wasm.
    #[cfg(not(target_arch = "wasm32"))]
    token_file: Option<Arc<crate::token_file::TokenFile>>,
    sync: Mutex<Option<Arc<SyncService>>>,
    /// Whether sync should be running: set by `start_sync`, cleared only by an explicit
    /// `stop_sync`. A stop because the tokens were proven rejected leaves it set, so
    /// `adopt_session` can resume sync once replacement tokens arrive; a never-started or
    /// explicitly stopped sync is never restarted by adoption.
    sync_wanted: AtomicBool,
    /// The connection that brings Mudrix's own room state (see `custom_state`)
    pub(crate) state_sync: Mutex<Option<matrix_sdk::executor::JoinHandle<()>>>,
    /// The running identity reset's cancel sender, tagged with its generation so a
    /// finishing reset only ever clears its own slot (see `reset_identity_with_auth`)
    pub(crate) identity_reset_cancel: Mutex<Option<(u64, futures_channel::oneshot::Sender<()>)>>,
    pub(crate) identity_reset_seq: AtomicU64,
    pub(crate) downloads: Mutex<crate::media_download::Downloads>,
    pub(crate) spaces: Mutex<Option<Arc<SpaceService>>>,
    /// Space hierarchies fetched this session, so revisiting a space doesn't ask the server again
    pub(crate) hierarchies: Mutex<HashMap<String, crate::spaces::CachedHierarchy>>,
    pub(crate) notifications:
        Mutex<Option<matrix_sdk::notification_settings::NotificationSettings>>,
    pub(crate) sound_states: crate::sound_packs::PackStates,
    /// Pushed rings for `watch_incoming_calls`
    pub(crate) expected_rings: Mutex<crate::calls::ExpectedRings>,
    /// Room archive times from global account data, keyed by room ID, ms since the epoch.
    /// `None` means explicitly unarchived this session (suppresses the legacy tag fallback).
    /// Room tags are not delivered by sliding sync, so account data is the source of truth.
    pub(crate) archived: std::sync::Mutex<HashMap<String, Option<u64>>>,
    /// Whether `archived` has been read from account data this session
    pub(crate) archived_loaded: std::sync::Mutex<bool>,
    /// Serializes loading, merging and saving `archived`: a load that merged while a
    /// `set_archived` saved in between would drop that change locally and on the server.
    pub(crate) archived_op: tokio::sync::Mutex<()>,
    /// Fires when a room's row changes locally, without a sync event to tell the room list: it
    /// was archived or unarchived, or marked read
    pub(crate) row_changed: tokio::sync::broadcast::Sender<OwnedRoomId>,
    /// The last few threads' timelines, so reopening or prefetching one is instant
    pub(crate) thread_timelines: crate::timeline::ThreadTimelines,
    pub(crate) room_timelines: crate::timeline::RoomTimelines,
    pub(crate) server_threads: Arc<crate::server_threads::ServerThreads>,
    /// Avatar colours already worked out, by `mxc://` URL; `None` when it has none
    avatar_colors: Mutex<HashMap<String, Option<String>>>,
    /// Rooms joined on this device whose state hasn't synced yet
    pub(crate) joined_here: crate::joining::JoinedHereState,
    pub(crate) settings_sync: crate::settings_sync::SettingsSyncState,
    pub(crate) media_preview: crate::media_preview::MediaPreviewState,
    pub(crate) room_link_names: crate::room_links::RoomLinkNames,
    pub(crate) server_previews: crate::link_previews::ServerPreviews,
    /// `in.cinny.room.power_level_tags` contents by room, kept current by sync
    pub(crate) role_tags: crate::role_tags::RoleTagsCache,
    pub(crate) stores: crate::store_pause::StoreGate,
    pub(crate) catch_ups: crate::catch_up::CatchUps,
    /// Friendship subsystem state (rooms being cleaned up; see `friends`)
    pub(crate) friends: crate::friends::FriendsState,
    /// Serializes `start_dm` opens on this account and remembers DMs created this
    /// session while their `m.direct` entry is still syncing (see `rooms`)
    pub(crate) dm_opens: crate::rooms::DmOpenState,
    pub(crate) space_upgrades: crate::space_upgrade::SpaceUpgrades,
}

impl MudrixClient {
    /// The SDK client every sign-in path uses: persistent stores, refresh-token handling, and
    /// cross-signing plus key backup set up automatically.
    pub(crate) async fn build_client(server: &str, store: &StoreConfig) -> Result<Client> {
        let server = normalize_homeserver(server)?;
        Self::finish_build(
            Client::builder().server_name_or_homeserver_url(server),
            store,
        )
        .await
    }

    async fn build_restored_client(homeserver_url: &str, store: &StoreConfig) -> Result<Client> {
        // SDK workaround: two instances migrating the same store at once can break it for good
        #[cfg(not(target_arch = "wasm32"))]
        let _opening = crate::store_lock::lock(&store.location).await;
        let homeserver_url = normalize_restored_homeserver(homeserver_url)?;
        Self::finish_build(Client::builder().homeserver_url(homeserver_url), store).await
    }

    async fn finish_build(builder: ClientBuilder, store: &StoreConfig) -> Result<Client> {
        let builder = builder
            .handle_refresh_tokens()
            .with_encryption_settings(EncryptionSettings {
                auto_enable_cross_signing: !store.manual_encryption_setup,
                backup_download_strategy: BackupDownloadStrategy::AfterDecryptionFailure,
                auto_enable_backups: !store.manual_encryption_setup,
            })
            // Thread replies stay out of the SDK's read-receipt counts (`Room::num_unread_*`);
            // thread subscriptions stay off
            .with_threading_support(ThreadingSupport::Enabled {
                with_subscriptions: false,
            });
        // On iOS the notification extension opens the same store: each process needs a lock holder
        // name of its own, or the SDK's locks would let both write at once. Everywhere else the
        // store has one user, and holding the lock would write to the database many times a second
        // for as long as the app runs.
        let lock = match store.process_name.as_deref() {
            Some(name) => CrossProcessLockConfig::multi_process(name),
            None if cfg!(target_os = "ios") => CrossProcessLockConfig::multi_process("main"),
            None => CrossProcessLockConfig::SingleProcess,
        };
        let builder = builder.cross_process_store_config(lock);
        let builder = if store.push_room.is_some() {
            builder.request_config(
                RequestConfig::new()
                    .timeout(PUSH_REQUEST_TIMEOUT)
                    .max_retry_time(PUSH_MAX_RETRY_TIME),
            )
        } else {
            builder
        };
        let builder = if store.exclude_insecure_devices {
            builder
                .with_decryption_settings(matrix_sdk_crypto::DecryptionSettings {
                    sender_device_trust_requirement:
                        matrix_sdk_crypto::TrustRequirement::CrossSignedOrLegacy,
                })
                .with_room_key_recipient_strategy(
                    matrix_sdk_crypto::CollectStrategy::IdentityBasedStrategy,
                )
        } else {
            builder
        };
        #[cfg(target_arch = "wasm32")]
        let builder = builder.indexeddb_store(&store.location, store.passphrase.as_deref());
        #[cfg(not(target_arch = "wasm32"))]
        let builder = builder.sqlite_store_with_config_and_cache_path(
            sqlite_config(store),
            store.cache_location.as_deref(),
        );
        builder.build().await.map_err(Error::from)
    }

    pub(crate) fn from_sdk(client: Client) -> Self {
        let role_tags = crate::role_tags::RoleTagsCache::default();
        crate::role_tags::watch_role_tags(&client, role_tags.clone());
        Self {
            client,
            restored: false,
            single_room: false,
            shared_tokens: Arc::new(Mutex::new(None)),
            token_rejected: Arc::new(AtomicBool::new(false)),
            token_fatal: tokio::sync::broadcast::channel(16).0,
            #[cfg(not(target_arch = "wasm32"))]
            token_file: None,
            sync: Mutex::new(None),
            sync_wanted: AtomicBool::new(false),
            state_sync: Mutex::new(None),
            identity_reset_cancel: Mutex::new(None),
            identity_reset_seq: AtomicU64::new(0),
            downloads: Mutex::default(),
            spaces: Mutex::new(None),
            hierarchies: Mutex::default(),
            notifications: Mutex::new(None),
            sound_states: Default::default(),
            expected_rings: Mutex::default(),
            archived: Default::default(),
            archived_loaded: Default::default(),
            archived_op: tokio::sync::Mutex::new(()),
            row_changed: tokio::sync::broadcast::channel(16).0,
            thread_timelines: Default::default(),
            room_timelines: Default::default(),
            server_threads: Default::default(),
            avatar_colors: Mutex::new(HashMap::new()),
            joined_here: Default::default(),
            settings_sync: Default::default(),
            media_preview: Default::default(),
            room_link_names: Default::default(),
            server_previews: Default::default(),
            role_tags,
            stores: Default::default(),
            catch_ups: Default::default(),
            friends: Default::default(),
            dm_opens: Default::default(),
            space_upgrades: Default::default(),
        }
    }

    /// Signs in with a username (or full Matrix ID) and password.
    ///
    /// `server` may be a server name (`matrix.org`, resolved via .well-known) or a URL.
    pub async fn login_password(
        server: &str,
        username: &str,
        password: &str,
        device_name: &str,
        store: StoreConfig,
    ) -> Result<(Self, Session)> {
        let identifier = LoginIdentifier::User {
            user: username.to_owned(),
        };
        Self::login_with_identifier(server, &identifier, password, device_name, store).await
    }

    /// Like [`Self::login_password`], for a username, or an email address or phone number bound
    /// to the account.
    pub async fn login_with_identifier(
        server: &str,
        identifier: &LoginIdentifier,
        password: &str,
        device_name: &str,
        store: StoreConfig,
    ) -> Result<(Self, Session)> {
        let identifier = identifier.to_user_identifier()?;
        let client = Self::build_client(server, &store).await?;
        client
            .matrix_auth()
            .login_identifier(identifier, password)
            .initial_device_display_name(device_name)
            .request_refresh_token()
            .await
            .map_err(Error::from_login)?;
        let this = Self::from_sdk(client);
        let session = this.session()?;
        Ok((this, session))
    }

    /// Restores a session saved from [`Self::session`], without signing in again.
    ///
    /// Fails with `storeMissing`, before anything is opened or created, when the store has no
    /// crypto database: a session only exists after sign-in created one, so it was deleted or
    /// never came along (a copied profile, a reinstall that kept the keychain).
    pub async fn restore(session: Session, store: StoreConfig) -> Result<Self> {
        #[cfg(not(target_arch = "wasm32"))]
        if crypto_store_missing(&store) {
            tracing::warn!(
                device_id = %session.device_id,
                "refusing to restore a session whose crypto store is gone"
            );
            return Err(Error::StoreMissing);
        }
        let user_id = OwnedUserId::try_from(session.user_id.as_str())
            .map_err(|e| Error::InvalidId(e.to_string()))?;
        let device_id: OwnedDeviceId = session.device_id.as_str().into();
        let meta = SessionMeta { user_id, device_id };
        let oauth_client_id = session.oauth_client_id.clone();
        let saved_tokens = SessionTokens {
            access_token: session.access_token.clone(),
            refresh_token: session.refresh_token.clone(),
        };
        // Another process on this store (the notification extension, or the app after a restart)
        // may have refreshed since this session was saved; its tokens are the only ones the
        // server still accepts.
        // The token file is stamped with this session's owner: another account's tokens
        // left on the store are neither adopted here nor overwritten by our refreshes. A
        // legacy unowned file is not adopted over the saved session either (#442): it is
        // only a deferred candidate, tried when the first pair is proven rejected.
        #[cfg(not(target_arch = "wasm32"))]
        let token_file = crate::token_file::TokenFile::for_owner(
            &store,
            meta.user_id.as_str(),
            meta.device_id.as_str(),
        )
        .map(Arc::new);
        #[cfg(not(target_arch = "wasm32"))]
        let (mut adopted, mut legacy) = match &token_file {
            Some(file) => (file.read(), file.peek_unowned()),
            None => (None, None),
        };
        #[cfg(target_arch = "wasm32")]
        let (adopted, legacy) = (None::<SessionTokens>, None::<SessionTokens>);
        // Without a refresh token the caller must not refresh: only OAuth has a cross-process
        // lock, so a native-login refresh here would rotate out the token the app holds.
        #[cfg(not(target_arch = "wasm32"))]
        if saved_tokens.refresh_token.is_none() {
            if let Some(tokens) = &mut adopted {
                tokens.refresh_token = None;
            }
            if let Some(tokens) = &mut legacy {
                tokens.refresh_token = None;
            }
        }
        let candidates = restore_candidates(saved_tokens, adopted, legacy);
        // With a single candidate there is nothing to fall back to and restore stays
        // network-free (an offline start must not wait on the server); the sync probe and
        // `watch_session` catch a proven rejection later. With two, ask the server which
        // pair it still accepts (`whoami` proves it) and retry the other pair once.
        let validate = candidates.len() > 1;
        let mut chosen: Option<(Client, Arc<Mutex<Option<SessionTokens>>>)> = None;
        let mut rejected = false;
        for (index, tokens) in candidates.iter().enumerate() {
            let client = Self::build_restored_client(&session.homeserver_url, &store).await?;
            let room_load = match store.push_room.as_deref() {
                Some(room) => RoomLoadSettings::One(
                    OwnedRoomId::try_from(room).map_err(|e| Error::InvalidId(e.to_string()))?,
                ),
                None => RoomLoadSettings::All,
            };
            let shared = Self::share_tokens(
                &client,
                tokens,
                #[cfg(not(target_arch = "wasm32"))]
                token_file.clone(),
            )?;
            match &oauth_client_id {
                Some(client_id) => {
                    Self::enable_refresh_lock(&client).await?;
                    client
                        .restore_session_with(
                            OAuthSession {
                                client_id: ClientId::new(client_id.clone()),
                                user: UserSession {
                                    meta: meta.clone(),
                                    tokens: tokens.clone(),
                                },
                            },
                            room_load,
                        )
                        .await?
                }
                None => {
                    client
                        .restore_session_with(
                            MatrixSession {
                                meta: meta.clone(),
                                tokens: tokens.clone(),
                            },
                            room_load,
                        )
                        .await?
                }
            }
            rejected = validate
                && matches!(client.whoami().await, Err(error) if crate::auth::proven_token_rejection(&error));
            if rejected && index + 1 < candidates.len() {
                tracing::warn!(
                    "restored tokens were rejected by the server; retrying with the other token set"
                );
                continue;
            }
            chosen = Some((client, shared));
            break;
        }
        let (client, shared_tokens) = chosen.expect("the last candidate is always kept");
        Ok(Self {
            restored: true,
            single_room: store.push_room.is_some(),
            shared_tokens,
            token_rejected: Arc::new(AtomicBool::new(rejected)),
            #[cfg(not(target_arch = "wasm32"))]
            token_file,
            ..Self::from_sdk(client)
        })
    }

    /// A client that just signed in with OAuth, sharing its tokens like a restored session does:
    /// another tab or process opening the store meanwhile starts from them and takes turns
    /// refreshing. Needs [`Self::enable_refresh_lock`] before the sign-in.
    pub(crate) fn signed_in(client: Client, store: &StoreConfig) -> Result<Self> {
        let Some(tokens) = client.session_tokens() else {
            return Ok(Self::from_sdk(client));
        };
        #[cfg(not(target_arch = "wasm32"))]
        let token_file = client
            .session_meta()
            .and_then(|meta| {
                crate::token_file::TokenFile::for_owner(
                    store,
                    meta.user_id.as_str(),
                    meta.device_id.as_str(),
                )
            })
            .map(Arc::new);
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(file) = &token_file {
            // A brand-new device has no earlier tokens of its own, so a refused write means a
            // file left by another session on this store (one that ended without logging out):
            // it is of no use to anyone now, and keeping it would stop this session's sharing
            if !file.write(&tokens).map_err(|e| Error::Sdk(e.to_string()))? {
                let _ = std::fs::remove_file(file.path());
                file.write(&tokens).map_err(|e| Error::Sdk(e.to_string()))?;
            }
        }
        #[cfg(target_arch = "wasm32")]
        let _ = store;
        let shared_tokens = Self::share_tokens(
            &client,
            &tokens,
            #[cfg(not(target_arch = "wasm32"))]
            token_file.clone(),
        )?;
        Ok(Self {
            shared_tokens,
            #[cfg(not(target_arch = "wasm32"))]
            token_file,
            ..Self::from_sdk(client)
        })
    }

    /// Processes and tabs sharing a store take turns refreshing the rotating tokens; one that
    /// lost the race picks up the winner's, from the file or [`Self::adopt_session`]
    pub(crate) async fn enable_refresh_lock(client: &Client) -> Result<()> {
        client
            .oauth()
            .enable_cross_process_refresh_lock(TransactionId::new().to_string())
            .await
            .map_err(|e| Error::Sdk(e.to_string()))
    }

    /// Hands refreshed tokens to whoever else is on the store, through the token file and the
    /// returned slot, and takes theirs when they refreshed first
    fn share_tokens(
        client: &Client,
        tokens: &SessionTokens,
        #[cfg(not(target_arch = "wasm32"))] token_file: Option<Arc<crate::token_file::TokenFile>>,
    ) -> Result<Arc<Mutex<Option<SessionTokens>>>> {
        let shared_tokens = Arc::new(Mutex::new(Some(tokens.clone())));
        let newest = shared_tokens.clone();
        #[cfg(not(target_arch = "wasm32"))]
        let reader = token_file.clone();
        let reload = Box::new(move |_: Client| {
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(tokens) = reader.as_ref().and_then(|file| file.read()) {
                return Ok(tokens);
            }
            newest
                .lock()
                .unwrap()
                .clone()
                .ok_or_else(|| "no session to reload".into())
        });
        #[cfg(not(target_arch = "wasm32"))]
        let writer = token_file;
        let save = Box::new(move |_client: Client| {
            #[cfg(not(target_arch = "wasm32"))]
            if let (Some(file), Some(tokens)) = (writer.as_ref(), _client.session_tokens()) {
                // The write is refused when another process stored newer tokens since this one
                // last read or wrote the file: iOS can suspend a process mid-refresh until its
                // lock lapses, and the server then revokes what this refresh got in favour of
                // the other process's tokens, which must be the ones kept
                if !file.write(&tokens)? {
                    tracing::warn!(
                        "another process refreshed during this refresh; keeping its tokens"
                    );
                }
            }
            Ok(())
        });
        client.set_session_callbacks(reload, save)?;
        Ok(shared_tokens)
    }

    /// Whether the token file holds other tokens than the ones this client is using, which
    /// another process stored after refreshing
    pub(crate) fn stored_tokens_differ(&self) -> bool {
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(stored) = self.token_file.as_ref().and_then(|file| file.peek()) {
            return self
                .client
                .session_tokens()
                .is_some_and(|current| current.access_token != stored.access_token);
        }
        false
    }

    /// Takes over a session another instance on the same store stored after refreshing its
    /// tokens, so this one doesn't refresh with tokens the server already rotated out. The tokens
    /// are loaded right away: waiting for the next request to fail with a 401 would send a sync
    /// with a dead access token and end in an error and a restart of the sync.
    pub async fn adopt_session(&self, session: &Session) {
        if self.user_id().as_deref() != Some(session.user_id.as_str())
            || !self
                .sdk()
                .device_id()
                .is_some_and(|device| device.as_str() == session.device_id.as_str())
        {
            return;
        }
        let adopted = SessionTokens {
            access_token: session.access_token.clone(),
            refresh_token: session.refresh_token.clone(),
        };
        // Token values are only compared here, never logged or reported.
        let stale = self
            .client
            .session_tokens()
            .is_some_and(|current| !same_tokens(&current, &adopted));
        *self.shared_tokens.lock().unwrap() = Some(adopted);
        if !stale {
            // The pair this client already holds: a proven rejection of it (if any) still
            // describes it, so neither lift the gate nor restart sync for the same tokens.
            return;
        }
        // Another instance handed this one live tokens: a rejection proven against the old
        // pair no longer describes the session.
        let was_rejected = self.token_rejected.swap(false, Ordering::SeqCst);
        // Only OAuth refreshes go through the cross-process lock, which reloads the newest
        // tokens before refreshing. Elsewhere (and on wasm) the pair enters the SDK through
        // the shared slot above on the next refresh, which a restarted sync triggers.
        #[cfg(not(target_arch = "wasm32"))]
        let tokens_loaded = {
            let mut loaded = true;
            if (self.restored || self.token_file.is_some())
                && matches!(
                    self.client.auth_api(),
                    Some(matrix_sdk::authentication::AuthApi::OAuth(_))
                )
            {
                if let Err(error) = self.client.refresh_access_token().await {
                    loaded = false;
                    tracing::warn!("couldn't load the tokens another process refreshed: {error}");
                }
            }
            loaded
        };
        #[cfg(target_arch = "wasm32")]
        let tokens_loaded = true;
        if adopt_resumes_sync(
            was_rejected,
            stale,
            tokens_loaded,
            self.sync_wanted.load(Ordering::SeqCst),
        ) {
            // The rejection stop left sync wanted but not running, and clearing the gate
            // alone resumes nothing (the web layer only restarts on error/offline states).
            // `only_if_wanted` re-checks, so an explicit stop that raced this adoption wins.
            if let Err(error) = self.start_sync_inner(true).await {
                tracing::warn!("couldn't restart sync with the adopted session: {error}");
            }
        } else if was_rejected && !tokens_loaded {
            // The adopted pair never entered the SDK: keep the gate closed so a later
            // automatic restart cannot loop against the old tokens. The shared slot above
            // still holds the adopted pair, and a later adoption can retry loading it.
            self.token_rejected.store(true, Ordering::SeqCst);
        }
    }

    /// The current session, to be stored by the app. Changes when tokens are refreshed.
    pub fn session(&self) -> Result<Session> {
        Self::session_of(&self.client)
    }

    pub fn user_id(&self) -> Option<String> {
        self.client.user_id().map(ToString::to_string)
    }

    pub(crate) fn sdk(&self) -> &Client {
        &self.client
    }

    pub(crate) fn sync_service(&self) -> Result<Arc<SyncService>> {
        self.sync
            .lock()
            .unwrap()
            .clone()
            .ok_or(Error::SyncNotStarted)
    }

    /// Marks the session's tokens proven rejected: sync stops retrying against them and
    /// `watch_session` reports the session (invalid, or superseded when another process
    /// already stored newer tokens). First call wins; later ones change nothing.
    fn mark_token_rejected(&self) {
        if !self.token_rejected.swap(true, Ordering::SeqCst) {
            tracing::warn!("the server rejected this session's tokens; stopping sync");
            let _ = self.token_fatal.send(());
        }
    }

    /// Starts (or resumes) the background sync. Room list and timelines need it running.
    pub async fn start_sync(&self) -> Result<()> {
        // Record the want even when the rejection gate below refuses to run yet: sync
        // stopped for rejected tokens counts as wanted, so `adopt_session` can resume it
        // with replacement tokens, while only `stop_sync` below un-wants it.
        self.sync_wanted.store(true, Ordering::SeqCst);
        self.start_sync_inner(false).await
    }

    /// Starts the built sync service, unless `only_if_wanted` and sync is no longer wanted
    /// (an explicit stop raced, or adoption is resuming a sync nobody asked to start).
    async fn start_sync_inner(&self, only_if_wanted: bool) -> Result<()> {
        // A proven rejected token stays rejected: restarting would only loop against the
        // server (#442, where the web layer restarts sync on error/offline states).
        if self.token_rejected.load(Ordering::SeqCst) {
            return Ok(());
        }
        let _open = self.stores.open().await;
        let service = self.built_sync_service().await?;
        if only_if_wanted && !self.sync_wanted.load(Ordering::SeqCst) {
            return Ok(());
        }
        self.server_threads.start(&self.client);
        service.start().await;
        self.start_state_sync();
        Ok(())
    }

    /// The sync service, created (but not started) when there's none yet
    pub(crate) async fn built_sync_service(&self) -> Result<Arc<SyncService>> {
        if let Some(service) = self.sync.lock().unwrap().clone() {
            return Ok(service);
        }
        let service = Arc::new(
            SyncService::builder(self.client.clone())
                .with_offline_mode()
                .with_room_list_timeline_limit(ROOM_LIST_TIMELINE_LIMIT)
                .build()
                .await?,
        );
        // SDK workaround (0.21): the sync position is stored with the encryption keys, so it
        // outlives a lost room store and the server would only send what changed since
        if self.restored && !self.single_room && self.client.rooms().is_empty() {
            service.expire_sessions().await;
        }
        let mut sync = self.sync.lock().unwrap();
        if sync.is_none() {
            crate::send_recovery::watch_send_errors(self.client.clone());
        }
        Ok(sync.get_or_insert(service).clone())
    }

    /// Pauses the background sync, e.g. while the app is in the background.
    pub(crate) fn is_syncing(&self) -> bool {
        self.sync.lock().unwrap().is_some()
    }

    pub async fn stop_sync(&self) {
        // An explicit stop un-wants sync (unlike the token-rejection stop in
        // `stop_sync_if_token_rejected`, which calls `service.stop()` directly): adopting
        // replacement tokens afterwards must not undo it.
        self.sync_wanted.store(false, Ordering::SeqCst);
        self.server_threads.stop();
        self.stop_state_sync();
        let service = self.sync.lock().unwrap().clone();
        if let Some(service) = service {
            service.stop().await;
        }
    }

    /// Stops the sync service when `state` proves the server rejected the session's tokens.
    /// The SDK's offline supervisor only stops for a hard unknown-token error: a rejected
    /// refresh token (403) sends it toggling offline/running forever (#442), so on entering
    /// offline mode, ask the server about the current token — only a proven rejection
    /// (not a network failure) is fatal.
    async fn stop_sync_if_token_rejected(
        &self,
        service: &SyncService,
        state: &sync_service::State,
    ) {
        if self.token_rejected.load(Ordering::SeqCst) {
            return;
        }
        let rejected = match state {
            sync_service::State::Error(_) => sync_state_token_rejected(state),
            sync_service::State::Offline => {
                matches!(self.client.whoami().await, Err(error) if crate::auth::proven_token_rejection(&error))
            }
            _ => false,
        };
        if rejected {
            self.mark_token_rejected();
            service.stop().await;
        }
    }

    /// Reports the sync state now and on every change, until the sync service goes away.
    pub async fn watch_sync_state(&self, mut on_change: impl FnMut(SyncState)) -> Result<()> {
        let service = self.sync_service()?;
        let mut states = service.state();
        let initial = states.get();
        on_change(SyncState::from(&initial));
        self.stop_sync_if_token_rejected(&service, &initial).await;
        while let Some(state) = states.next().await {
            on_change(SyncState::from(&state));
            self.stop_sync_if_token_rejected(&service, &state).await;
        }
        Ok(())
    }

    /// Reports how far the account's data has loaded, until the first sync is done.
    pub async fn watch_load_state(&self, mut on_change: impl FnMut(LoadState)) -> Result<()> {
        let service = self.sync_service()?;
        let mut states = service.room_list_service().state();
        if has_synced(&states.get()) {
            on_change(LoadState::Synced);
            return Ok(());
        }
        // The push rules come with every first sync, so a stored copy means an earlier one finished
        let cached = self.restored
            && self
                .client
                .account()
                .account_data::<PushRulesEventContent>()
                .await
                .is_ok_and(|rules| rules.is_some());
        on_change(if cached {
            LoadState::Cached
        } else {
            LoadState::Loading
        });
        while let Some(state) = states.next().await {
            if has_synced(&state) {
                on_change(LoadState::Synced);
                break;
            }
        }
        Ok(())
    }

    /// Account data as stored on this device by the last sync, without asking the server.
    pub async fn cached_account_data(&self, event_type: &str) -> Result<Option<Value>> {
        let raw = self
            .client
            .account()
            .account_data_raw(GlobalAccountDataEventType::from(event_type))
            .await?;
        raw.map(|raw| {
            raw.deserialize_as::<Value>()
                .map_err(|e| Error::Sdk(e.to_string()))
        })
        .transpose()
    }

    /// Signs out and invalidates the session on the server. The stores should be deleted after.
    pub async fn logout(&self) -> Result<()> {
        self.stop_sync().await;
        self.client.logout().await?;
        // The shared token file must not survive logout: a later restore on this store
        // would adopt tokens for the session the server just ended.
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(file) = &self.token_file {
            let _ = std::fs::remove_file(file.path());
        }
        Ok(())
    }

    /// Ends a stored session on the server without restoring it (when restoring failed).
    pub async fn logout_session(session: Session) -> Result<()> {
        let homeserver_url = normalize_restored_homeserver(&session.homeserver_url)?;
        let client = Client::builder()
            .homeserver_url(homeserver_url)
            .build()
            .await?;
        let user_id = OwnedUserId::try_from(session.user_id.as_str())
            .map_err(|e| Error::InvalidId(e.to_string()))?;
        let meta = SessionMeta {
            user_id,
            device_id: session.device_id.as_str().into(),
        };
        let tokens = SessionTokens {
            access_token: session.access_token,
            refresh_token: session.refresh_token,
        };
        match session.oauth_client_id {
            Some(client_id) => {
                client
                    .oauth()
                    .restore_session(
                        OAuthSession {
                            client_id: ClientId::new(client_id),
                            user: UserSession { meta, tokens },
                        },
                        Default::default(),
                    )
                    .await?
            }
            None => {
                client
                    .matrix_auth()
                    .restore_session(MatrixSession { meta, tokens }, Default::default())
                    .await?
            }
        }
        let logout = client.logout();
        let timeout = matrix_sdk::sleep::sleep(LOGOUT_TIMEOUT);
        futures_util::pin_mut!(logout, timeout);
        match futures_util::future::select(logout, timeout).await {
            futures_util::future::Either::Left((result, _)) => Ok(result?),
            futures_util::future::Either::Right(_) => Ok(()),
        }
    }

    /// Downloads a message's media (decrypting it if needed). `source` is the opaque
    /// `MediaInfo::source` or `thumbnail_source`; a size asks the server for a thumbnail of
    /// unencrypted media instead of the full file, which it gets if the server can't make one.
    /// Media over the 100 MiB ceiling is refused.
    pub async fn media(
        &self,
        source: serde_json::Value,
        thumbnail: Option<(u32, u32)>,
    ) -> Result<Vec<u8>> {
        let source: MediaSource = serde_json::from_value(source)
            .map_err(|e| Error::InvalidId(format!("media source: {e}")))?;
        let source = match &source {
            MediaSource::Plain(uri) => {
                crate::persona::encrypted_avatar_source(uri.as_str()).unwrap_or(source)
            }
            MediaSource::Encrypted(_) => source,
        };
        let format = match (&source, thumbnail) {
            (MediaSource::Plain(_), Some((width, height))) => MediaFormat::Thumbnail(
                MediaThumbnailSettings::new(UInt::from(width), UInt::from(height)),
            ),
            _ => MediaFormat::File,
        };
        self.media_or_thumbnail(MediaRequestParameters { source, format })
            .await
    }

    /// Downloads media in the asked format. Servers only make thumbnails of some image types, and
    /// not of very large pictures: the full file stands in for one the server can't make.
    async fn media_or_thumbnail(&self, mut request: MediaRequestParameters) -> Result<Vec<u8>> {
        let media = self.client.media();
        let bytes = match media.get_media_content(&request, true).await {
            Err(error)
                if matches!(request.format, MediaFormat::Thumbnail(_))
                    && error
                        .as_client_api_error()
                        .is_some_and(|e| has_no_thumbnail(e.status_code.as_u16())) =>
            {
                request.format = MediaFormat::File;
                media.get_media_content(&request, true).await?
            }
            result => result?,
        };
        // The SDK only returns a finished buffer, so the ceiling is checked once it is here;
        // returning it would hand the app an unbounded allocation.
        ensure_media_within_limit(bytes.len() as u64)?;
        Ok(bytes)
    }

    /// Downloads a thumbnail of an `mxc://` URI (avatars, previews) with the account's
    /// credentials, as authenticated media requires. Cropped to the size, or scaled to fit; the
    /// full file if the server can't make one.
    pub async fn thumbnail(
        &self,
        mxc: &str,
        width: u32,
        height: u32,
        crop: bool,
    ) -> Result<Vec<u8>> {
        if let Some(source) = crate::persona::encrypted_avatar_source(mxc) {
            let request = MediaRequestParameters {
                source,
                format: MediaFormat::File,
            };
            return self.media_or_thumbnail(request).await;
        }
        let uri: OwnedMxcUri = mxc.into();
        let method = if crop { Method::Crop } else { Method::Scale };
        self.media_or_thumbnail(MediaRequestParameters {
            source: MediaSource::Plain(uri),
            format: MediaFormat::Thumbnail(MediaThumbnailSettings::with_method(
                method,
                UInt::from(width),
                UInt::from(height),
            )),
        })
        .await
    }

    pub async fn avatar_color(&self, mxc: &str) -> Result<Option<String>> {
        if let Some(color) = self.avatar_colors.lock().unwrap().get(mxc) {
            return Ok(color.clone());
        }
        let bytes = self.thumbnail(mxc, 64, 64, true).await?;
        let color = crate::avatar_color::representative_color(&bytes);
        self.avatar_colors
            .lock()
            .unwrap()
            .insert(mxc.to_owned(), color.clone());
        Ok(color)
    }
}

/// Whether a failed thumbnail request says that the server can't make one: it doesn't know the
/// type, never made one, or the picture is too large for it
fn has_no_thumbnail(status: u16) -> bool {
    matches!(status, 400 | 404 | 413)
}

/// Refuses a finished download longer than [`MAX_MEDIA_BYTES`]. Every media path that
/// returns a buffer from the SDK goes through this (see
/// [`MudrixClient::media_or_thumbnail`]), so none can hand the app an unbounded allocation.
fn ensure_media_within_limit(len: u64) -> Result<()> {
    if len > MAX_MEDIA_BYTES {
        return Err(media_too_large(MAX_MEDIA_BYTES));
    }
    Ok(())
}

const LOGOUT_TIMEOUT: Duration = Duration::from_secs(10);

/// The most pixels a BlurHash is calculated for: the encoder visits every pixel, so a larger
/// image would keep a core busy for no visible gain.
const MAX_BLURHASH_PIXELS: u64 = 16_000_000;

/// A BlurHash for RGBA pixels, sized to keep the hash short for large pictures.
pub fn encode_blurhash(rgba: &[u8], width: u32, height: u32) -> Result<String> {
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .filter(|pixels| *pixels != 0 && *pixels <= MAX_BLURHASH_PIXELS)
        .ok_or_else(|| {
            Error::Sdk(format!(
                "blurhash needs 1 to {MAX_BLURHASH_PIXELS} pixels, got {width} × {height}"
            ))
        })?;
    if rgba.len() != pixels as usize * 4 {
        return Err(Error::Sdk(
            "blurhash needs width × height RGBA pixels".into(),
        ));
    }
    let (long, short) = (width.max(height), width.min(height));
    let minor = ((4 * short + long / 2) / long).clamp(2, 4);
    let (x, y) = if width >= height {
        (4, minor)
    } else {
        (minor, 4)
    };
    blurhash::encode(x, y, width, height, rgba).map_err(|e| Error::Sdk(e.to_string()))
}

/// RGBA pixels of a BlurHash, at most 64 px a side.
pub fn decode_blurhash(hash: &str, width: u32, height: u32) -> Result<Vec<u8>> {
    let (width, height) = (width.clamp(1, 64), height.clamp(1, 64));
    blurhash::decode(hash, width, height, 1.0).map_err(|e| Error::Sdk(e.to_string()))
}

/// The type of media bytes, recognised by their first bytes, for the types clients display or
/// play. Servers don't hand the uploaded type through the SDK.
pub fn sniff_mime_type(bytes: &[u8]) -> Option<&'static str> {
    let starts = |prefix: &[u8]| bytes.starts_with(prefix);
    let at = |offset: usize, tag: &[u8]| bytes.get(offset..offset + tag.len()) == Some(tag);
    Some(if starts(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if starts(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if starts(b"GIF87a") || starts(b"GIF89a") {
        "image/gif"
    } else if starts(b"RIFF") && at(8, b"WEBP") {
        "image/webp"
    } else if starts(b"RIFF") && at(8, b"WAVE") {
        "audio/wav"
    } else if at(4, b"ftyp") {
        match bytes.get(8..12) {
            Some(b"avif" | b"avis") => "image/avif",
            Some(b"heic" | b"heix" | b"mif1" | b"msf1") => "image/heic",
            Some(b"M4A " | b"M4B ") => "audio/mp4",
            Some(b"qt  ") => "video/quicktime",
            _ => "video/mp4",
        }
    } else if starts(b"\x1a\x45\xdf\xa3") {
        "video/webm"
    } else if starts(b"OggS") {
        "audio/ogg"
    } else if starts(b"ID3") || starts(b"\xff\xfb") || starts(b"\xff\xf3") || starts(b"\xff\xf2") {
        "audio/mpeg"
    } else if starts(b"fLaC") {
        "audio/flac"
    } else if starts(b"BM") {
        "image/bmp"
    } else if starts(b"\x00\x00\x01\x00") {
        "image/x-icon"
    } else if starts(b"%PDF-") {
        "application/pdf"
    } else {
        return None;
    })
}

#[cfg(not(target_arch = "wasm32"))]
const SQLITE_POOL_SIZE: usize = 8;
/// The notification extension has about 30 s in all, so one stuck request mustn't take all of it
const PUSH_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const PUSH_MAX_RETRY_TIME: Duration = Duration::from_secs(5);

#[cfg(not(target_arch = "wasm32"))]
fn sqlite_config(store: &StoreConfig) -> matrix_sdk::SqliteStoreConfig {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let config = if store.push_room.is_some() {
        matrix_sdk::SqliteStoreConfig::with_low_memory_config(&store.location)
    } else {
        matrix_sdk::SqliteStoreConfig::new(&store.location).pool_max_size(SQLITE_POOL_SIZE)
    };
    let Some(passphrase) = store.passphrase.as_deref() else {
        return config;
    };
    match STANDARD.decode(passphrase) {
        Ok(key) if key.len() == 32 && STANDARD.encode(&key) == passphrase => {
            config.high_entropy_passphrase(Some(&key), matrix_sdk_sqlite::Base64Variant::Padded)
        }
        _ => config.passphrase(Some(passphrase)),
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
impl MudrixClient {
    /// Leaves the session's store as sign-in would have: the SDK client is built over it with
    /// the same settings, which creates the databases. Needs no server, unlike `build_client`,
    /// which looks the homeserver up. Tests that restore a session without signing in call
    /// this first.
    pub(crate) async fn create_store_for_tests(session: &Session, store: &StoreConfig) {
        Self::build_restored_client(&session.homeserver_url, store)
            .await
            .expect("the store should open");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn homeserver_urls_must_be_https() {
        assert_eq!(
            normalize_homeserver("https://matrix.example.org/").unwrap(),
            "https://matrix.example.org"
        );
        assert_eq!(
            normalize_homeserver("matrix.example.org").unwrap(),
            "matrix.example.org"
        );
        assert_eq!(
            normalize_homeserver("  matrix.example.org:8448/  ").unwrap(),
            "matrix.example.org:8448"
        );
        for bad in ["ftp://matrix.example.org", "https://", "  "] {
            assert!(normalize_homeserver(bad).is_err(), "{bad}");
        }
        // Plain http is for a dev build or a self-hosted server on a private network; a public
        // http server is refused in a release build.
        assert_eq!(
            normalize_homeserver("http://matrix.example.org").is_ok(),
            cfg!(debug_assertions)
        );
        assert!(normalize_homeserver("http://172.30.18.177:6167").is_ok());
        assert!(normalize_homeserver("http://nas.local:8008").is_ok());
        assert!(normalize_homeserver("http://127.0.0.1:8008").is_ok());
        // An existing session keeps restoring even if its server was recorded as http.
        assert_eq!(
            normalize_restored_homeserver("http://matrix.example.org").unwrap(),
            "http://matrix.example.org"
        );
        assert!(normalize_restored_homeserver("ftp://matrix.example.org").is_err());
    }

    #[test]
    fn media_over_the_ceiling_is_refused_on_every_path() {
        // At (and under) the limit every path may return its buffer.
        assert!(ensure_media_within_limit(0).is_ok());
        assert!(ensure_media_within_limit(MAX_MEDIA_BYTES).is_ok());
        // One byte over is refused, also when the full file stands in for a thumbnail.
        let error = ensure_media_within_limit(MAX_MEDIA_BYTES + 1).unwrap_err();
        assert!(error.to_string().contains("100 MiB"), "{error}");
        assert!(ensure_media_within_limit(u64::MAX).is_err());
    }

    #[test]
    fn the_full_file_stands_in_only_when_the_server_cannot_make_a_thumbnail() {
        for status in [400, 404, 413] {
            assert!(has_no_thumbnail(status));
        }
        // Signed out, rate limited or a server in trouble: the full file would fail as well
        for status in [401, 403, 429, 500, 502, 504] {
            assert!(!has_no_thumbnail(status));
        }
    }

    fn token_pair(access: &str) -> SessionTokens {
        SessionTokens {
            access_token: access.into(),
            refresh_token: Some(format!("{access}-refresh")),
        }
    }

    #[test]
    fn restore_candidates_prefer_stamped_file_then_saved() {
        // Another process refreshed and stamped the file: adopted first, saved as fallback.
        assert_eq!(
            restore_candidates(token_pair("saved"), Some(token_pair("file")), None),
            vec![token_pair("file"), token_pair("saved")]
        );
        // The file holds the very tokens the session was saved with: one candidate only.
        assert_eq!(
            restore_candidates(token_pair("saved"), Some(token_pair("saved")), None),
            vec![token_pair("saved")]
        );
        // No file at all: the saved session alone, no network validation at restore.
        assert_eq!(
            restore_candidates(token_pair("saved"), None, None),
            vec![token_pair("saved")]
        );
    }

    #[test]
    fn restore_candidates_defer_a_legacy_file_behind_the_saved_session() {
        // #442: a stale legacy file must not replace a saved session that may still work;
        // it is tried only when the saved pair is proven rejected.
        assert_eq!(
            restore_candidates(token_pair("saved"), None, Some(token_pair("legacy"))),
            vec![token_pair("saved"), token_pair("legacy")]
        );
        // A legacy file holding the saved tokens is not a second candidate.
        assert_eq!(
            restore_candidates(token_pair("saved"), None, Some(token_pair("saved"))),
            vec![token_pair("saved")]
        );
        // A stamped file outranks a legacy one entirely.
        assert_eq!(
            restore_candidates(
                token_pair("saved"),
                Some(token_pair("file")),
                Some(token_pair("legacy"))
            ),
            vec![token_pair("file"), token_pair("saved")]
        );
    }

    #[test]
    fn adoption_resumes_only_a_rejected_wanted_sync_with_new_loaded_tokens() {
        // Rejected, sync wanted, new pair, loaded: adoption resumes the stopped sync.
        assert!(adopt_resumes_sync(true, true, true, true));
        // No proven rejection to recover from: adoption alone never starts sync.
        assert!(!adopt_resumes_sync(false, true, true, true));
        // The adopted pair is the one already held (and possibly already rejected):
        // lifting the gate and restarting would only loop against the server.
        assert!(!adopt_resumes_sync(true, false, true, true));
        // The new pair never entered the SDK (its refresh failed): do not restart
        // sync against the old tokens.
        assert!(!adopt_resumes_sync(true, true, false, true));
        // Explicitly stopped (or never started) sync stays stopped on adoption.
        assert!(!adopt_resumes_sync(true, true, true, false));
    }

    #[test]
    fn blurhash_round_trips() {
        let rgba = vec![200u8; 4 * 8 * 6];
        let hash = encode_blurhash(&rgba, 8, 6).unwrap();
        assert_eq!(decode_blurhash(&hash, 4, 4).unwrap().len(), 4 * 4 * 4);
        assert!(encode_blurhash(&rgba, 8, 5).is_err());
    }

    #[test]
    fn blurhash_refuses_empty_or_oversized_dimensions_before_working() {
        for (width, height) in [
            (0u32, 0u32),
            (0, 6),
            (8, 0),
            (4000, 4000),
            (u32::MAX, u32::MAX),
        ] {
            let error = encode_blurhash(&[], width, height).unwrap_err().to_string();
            assert!(
                error.contains("blurhash needs"),
                "{width} × {height}: {error}"
            );
        }
        // A legitimately large image is still under the budget.
        let rgba = vec![128u8; 4 * 512 * 512];
        assert!(encode_blurhash(&rgba, 512, 512).is_ok());
    }

    #[cfg(debug_assertions)]
    #[test]
    fn plain_http_is_allowed_while_developing() {
        for ok in [
            "http://localhost:8008",
            "http://127.0.0.1:8008",
            "http://[::1]:8008",
            "http://172.30.18.177:6167",
            "http://nas.local:8008",
        ] {
            assert!(normalize_homeserver(ok).is_ok(), "{ok}");
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn opens_a_store_that_others_are_migrating() {
        for round in 0..10 {
            let dir = std::env::temp_dir()
                .join(format!("mudrix-migrating-{}-{round}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let store: StoreConfig =
                serde_json::from_value(serde_json::json!({ "location": dir })).unwrap();
            let opening: Vec<_> = (0..4)
                .map(|_| {
                    let store = store.clone();
                    tokio::spawn(async move {
                        MudrixClient::build_restored_client("http://localhost:1", &store)
                            .await
                            .map(drop)
                    })
                })
                .collect();
            for open in opening {
                open.await.unwrap().unwrap();
            }
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    mod crypto_store {
        use super::*;

        fn unique_dir(name: &str) -> std::path::PathBuf {
            std::env::temp_dir().join(format!("mudrix-crypto-store-{name}-{}", std::process::id()))
        }

        fn store_in(dir: &std::path::Path) -> StoreConfig {
            serde_json::from_value(serde_json::json!({ "location": dir })).unwrap()
        }

        fn session() -> Session {
            Session {
                homeserver_url: "http://127.0.0.1:9".into(),
                user_id: "@me:localhost".into(),
                device_id: "ME".into(),
                access_token: "token".into(),
                refresh_token: None,
                oauth_client_id: None,
            }
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn the_sdk_creates_the_crypto_database_when_it_builds_a_store() {
            let dir = unique_dir("name");
            MudrixClient::build_restored_client("http://127.0.0.1:9", &store_in(&dir))
                .await
                .unwrap();
            assert!(
                dir.join(CRYPTO_DATABASE).is_file(),
                "the SDK no longer names its crypto database {CRYPTO_DATABASE}: update the constant"
            );
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn restore_refuses_a_store_without_a_crypto_database_and_creates_nothing() {
            let missing = unique_dir("missing");
            let error = MudrixClient::restore(session(), store_in(&missing))
                .await
                .err()
                .expect("a missing store must not restore");
            assert!(matches!(error, Error::StoreMissing), "{error:?}");
            assert!(!missing.exists());

            let empty = unique_dir("empty");
            std::fs::create_dir_all(&empty).unwrap();
            std::fs::write(empty.join("account-avatar.png"), b"x").unwrap();
            let error = MudrixClient::restore(session(), store_in(&empty))
                .await
                .err()
                .expect("a store folder without the database must not restore");
            assert!(matches!(error, Error::StoreMissing), "{error:?}");
            assert_eq!(std::fs::read_dir(&empty).unwrap().count(), 1);
            std::fs::remove_dir_all(&empty).unwrap();
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn restore_accepts_the_store_sign_in_created() {
            let dir = unique_dir("created");
            let store = store_in(&dir);
            MudrixClient::create_store_for_tests(&session(), &store).await;
            MudrixClient::restore(session(), store)
                .await
                .map(drop)
                .expect("the store sign-in created should restore");
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn only_a_certainly_absent_database_counts_as_missing() {
            let dir = unique_dir("check");
            std::fs::create_dir_all(&dir).unwrap();
            assert!(crypto_store_missing(&store_in(&dir)));
            std::fs::write(dir.join(CRYPTO_DATABASE), b"").unwrap();
            assert!(!crypto_store_missing(&store_in(&dir)));
            // Not a folder: the lookup fails with something else than "not found"
            let file = dir.join("file");
            std::fs::write(&file, b"").unwrap();
            assert!(!crypto_store_missing(&store_in(&file)));
            assert!(!crypto_store_missing(&store_in(std::path::Path::new(""))));
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}
