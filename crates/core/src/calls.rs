//! MatrixRTC calls: who is in a room's call, joining and leaving it, ringing, and the
//! media encryption keys. Media itself (LiveKit) is up to each platform; this provides
//! what it needs to connect: the SFU URL and token, and the keys per participant.

use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE_NO_PAD},
    Engine,
};
use futures_util::{
    future::{select, Either},
    stream, StreamExt,
};
use matrix_sdk::ruma::exports::http::StatusCode;
use matrix_sdk::{
    config::RequestConfig,
    deserialized_responses::{EncryptionInfo, RawAnySyncOrStrippedState},
    event_handler::EventHandlerDropGuard,
    ruma::{
        api::{
            client::{
                account::request_openid_token,
                delayed_events::{
                    delayed_state_event, send_delayed_event,
                    update_delayed_event::{
                        msc4140_v1 as update_delayed_v1, msc4140_v2 as update_delayed_v2,
                        UpdateAction,
                    },
                    DelayParameters,
                },
                discovery::get_capabilities,
                state::send_state_event,
            },
            error::{ErrorKind, FromHttpResponseError, RetryAfter},
            SupportedVersions,
        },
        events::{
            AnySyncStateEvent, AnySyncTimelineEvent, AnyToDeviceEvent, AnyToDeviceEventContent,
            StateEventType, TimelineEventType,
        },
        serde::Raw,
        MilliSecondsSinceUnixEpoch, TransactionId,
    },
    sleep::sleep,
    HttpError, Room,
};
use matrix_sdk_crypto::{CollectStrategy, TrustRequirement};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use url::{Position, Url};

use crate::{livekit_api, rooms::parse_room_id, Error, MudrixClient, Result};

pub(crate) const CALL_MEMBER_EVENT: &str = "org.matrix.msc3401.call.member";
pub(crate) const VOICE_ROOM_TYPE: &str = "org.matrix.msc3417.call";
const KEYS_EVENT: &str = "io.element.call.encryption_keys";
const NOTIFICATION_EVENT: &str = "org.matrix.msc4075.rtc.notification";
const NOTIFICATION_EVENT_STABLE: &str = "m.rtc.notification";
const DECLINE_EVENT: &str = "org.matrix.msc4310.rtc.decline";
const CALL_REACTION_EVENT: &str = "io.element.call.reaction";
const RAISED_HAND_KEY: &str = "🖐️";
/// The slot of a room's call, as the call servers know it
const CALL_SLOT: &str = "m.call#ROOM";
const RTC_FOCI_WELL_KNOWN_KEY: &str = "org.matrix.msc4143.rtc_foci";

/// How often the delayed leave is pushed back
const DELAYED_LEAVE_RESTART_MS: u64 = 4_000;
/// Optional homeserver delegation of the delayed leave gets its own short deadline and never
/// delays or invalidates the SFU token; the local delayed-leave heartbeat stays the fallback.
const DELEGATE_LEAVE_TIMEOUT_MS: u64 = 2_000;
/// A restart that takes longer counts as a network error
const DELAYED_LEAVE_RESTART_TIMEOUT_MS: u64 = 2_000;
const MEMBERSHIP_EXPIRES_MS: u64 = 4 * 60 * 60 * 1000;
/// Without delayed events nothing removes a vanished client's membership but its `expires`, so it
/// is kept short (and renewed often)
const NO_DELAY_MEMBERSHIP_EXPIRES_MS: u64 = 15 * 60 * 1000;
/// Memberships are renewed at least this often, a little before they run out
const MEMBERSHIP_RENEW_MAX_MS: u64 = 60 * 60 * 1000;
/// Renewals go out a quarter of the period early, at most this much
const MEMBERSHIP_RENEW_HEADROOM_MAX_MS: u64 = 60_000;
/// Joining gives up when the homeserver doesn't take the membership within this
const JOIN_MEMBERSHIP_TIMEOUT_MS: u64 = 30_000;
/// The whole token fetch (OpenID token, then one or two call server requests). Each call server
/// request already gives up after `CALL_SERVER_TIMEOUT_MS`, so this is longer than one of them
/// (a single slow request reports its own "didn't answer in time") and shorter than
/// `MEDIA_CONNECT_TIMEOUT_MS`, so a stuck fetch still ends before joining times out.
const SFU_TOKEN_TIMEOUT_MS: u64 = 25_000;
/// Joining fails when media hasn't connected this long after the session started running
const MEDIA_CONNECT_TIMEOUT_MS: u64 = 30_000;
/// Joining shows as slow after this
const JOINING_SLOW_MS: u64 = 8_000;
/// A media drop shows as "reconnecting" only once it lasts this long, and then stays shown at
/// least `RECONNECTING_MIN_VISIBLE_MS` so it doesn't flicker
const RECONNECTING_SHOW_MS: u64 = 1_500;
const RECONNECTING_MIN_VISIBLE_MS: u64 = 1_000;
/// A missing own membership shows as "reconnecting" once it lasts this long
const MEMBERSHIP_GAP_SHOW_MS: u64 = 10_000;
/// Media down for this long ends the call
const RECONNECT_GIVE_UP_MS: u64 = 120_000;
const TICK_MS: u64 = 500;
const NETWORK_RETRY_MS: u64 = 3_000;
const MAX_NETWORK_RETRIES: u32 = 40;
const MAX_RATE_LIMIT_RETRIES: u32 = 10;
const RING_LIFETIME_MS: u64 = 30_000;
/// A ring (or a caller's new membership) older than this doesn't ring anymore
const RING_TIMEOUT_MS: u64 = 45_000;
/// A membership's `expires` never counts for more than this, whatever the event claims
const MAX_MEMBERSHIP_EXPIRES_MS: u64 = 6 * 60 * 60 * 1000;
/// Timestamps more than this ahead of the local clock are forged or badly skewed
const MAX_SENDER_SKEW_MS: u64 = 5 * 60 * 1000;
/// A key shared this recently is handed to new joiners instead of rotating (kept above
/// `KEY_USE_DELAY_MS` so rapid joins don't rotate before a pending key takes effect)
const KEY_ROTATION_GRACE_MS: u64 = 10_000;
/// Others need a moment to receive a new key over to-device messaging before media is encrypted
/// with it (matches Element Call's 5s delay)
const KEY_USE_DELAY_MS: u64 = 5_000;
/// The same wait when nobody in the call has the key it replaces: until the switch they can't
/// hear this device at all, so a long wait would only cost them its first words
const UNHEARD_KEY_USE_DELAY_MS: u64 = 1_000;
/// How soon to try again to reach the members whose devices weren't known yet, and the cap on
/// how far apart the tries get
const KEY_RETRY_MS: u64 = 1_000;
const KEY_RETRY_MAX_MS: u64 = 30_000;

/// One device in a room's call
#[derive(Clone, Debug, Serialize, PartialEq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallMember {
    pub user_id: String,
    pub device_id: String,
    /// How the SFU and the media keys know this device: `@user:server:DEVICE`, or a hash of it
    /// when the homeserver gives out the call server's tokens
    pub identity: String,
    /// The LiveKit service this device publishes to
    pub service_url: Option<String>,
    /// `audio` or `video`
    pub intent: Option<String>,
    pub joined_at: u64,
    pub is_own_device: bool,
    /// Reactions and raised hands refer to this event
    pub membership_event_id: Option<String>,
    /// The name to show, with the user ID added when others in the room share it
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

/// What a platform needs to connect to a LiveKit SFU
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SfuConfig {
    pub service_url: String,
    pub url: String,
    pub jwt: String,
    pub identity: String,
    /// The LiveKit room the token is for: services leading to the same SFU room share a connection
    pub alias: String,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum CallEvent {
    /// Everyone in the call, oldest first
    Members {
        members: Vec<CallMember>,
    },
    /// A media key for a participant (the own one too); keep every index
    Key {
        identity: String,
        index: u32,
        /// Base64
        key: String,
    },
    /// Everyone rung declined (`user_id` is the last of them)
    Declined {
        user_id: String,
    },
    /// Nobody answered the ring
    Unanswered,
    /// An emoji someone sent into the call (show it briefly)
    Reaction {
        identity: String,
        emoji: String,
    },
    HandRaised {
        identity: String,
        raised: bool,
    },
    /// `fatal`: the call is over (and has been left, unless `kind` is `replaced`)
    Error {
        message: String,
        fatal: bool,
        kind: CallErrorKind,
    },
    /// What to show about the connection; only sent while the platform reports its media with
    /// `CallSession::report_media`
    Status {
        status: CallStatus,
    },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallStatus {
    /// Waiting for media to connect
    JoiningMedia,
    /// Media is up, the own membership hasn't shown up yet
    JoiningMembership,
    /// Joining takes longer than usual
    JoiningSlow,
    Connected,
    /// Media or the membership dropped for a while: getting them back
    Reconnecting,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallErrorKind {
    /// The membership can't be kept up
    Membership,
    /// Joining took too long
    Timeout,
    /// Media stayed disconnected too long
    Disconnected,
    /// This device joined the call somewhere else (another window): the call goes on there
    Replaced,
    /// The call server removed this device or closed the call
    Removed,
}

/// The platform's media connection, as reported with `CallSession::report_media`
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MediaState {
    Connecting,
    Connected,
    Reconnecting,
    Disconnected,
}

/// Someone calling: a ring (direct chats) or call notification (other rooms) whose sender is
/// in the call
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct IncomingCall {
    pub room_id: String,
    pub room_name: Option<String>,
    /// The ring or notification event to decline
    pub event_id: String,
    pub sender: String,
    pub sender_name: Option<String>,
    /// Ring audibly (DMs and rooms up to 10 members), or just show a notification
    pub ring: bool,
    pub intent: Option<String>,
    /// Milliseconds since the Unix epoch
    pub expires_at: u64,
}

/// Why a ring stopped
#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RingEnd {
    /// One of the user's devices joined the call, this one included
    Answered,
    /// Declined on one of the user's devices, this one included
    Declined,
    /// The caller left before anyone answered: missed
    CallerLeft,
    /// Nobody answered in time: missed
    Expired,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum IncomingCallEvent {
    /// Someone is calling; a later ring in the same room replaces this one
    Ringing { call: IncomingCall },
    /// The ring in the call's room is over
    Ended { call: IncomingCall, reason: RingEnd },
}

/// Rings the app learned of from a push before (or while) it watches for incoming calls
#[derive(Default)]
pub(crate) struct ExpectedRings {
    pending: Vec<IncomingCall>,
    sender: Option<futures_channel::mpsc::UnboundedSender<IncomingCall>>,
}

impl ExpectedRings {
    /// Hands the ring to the running watcher, or keeps it (one per room) for the next one
    fn add(&mut self, call: IncomingCall) {
        let call = match &self.sender {
            Some(sender) => match sender.unbounded_send(call) {
                Ok(()) => return,
                Err(error) => error.into_inner(),
            },
            None => call,
        };
        self.pending.retain(|c| c.room_id != call.room_id);
        self.pending.push(call);
    }
}

pub(crate) fn is_call_notification(kind: &str) -> bool {
    kind == NOTIFICATION_EVENT || kind == NOTIFICATION_EVENT_STABLE
}

/// Who is in a room's call, as the room list shows it
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct RoomCallState {
    /// Users in the call, oldest first, once each
    pub participants: Vec<String>,
    /// This device is in the call
    pub joined: bool,
    /// The user is in the call on another device only
    pub joined_elsewhere: bool,
}

pub(crate) async fn room_call_state(room: &Room) -> RoomCallState {
    let client = room.client();
    let own = (
        client
            .user_id()
            .map(ToString::to_string)
            .unwrap_or_default(),
        client
            .device_id()
            .map(ToString::to_string)
            .unwrap_or_default(),
    );
    let Ok(members) = call_members_of(room, own.clone(), false).await else {
        return RoomCallState::default();
    };
    let mut participants: Vec<String> = Vec::new();
    for member in &members {
        if !participants.contains(&member.user_id) {
            participants.push(member.user_id.clone());
        }
    }
    let joined = members.iter().any(|m| m.is_own_device);
    RoomCallState {
        participants,
        joined,
        joined_elsewhere: !joined && members.iter().any(|m| m.user_id == own.0),
    }
}

pub(crate) fn is_voice_room(room: &Room) -> bool {
    room.room_type()
        .is_some_and(|t| t.to_string() == VOICE_ROOM_TYPE)
}

fn is_direct(room: &Room) -> bool {
    room.direct_targets_length() > 0
}

/// Rooms up to this size ring everyone, like a DM (Discord's group DMs); larger rooms only get
/// a quiet notification
const RING_MAX_MEMBERS: u64 = 10;

/// Whether starting a call here rings the others, rather than just notifying them
fn rings(room: &Room) -> bool {
    !is_voice_room(room) && (is_direct(room) || room.joined_members_count() <= RING_MAX_MEMBERS)
}

/// Whether a call is already going: anyone but this device is in it, the user's other
/// devices included. Joining such a call never rings.
fn call_running(members: &[CallMember]) -> bool {
    members.iter().any(|m| !m.is_own_device)
}

/// How long memberships last and how fast a vanished client drops out. The defaults match
/// the original app; examples shorten them to watch renewals happen.
#[derive(Clone, Copy, Debug)]
pub struct CallTimings {
    pub membership_expiry: Duration,
    pub delayed_leave: Duration,
}

impl Default for CallTimings {
    fn default() -> Self {
        Self {
            membership_expiry: Duration::from_millis(MEMBERSHIP_EXPIRES_MS),
            delayed_leave: Duration::from_secs(18),
        }
    }
}

fn now_ms() -> u64 {
    u64::from(MilliSecondsSinceUnixEpoch::now().0)
}

/// When someone else's event claims to be from: a timestamp more than a few minutes ahead of
/// the local clock is treated as now, so a forged value can't make something look fresh.
fn sender_time(ts: u64, now: u64) -> u64 {
    if ts > now.saturating_add(MAX_SENDER_SKEW_MS) {
        now
    } else {
        ts
    }
}

/// Whether the account keeps unverified devices out (`exclude_insecure_devices`). The client is
/// built with `CrossSignedOrLegacy` decryption and identity-based sharing together (see
/// `client.rs`), so the decryption setting tells.
fn excludes_insecure_devices(client: &matrix_sdk::Client) -> bool {
    matches!(
        client.decryption_settings().sender_device_trust_requirement,
        TrustRequirement::CrossSignedOrLegacy | TrustRequirement::CrossSigned
    )
}

fn call_error(error: impl std::fmt::Display) -> Error {
    Error::Sdk(error.to_string())
}

/// A service URL, optionally followed by `#server_name` when the call server belongs to another
/// homeserver (MSC4195). The suffix is only carried app-side; requests use the plain URL.
fn service_url_parts(service_url: &str) -> (&str, Option<&str>) {
    let trimmed = service_url.trim();
    match trimmed.split_once('#') {
        Some((url, server)) => {
            let server = server.trim();
            (url.trim(), (!server.is_empty()).then_some(server))
        }
        None => (trimmed, None),
    }
}

/// A URL as it is compared and kept: lowercase scheme and host, no default port, no trailing
/// slash. Anything that doesn't parse keeps the old trimming.
fn normalize_url(url: &str) -> String {
    let trimmed = url.trim();
    let Ok(parsed) = Url::parse(trimmed) else {
        return trimmed.trim_end_matches('/').to_owned();
    };
    let mut normalized = parsed[..Position::BeforePath].to_owned();
    normalized.push_str(parsed.path().trim_end_matches('/'));
    if let Some(query) = parsed.query() {
        normalized.push('?');
        normalized.push_str(query);
    }
    if let Some(fragment) = parsed.fragment() {
        normalized.push('#');
        normalized.push_str(fragment);
    }
    normalized
}

/// The schemes accepted here: the TLS ones always; a debug build also takes plain `http`/`ws`
/// from any host, so a LAN dev server can be used. A release build would send the account's
/// token in the clear.
fn scheme_allowed(url: &Url, schemes: &[&str]) -> bool {
    let scheme = url.scheme();
    schemes.contains(&scheme) || (cfg!(debug_assertions) && matches!(scheme, "http" | "ws"))
}

/// A call server URL that is safe to send the account's OpenID token to.
fn secure_service_url(url: &str) -> Option<Url> {
    let parsed = Url::parse(url).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    scheme_allowed(&parsed, &["https"]).then_some(parsed)
}

/// Whether a call server may be used, and with that receive this account's OpenID token: one the
/// homeserver itself advertises, or, when it advertises none, an https server on the homeserver's
/// domain.
fn service_url_allowed(url: &str, discovered: &[CallServer], homeserver: Option<&str>) -> bool {
    let normalized = normalize_url(url);
    let advertised = discovered.iter().find(|server| server.url == normalized);
    if advertised.is_some_and(|server| server.sfu.is_some()) {
        return true;
    }
    let Some(parsed) = secure_service_url(url) else {
        return false;
    };
    if advertised.is_some() {
        return true;
    }
    if !discovered.is_empty() {
        return false;
    }
    let (Some(host), Some(homeserver)) = (parsed.host_str(), homeserver) else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    let homeserver = homeserver.trim_end_matches('.').to_ascii_lowercase();
    host == homeserver || host.ends_with(&format!(".{homeserver}"))
}

/// The URL a call server says media goes to: `https` or `wss`, plus plain `http`/`ws` in a
/// debug build.
fn is_secure_livekit_url(url: &str) -> bool {
    Url::parse(url).is_ok_and(|url| scheme_allowed(&url, &["https", "wss"]))
}

/// A LiveKit SFU's own address, as opposed to that of a service giving out tokens for one
fn is_sfu_url(url: &str) -> bool {
    Url::parse(url)
        .is_ok_and(|url| matches!(url.scheme(), "wss" | "ws") && scheme_allowed(&url, &["wss"]))
}

/// A call server the homeserver advertises
#[derive(Clone, Debug, PartialEq)]
struct CallServer {
    /// What memberships name it by, normalised
    url: String,
    /// The SFU's address as advertised, when it has no service of its own giving out tokens: the
    /// homeserver does then (MSC4195)
    sfu: Option<String>,
    /// The homeserver that gives out tokens for the SFU, when it isn't the account's own
    server_name: Option<String>,
}

/// Every LiveKit call server in a list of transports, under the final type (`m.livekit`) or the
/// older one
fn call_servers_from(list: Option<&Value>) -> Vec<CallServer> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|t| {
            let kind = t.get("type").and_then(Value::as_str);
            matches!(kind, Some("m.livekit" | "livekit"))
        })
        .filter_map(|t| {
            let field = |name: &str| t.get(name).and_then(Value::as_str);
            if let Some(service) = field("livekit_service_url") {
                return Some(CallServer {
                    url: normalize_url(service),
                    sfu: None,
                    server_name: None,
                });
            }
            let sfu = field("url").filter(|url| is_sfu_url(url))?;
            Some(CallServer {
                url: normalize_url(sfu),
                sfu: Some(sfu.to_owned()),
                server_name: field("server_name").map(ToOwned::to_owned),
            })
        })
        .collect()
}

/// The advertised call servers in order of preference. Memberships are written in the older form,
/// which names a service: without one in the homeserver's own list, those from the older
/// announcement come first.
fn preferred_call_servers(listed: Vec<CallServer>, older: Vec<CallServer>) -> Vec<CallServer> {
    let (mut servers, sfus): (Vec<_>, Vec<_>) = listed
        .into_iter()
        .chain(older)
        .partition(|server| server.sfu.is_none());
    servers.extend(sfus);
    servers
}

/// How the SFU and the media keys know a device: by its ID, or by a hash of it when the
/// homeserver gives out the tokens (MSC4195)
fn participant_identity(user_id: &str, device_id: &str, service_url: Option<&str>) -> String {
    let member_id = format!("{user_id}:{device_id}");
    if service_url.is_some_and(is_sfu_url) {
        let input = json!([user_id, member_id]).to_string();
        STANDARD_NO_PAD.encode(Sha256::digest(input))
    } else {
        member_id
    }
}

/// Client well-knowns per account, kept for the session
static WELL_KNOWN: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());
/// Call servers each account's homeserver advertised, and when they were discovered
static RTC_TRANSPORTS: Mutex<Vec<(String, u64, Vec<CallServer>)>> = Mutex::new(Vec::new());
/// Accounts whose server is known to support calls
static RTC_SUPPORTED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// RTC transports change rarely; discover them at most hourly
const RTC_TRANSPORTS_TTL_MS: u64 = 60 * 60 * 1000;
/// A discovery that found nothing is retried sooner: the server may just have been unreachable
const RTC_TRANSPORTS_EMPTY_TTL_MS: u64 = 5 * 60 * 1000;
/// A call server that doesn't answer fails the call instead of leaving it connecting forever
const CALL_SERVER_TIMEOUT_MS: u64 = 20_000;
/// Discovery must never hold up a call list
const RTC_DISCOVERY_TIMEOUT_MS: u64 = 5_000;

/// Fetches a `.well-known/matrix/client` document (send and body read), giving up after
/// `timeout_ms`: a stalled homeserver must not leave discovery pending forever. `None` on any
/// failure, so callers stay lenient.
async fn fetch_client_well_known(url: &str, timeout_ms: u64) -> Option<Value> {
    within(timeout_ms, async {
        let response = reqwest::Client::new().get(url).send().await.ok()?;
        if response.status().is_success() {
            let content: Value = response.json().await.ok()?;
            Some(content)
        } else {
            None
        }
    })
    .await
    .flatten()
}

/// The account server's `.well-known/matrix/client`, fetched once per session; `None` when it
/// can't be read.
async fn account_well_known(client: &matrix_sdk::Client) -> Option<Value> {
    let user_id = client.user_id()?.to_owned();
    let cached = WELL_KNOWN
        .lock()
        .unwrap()
        .iter()
        .find(|(user, _)| *user == user_id.as_str())
        .map(|(_, content)| content.clone());
    if cached.is_some() {
        return cached;
    }
    let url = format!(
        "https://{}/.well-known/matrix/client",
        user_id.server_name()
    );
    let content = fetch_client_well_known(&url, RTC_DISCOVERY_TIMEOUT_MS).await?;
    WELL_KNOWN
        .lock()
        .unwrap()
        .push((user_id.to_string(), content.clone()));
    Some(content)
}

/// The call servers this account's homeserver advertises: the authenticated RTC transports
/// endpoint (MSC4143), and the client well-known when that names no LiveKit service. Cached per
/// account, so member changes don't fetch it again and again.
async fn discovered_rtc_transports(client: &matrix_sdk::Client) -> Vec<CallServer> {
    let Some(user_id) = client.user_id().map(ToString::to_string) else {
        return Vec::new();
    };
    let now = now_ms();
    let cached = RTC_TRANSPORTS
        .lock()
        .unwrap()
        .iter()
        .find(|(user, at, servers)| {
            let ttl = if servers.is_empty() {
                RTC_TRANSPORTS_EMPTY_TTL_MS
            } else {
                RTC_TRANSPORTS_TTL_MS
            };
            *user == user_id && now.saturating_sub(*at) < ttl
        })
        .map(|(_, _, servers)| servers.clone());
    if let Some(servers) = cached {
        return servers;
    }
    let mut listed = Vec::new();
    let mut older = Vec::new();
    // What was found by then counts even if the well-known doesn't answer in time
    within(RTC_DISCOVERY_TIMEOUT_MS, async {
        if let Ok(Some(transports)) = client.fetch_rtc_transports().await {
            listed = call_servers_from(serde_json::to_value(transports).ok().as_ref());
        }
        if listed.iter().all(|server| server.sfu.is_some()) {
            let well_known = account_well_known(client).await;
            older = call_servers_from(
                well_known
                    .as_ref()
                    .and_then(|w| w.get(RTC_FOCI_WELL_KNOWN_KEY)),
            );
        }
    })
    .await;
    let servers = preferred_call_servers(listed, older);
    let mut transports = RTC_TRANSPORTS.lock().unwrap();
    transports.retain(|(user, _, _)| *user != user_id);
    transports.push((user_id, now, servers.clone()));
    servers
}

/// What the homeserver needs to give out a token for a discovered call server.
#[derive(Clone, Debug, PartialEq)]
struct ServiceTarget {
    /// The SFU's address when the homeserver gives out its tokens (MSC4195)
    sfu: Option<String>,
    /// The SFU's homeserver, when it isn't the account's own
    server_name: Option<String>,
}

/// Refuses a call server the homeserver doesn't offer, before any token is sent to it. Returns
/// the SFU's address and homeserver if the homeserver gives out its tokens.
async fn ensure_service_url(
    client: &matrix_sdk::Client,
    service_url: &str,
) -> Result<ServiceTarget> {
    let (base_url, encoded_server) = service_url_parts(service_url);
    let base_url = normalize_url(base_url);
    let discovered = discovered_rtc_transports(client).await;
    let homeserver = client.homeserver().host_str().map(ToOwned::to_owned);
    if !service_url_allowed(&base_url, &discovered, homeserver.as_deref()) {
        return Err(Error::Call(
            "this call server isn't offered by the homeserver".into(),
        ));
    }
    let Some(server) = discovered.into_iter().find(|server| server.url == base_url) else {
        return Ok(ServiceTarget {
            sfu: None,
            server_name: None,
        });
    };
    let sfu = server.sfu;
    let own_server = client
        .user_id()
        .map(|user| user.server_name().as_str().to_owned());
    let server_name = if sfu.is_some() {
        encoded_server
            .map(ToOwned::to_owned)
            .or(server.server_name)
            .filter(|server_name| Some(server_name.as_str()) != own_server.as_deref())
    } else {
        None
    };
    Ok(ServiceTarget { sfu, server_name })
}

fn is_livekit_transport(transport: &Value) -> bool {
    matches!(
        transport.get("type").and_then(Value::as_str),
        Some("m.livekit" | "livekit")
    )
}

fn service_url_with_server(
    url: &str,
    explicit_server: Option<&str>,
    sender_server: Option<&str>,
    own_server: Option<&str>,
) -> String {
    let (base, existing_server) = service_url_parts(url);
    let base = normalize_url(base);
    if !is_sfu_url(&base) {
        return base;
    }
    let server = explicit_server
        .filter(|server| !server.is_empty())
        .or(existing_server)
        .or(sender_server);
    match server.filter(|server| Some(*server) != own_server) {
        Some(server) => format!("{base}#{server}"),
        None => base,
    }
}

/// The transport a membership announces for this device: the legacy service form when the call
/// server gives out tokens itself, otherwise the SFU's address and its homeserver when remote.
fn membership_transport(room_id: &str, service_url: &str) -> Value {
    let (base, server) = service_url_parts(service_url);
    let base = normalize_url(base);
    if is_sfu_url(&base) {
        let mut transport = json!({
            "type": "livekit",
            "url": base,
            "livekit_alias": room_id,
        });
        if let Some(server) = server {
            transport["server_name"] = json!(server);
        }
        transport
    } else {
        json!({
            "type": "livekit",
            "livekit_service_url": base,
            "livekit_alias": room_id,
        })
    }
}

fn member_service_url(
    foci: &[Value],
    sender_server: Option<&str>,
    own_server: Option<&str>,
) -> Option<String> {
    let livekit = || foci.iter().filter(|f| is_livekit_transport(f));
    if let Some((url, transport)) = livekit()
        .find_map(|transport| Some((transport.get("livekit_service_url")?.as_str()?, transport)))
    {
        return Some(service_url_with_server(
            url,
            transport.get("server_name").and_then(Value::as_str),
            sender_server,
            own_server,
        ));
    }
    let (url, transport) = livekit().find_map(|transport| {
        let url = transport.get("url")?.as_str()?;
        is_sfu_url(url).then_some((url, transport))
    })?;
    Some(service_url_with_server(
        url,
        transport.get("server_name").and_then(Value::as_str),
        sender_server,
        own_server,
    ))
}

fn user_server_name(user_id: &str) -> Option<&str> {
    <&matrix_sdk::ruma::UserId>::try_from(user_id)
        .ok()
        .map(|user| user.server_name().as_str())
}

fn parse_member(event: &Value, own: (&str, &str), now: u64) -> Option<CallMember> {
    let content = event.get("content")?;
    if content.get("application")?.as_str()? != "m.call"
        || content.get("scope").and_then(Value::as_str) != Some("m.room")
        || content
            .get("call_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            != ""
    {
        return None;
    }
    let user_id = event.get("sender")?.as_str()?.to_owned();
    let device_id = content.get("device_id")?.as_str()?.to_owned();
    let joined_at = sender_time(
        content
            .get("created_ts")
            .and_then(Value::as_u64)
            .or_else(|| event.get("origin_server_ts")?.as_u64())?,
        now,
    );
    // `expires` is whatever the sender put there: never let a membership outlive the maximum
    let expires = content
        .get("expires")
        .and_then(Value::as_u64)
        .unwrap_or(MEMBERSHIP_EXPIRES_MS)
        .min(MAX_MEMBERSHIP_EXPIRES_MS);
    if joined_at.saturating_add(expires) < now {
        return None;
    }
    let service_url = content
        .get("foci_preferred")
        .and_then(Value::as_array)
        .and_then(|foci| {
            member_service_url(foci, user_server_name(&user_id), user_server_name(own.0))
        });
    Some(CallMember {
        identity: participant_identity(&user_id, &device_id, service_url.as_deref()),
        is_own_device: user_id == own.0 && device_id == own.1,
        membership_event_id: event
            .get("event_id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        intent: content
            .get("m.call.intent")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        user_id,
        device_id,
        service_url,
        joined_at,
        display_name: None,
        avatar_url: None,
    })
}

fn decode_jwt_claims(jwt: &str) -> Option<Value> {
    let payload = URL_SAFE_NO_PAD
        .decode(jwt.split('.').nth(1)?.trim_end_matches('='))
        .ok()?;
    serde_json::from_slice(&payload).ok()
}

fn random_key() -> Result<[u8; 16]> {
    let mut key = [0u8; 16];
    getrandom::fill(&mut key).map_err(call_error)?;
    Ok(key)
}

pub(crate) fn random_uuid() -> Result<String> {
    let mut b = random_key()?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

/// Runs `future`, giving up after `ms`
async fn within<T>(ms: u64, future: impl Future<Output = T>) -> Option<T> {
    let future = std::pin::pin!(future);
    let timer = std::pin::pin!(sleep(Duration::from_millis(ms)));
    match select(future, timer).await {
        Either::Left((value, _)) => Some(value),
        Either::Right(_) => None,
    }
}

/// Runs `notify`; when it fails, runs `leave` (bounded) before returning the error, so a
/// membership just sent doesn't linger as a ghost until it expires. `leave` isn't run when
/// `notify` succeeds.
async fn notify_or_leave_on_failure(
    notify: impl Future<Output = Result<()>>,
    leave: impl Future<Output = Result<()>>,
) -> Result<()> {
    match notify.await {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = within(5_000, leave).await;
            Err(error)
        }
    }
}

/// What a media state (with the call server's disconnect reason) means: whether to reconnect,
/// and the error that ends the call, if any, with whether to leave
fn media_decision(
    media: MediaState,
    reason: &str,
) -> (bool, Option<(CallErrorKind, String, bool)>) {
    match (media, reason) {
        (MediaState::Disconnected, "CLIENT_INITIATED") => (false, None),
        (MediaState::Disconnected, "DUPLICATE_IDENTITY") => (
            false,
            Some((
                CallErrorKind::Replaced,
                "this device joined the call somewhere else".to_owned(),
                false,
            )),
        ),
        (MediaState::Disconnected, "PARTICIPANT_REMOVED" | "ROOM_DELETED" | "ROOM_CLOSED") => (
            false,
            Some((
                CallErrorKind::Removed,
                format!("the call server ended the call ({reason})"),
                true,
            )),
        ),
        (MediaState::Disconnected, _) => (true, None),
        _ => (false, None),
    }
}

/// How a failed membership request is handled, like matrix-js-sdk's MembershipManager
#[derive(Debug)]
enum Failure {
    NotFound,
    /// The server has no delayed events
    Unsupported,
    RateLimited(u64),
    /// Connection problems, timeouts and server errors: retried
    Network,
    Other(String),
}

fn classify(error: &HttpError) -> Failure {
    if let Some(api) = error.as_client_api_error() {
        return match api.error_kind() {
            Some(ErrorKind::LimitExceeded(data)) => Failure::RateLimited(match data.retry_after {
                Some(RetryAfter::Delay(delay)) => delay.as_millis() as u64,
                Some(RetryAfter::DateTime(at)) => MilliSecondsSinceUnixEpoch::from_system_time(at)
                    .map(|at| u64::from(at.0).saturating_sub(now_ms()))
                    .unwrap_or(5_000),
                None => 5_000,
            }),
            Some(ErrorKind::NotFound) => Failure::NotFound,
            Some(ErrorKind::Unrecognized) => Failure::Unsupported,
            _ if api.status_code.is_server_error() => Failure::Network,
            _ => Failure::Other(error.to_string()),
        };
    }
    match error {
        HttpError::Reqwest(_) => Failure::Network,
        _ => Failure::Other(error.to_string()),
    }
}

/// Servers that turned delayed events off (matrix.org) answer with M_FORBIDDEN
fn classify_delayed(error: &HttpError) -> Failure {
    match error.client_api_error_kind() {
        Some(ErrorKind::Forbidden) => Failure::Unsupported,
        _ => classify(error),
    }
}

/// Scheduling a delayed leave: servers without (working) delayed events are not a failure, the
/// membership is simply kept alive by renewing it. matrix.org answers M_FORBIDDEN; a server that
/// doesn't know the endpoint answers M_UNRECOGNIZED, 400 or 404; and one that ignores the delay
/// parameter answers 2xx with a body that doesn't parse (tuwunel sends `{ "event_id": … }`, so
/// `delay_id` is missing). All of those mean "no delayed events".
fn classify_delayed_schedule(error: &HttpError) -> Failure {
    if matches!(error, HttpError::Api(response)
        if matches!(response.as_ref(), FromHttpResponseError::Deserialization(_)))
    {
        return Failure::Unsupported;
    }
    if let Some(api) = error.as_client_api_error() {
        if matches!(
            api.status_code,
            StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND
        ) {
            return Failure::Unsupported;
        }
    }
    classify_delayed(error)
}

/// Whether a server's `/versions` and `/capabilities` advertise delayed events. Servers like
/// tuwunel list recent spec versions without the flag or capability, and answer the deprecated
/// delayed request with a plain send (an empty member state, i.e. a real leave), so the app checks
/// explicitly before asking.
fn supports_delayed_events(
    versions: &SupportedVersions,
    capability: Option<&Value>,
) -> crate::delayed_events::DelayedEventsSupport {
    let features: Vec<&str> = versions.features.iter().map(|f| f.as_ref()).collect();
    crate::delayed_events::delayed_events_support(&features, capability)
}

/// No automatic retries: failures are handled (and counted) here
fn once() -> RequestConfig {
    RequestConfig::new().disable_retry()
}

#[derive(Default)]
struct Retries {
    network: u32,
    rate: u32,
}

impl Retries {
    /// When to try again, or why to give up
    fn next(&mut self, failure: Failure, what: &str) -> std::result::Result<u64, String> {
        match failure {
            Failure::RateLimited(ms) if self.rate < MAX_RATE_LIMIT_RETRIES => {
                self.rate += 1;
                Ok(ms)
            }
            Failure::RateLimited(_) => Err(format!("rate limited too often ({what})")),
            Failure::Network if self.network < MAX_NETWORK_RETRIES => {
                self.network += 1;
                Ok(NETWORK_RETRY_MS)
            }
            Failure::Network => Err(format!("the server can't be reached ({what})")),
            Failure::NotFound => Err(format!("not found ({what})")),
            Failure::Unsupported => Err(format!("not supported by the server ({what})")),
            Failure::Other(message) => Err(format!("{what}: {message}")),
        }
    }
}

struct TokenRequest<'a> {
    service_url: &'a str,
    /// The SFU's address, when the homeserver gives out its tokens
    sfu: Option<String>,
    /// The SFU's homeserver when it is another homeserver's (MSC4195 `server_name`)
    server_name: Option<String>,
    room_id: &'a str,
    user_id: &'a str,
    device_id: &'a str,
    member_id: &'a str,
    /// The publisher hands its delayed leave to the call server: (delay id, timeout, homeserver)
    delay: Option<(String, u64, String)>,
}

async fn openid_token(client: &matrix_sdk::Client) -> Result<Value> {
    let user = client.user_id().ok_or(Error::NotSignedIn)?.to_owned();
    let token = client
        .send(request_openid_token::v3::Request::new(user))
        .await?;
    Ok(json!({
        "access_token": token.access_token,
        "token_type": "Bearer",
        "matrix_server_name": token.matrix_server_name,
        "expires_in": token.expires_in.as_secs(),
    }))
}

fn delay_parts(body: &mut Value, delay: &Option<(String, u64, String)>) {
    if let Some((id, timeout, homeserver)) = delay {
        body["delay_id"] = json!(id);
        body["delay_timeout"] = json!(timeout);
        body["delay_cs_api_url"] = json!(homeserver);
    }
}

async fn post(url: String, body: &Value) -> Result<reqwest::Response> {
    let request = reqwest::Client::new().post(url).json(body).send();
    within(CALL_SERVER_TIMEOUT_MS, request)
        .await
        .ok_or_else(|| Error::Call("the call server didn't answer in time".into()))?
        .map_err(|e| Error::Call(format!("the call server can't be reached: {e}")))
}

/// The call server said no; its `errcode` and `error`, when it gave them, say why
fn token_refused(status: reqwest::StatusCode, error: &Value) -> Error {
    let reason = [error.get("errcode"), error.get("error")]
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(" ");
    if reason.is_empty() {
        Error::Call(format!("SFU token request failed ({})", status.as_u16()))
    } else {
        Error::Call(format!(
            "SFU token request failed ({} {reason})",
            status.as_u16()
        ))
    }
}

async fn token_refused_by(response: reqwest::Response) -> Error {
    let status = response.status();
    let error = within(CALL_SERVER_TIMEOUT_MS, response.json::<Value>())
        .await
        .and_then(|body| body.ok())
        .unwrap_or_default();
    token_refused(status, &error)
}

async fn legacy_token(request: &TokenRequest<'_>, openid: &Value) -> Result<Value> {
    let url = format!("{}/sfu/get", service_url_parts(request.service_url).0);
    let base = json!({
        "room": request.room_id,
        "openid_token": openid,
        "device_id": request.device_id,
    });
    let mut body = base.clone();
    delay_parts(&mut body, &request.delay);
    let mut response = post(url.clone(), &body).await?;
    if response.status() == reqwest::StatusCode::BAD_REQUEST && request.delay.is_some() {
        let error: Value = response.json().await.unwrap_or_default();
        if error.get("errcode").and_then(Value::as_str) != Some("M_BAD_JSON") {
            return Err(token_refused(reqwest::StatusCode::BAD_REQUEST, &error));
        }
        response = post(url, &base).await?;
    }
    if !response.status().is_success() {
        return Err(token_refused_by(response).await);
    }
    response.json().await.map_err(call_error)
}

async fn matrix2_token(request: &TokenRequest<'_>, openid: &Value) -> Result<Value> {
    let mut body = json!({
        "room_id": request.room_id,
        "slot_id": CALL_SLOT,
        "openid_token": openid,
        "member": {
            "id": request.member_id,
            "claimed_user_id": request.user_id,
            "claimed_device_id": request.device_id,
        },
    });
    delay_parts(&mut body, &request.delay);
    let response = post(
        format!("{}/get_token", service_url_parts(request.service_url).0),
        &body,
    )
    .await?;
    if !response.status().is_success() {
        return Err(token_refused_by(response).await);
    }
    response.json().await.map_err(call_error)
}

/// The homeserver itself gives out the tokens for an `m.livekit` call server
async fn homeserver_token(
    client: &matrix_sdk::Client,
    request: &TokenRequest<'_>,
    sfu: &str,
    server_name: Option<&str>,
) -> Result<Value> {
    let room_id = parse_room_id(request.room_id)?.to_owned();
    // What the others work this device's identity out from (`participant_identity`)
    let member_id = format!("{}:{}", request.user_id, request.device_id);
    let own_server = client
        .user_id()
        .map(|user| user.server_name().as_str().to_owned());
    let server_name = server_name
        .filter(|server| Some(*server) != own_server.as_deref())
        .map(str::parse::<matrix_sdk::OwnedServerName>)
        .transpose()
        .map_err(|error| Error::Call(format!("invalid SFU homeserver: {error}")))?;
    let own_sfu = server_name.is_none();
    let jwt = livekit_api::token(
        client,
        sfu,
        server_name,
        room_id.clone(),
        CALL_SLOT,
        &member_id,
    )
    .await
    .map_err(|error| Error::Call(format!("SFU token request failed ({error})")))?;
    if let (Some((delay_id, _, _)), true) = (&request.delay, own_sfu) {
        let client = client.clone();
        let sfu = sfu.to_owned();
        let delay_id = delay_id.clone();
        // MSC4195 delegation is optional and only valid for a local SFU. Run it detached with
        // its own deadline so a stalled endpoint can't discard the token or hold up the call;
        // the local delayed-leave heartbeat keeps running as the fallback.
        matrix_sdk::executor::spawn(async move {
            let delegated = within(
                DELEGATE_LEAVE_TIMEOUT_MS,
                livekit_api::delegate_leave(
                    &client, &sfu, room_id, CALL_SLOT, &member_id, &delay_id,
                ),
            )
            .await;
            match delegated {
                Some(Ok(())) => {}
                Some(Err(error)) => {
                    tracing::warn!(target: "mudrix::call", "leave.not_delegated {error}");
                }
                None => tracing::warn!(target: "mudrix::call", "leave.not_delegated timed out"),
            }
        });
    }
    Ok(json!({ "url": sfu, "jwt": jwt }))
}

/// Without a homeserver giving out tokens, the publisher asks the legacy endpoint (it also takes
/// the delayed leave); subscribers try the newer endpoint first.
async fn request_sfu_config(
    client: &matrix_sdk::Client,
    request: TokenRequest<'_>,
    publisher: bool,
) -> Result<SfuConfig> {
    let mut body = match &request.sfu {
        Some(sfu) => {
            Some(homeserver_token(client, &request, sfu, request.server_name.as_deref()).await?)
        }
        None => None,
    };
    if body.is_none() && !publisher {
        if let Ok(openid) = openid_token(client).await {
            body = matrix2_token(&request, &openid).await.ok();
        }
    }
    let body = match body {
        Some(body) => body,
        None => legacy_token(&request, &openid_token(client).await?).await?,
    };
    let url = body
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::Call("no SFU URL".into()))?;
    // The service names where media goes; never let it point the platform somewhere insecure
    if !is_secure_livekit_url(url) {
        return Err(Error::Call("the call server sent an insecure URL".into()));
    }
    let jwt = body
        .get("jwt")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::Call("no SFU token".into()))?;
    let claims = decode_jwt_claims(jwt).unwrap_or_default();
    Ok(SfuConfig {
        service_url: request.service_url.to_owned(),
        url: url.to_owned(),
        identity: claims
            .get("sub")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{}:{}", request.user_id, request.device_id)),
        alias: claims
            .pointer("/video/room")
            .and_then(Value::as_str)
            .unwrap_or(request.room_id)
            .to_owned(),
        jwt: jwt.to_owned(),
    })
}

impl MudrixClient {
    /// The LiveKit service the homeserver offers for calls, if any: the one it advertises to
    /// this account. The same discovery decides which member-supplied URLs are trusted.
    pub async fn rtc_service_url(&self) -> Option<String> {
        discovered_rtc_transports(self.sdk())
            .await
            .into_iter()
            .next()
            .map(|server| server.url)
    }

    /// Whether calls can work here. Lenient: only a readable well-known
    /// without call servers, and no LiveKit transport, count as unsupported. A yes is remembered.
    pub async fn rtc_supported(&self) -> bool {
        let Some(user_id) = self.sdk().user_id().map(ToString::to_string) else {
            return false;
        };
        if RTC_SUPPORTED.lock().unwrap().contains(&user_id) {
            return true;
        }
        let supported = self.has_livekit_transport().await
            || match self.client_well_known().await {
                None => true,
                Some(well_known) => {
                    !call_servers_from(well_known.get(RTC_FOCI_WELL_KNOWN_KEY)).is_empty()
                }
            };
        if supported {
            RTC_SUPPORTED.lock().unwrap().push(user_id);
        }
        supported
    }

    async fn has_livekit_transport(&self) -> bool {
        let transports = self.sdk().discover_rtc_transports().await.ok().flatten();
        let transports = transports.and_then(|list| serde_json::to_value(list).ok());
        !call_servers_from(transports.as_ref()).is_empty()
    }

    /// The account server's `.well-known/matrix/client`, fetched once per session; `None`
    /// when it can't be read.
    async fn client_well_known(&self) -> Option<Value> {
        account_well_known(self.sdk()).await
    }

    pub async fn call_members(&self, room_id: &str) -> Result<Vec<CallMember>> {
        call_members_of(&self.room(room_id)?, self.own_device(), true).await
    }

    pub(crate) fn own_device(&self) -> (String, String) {
        (
            self.sdk()
                .user_id()
                .map(ToString::to_string)
                .unwrap_or_default(),
            self.sdk()
                .device_id()
                .map(ToString::to_string)
                .unwrap_or_default(),
        )
    }

    /// Calls `on_members` with the room's call members now and whenever they change.
    pub async fn watch_call_members(
        &self,
        room_id: &str,
        mut on_members: impl FnMut(Vec<CallMember>),
    ) -> Result<()> {
        let room = self.awaited_room(room_id).await?;
        let own = self.own_device();
        let mut info = room.subscribe_info();
        let mut last = None;
        // Memberships also expire with time, so look again now and then
        let changes = stream::select(
            (&mut info).map(|_| ()),
            stream::unfold((), |_| async {
                sleep(Duration::from_secs(10)).await;
                Some(((), ()))
            }),
        );
        futures_util::pin_mut!(changes);
        loop {
            let members = call_members_of(&room, own.clone(), true).await?;
            if last.as_ref() != Some(&members) {
                on_members(members.clone());
                last = Some(members);
            }
            if changes.next().await.is_none() {
                return Ok(());
            }
        }
    }

    /// A token for a LiveKit service, for this device in this room's call. Prefer
    /// `CallSession::sfu_config` while in the call.
    pub async fn sfu_config(&self, room_id: &str, service_url: &str) -> Result<SfuConfig> {
        let room_id = parse_room_id(room_id)?;
        let (user_id, device_id) = self.own_device();
        let service_url = normalize_url(service_url);
        // No OpenID token goes anywhere the homeserver didn't advertise
        let target = ensure_service_url(self.sdk(), &service_url).await?;
        let member_id = format!("{user_id}:{device_id}");
        let request = TokenRequest {
            service_url: &service_url,
            sfu: target.sfu.clone(),
            server_name: target.server_name.clone(),
            room_id: room_id.as_str(),
            user_id: &user_id,
            device_id: &device_id,
            member_id: &member_id,
            delay: None,
        };
        match request_sfu_config(self.sdk(), request, true).await {
            Ok(config) => Ok(config),
            Err(_) => {
                let request = TokenRequest {
                    service_url: &service_url,
                    sfu: target.sfu,
                    server_name: target.server_name,
                    room_id: room_id.as_str(),
                    user_id: &user_id,
                    device_id: &device_id,
                    member_id: &member_id,
                    delay: None,
                };
                request_sfu_config(self.sdk(), request, false).await
            }
        }
    }

    /// Joins the room's call. Run the session to stay in it; `ring` notifies the others
    /// (ringing in direct chats) when nobody is in the call yet.
    pub async fn join_call(&self, room_id: &str, video: bool, ring: bool) -> Result<CallSession> {
        let service_url = self
            .rtc_service_url()
            .await
            .ok_or_else(|| Error::Call("this homeserver has no call server".into()))?;
        self.join_call_via(room_id, &service_url, video, ring).await
    }

    /// Like `join_call`, publishing to a chosen LiveKit service.
    pub async fn join_call_via(
        &self,
        room_id: &str,
        service_url: &str,
        video: bool,
        ring: bool,
    ) -> Result<CallSession> {
        self.join_call_with(room_id, service_url, video, ring, CallTimings::default())
            .await
    }

    /// Like `join_call_via`, with other membership timings.
    pub async fn join_call_with(
        &self,
        room_id: &str,
        service_url: &str,
        video: bool,
        ring: bool,
        timings: CallTimings,
    ) -> Result<CallSession> {
        let room = self.room(room_id)?;
        let service_url = normalize_url(service_url);
        let (user_id, device_id) = self.own_device();
        let running = call_running(
            &call_members_of(&room, (user_id.clone(), device_id.clone()), false).await?,
        );
        let session = CallSession {
            client: self.sdk().clone(),
            state_key: format!("_{user_id}_{device_id}_m.call"),
            identity: participant_identity(&user_id, &device_id, Some(&service_url)),
            membership_id: format!("{user_id}:{device_id}"),
            member_id: random_uuid()?,
            user_id,
            device_id,
            service_url,
            intent: if video { "video" } else { "audio" }.to_owned(),
            timings,
            state: Arc::new(Mutex::new(SessionState::default())),
            early_keys: Arc::new(Mutex::new(EarlyKeys::default())),
            room,
        };
        // Keys the others send while joining is still under way would be lost otherwise
        session.keep_early_keys();
        session.log(
            "join.start",
            format!(
                "room={} device={} service={} intent={} ring={ring} others_in_call={running}",
                session.room.room_id(),
                session.device_id,
                session.service_url,
                session.intent
            ),
        );
        match within(JOIN_MEMBERSHIP_TIMEOUT_MS, session.join()).await {
            Some(Ok(())) => {}
            Some(Err(error)) => {
                session.log("join.failed", error.to_string());
                return Err(error);
            }
            None => {
                session.log("join.failed", "the homeserver didn't answer in time");
                let _ = within(5_000, session.leave()).await;
                return Err(Error::Call(
                    "can't join the call: the homeserver didn't answer in time".into(),
                ));
            }
        }
        if ring && !running && !is_voice_room(&session.room) {
            let membership = session.state.lock().unwrap().membership_event_id.clone();
            if let Some(membership) = membership {
                notify_or_leave_on_failure(session.notify(&membership), session.leave()).await?;
            }
        }
        Ok(session)
    }

    /// Every timeline and state event as JSON, with the guards that keep the handlers alive
    fn room_events(
        &self,
    ) -> (
        futures_channel::mpsc::UnboundedReceiver<(Value, Room)>,
        [EventHandlerDropGuard; 2],
    ) {
        let (sender, receiver) = futures_channel::mpsc::unbounded::<(Value, Room)>();
        let timeline = self.sdk().add_event_handler({
            let sender = sender.clone();
            move |raw: Raw<AnySyncTimelineEvent>, room: Room| {
                let sender = sender.clone();
                async move {
                    if let Ok(event) = raw.deserialize_as_unchecked::<Value>() {
                        let _ = sender.unbounded_send((event, room));
                    }
                }
            }
        });
        let state = self
            .sdk()
            .add_event_handler(move |raw: Raw<AnySyncStateEvent>, room: Room| {
                let sender = sender.clone();
                async move {
                    if let Ok(event) = raw.deserialize_as_unchecked::<Value>() {
                        let _ = sender.unbounded_send((event, room));
                    }
                }
            });
        let guards = [
            self.sdk().event_handler_drop_guard(timeline),
            self.sdk().event_handler_drop_guard(state),
        ];
        (receiver, guards)
    }

    /// Reports rings as they start and end. A ring ends when one of the user's devices answers
    /// or declines, the caller leaves, or it expires.
    pub async fn watch_incoming_calls(&self, mut on_event: impl FnMut(IncomingCallEvent)) {
        enum Input {
            Event(Value, Room),
            Expected(IncomingCall),
            Tick,
        }
        let (receiver, _guards) = self.room_events();
        let (expected_sender, expected) = futures_channel::mpsc::unbounded::<IncomingCall>();
        {
            let mut rings = self.expected_rings.lock().unwrap();
            for call in rings.pending.drain(..) {
                let _ = expected_sender.unbounded_send(call);
            }
            rings.sender = Some(expected_sender);
        }
        let ticks = stream::unfold((), |_| async {
            sleep(Duration::from_secs(1)).await;
            Some((Input::Tick, ()))
        });
        let inputs = stream::select(
            stream::select(
                receiver.map(|(e, r)| Input::Event(e, r)),
                expected.map(Input::Expected),
            ),
            ticks,
        );
        futures_util::pin_mut!(inputs);
        let own = self.own_device();
        let mut seen: VecDeque<String> = VecDeque::new();
        let mut ringing: HashMap<String, IncomingCall> = HashMap::new();
        while let Some(input) = inputs.next().await {
            let (event, room) = match input {
                Input::Tick => {
                    let now = now_ms();
                    let expired: Vec<String> = ringing
                        .iter()
                        .filter(|(_, call)| call.expires_at <= now)
                        .map(|(room_id, _)| room_id.clone())
                        .collect();
                    for room_id in expired {
                        if let Some(call) = ringing.remove(&room_id) {
                            on_event(IncomingCallEvent::Ended {
                                call,
                                reason: RingEnd::Expired,
                            });
                        }
                    }
                    continue;
                }
                Input::Event(event, room) => (event, room),
                // A pushed ring: the sync may not have delivered it yet
                Input::Expected(call) => {
                    if seen.contains(&call.event_id) || call.expires_at <= now_ms() {
                        continue;
                    }
                    seen.push_back(call.event_id.clone());
                    if ringing.get(&call.room_id).map(|c| &c.event_id) != Some(&call.event_id) {
                        ringing.insert(call.room_id.clone(), call.clone());
                        on_event(IncomingCallEvent::Ringing { call });
                    }
                    continue;
                }
            };
            // State events arrive through both handlers
            let id = event
                .get("event_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            if seen.contains(&id) {
                continue;
            }
            seen.push_back(id);
            if seen.len() > 256 {
                seen.pop_front();
            }
            let room_id = room.room_id().to_string();
            if let Some(call) = incoming_call(&event, &room, &own, true).await {
                ringing.insert(room_id, call.clone());
                on_event(IncomingCallEvent::Ringing { call });
                continue;
            }
            let Some(call) = ringing.get(&room_id) else {
                continue;
            };
            if let Some(reason) = ring_end(&event, &room, call, &own).await {
                if let Some(call) = ringing.remove(&room_id) {
                    on_event(IncomingCallEvent::Ended { call, reason });
                }
            }
        }
    }

    /// Checks a pushed event and, when it is a ring or call notification for this device, has
    /// `watch_incoming_calls` ring it right away (now, or once it runs), before the sync gets
    /// there. Returns the call, if it is one.
    pub async fn expect_ring(&self, room_id: &str, event_id: &str) -> Result<Option<IncomingCall>> {
        let room = self.room(room_id)?;
        let event_id = crate::timeline::parse_event_id(event_id)?;
        let event = room.load_or_fetch_event(&event_id, None).await?;
        let Ok(mut value) = event.raw().deserialize_as_unchecked::<Value>() else {
            return Ok(None);
        };
        if value.get("event_id").is_none() {
            value["event_id"] = json!(event_id.as_str());
        }
        // Right after the app wakes its room state may be from before this call: the push was
        // checked against the server, and the ring ends on the next real signal instead
        let call = incoming_call(&value, &room, &self.own_device(), false).await;
        if let Some(call) = &call {
            self.expected_rings.lock().unwrap().add(call.clone());
        }
        Ok(call)
    }

    /// Tells the caller this device won't answer.
    pub async fn decline_call(&self, room_id: &str, notification_event_id: &str) -> Result<()> {
        let content = json!({
            "m.relates_to": { "rel_type": "m.reference", "event_id": notification_event_id },
        });
        self.room(room_id)?.send_raw(DECLINE_EVENT, content).await?;
        Ok(())
    }
}

async fn ring_end(
    event: &Value,
    room: &Room,
    call: &IncomingCall,
    own: &(String, String),
) -> Option<RingEnd> {
    match event.get("type").and_then(Value::as_str)? {
        // Any of the user's declines in the room counts: another device may have declined an
        // earlier ring of the same call
        DECLINE_EVENT => (event.get("sender").and_then(Value::as_str) == Some(own.0.as_str()))
            .then_some(RingEnd::Declined),
        // Only the changed member counts: the rest of the state may still be catching up
        CALL_MEMBER_EVENT => {
            let sender = event.get("sender").and_then(Value::as_str)?;
            let members = call_members_of(room, own.clone(), false).await.ok()?;
            let present = |user: &str| members.iter().any(|m| m.user_id == user);
            if sender == own.0 && present(&own.0) {
                Some(RingEnd::Answered)
            } else if sender == call.sender && !present(&call.sender) {
                Some(RingEnd::CallerLeft)
            } else {
                None
            }
        }
        _ => None,
    }
}

/// A ring or call notification worth showing. Only these ring: a caller's membership alone
/// (a second device joining, a rejoin) never does (MSC4075). `check_members`: whether the
/// caller must be in the call and this user not yet, by the local room state.
pub(crate) async fn incoming_call(
    event: &Value,
    room: &Room,
    own: &(String, String),
    check_members: bool,
) -> Option<IncomingCall> {
    let kind = event.get("type")?.as_str()?;
    if !is_call_notification(kind) || is_voice_room(room) {
        return None;
    }
    let from = event.get("sender")?.as_str()?;
    if from == own.0 {
        return None;
    }
    let now = now_ms();
    let content = event.get("content")?;
    // A sender timestamp far ahead of the local clock would make an old ring look new
    let sent = sender_time(
        content
            .get("sender_ts")
            .and_then(Value::as_u64)
            .or_else(|| event.get("origin_server_ts")?.as_u64())
            .unwrap_or(now),
        now,
    );
    let lifetime = content
        .get("lifetime")
        .and_then(Value::as_u64)
        .unwrap_or(RING_LIFETIME_MS)
        .min(RING_TIMEOUT_MS);
    if now.saturating_sub(sent) > lifetime {
        return None;
    }
    // Rings from large rooms are only shown as a notification
    let ring =
        content.get("notification_type").and_then(Value::as_str) == Some("ring") && rings(room);
    if check_members {
        let members = call_members_of(room, own.clone(), false).await.ok()?;
        let already_in = members.iter().any(|m| m.user_id == own.0);
        if already_in || !members.iter().any(|m| m.user_id == from) {
            return None;
        }
    }
    let user = <&matrix_sdk::ruma::UserId>::try_from(from).ok()?;
    let sender_name = match room.get_member_no_sync(user).await {
        Ok(Some(member)) => Some(member_name(&member)),
        _ => None,
    };
    Some(IncomingCall {
        room_id: room.room_id().to_string(),
        room_name: crate::rooms::room_display_name(room).await,
        event_id: event.get("event_id")?.as_str()?.to_owned(),
        sender: from.to_owned(),
        sender_name,
        ring,
        intent: content
            .get("m.call.intent")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        expires_at: sent.saturating_add(lifetime),
    })
}

/// A media key another device of the call sent this one. Keys only count when they arrived
/// encrypted from the device they claim. `service_url` is where the call's media goes.
fn received_key(
    raw: &Raw<AnyToDeviceEvent>,
    info: Option<&EncryptionInfo>,
    room_id: &matrix_sdk::ruma::RoomId,
    service_url: &str,
) -> Option<CallEvent> {
    let info = info?;
    let event = raw.deserialize_as_unchecked::<Value>().ok()?;
    if event.get("type").and_then(Value::as_str) != Some(KEYS_EVENT) {
        return None;
    }
    let content = event.get("content")?;
    if content.get("room_id").and_then(Value::as_str) != Some(room_id.as_str()) {
        return None;
    }
    let claimed = content
        .pointer("/member/claimed_device_id")
        .and_then(Value::as_str)?;
    if Some(claimed) != info.sender_device.as_ref().map(|d| d.as_str()) {
        return None;
    }
    let index = content.pointer("/keys/index").and_then(Value::as_u64)?;
    let key = content.pointer("/keys/key").and_then(Value::as_str)?;
    Some(CallEvent::Key {
        identity: participant_identity(info.sender.as_str(), claimed, Some(service_url)),
        index: index as u32,
        key: key.to_owned(),
    })
}

/// The member's name as other clients show it: the user ID added when the name is ambiguous
fn member_name(member: &matrix_sdk::room::RoomMember) -> String {
    match member.display_name() {
        Some(name) if member.name_ambiguous() => format!("{name} ({})", member.user_id()),
        Some(name) => name.to_owned(),
        None => member.user_id().to_string(),
    }
}

/// Whether anyone is in a call in `room` right now. Unlike [`call_members_of`] this skips the
/// SFU discovery (a homeserver request, cached for minutes at most when empty) that only fills
/// each member's service URL: callers that only need liveness, like the timeline's call tiles
/// on every update, must not wait on it.
pub(crate) async fn has_live_call_members(room: &Room, own: (String, String)) -> bool {
    let Ok(events) = room
        .get_state_events(StateEventType::from(CALL_MEMBER_EVENT))
        .await
    else {
        return false;
    };
    let now = now_ms();
    events.iter().any(|raw| match raw {
        RawAnySyncOrStrippedState::Sync(raw) => raw
            .deserialize_as_unchecked::<Value>()
            .ok()
            .is_some_and(|event| parse_member(&event, (&own.0, &own.1), now).is_some()),
        RawAnySyncOrStrippedState::Stripped(_) => false,
    })
}

pub(crate) async fn call_members_of(
    room: &Room,
    own: (String, String),
    with_profiles: bool,
) -> Result<Vec<CallMember>> {
    let now = now_ms();
    let events = room
        .get_state_events(StateEventType::from(CALL_MEMBER_EVENT))
        .await?;
    let mut members: Vec<CallMember> = events
        .into_iter()
        .filter_map(|raw| match raw {
            RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked::<Value>().ok(),
            RawAnySyncOrStrippedState::Stripped(_) => None,
        })
        .filter_map(|event| parse_member(&event, (&own.0, &own.1), now))
        .collect();
    // Anyone can put any URL in their membership: only a call server the homeserver itself
    // advertises may receive this account's OpenID token (see `sfu_config`)
    let client = room.client();
    let discovered = discovered_rtc_transports(&client).await;
    let homeserver = client.homeserver().host_str().map(ToOwned::to_owned);
    for member in &mut members {
        member.service_url = member.service_url.take().filter(|url| {
            let (base, _) = service_url_parts(url);
            service_url_allowed(base, &discovered, homeserver.as_deref())
        });
    }
    for member in members.iter_mut().filter(|_| with_profiles) {
        let Ok(user) = <&matrix_sdk::ruma::UserId>::try_from(member.user_id.as_str()) else {
            continue;
        };
        if let Ok(Some(info)) = room.get_member_no_sync(user).await {
            member.display_name = Some(member_name(&info));
            member.avatar_url = info.avatar_url().map(ToString::to_string);
        }
    }
    members.sort_by_key(|m| m.joined_at);
    Ok(members)
}

/// Steps to get the membership back after it vanished (the server's delayed leave fired, or
/// someone removed it)
#[derive(Clone, Copy, Debug, PartialEq)]
enum Rejoin {
    CancelOldLeave,
    ScheduleLeave,
    Join,
}

#[derive(Default)]
struct SessionState {
    delay_id: Option<String>,
    /// The server has no delayed events: memberships only expire
    no_delayed_events: bool,
    /// Which delayed-event endpoints the server advertises
    delayed_mode: crate::delayed_events::DelayedEventsSupport,
    /// When the server will send the delayed leave unless it's restarted
    leave_expected_at: u64,
    left: bool,
    notification_event_id: Option<String>,
    membership_event_id: Option<String>,
    own_hand_event_id: Option<String>,
    rung_at: Option<u64>,
    rang: bool,
    outbound: Option<OutboundKey>,
    /// When the current membership was first sent; renewals count from here
    started_at: u64,
    expiry_iteration: u64,
    created_ts: Option<u64>,
    own_seen: bool,
    restart_due: Option<u64>,
    renew_due: Option<u64>,
    rejoin: Option<(Rejoin, u64)>,
    restart_retries: Retries,
    renew_retries: Retries,
    rejoin_retries: Retries,
    /// The `expires` step of the current membership: shorter without delayed events
    expiry_ms: u64,
    /// The membership events this session sent lately: only these count as its own
    own_event_ids: VecDeque<String>,
    /// Since when the own membership has been missing
    own_missing_since: Option<u64>,
    /// The media connection as the platform reports it; `None` until it reports, and then no
    /// status is shown and nothing times out
    media: Option<MediaState>,
    /// When media last went up or down
    media_since: u64,
    run_started_at: u64,
    /// Media and the membership were both up once
    joined: bool,
    /// The status last sent, and since when
    shown: Option<(CallStatus, u64)>,
    /// What ends the call: kind, message, and whether to leave
    fatal: Option<(CallErrorKind, String, bool)>,
    /// The call goes on in another window with this device's identity: never leave it
    replaced: bool,
    /// Wakes the session loop up to act on a change right away
    wake: Option<futures_channel::mpsc::UnboundedSender<Input>>,
}

#[derive(Clone)]
struct OutboundKey {
    index: u32,
    key: [u8; 16],
    created_at: u64,
    /// (user, device, joined at)
    shared_with: Vec<(String, String, u64)>,
    /// Members whose key didn't go out (their device wasn't known yet, or the send failed), to
    /// try again on the next pass
    undelivered: Vec<(String, String, u64)>,
}

/// The outbound key after a send attempt: the delivered members are shared, every other
/// recipient stays undelivered for the next pass. With nobody delivered (a failed send) the
/// key and all its recipients are kept undelivered, so the tick retry can deliver it later.
fn key_after_send(
    key: OutboundKey,
    recipients: &[(String, String, u64)],
    delivered: &[(String, String, u64)],
) -> OutboundKey {
    let mut shared = key;
    shared.undelivered.extend(
        recipients
            .iter()
            .filter(|target| !delivered.contains(target))
            .cloned(),
    );
    shared.shared_with.extend(delivered.iter().cloned());
    shared
}

/// How long to hold a new key back before encrypting with it, given the key it replaces and who
/// gets it.
fn key_use_delay_ms(previous: Option<&OutboundKey>, recipients: &[(String, String, u64)]) -> u64 {
    if recipients.is_empty() {
        0
    } else if previous.is_some_and(|key| recipients.iter().any(|r| key.shared_with.contains(r))) {
        KEY_USE_DELAY_MS
    } else {
        UNHEARD_KEY_USE_DELAY_MS
    }
}

/// Takes the newest own key whose wait is over out of `waiting` (oldest key first). The keys
/// before it are dropped even if their wait isn't over: going back to one would encrypt with a
/// key that people who left know and newer members don't.
fn take_due_key(waiting: &mut Vec<(u64, CallEvent)>, now: u64) -> Option<CallEvent> {
    let newest = waiting.iter().rposition(|(due, _)| *due <= now)?;
    waiting.drain(..=newest).next_back().map(|(_, key)| key)
}

fn has_undelivered(outbound: &Option<OutboundKey>) -> bool {
    outbound
        .as_ref()
        .is_some_and(|key| !key.undelivered.is_empty())
}

enum Input {
    Tick,
    Wake,
    MembersChanged,
    Key(CallEvent),
    Declined(String),
    Timeline(Value),
}

/// How many times a call key is re-sent to a member whose device never appeared; after that the
/// member is left out instead of querying `/keys` for the rest of the call.
const KEY_RETRY_LIMIT: u32 = 5;

/// Drops the members whose key delivery has been attempted `KEY_RETRY_LIMIT` times, keeping the
/// ones still worth a try.
fn give_up_on_missing(
    missing: &mut Vec<(String, String, u64)>,
    attempts: &mut HashMap<(String, String, u64), u32>,
) {
    attempts.retain(|target, _| missing.contains(target));
    missing.retain(|target| {
        let tries = attempts.entry(target.clone()).or_insert(0);
        *tries += 1;
        *tries <= KEY_RETRY_LIMIT
    });
}

/// This device's membership in a room's call
#[derive(Clone)]
pub struct CallSession {
    client: matrix_sdk::Client,
    room: Room,
    state_key: String,
    /// How the SFU and the media keys know this device
    identity: String,
    /// How the membership and the key messages name this device: `@user:server:DEVICE`
    membership_id: String,
    /// Identifies this session to the newer token endpoint
    member_id: String,
    user_id: String,
    device_id: String,
    service_url: String,
    intent: String,
    timings: CallTimings,
    state: Arc<Mutex<SessionState>>,
    early_keys: Arc<Mutex<EarlyKeys>>,
}

/// Media keys that arrive before `run` listens, and the handler collecting them
#[derive(Default)]
struct EarlyKeys {
    keys: Vec<CallEvent>,
    guard: Option<EventHandlerDropGuard>,
}

impl CallSession {
    pub fn room_id(&self) -> String {
        self.room.room_id().to_string()
    }

    /// Collects the media keys that arrive until `run` takes over
    fn keep_early_keys(&self) {
        let room_id = self.room.room_id().to_owned();
        let service_url = self.service_url.clone();
        let early = self.early_keys.clone();
        let handle = self.client.add_event_handler(
            move |raw: Raw<AnyToDeviceEvent>, encryption_info: Option<EncryptionInfo>| {
                let early = early.clone();
                let room_id = room_id.clone();
                let service_url = service_url.clone();
                async move {
                    let info = encryption_info.as_ref();
                    if let Some(key) = received_key(&raw, info, &room_id, &service_url) {
                        early.lock().unwrap().keys.push(key);
                    }
                }
            },
        );
        self.early_keys.lock().unwrap().guard = Some(self.client.event_handler_drop_guard(handle));
    }

    /// The LiveKit service this device publishes to
    pub fn service_url(&self) -> &str {
        &self.service_url
    }

    pub fn identity(&self) -> &str {
        &self.identity
    }

    /// Writes a line to the call log (tracing target `mudrix::call`), tagged with this session
    fn log(&self, event: &str, detail: impl AsRef<str>) {
        let tag = self.member_id.get(..8).unwrap_or(&self.member_id);
        tracing::info!(target: "mudrix::call", "[call {tag}] {event}: {}", detail.as_ref());
    }

    /// The platform's media connection changed. `reason` is the call server's disconnect reason,
    /// if any. Returns whether the platform should reconnect. Once a platform reports, the session
    /// sends `Status` events and ends a call whose media doesn't come (back) in time.
    pub fn report_media(&self, media: MediaState, reason: Option<String>) -> bool {
        let reason = reason.unwrap_or_default();
        let (reconnect, fatal) = media_decision(media, &reason);
        let changed = {
            let mut state = self.state.lock().unwrap();
            let changed = state.media != Some(media);
            let was_up = state.media == Some(MediaState::Connected);
            if state.media.is_none() || was_up != (media == MediaState::Connected) {
                state.media_since = now_ms();
            }
            state.media = Some(media);
            if let Some(fatal) = fatal {
                if fatal.0 == CallErrorKind::Replaced {
                    state.replaced = true;
                }
                state.fatal.get_or_insert(fatal);
            }
            if let Some(wake) = &state.wake {
                let _ = wake.unbounded_send(Input::Wake);
            }
            changed
        };
        if changed || !reason.is_empty() {
            let mut detail = format!("{media:?}").to_lowercase();
            if !reason.is_empty() {
                detail.push_str(&format!(" reason={reason}"));
            }
            if media == MediaState::Disconnected {
                detail.push_str(if reconnect {
                    " -> reconnect"
                } else {
                    " -> stop"
                });
            }
            self.log("media", detail);
        }
        reconnect
    }

    /// Whether joining rang the others (a DM or small room nobody was in): show "calling..."
    pub fn rang(&self) -> bool {
        self.state.lock().unwrap().rang
    }

    /// The scheduled leave the server sends if this device stops confirming it's there
    pub fn delay_id(&self) -> Option<String> {
        self.state.lock().unwrap().delay_id.clone()
    }

    /// Whether media is end-to-end encrypted (the room is)
    pub async fn encrypted(&self) -> bool {
        self.room
            .latest_encryption_state()
            .await
            .map(|s| s.is_encrypted())
            .unwrap_or(false)
    }

    /// A token for a LiveKit service in this call. The publisher's token hands the delayed
    /// leave to the call server, so others see a crashed client leave right away.
    pub async fn sfu_config(&self, service_url: &str, publisher: bool) -> Result<SfuConfig> {
        let service_url = normalize_url(service_url);
        // No OpenID token goes anywhere the homeserver didn't advertise
        let target = ensure_service_url(&self.client, &service_url).await?;
        let delay = if publisher {
            self.delay_id().map(|id| {
                (
                    id,
                    self.state.lock().unwrap().delayed_leave_ms(&self.timings),
                    self.client
                        .homeserver()
                        .to_string()
                        .trim_end_matches('/')
                        .to_owned(),
                )
            })
        } else {
            None
        };
        let delayed = delay.is_some();
        let request = TokenRequest {
            service_url: &service_url,
            sfu: target.sfu,
            server_name: target.server_name,
            room_id: self.room.room_id().as_str(),
            user_id: &self.user_id,
            device_id: &self.device_id,
            member_id: &self.member_id,
            delay,
        };
        let started = now_ms();
        let result = within(
            SFU_TOKEN_TIMEOUT_MS,
            request_sfu_config(&self.client, request, publisher),
        )
        .await
        .unwrap_or_else(|| Err(Error::Call("the call server didn't answer in time".into())));
        let ms = now_ms().saturating_sub(started);
        match &result {
            Ok(config) => self.log(
                "token",
                format!(
                    "ok publisher={publisher} delayed_leave={delayed} service={service_url} sfu={} alias={} {ms}ms",
                    config.url, config.alias
                ),
            ),
            Err(error) => self.log(
                "token",
                format!("failed publisher={publisher} service={service_url} {ms}ms: {error}"),
            ),
        }
        result
    }

    fn membership_content(&self, expires: u64, created_ts: Option<u64>) -> Value {
        let mut content = json!({
            "application": "m.call",
            "call_id": "",
            "scope": "m.room",
            "device_id": self.device_id,
            "membershipID": self.membership_id,
            "expires": expires,
            "m.call.intent": self.intent,
            "focus_active": { "type": "livekit", "focus_selection": "multi_sfu" },
            "foci_preferred": [
                membership_transport(self.room.room_id().as_str(), &self.service_url)
            ],
        });
        if let Some(ts) = created_ts {
            content["created_ts"] = json!(ts);
        }
        content
    }

    async fn send_member_state(&self, content: Value) -> std::result::Result<String, HttpError> {
        let request = send_state_event::v3::Request::new_raw(
            self.room.room_id().to_owned(),
            StateEventType::from(CALL_MEMBER_EVENT),
            self.state_key.clone(),
            Raw::new(&content)
                .map_err(|e| HttpError::IntoHttp(e.into()))?
                .cast_unchecked(),
        );
        let response = self
            .client
            .send(request)
            .with_request_config(once())
            .await?;
        Ok(response.event_id.to_string())
    }

    /// Schedules the leave, falling back to "no delayed events" when the server ignores it.
    async fn send_delayed_leave(&self) -> std::result::Result<String, Failure> {
        let (delay, mode) = {
            let state = self.state.lock().unwrap();
            (state.delayed_leave_ms(&self.timings), state.delayed_mode)
        };
        let response_id = if mode.stable {
            let raw = Raw::new(&json!({}))
                .map_err(|e| classify_delayed_schedule(&HttpError::IntoHttp(e.into())))?
                .cast_unchecked();
            let inner = send_delayed_event::msc4140::Request::new_raw(
                TimelineEventType::from(CALL_MEMBER_EVENT),
                self.room.room_id().to_owned(),
                TransactionId::new(),
                Duration::from_millis(delay),
                Some(self.state_key.clone()),
                raw,
            )
            .map_err(|e| classify_delayed_schedule(&HttpError::IntoHttp(e.into())))?;
            match self
                .client
                .send(crate::delayed_events::SendDelayedEventV3Request(inner))
                .with_request_config(once())
                .await
            {
                Ok(response) => Some(response.delay_id),
                Err(error)
                    if crate::delayed_events::is_missing_endpoint(
                        error.client_api_error_kind(),
                    ) && mode.unstable =>
                {
                    None
                }
                Err(error) => return Err(classify_delayed_schedule(&error)),
            }
        } else {
            None
        };
        let delay_id = match response_id {
            Some(id) => id,
            None => {
                let request = delayed_state_event::msc4140::Request::new_raw(
                    self.room.room_id().to_owned(),
                    self.state_key.clone(),
                    StateEventType::from(CALL_MEMBER_EVENT),
                    DelayParameters::Timeout {
                        timeout: Duration::from_millis(delay),
                    },
                    Raw::new(&json!({}))
                        .map_err(|e| classify_delayed_schedule(&HttpError::IntoHttp(e.into())))?
                        .cast_unchecked(),
                );
                self.client
                    .send(request)
                    .with_request_config(once())
                    .await
                    .map_err(|e| classify_delayed_schedule(&e))?
                    .delay_id
            }
        };
        let delay_id = delay_id.trim().to_owned();
        if delay_id.is_empty() {
            // Accepted, but nothing to restart or cancel later: treat it as not supported
            return Err(Failure::Unsupported);
        }
        let mut state = self.state.lock().unwrap();
        state.leave_expected_at = now_ms() + delay;
        state.delay_id = Some(delay_id.clone());
        Ok(delay_id)
    }

    async fn update_delayed(
        &self,
        delay_id: String,
        action: UpdateAction,
    ) -> std::result::Result<(), HttpError> {
        let mode = self.state.lock().unwrap().delayed_mode;
        if mode.stable {
            let request = crate::delayed_events::UpdateDelayedEventV1Request(
                update_delayed_v2::Request::new(delay_id.clone(), action.clone()),
            );
            match self.client.send(request).with_request_config(once()).await {
                Ok(_) => return Ok(()),
                Err(error)
                    if crate::delayed_events::is_missing_endpoint(
                        error.client_api_error_kind(),
                    ) && mode.unstable => {}
                Err(error) => return Err(error),
            }
        }
        let request = update_delayed_v1::Request::new(delay_id, action);
        self.client
            .send(request)
            .with_request_config(once())
            .await?;
        Ok(())
    }

    /// Schedules the leave (so a vanished client drops out), then announces the membership.
    /// A server without delayed events is never a reason to fail the call: the membership is
    /// still renewed, so the call just outlives a client that vanishes.
    async fn join(&self) -> Result<()> {
        let started = now_ms();
        let mut retries = Retries::default();
        // Asking a server that has no delayed events would send the (empty) leave for real
        let mode = match self.client.supported_versions().await {
            Ok(versions) => {
                let caps = self
                    .client
                    .send(get_capabilities::v3::Request::new())
                    .await
                    .ok();
                let cap = caps.as_ref().and_then(|r| {
                    r.capabilities
                        .get(crate::delayed_events::DELAYED_EVENTS_CAPABILITY)
                });
                supports_delayed_events(&versions, cap.as_deref())
            }
            Err(_) => crate::delayed_events::DelayedEventsSupport {
                stable: false,
                unstable: true,
            },
        };
        self.state.lock().unwrap().delayed_mode = mode;
        let supported = mode.any();
        let delayed = if supported {
            loop {
                match self.send_delayed_leave().await {
                    Ok(_) => break "yes".to_owned(),
                    Err(failure @ (Failure::RateLimited(_) | Failure::Network)) => {
                        match retries.next(failure, "scheduling the leave") {
                            Ok(wait) => sleep(Duration::from_millis(wait)).await,
                            Err(why) => break format!("failed ({why})"),
                        }
                    }
                    Err(failure) => {
                        let detail =
                            format!("failed ({failure:?}), the membership expires instead");
                        self.without_delayed_events(failure, "scheduling the leave");
                        break detail;
                    }
                }
            }
        } else {
            self.without_delayed_events(Failure::Unsupported, "scheduling the leave");
            "unsupported by the homeserver, the membership expires instead".to_owned()
        };
        let mut retries = Retries::default();
        loop {
            match self.send_join_once().await {
                Ok(()) => break,
                Err(error) => {
                    let wait = retries
                        .next(classify(&error), "sending the membership")
                        .map_err(|e| Error::Call(format!("can't join the call: {e}")))?;
                    self.log("join.membership", format!("retry in {wait}ms: {error}"));
                    sleep(Duration::from_millis(wait)).await;
                }
            }
        }
        let (event_id, expiry) = {
            let state = self.state.lock().unwrap();
            (state.membership_event_id.clone(), state.expiry_ms)
        };
        self.log(
            "join.membership",
            format!(
                "ok event={} expires={}s delayed_leave={delayed} {}ms",
                event_id.unwrap_or_default(),
                expiry / 1000,
                now_ms().saturating_sub(started)
            ),
        );
        Ok(())
    }

    /// Stops trying to keep a delayed leave: the membership is renewed instead.
    fn without_delayed_events(&self, failure: Failure, what: &str) {
        if !matches!(failure, Failure::Unsupported) {
            tracing::debug!(
                %what,
                ?failure,
                "the delayed leave can't be scheduled; renewing the membership instead"
            );
        }
        let mut state = self.state.lock().unwrap();
        state.no_delayed_events = true;
        state.restart_due = None;
    }

    /// The `expires` step for a fresh membership. Without delayed events nothing else removes
    /// the membership of a client that vanished, so it is kept short and renewed often.
    fn membership_expiry_ms(&self) -> u64 {
        let full = self.timings.membership_expiry.as_millis() as u64;
        if self.state.lock().unwrap().no_delayed_events {
            full.min(NO_DELAY_MEMBERSHIP_EXPIRES_MS)
        } else {
            full
        }
    }

    /// Sends a fresh membership once; the caller decides whether to retry.
    async fn send_join_once(&self) -> std::result::Result<(), HttpError> {
        let expires = self.membership_expiry_ms();
        let joined_at = now_ms();
        let event_id = self
            .send_member_state(self.membership_content(expires, Some(joined_at)))
            .await?;
        let now = now_ms();
        let mut state = self.state.lock().unwrap();
        state.remember_own_event(&event_id);
        state.membership_event_id = Some(event_id);
        state.started_at = now;
        state.expiry_ms = expires;
        state.expiry_iteration = 1;
        state.created_ts = None;
        state.own_seen = false;
        // Check right away whether sending the membership cancelled the delayed leave
        state.restart_due = (!state.no_delayed_events).then_some(now);
        state.renew_due = Some(state.renew_at(&self.timings));
        Ok(())
    }

    async fn notify(&self, membership_event_id: &str) -> Result<()> {
        let ring = rings(&self.room);
        let content = json!({
            "m.mentions": { "user_ids": [], "room": true },
            "notification_type": if ring { "ring" } else { "notification" },
            "sender_ts": now_ms(),
            "lifetime": RING_LIFETIME_MS,
            "m.call.intent": self.intent,
            "m.relates_to": { "rel_type": "m.reference", "event_id": membership_event_id },
        });
        let response = self.room.send_raw(NOTIFICATION_EVENT, content).await?;
        let mut state = self.state.lock().unwrap();
        state.notification_event_id = Some(response.response.event_id.to_string());
        state.rung_at = ring.then(now_ms);
        state.rang = ring;
        drop(state);
        self.log("notify", if ring { "rang" } else { "notified" });
        Ok(())
    }

    /// Keeps the membership alive and the media keys flowing until `leave`.
    pub async fn run(&self, mut on_event: impl FnMut(CallEvent)) {
        let encrypted = self.encrypted().await;
        let (key_sender, key_receiver) = futures_channel::mpsc::unbounded();
        let key_sender_for_wake = key_sender.clone();
        let room_id = self.room.room_id().to_owned();
        let service_url = self.service_url.clone();
        let key_handle = self.client.add_event_handler({
            let key_sender = key_sender.clone();
            move |raw: Raw<AnyToDeviceEvent>, encryption_info: Option<EncryptionInfo>| {
                let key_sender = key_sender.clone();
                let room_id = room_id.clone();
                let service_url = service_url.clone();
                async move {
                    let info = encryption_info.as_ref();
                    if let Some(key) = received_key(&raw, info, &room_id, &service_url) {
                        let _ = key_sender.unbounded_send(Input::Key(key));
                    }
                }
            }
        });
        // The keys that came in while joining, now that this handler has taken over
        let early = std::mem::take(&mut *self.early_keys.lock().unwrap());
        for key in early.keys {
            let _ = key_sender.unbounded_send(Input::Key(key));
        }
        drop(early.guard);
        let own_user = self.user_id.clone();
        let decline_handle = self.client.add_room_event_handler(self.room.room_id(), {
            let state = self.state.clone();
            move |raw: Raw<AnySyncTimelineEvent>| {
                let key_sender = key_sender.clone();
                let state = state.clone();
                let own_user = own_user.clone();
                async move {
                    let Ok(event) = raw.deserialize_as_unchecked::<Value>() else {
                        return;
                    };
                    let kind = event
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if matches!(
                        kind,
                        CALL_REACTION_EVENT | "m.reaction" | "m.room.redaction"
                    ) {
                        let _ = key_sender.unbounded_send(Input::Timeline(event));
                        return;
                    }
                    if kind != DECLINE_EVENT {
                        return;
                    }
                    let relates = event
                        .pointer("/content/m.relates_to/event_id")
                        .and_then(Value::as_str);
                    let user = event
                        .get("sender")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let ours = state.lock().unwrap().notification_event_id.clone();
                    if relates.is_some()
                        && relates.map(ToOwned::to_owned) == ours
                        && user != own_user
                    {
                        let _ = key_sender.unbounded_send(Input::Declined(user.to_owned()));
                    }
                }
            }
        });
        let _guards = (
            self.client.event_handler_drop_guard(key_handle),
            self.client.event_handler_drop_guard(decline_handle),
        );

        {
            let now = now_ms();
            let mut state = self.state.lock().unwrap();
            state.wake = Some(key_sender_for_wake);
            state.run_started_at = now;
            state.media_since = now;
        }
        self.log("run", format!("encrypted={encrypted}"));

        let mut info = self.room.subscribe_info();
        let ticks = stream::unfold((), |_| async {
            sleep(Duration::from_millis(TICK_MS)).await;
            Some((Input::Tick, ()))
        });
        let inputs = stream::select(
            stream::select((&mut info).map(|_| Input::MembersChanged), key_receiver),
            ticks,
        );
        futures_util::pin_mut!(inputs);

        // Keeping the membership up runs on its own, so a slow homeserver never holds back
        // keys, members or the status
        let upkeep = async {
            loop {
                sleep(Duration::from_millis(TICK_MS)).await;
                if self.state.lock().unwrap().left {
                    break;
                }
                if let Err(message) = self.maintain().await {
                    let mut state = self.state.lock().unwrap();
                    state
                        .fatal
                        .get_or_insert((CallErrorKind::Membership, message, true));
                    if let Some(wake) = &state.wake {
                        let _ = wake.unbounded_send(Input::Wake);
                    }
                    break;
                }
            }
            std::future::pending::<()>().await;
        };

        let events = async {
            let mut last_members: Option<Vec<CallMember>> = None;
            // Each key keeps its own wait, so people leaving in quick succession can't put off
            // the switch away from a key they know
            let mut waiting_own_keys: Vec<(u64, CallEvent)> = Vec::new();
            // When to try again to reach the members the key missed, and the interval it grows to
            let mut key_retry = (0, KEY_RETRY_MS);
            // How often each missing member has been tried, so a device that never appears is
            // given up
            let mut key_attempts: HashMap<(String, String, u64), u32> = HashMap::new();
            let mut others_seen = false;
            let mut declined: std::collections::HashSet<String> = std::collections::HashSet::new();
            // Raised hand reaction event id -> who raised it
            let mut hands: HashMap<String, String> = HashMap::new();
            let mut input = Some(Input::MembersChanged);
            while let Some(next) = input.take() {
                if self.state.lock().unwrap().left {
                    break;
                }
                match next {
                    Input::Tick => {
                        if let Some(key) = take_due_key(&mut waiting_own_keys, now_ms()) {
                            on_event(key);
                        }
                        // A member joined before this device knew of its device: keep trying
                        if encrypted && key_retry.0 <= now_ms() && self.has_undelivered_key() {
                            if let Some(members) = last_members.as_deref() {
                                let shared = self.share_key(members).await;
                                self.use_own_key(shared, &mut waiting_own_keys, &mut on_event);
                            }
                            // Some devices never appear: after a few tries the call goes on
                            // without them instead of querying `/keys` and raising an error for
                            // its whole run
                            if let Some(outbound) = self.state.lock().unwrap().outbound.as_mut() {
                                give_up_on_missing(&mut outbound.undelivered, &mut key_attempts);
                            }
                            let interval = (key_retry.1 * 2).min(KEY_RETRY_MAX_MS);
                            key_retry = (now_ms() + interval, interval);
                        }
                        let rung_at = self.state.lock().unwrap().rung_at;
                        if let Some(rung_at) = rung_at {
                            if others_seen {
                                self.state.lock().unwrap().rung_at = None;
                            } else if now_ms() > rung_at + RING_LIFETIME_MS {
                                self.state.lock().unwrap().rung_at = None;
                                on_event(CallEvent::Unanswered);
                            }
                        }
                    }
                    Input::Wake => {}
                    Input::MembersChanged => {
                        match call_members_of(
                            &self.room,
                            (self.user_id.clone(), self.device_id.clone()),
                            true,
                        )
                        .await
                        {
                            Ok(members) => {
                                self.observe_own_membership(&members);
                                if last_members.as_ref() != Some(&members) {
                                    self.log_members(last_members.as_deref(), &members);
                                    others_seen |=
                                        members.iter().any(|m| m.user_id != self.user_id);
                                    on_event(CallEvent::Members {
                                        members: members.clone(),
                                    });
                                    if encrypted {
                                        let shared = self.share_key(&members).await;
                                        self.use_own_key(
                                            shared,
                                            &mut waiting_own_keys,
                                            &mut on_event,
                                        );
                                        key_retry = (now_ms() + KEY_RETRY_MS, KEY_RETRY_MS);
                                    }
                                    last_members = Some(members);
                                }
                            }
                            // A failed read is no reason to show an empty call: keep the last
                            // members until the next change
                            Err(e) => self.log("members.failed", e.to_string()),
                        }
                    }
                    Input::Key(event) => on_event(event),
                    Input::Declined(user_id) => {
                        declined.insert(user_id.clone());
                        // In a group the ring goes on until everyone rung has declined
                        let others = self.room.joined_members_count().saturating_sub(1).max(1);
                        if declined.len() as u64 >= others {
                            self.state.lock().unwrap().rung_at = None;
                            on_event(CallEvent::Declined { user_id });
                        }
                    }
                    Input::Timeline(event) => {
                        let members = last_members.as_deref().unwrap_or_default();
                        if let Some(event) = call_timeline_event(&event, members, &mut hands) {
                            on_event(event);
                        }
                    }
                }
                let status = self.state.lock().unwrap().next_status(now_ms());
                let fatal = self.state.lock().unwrap().fatal.take();
                if let Some((kind, message, leave)) = fatal {
                    self.log(
                        "fatal",
                        format!("{}: {message}", format!("{kind:?}").to_lowercase()),
                    );
                    if leave {
                        let _ = self.leave().await;
                    } else {
                        self.state.lock().unwrap().left = true;
                    }
                    on_event(CallEvent::Error {
                        message,
                        fatal: true,
                        kind,
                    });
                    break;
                }
                if let Some(status) = status {
                    self.log("status", format!("{status:?}"));
                    on_event(CallEvent::Status { status });
                }
                input = inputs.next().await;
            }
        };
        futures_util::pin_mut!(upkeep, events);
        select(upkeep, events).await;
        self.state.lock().unwrap().wake = None;
    }

    /// Logs who joined and left the call
    fn log_members(&self, before: Option<&[CallMember]>, members: &[CallMember]) {
        let before = before.unwrap_or_default();
        let mut changes = Vec::new();
        for m in members {
            if !before.iter().any(|b| b.identity == m.identity) {
                changes.push(format!("+{}", m.identity));
            }
        }
        for b in before {
            if !members.iter().any(|m| m.identity == b.identity) {
                changes.push(format!("-{}", b.identity));
            }
        }
        if changes.is_empty() {
            return;
        }
        let own = members.iter().any(|m| m.is_own_device);
        self.log(
            "members",
            format!("n={} own={own} {}", members.len(), changes.join(" ")),
        );
    }

    /// Notices the own membership vanishing (the server sent the delayed leave, or someone
    /// removed it) and joins again.
    /// Only a membership event this session sent counts as its own: a stale one from an earlier
    /// session of this device (left and joined again at once) doesn't.
    fn observe_own_membership(&self, members: &[CallMember]) {
        let vanished = {
            let mut state = self.state.lock().unwrap();
            if state.left {
                return;
            }
            let own = members.iter().find(|m| m.is_own_device);
            match own {
                Some(own)
                    if own
                        .membership_event_id
                        .as_ref()
                        .is_some_and(|id| state.own_event_ids.contains(id)) =>
                {
                    state.own_seen = true;
                    state.own_missing_since = None;
                    state.created_ts = Some(own.joined_at);
                    state.membership_event_id = own.membership_event_id.clone();
                    None
                }
                _ if state.own_seen && state.rejoin.is_none() => {
                    state.own_seen = false;
                    state.own_missing_since = Some(now_ms());
                    state.restart_due = None;
                    state.renew_due = None;
                    state.rejoin_retries = Retries::default();
                    let first = if state.delay_id.is_some() {
                        Rejoin::CancelOldLeave
                    } else {
                        Rejoin::ScheduleLeave
                    };
                    state.rejoin = Some((first, now_ms()));
                    Some(format!(
                        "expected={} found={}",
                        state.membership_event_id.as_deref().unwrap_or("-"),
                        match own {
                            Some(own) => own.membership_event_id.as_deref().unwrap_or("?"),
                            None => "none",
                        }
                    ))
                }
                _ => None,
            }
        };
        if let Some(detail) = vanished {
            tracing::warn!("own call membership vanished, joining again ({detail})");
            self.log("membership.vanished", format!("{detail} -> rejoin"));
        }
    }

    /// Runs whatever keeps the membership up that is due: rejoining, restarting the delayed
    /// leave, renewing the membership before it expires. Errs when the call can't continue.
    async fn maintain(&self) -> std::result::Result<(), String> {
        let now = now_ms();
        let (rejoin, restart_due, renew_due) = {
            let state = self.state.lock().unwrap();
            (state.rejoin, state.restart_due, state.renew_due)
        };
        if let Some((step, due)) = rejoin {
            if due <= now {
                self.rejoin_step(step).await?;
            }
            return Ok(());
        }
        if restart_due.is_some_and(|due| due <= now) {
            self.restart_delayed_leave().await?;
        }
        if renew_due.is_some_and(|due| due <= now) {
            self.renew_membership().await?;
        }
        Ok(())
    }

    async fn rejoin_step(&self, step: Rejoin) -> std::result::Result<(), String> {
        let next = match step {
            Rejoin::CancelOldLeave => {
                let delay_id = self.state.lock().unwrap().delay_id.clone();
                let result = match delay_id {
                    Some(id) => self.update_delayed(id, UpdateAction::Cancel).await,
                    None => Ok(()),
                };
                match result.map_err(|e| classify_delayed(&e)) {
                    Ok(()) | Err(Failure::NotFound) => {
                        self.state.lock().unwrap().delay_id = None;
                        Some(Rejoin::ScheduleLeave)
                    }
                    Err(Failure::Unsupported) => {
                        self.state.lock().unwrap().delay_id = None;
                        Some(Rejoin::Join)
                    }
                    Err(failure) => {
                        return self.retry_rejoin(step, failure, "cancelling the old leave")
                    }
                }
            }
            Rejoin::ScheduleLeave => {
                if self.state.lock().unwrap().no_delayed_events {
                    Some(Rejoin::Join)
                } else {
                    match self.send_delayed_leave().await {
                        Ok(_) => Some(Rejoin::Join),
                        Err(failure @ (Failure::RateLimited(_) | Failure::Network)) => {
                            return self.retry_rejoin(step, failure, "scheduling the leave")
                        }
                        Err(failure) => {
                            // No delayed leave: the renewed membership keeps the call joined
                            self.without_delayed_events(failure, "scheduling the leave");
                            Some(Rejoin::Join)
                        }
                    }
                }
            }
            Rejoin::Join => match self.send_join_once().await {
                Ok(()) => None,
                Err(error) => {
                    return self.retry_rejoin(step, classify(&error), "sending the membership")
                }
            },
        };
        {
            let mut state = self.state.lock().unwrap();
            state.rejoin_retries = Retries::default();
            state.rejoin = next.map(|step| (step, now_ms()));
        }
        self.log(
            "membership.rejoin",
            match next {
                Some(next) => format!("{step:?} ok, next {next:?}"),
                None => "membership sent".into(),
            },
        );
        Ok(())
    }

    fn retry_rejoin(
        &self,
        step: Rejoin,
        failure: Failure,
        what: &str,
    ) -> std::result::Result<(), String> {
        let wait = {
            let mut state = self.state.lock().unwrap();
            let wait = state.rejoin_retries.next(failure, what);
            if let Ok(wait) = wait {
                state.rejoin = Some((step, now_ms() + wait));
            }
            wait
        };
        match wait {
            Ok(wait) => {
                self.log(
                    "membership.rejoin",
                    format!("{what} failed, retry in {wait}ms"),
                );
                Ok(())
            }
            Err(why) => {
                self.log("membership.rejoin", format!("giving up: {why}"));
                Err(why)
            }
        }
    }

    /// Pushes the delayed leave back. A failed request never stops this: network errors are
    /// retried, and a leave the server lost is replaced by a new one.
    async fn restart_delayed_leave(&self) -> std::result::Result<(), String> {
        let (delay_id, leave_expected_at) = {
            let state = self.state.lock().unwrap();
            (state.delay_id.clone(), state.leave_expected_at)
        };
        let now = now_ms();
        let Some(delay_id) = delay_id else {
            return match self.send_delayed_leave().await {
                Ok(_) => {
                    let mut state = self.state.lock().unwrap();
                    state.restart_retries = Retries::default();
                    state.restart_due = Some(now_ms() + DELAYED_LEAVE_RESTART_MS);
                    Ok(())
                }
                Err(failure @ (Failure::RateLimited(_) | Failure::Network)) => {
                    self.retry_restart(failure, "scheduling the leave")
                }
                Err(failure) => {
                    // The server won't schedule one: keep the membership rather than end the call
                    self.without_delayed_events(failure, "scheduling the leave");
                    Ok(())
                }
            };
        };
        let timeout = match leave_expected_at.checked_sub(now) {
            Some(left) if left > 0 => left.min(DELAYED_LEAVE_RESTART_TIMEOUT_MS),
            _ => DELAYED_LEAVE_RESTART_TIMEOUT_MS,
        };
        let result = within(
            timeout,
            self.update_delayed(delay_id.clone(), UpdateAction::Restart),
        )
        .await;
        let mut state = self.state.lock().unwrap();
        match result {
            Some(Ok(())) => {
                state.leave_expected_at = now_ms() + state.delayed_leave_ms(&self.timings);
                state.restart_retries = Retries::default();
                state.restart_due = Some(now_ms() + DELAYED_LEAVE_RESTART_MS);
                Ok(())
            }
            // A local timeout: try again right away
            None => {
                state
                    .restart_retries
                    .next(Failure::Network, "restarting the delayed leave")?;
                state.restart_due = Some(now_ms());
                Ok(())
            }
            Some(Err(error)) => match classify_delayed(&error) {
                Failure::NotFound => {
                    // The server lost it (or sending the membership cancelled it): schedule a new one
                    if state.delay_id.as_deref() == Some(delay_id.as_str()) {
                        state.delay_id = None;
                    }
                    state.restart_due = Some(now_ms());
                    Ok(())
                }
                Failure::Unsupported => {
                    state.no_delayed_events = true;
                    state.restart_due = None;
                    Ok(())
                }
                failure => {
                    drop(state);
                    self.retry_restart(failure, "restarting the delayed leave")
                }
            },
        }
    }

    fn retry_restart(&self, failure: Failure, what: &str) -> std::result::Result<(), String> {
        let wait = {
            let mut state = self.state.lock().unwrap();
            let wait = state.restart_retries.next(failure, what);
            if let Ok(wait) = wait {
                state.restart_due = Some(now_ms() + wait);
            }
            wait
        };
        match &wait {
            Ok(wait) => self.log("delayed_leave", format!("{what} failed, retry in {wait}ms")),
            Err(why) => self.log("delayed_leave", format!("giving up: {why}")),
        }
        wait.map(|_| ())
    }

    /// Sends the membership again with a later `expires`, a little before it runs out.
    async fn renew_membership(&self) -> std::result::Result<(), String> {
        let (iteration, created_ts, started_at) = {
            let state = self.state.lock().unwrap();
            (state.expiry_iteration, state.created_ts, state.started_at)
        };
        let next = iteration + 1;
        let expiry = self.state.lock().unwrap().expiry_ms;
        let expires = expiry * next;
        let content = self.membership_content(expires, Some(created_ts.unwrap_or(started_at)));
        let result = self.send_member_state(content).await;
        let outcome = {
            let mut state = self.state.lock().unwrap();
            match result {
                Ok(event_id) => {
                    state.remember_own_event(&event_id);
                    state.expiry_iteration = next;
                    state.renew_retries = Retries::default();
                    state.renew_due = Some(state.renew_at(&self.timings));
                    Ok(format!("ok event={event_id} iteration={next}"))
                }
                Err(error) => match state
                    .renew_retries
                    .next(classify(&error), "renewing the membership")
                {
                    Ok(wait) => {
                        state.renew_due = Some(now_ms() + wait);
                        Ok(format!("failed, retry in {wait}ms: {error}"))
                    }
                    Err(why) => Err(why),
                },
            }
        };
        match outcome {
            Ok(detail) => {
                self.log("membership.renew", detail);
                Ok(())
            }
            Err(why) => {
                self.log("membership.renew", format!("giving up: {why}"));
                Err(why)
            }
        }
    }

    /// Cancels the scheduled leave on the server, as if the server had lost it. For tests.
    #[doc(hidden)]
    pub async fn cancel_delayed_leave(&self) -> Result<()> {
        if let Some(id) = self.delay_id() {
            self.update_delayed(id, UpdateAction::Cancel).await?;
        }
        Ok(())
    }

    /// Gives the media key to devices that lack it, rotating it when someone left. Returns the
    /// own key event when it changed, and how long to wait before using it.
    async fn share_key(&self, members: &[CallMember]) -> Result<Option<(CallEvent, u64)>> {
        let targets: Vec<(String, String, u64)> = members
            .iter()
            .filter(|m| !m.is_own_device)
            .map(|m| (m.user_id.clone(), m.device_id.clone(), m.joined_at))
            .collect();
        let current = self.state.lock().unwrap().outbound.clone();
        let use_delay = key_use_delay_ms(current.as_ref(), &targets);
        let now = now_ms();
        let fresh = |index| -> Result<OutboundKey> {
            Ok(OutboundKey {
                index,
                key: random_key()?,
                created_at: now,
                shared_with: Vec::new(),
                undelivered: Vec::new(),
            })
        };
        let (key, recipients, changed) = match current {
            None => (fresh(0)?, targets.clone(), true),
            Some(mut current) => {
                // A member who left no longer needs the key, or deserves it
                current.undelivered.retain(|t| targets.contains(t));
                let left = current.shared_with.iter().any(|s| !targets.contains(s));
                let joined: Vec<_> = targets
                    .iter()
                    .filter(|t| {
                        !current.shared_with.contains(t) && !current.undelivered.contains(t)
                    })
                    .cloned()
                    .collect();
                if left || (!joined.is_empty() && now - current.created_at >= KEY_ROTATION_GRACE_MS)
                {
                    (fresh((current.index + 1) % 256)?, targets.clone(), true)
                } else if !joined.is_empty() {
                    let mut recipients = joined;
                    recipients.extend(std::mem::take(&mut current.undelivered));
                    (current, recipients, false)
                } else if !current.undelivered.is_empty() {
                    let recipients = std::mem::take(&mut current.undelivered);
                    (current, recipients, false)
                } else {
                    return Ok(None);
                }
            }
        };
        let encoded = STANDARD.encode(key.key);
        let mut delivered: Vec<(String, String, u64)> = Vec::new();
        if !recipients.is_empty() {
            // Kept as undelivered before sending: if the send below fails, the tick retry
            // finds these recipients instead of the key vanishing with the error. A successful
            // send overwrites this with who actually got it.
            self.state.lock().unwrap().outbound =
                Some(key_after_send(key.clone(), &recipients, &[]));
            let content = json!({
                "keys": { "index": key.index, "key": encoded },
                "room_id": self.room.room_id(),
                "member": { "claimed_device_id": self.device_id, "id": self.membership_id },
                "session": { "application": "m.call", "call_id": "", "scope": "m.room" },
                "sent_ts": now,
            });
            let raw: Raw<AnyToDeviceEventContent> =
                Raw::new(&content).map_err(call_error)?.cast_unchecked();
            let encryption = self.client.encryption();
            let mut devices = Vec::new();
            let mut queried = Vec::new();
            for target in &recipients {
                let Ok(user) = <&matrix_sdk::ruma::UserId>::try_from(target.0.as_str()) else {
                    continue;
                };
                let device_id: &matrix_sdk::ruma::DeviceId = target.1.as_str().into();
                let mut device = encryption.get_device(user, device_id).await.ok().flatten();
                if device.is_none() && !queried.contains(&user) {
                    // The member is new to this device: ask the server for its devices
                    queried.push(user);
                    if let Err(error) = encryption.request_user_identity(user).await {
                        tracing::debug!(%user, %error, "couldn't ask for a call member's devices");
                    }
                    device = encryption.get_device(user, device_id).await.ok().flatten();
                }
                if let Some(device) = device {
                    devices.push((target, device));
                }
            }
            // With `exclude_insecure_devices` the client asks for identity-based sharing: call
            // keys must not reach devices the user never verified.
            let strategy = if excludes_insecure_devices(&self.client) {
                CollectStrategy::IdentityBasedStrategy
            } else {
                CollectStrategy::AllDevices
            };
            let failed = encryption
                .encrypt_and_send_raw_to_device(
                    devices.iter().map(|(_, device)| device).collect(),
                    KEYS_EVENT,
                    raw,
                    strategy,
                )
                .await
                .map_err(call_error)?;
            delivered = devices
                .iter()
                .filter(|(_, device)| {
                    !failed
                        .iter()
                        .any(|(user, id)| user == device.user_id() && id == device.device_id())
                })
                .map(|(target, _)| (*target).clone())
                .collect();
        }
        // Whatever didn't go out is tried again on the next pass
        let shared = key_after_send(key.clone(), &recipients, &delivered);
        self.state.lock().unwrap().outbound = Some(shared);
        Ok(changed.then(|| {
            (
                CallEvent::Key {
                    identity: self.identity.clone(),
                    index: key.index,
                    key: encoded,
                },
                use_delay,
            )
        }))
    }

    /// Hands the own key event to the app, or holds it until others have it.
    fn use_own_key(
        &self,
        shared: Result<Option<(CallEvent, u64)>>,
        waiting: &mut Vec<(u64, CallEvent)>,
        on_event: &mut impl FnMut(CallEvent),
    ) {
        match shared {
            Ok(Some((event, delay))) => {
                let now = now_ms();
                waiting.push((now + delay, event));
                if let Some(key) = take_due_key(waiting, now) {
                    on_event(key);
                }
            }
            Ok(None) => {}
            Err(error) => self.log("key.failed", error.to_string()),
        }
    }

    fn has_undelivered_key(&self) -> bool {
        has_undelivered(&self.state.lock().unwrap().outbound)
    }

    /// Rings the others again (when nobody answered); returns false when someone is in the call.
    pub async fn ring_again(&self) -> Result<bool> {
        let members = call_members_of(
            &self.room,
            (self.user_id.clone(), self.device_id.clone()),
            false,
        )
        .await?;
        let membership = self.state.lock().unwrap().membership_event_id.clone();
        match membership {
            Some(id) if !call_running(&members) && !is_voice_room(&self.room) => {
                self.notify(&id).await?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// Sends an emoji into the call; everyone sees it on this device's tile.
    pub async fn send_reaction(&self, emoji: &str, name: &str) -> Result<()> {
        let Some(membership) = self.state.lock().unwrap().membership_event_id.clone() else {
            return Ok(());
        };
        let content = json!({
            "m.relates_to": { "rel_type": "m.reference", "event_id": membership },
            "emoji": emoji,
            "name": name,
        });
        self.room.send_raw(CALL_REACTION_EVENT, content).await?;
        Ok(())
    }

    /// Raises or lowers this device's hand (a 🖐️ reaction to the membership).
    pub async fn set_hand_raised(&self, raised: bool) -> Result<()> {
        let (membership, current) = {
            let state = self.state.lock().unwrap();
            (
                state.membership_event_id.clone(),
                state.own_hand_event_id.clone(),
            )
        };
        let Some(membership) = membership else {
            return Ok(());
        };
        match (raised, current) {
            (true, None) => {
                let content = json!({
                    "m.relates_to": { "rel_type": "m.annotation", "event_id": membership, "key": RAISED_HAND_KEY },
                });
                let response = self.room.send_raw("m.reaction", content).await?;
                self.state.lock().unwrap().own_hand_event_id =
                    Some(response.response.event_id.to_string());
            }
            (false, Some(event_id)) => {
                let event_id =
                    matrix_sdk::ruma::OwnedEventId::try_from(event_id).map_err(call_error)?;
                let redacted = self.room.redact(&event_id, None, None).await;
                self.state.lock().unwrap().clear_raised_hand(redacted)?;
            }
            _ => {}
        }
        Ok(())
    }

    /// Whether this session has left the call
    pub fn has_left(&self) -> bool {
        self.state.lock().unwrap().left
    }

    /// Leaves the call (the delayed leave goes out right away).
    /// A session replaced by another window (same device) leaves nothing: the membership is the
    /// other window's now.
    pub async fn leave(&self) -> Result<()> {
        let (delay_id, replaced, already) = {
            let mut state = self.state.lock().unwrap();
            let already = state.left;
            state.left = true;
            state.rejoin = None;
            (state.delay_id.take(), state.replaced, already)
        };
        if replaced {
            if !already {
                self.log("leave", "skipped: the call goes on in another window");
            }
            return Ok(());
        }
        if let Some(delay_id) = delay_id {
            if self
                .update_delayed(delay_id, UpdateAction::Send)
                .await
                .is_ok()
            {
                self.log("leave", "ok (sent the delayed leave)");
                return Ok(());
            }
        }
        let result = self
            .room
            .send_state_event_raw(CALL_MEMBER_EVENT, &self.state_key, json!({}))
            .await;
        match &result {
            Ok(_) => self.log("leave", "ok (empty membership)"),
            Err(error) => self.log("leave", format!("failed: {error}")),
        }
        result?;
        Ok(())
    }
}

impl SessionState {
    /// Forgets the raised-hand event only once its redaction succeeded, so a failed redaction
    /// keeps the ID for a retry instead of leaving the hand raised for everyone else. The
    /// redaction's outcome is passed through to the caller.
    fn clear_raised_hand<T, E>(
        &mut self,
        redacted: std::result::Result<T, E>,
    ) -> std::result::Result<(), E> {
        redacted?;
        self.own_hand_event_id = None;
        Ok(())
    }

    /// The status to send now, if it changed. Only once the platform reports its media: then
    /// joining that takes too long, or media that stays down, ends the call (in `fatal`).
    fn next_status(&mut self, now: u64) -> Option<CallStatus> {
        if self.left || self.fatal.is_some() {
            return None;
        }
        // Platforms that don't report their media get no status and no media timeouts
        self.media?;
        let media_up = self.media == Some(MediaState::Connected);
        let next = if !self.joined {
            let waited = now.saturating_sub(self.run_started_at);
            if media_up && self.own_seen {
                self.joined = true;
                CallStatus::Connected
            } else if !media_up && waited > MEDIA_CONNECT_TIMEOUT_MS {
                self.fatal = Some((
                    CallErrorKind::Timeout,
                    "the call server didn't connect in time".into(),
                    true,
                ));
                return None;
            } else if waited > JOINING_SLOW_MS {
                CallStatus::JoiningSlow
            } else if media_up {
                CallStatus::JoiningMembership
            } else {
                CallStatus::JoiningMedia
            }
        } else {
            let down_for = (!media_up).then(|| now.saturating_sub(self.media_since));
            if down_for.is_some_and(|d| d > RECONNECT_GIVE_UP_MS) {
                self.fatal = Some((
                    CallErrorKind::Disconnected,
                    "lost the connection to the call server".into(),
                    true,
                ));
                return None;
            }
            let media_problem = down_for.is_some_and(|d| d >= RECONNECTING_SHOW_MS);
            let membership_problem = self
                .own_missing_since
                .is_some_and(|since| now.saturating_sub(since) >= MEMBERSHIP_GAP_SHOW_MS);
            match self.shown {
                _ if media_problem || membership_problem => CallStatus::Reconnecting,
                Some((CallStatus::Reconnecting, since))
                    if now.saturating_sub(since) < RECONNECTING_MIN_VISIBLE_MS =>
                {
                    CallStatus::Reconnecting
                }
                _ => CallStatus::Connected,
            }
        };
        if self.shown.map(|(status, _)| status) == Some(next) {
            return None;
        }
        self.shown = Some((next, now));
        Some(next)
    }

    fn delayed_leave_ms(&self, timings: &CallTimings) -> u64 {
        timings.delayed_leave.as_millis() as u64
    }

    /// When to renew next: a little before the current `expires` runs out (a quarter of the
    /// period early, at most a minute), and at least hourly
    fn renew_at(&self, timings: &CallTimings) -> u64 {
        let expiry = if self.expiry_ms > 0 {
            self.expiry_ms
        } else {
            timings.membership_expiry.as_millis() as u64
        };
        let period = expiry.min(MEMBERSHIP_RENEW_MAX_MS);
        let headroom = (period / 4).min(MEMBERSHIP_RENEW_HEADROOM_MAX_MS);
        (self.started_at + period * self.expiry_iteration).saturating_sub(headroom)
    }

    /// Keeps the last few membership event ids this session sent
    fn remember_own_event(&mut self, event_id: &str) {
        if self.own_event_ids.len() == 16 {
            self.own_event_ids.pop_front();
        }
        self.own_event_ids.push_back(event_id.to_owned());
    }
}

/// Reactions and raised hands relate to someone's membership event
fn call_timeline_event(
    event: &Value,
    members: &[CallMember],
    hands: &mut HashMap<String, String>,
) -> Option<CallEvent> {
    let kind = event.get("type")?.as_str()?;
    if kind == "m.room.redaction" {
        let redacts = event
            .get("redacts")
            .or_else(|| event.pointer("/content/redacts"))?
            .as_str()?;
        let identity = hands.remove(redacts)?;
        return Some(CallEvent::HandRaised {
            identity,
            raised: false,
        });
    }
    let relates = event.pointer("/content/m.relates_to/event_id")?.as_str()?;
    let sender = event.get("sender")?.as_str()?;
    let member = members
        .iter()
        .find(|m| m.membership_event_id.as_deref() == Some(relates) && m.user_id == sender)?;
    if kind == CALL_REACTION_EVENT {
        let emoji = event.pointer("/content/emoji")?.as_str()?;
        return Some(CallEvent::Reaction {
            identity: member.identity.clone(),
            emoji: emoji.to_owned(),
        });
    }
    let key = event.pointer("/content/m.relates_to/key")?.as_str()?;
    if kind == "m.reaction" && key.starts_with('🖐') {
        hands.insert(
            event.get("event_id")?.as_str()?.to_owned(),
            member.identity.clone(),
        );
        return Some(CallEvent::HandRaised {
            identity: member.identity.clone(),
            raised: true,
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_session_memberships() {
        let event = json!({
            "sender": "@a:x", "origin_server_ts": 1000, "state_key": "_@a:x_DEV_m.call",
            "content": {
                "application": "m.call", "call_id": "", "scope": "m.room", "device_id": "DEV",
                "expires": 10_000, "m.call.intent": "audio",
                "foci_preferred": [{ "type": "livekit", "livekit_service_url": "https://sfu.x/", "livekit_alias": "!r:x" }],
                "focus_active": { "type": "livekit", "focus_selection": "multi_sfu" },
            },
        });
        let member = parse_member(&event, ("@a:x", "DEV"), 2000).unwrap();
        assert_eq!(member.identity, "@a:x:DEV");
        assert_eq!(member.service_url.as_deref(), Some("https://sfu.x"));
        assert!(member.is_own_device);
        assert_eq!(member.intent.as_deref(), Some("audio"));
        assert!(
            parse_member(&event, ("@b:x", "D"), 20_000).is_none(),
            "expired"
        );
        let left = json!({ "sender": "@a:x", "origin_server_ts": 1000, "content": {} });
        assert!(parse_member(&left, ("@a:x", "DEV"), 2000).is_none());
    }

    #[test]
    fn reads_the_jwt_claims() {
        let payload = URL_SAFE_NO_PAD.encode(br#"{"sub":"@a:x:DEV","video":{"room":"r"}}"#);
        let claims = decode_jwt_claims(&format!("h.{payload}.s")).unwrap();
        assert_eq!(claims["sub"], "@a:x:DEV");
        assert_eq!(claims["video"]["room"], "r");
    }

    #[test]
    fn finds_livekit_foci_leniently() {
        let foci = json!([{ "type": "other" }, { "type": "livekit", "livekit_service_url": " https://sfu.x// " }]);
        assert_eq!(call_servers_from(Some(&foci)), [service("https://sfu.x")]);
        assert_eq!(call_servers_from(Some(&json!({}))), []);
    }

    fn service(url: &str) -> CallServer {
        CallServer {
            url: url.to_owned(),
            sfu: None,
            server_name: None,
        }
    }

    fn sfu(url: &str, advertised: &str) -> CallServer {
        CallServer {
            url: url.to_owned(),
            sfu: Some(advertised.to_owned()),
            server_name: None,
        }
    }

    #[test]
    fn finds_call_servers_under_both_names() {
        // As the SDK reads and writes them
        let read = |transports: Value| {
            let list: Vec<matrix_sdk::ruma::api::client::rtc::RtcTransport> =
                serde_json::from_value(transports).unwrap();
            call_servers_from(Some(&serde_json::to_value(list).unwrap()))
        };
        let older = json!({ "type": "livekit", "livekit_service_url": "https://jwt.x/" });
        let last = json!({ "type": "m.livekit", "url": "wss://sfu.x/" });
        let both = json!({ "type": "m.livekit", "url": "wss://sfu.x", "livekit_service_url": "https://jwt.x" });
        let (jwt, own) = (service("https://jwt.x"), sfu("wss://sfu.x", "wss://sfu.x/"));
        assert_eq!(read(json!([older])), std::slice::from_ref(&jwt));
        assert_eq!(read(json!([last])), std::slice::from_ref(&own));
        assert_eq!(read(json!([last, older])), [own, jwt.clone()]);
        assert_eq!(read(json!([both])), [jwt]);
        assert_eq!(
            read(json!([{ "type": "livekit", "url": "wss://sfu.x" }])),
            [sfu("wss://sfu.x", "wss://sfu.x")]
        );
        // Nothing known, so the older announcement is asked
        assert_eq!(
            read(json!([{ "type": "m.other", "url": "wss://sfu.x" }])),
            []
        );
        assert_eq!(
            read(json!([{ "type": "m.livekit", "url": "https://sfu.x" }])),
            []
        );
    }

    #[test]
    fn call_servers_others_can_use_come_first() {
        let (jwt, own) = (service("https://jwt.x"), sfu("wss://sfu.x", "wss://sfu.x"));
        assert_eq!(
            preferred_call_servers(vec![own.clone(), jwt.clone()], vec![]),
            [jwt.clone(), own.clone()]
        );
        assert_eq!(
            preferred_call_servers(vec![own.clone()], vec![jwt.clone()]),
            [jwt.clone(), own.clone()]
        );
        assert_eq!(preferred_call_servers(vec![], vec![jwt.clone()]), [jwt]);
        assert_eq!(preferred_call_servers(vec![own.clone()], vec![]), [own]);
    }

    #[test]
    fn homeserver_tokens_come_with_hashed_identities() {
        // The hash is the one of MSC4195's test vectors: JSON without spaces, unpadded base64
        let hash = |user: &str, member: &str| {
            STANDARD_NO_PAD.encode(Sha256::digest(json!([user, member]).to_string()))
        };
        assert_eq!(
            hash("@alice:example.com", "memberABC"),
            "M3VnsLXrkbxIDINXO64u8PZzFyD9ZYFiQULR2dshWYs"
        );
        let identity = |url| participant_identity("@a:x", "DEV", url);
        assert_eq!(identity(None), "@a:x:DEV");
        assert_eq!(identity(Some("https://jwt.x")), "@a:x:DEV");
        assert_eq!(identity(Some("wss://sfu.x")), hash("@a:x", "@a:x:DEV"));
    }

    #[test]
    fn normalizes_sfu_urls() {
        for (raw, normalized) in [
            (" https://sfu.x// ", "https://sfu.x"),
            ("HTTPS://SFU.X:443/base/", "https://sfu.x/base"),
            ("wss://sfu.x/live/", "wss://sfu.x/live"),
        ] {
            assert_eq!(normalize_url(raw), normalized, "{raw}");
        }
    }

    #[test]
    fn trusts_only_discovered_or_homeserver_sfus() {
        let discovered = [
            service("https://sfu.example.net"),
            sfu("wss://sfu.example.net", "wss://sfu.example.net/"),
        ];
        assert!(service_url_allowed(
            "wss://sfu.example.net",
            &discovered,
            None
        ));
        assert!(!service_url_allowed(
            "wss://other.example.net",
            &discovered,
            None
        ));
        assert!(service_url_allowed(
            "https://sfu.example.net",
            &discovered,
            Some("matrix.example.org")
        ));
        assert!(service_url_allowed(
            "https://sfu.example.net/",
            &discovered,
            Some("matrix.example.org")
        ));
        // An URL that only starts with a discovered one is not one of them
        assert!(!service_url_allowed(
            "https://sfu.example.net.evil.org",
            &discovered,
            Some("matrix.example.org")
        ));
        assert!(!service_url_allowed(
            "https://other.example.net",
            &discovered,
            Some("matrix.example.org")
        ));
        // With nothing discovered, the homeserver's own domain is the fallback
        assert!(service_url_allowed(
            "https://matrix.example.org",
            &[],
            Some("matrix.example.org")
        ));
        assert!(service_url_allowed(
            "https://sfu.matrix.example.org",
            &[],
            Some("matrix.example.org")
        ));
        assert!(!service_url_allowed(
            "https://matrix.example.org.evil.net",
            &[],
            Some("matrix.example.org")
        ));
        // Plain http is for debug builds (a LAN dev server), never for a release
        assert_eq!(
            service_url_allowed("http://matrix.example.org", &[], Some("matrix.example.org")),
            cfg!(debug_assertions)
        );
        assert!(!service_url_allowed(
            "https://user:secret@matrix.example.org",
            &[],
            Some("matrix.example.org")
        ));
    }

    #[test]
    fn rejects_insecure_sfu_urls() {
        assert!(is_secure_livekit_url("https://sfu.x"));
        assert!(is_secure_livekit_url("wss://sfu.x"));
        // Plain ws/http is for debug builds (a LAN dev server), never for a release
        assert_eq!(is_secure_livekit_url("ws://sfu.x"), cfg!(debug_assertions));
        assert_eq!(
            is_secure_livekit_url("http://172.30.1.5:7880"),
            cfg!(debug_assertions)
        );
        assert!(!is_secure_livekit_url("ftp://sfu.x"));
        assert!(!is_secure_livekit_url("javascript:alert(1)"));
    }

    #[test]
    fn clamps_membership_lifetimes() {
        let event = json!({
            "sender": "@a:x", "origin_server_ts": 1000, "state_key": "_@a:x_DEV_m.call",
            "content": {
                "application": "m.call", "call_id": "", "scope": "m.room", "device_id": "DEV",
                "created_ts": 1000, "expires": u64::MAX,
            },
        });
        let hour = 60 * 60 * 1000;
        assert!(parse_member(&event, ("@b:x", "D"), 1000 + 7 * hour).is_none());
        assert!(parse_member(&event, ("@b:x", "D"), 1000 + 5 * hour).is_some());
    }

    #[test]
    fn future_sender_timestamps_are_clamped() {
        let now = 1_000_000;
        assert_eq!(
            sender_time(now + MAX_SENDER_SKEW_MS, now),
            now + MAX_SENDER_SKEW_MS
        );
        assert_eq!(sender_time(now + MAX_SENDER_SKEW_MS + 1, now), now);
        assert_eq!(sender_time(u64::MAX, now), now);
        assert_eq!(sender_time(now - 1000, now), now - 1000);
    }

    #[test]
    fn member_sfu_urls_name_another_homeserver() {
        let member = |sender: &str, own: &str, transport: Value| {
            let event = json!({
                "sender": sender,
                "origin_server_ts": 1000,
                "content": {
                    "application": "m.call", "call_id": "", "scope": "m.room",
                    "device_id": "DEV",
                    "foci_preferred": [transport],
                },
            });
            parse_member(&event, (own, "D"), 2000).unwrap().service_url
        };
        let sfu = json!({ "type": "m.livekit", "url": "wss://sfu.remote" });
        assert_eq!(
            member("@alice:remote", "@me:local", sfu.clone()).as_deref(),
            Some("wss://sfu.remote#remote")
        );
        assert_eq!(
            member("@me:local", "@me:local", sfu).as_deref(),
            Some("wss://sfu.remote")
        );
        let explicit = json!({
            "type": "livekit", "url": "wss://sfu.remote", "server_name": "other.example"
        });
        assert_eq!(
            member("@alice:remote", "@me:local", explicit).as_deref(),
            Some("wss://sfu.remote#other.example")
        );
        let service = json!({
            "type": "livekit", "livekit_service_url": "https://jwt.remote"
        });
        assert_eq!(
            member("@alice:remote", "@me:local", service).as_deref(),
            Some("https://jwt.remote")
        );
    }

    #[test]
    fn transports_may_name_their_homeserver() {
        let listed = call_servers_from(Some(&json!([{
            "type": "m.livekit",
            "url": "wss://sfu.other/",
            "server_name": "other.example",
        }])));
        assert_eq!(
            listed,
            [CallServer {
                url: "wss://sfu.other".into(),
                sfu: Some("wss://sfu.other/".into()),
                server_name: Some("other.example".into()),
            }]
        );
        let (base, server) = service_url_parts(" wss://sfu.other/ # other.example ");
        assert_eq!(base, "wss://sfu.other/");
        assert_eq!(server, Some("other.example"));
        assert_eq!(
            service_url_parts("wss://sfu.other"),
            ("wss://sfu.other", None)
        );
    }

    #[test]
    fn memberships_write_the_documented_transport_and_server_name() {
        let legacy = membership_transport("!r:x", "https://jwt.x/");
        assert_eq!(legacy["type"], "livekit");
        assert_eq!(legacy["livekit_service_url"], "https://jwt.x");
        assert!(legacy.get("url").is_none());

        let local = membership_transport("!r:x", "wss://sfu.x/");
        assert_eq!(local["type"], "livekit");
        assert_eq!(local["url"], "wss://sfu.x");
        assert_eq!(local["livekit_alias"], "!r:x");
        assert!(local.get("server_name").is_none());

        let remote = membership_transport("!r:x", "wss://sfu.x#other.example");
        assert_eq!(remote["url"], "wss://sfu.x");
        assert_eq!(remote["server_name"], "other.example");
    }

    async fn mock_token_server(
        stable: bool,
        delegate_status: u16,
    ) -> crate::livekit_api::test_support::MockHttpServer {
        use crate::livekit_api::test_support::MockHttpServer;
        MockHttpServer::start(move |request| match request.path.as_str() {
            "/_matrix/client/versions" => (
                200,
                json!({
                    "versions": ["v1.11"],
                    "unstable_features": if stable {
                        json!({ "org.matrix.msc4195.stable": true })
                    } else {
                        json!({})
                    }
                }),
            ),
            path if path.ends_with("/rtc/livekit/get_token") => (200, json!({ "jwt": "jwt-ok" })),
            path if path.ends_with("/rtc/livekit/delegate_delayed_leave") => (
                delegate_status,
                if delegate_status == 200 {
                    json!({})
                } else {
                    json!({ "errcode": "M_INVALID_PARAM", "error": "not delegated" })
                },
            ),
            _ => (
                404,
                json!({ "errcode": "M_UNRECOGNIZED", "error": "unexpected" }),
            ),
        })
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn homeserver_token_delegates_and_keeps_going_when_refused() {
        use crate::livekit_api::test_support::mock_client;
        for stable in [true, false] {
            let server = mock_token_server(stable, 400).await;
            let client = mock_client(&server, "@me:local", "DEV").await;
            let delay = Some(("delay-1".into(), 18_000, "http://hs".into()));
            let request = TokenRequest {
                service_url: "wss://sfu.local",
                sfu: Some("wss://sfu.local".into()),
                server_name: None,
                room_id: "!room:local",
                user_id: "@me:local",
                device_id: "DEV",
                member_id: "@me:local:DEV",
                delay: delay.clone(),
            };
            let body = homeserver_token(&client, &request, "wss://sfu.local", None)
                .await
                .expect("delegation refusal must not fail the token request");
            assert_eq!(body["jwt"], "jwt-ok");
            assert_eq!(body["url"], "wss://sfu.local");
            let delegate_path = if stable {
                "/_matrix/client/v1/rtc/livekit/delegate_delayed_leave"
            } else {
                "/_matrix/client/unstable/io.element.msc4195/rtc/livekit/delegate_delayed_leave"
            };
            assert!(
                server.wait_for(
                    |request| request.path == delegate_path,
                    Duration::from_secs(3)
                ),
                "delegate request must be attempted"
            );
            let requests = server.requests();
            let versions: Vec<_> = requests
                .iter()
                .filter(|request| request.path == "/_matrix/client/versions")
                .collect();
            assert_eq!(versions.len(), 1, "feature check once per session");
            let token = requests
                .iter()
                .find(|request| request.path.ends_with("/rtc/livekit/get_token"))
                .expect("token request");
            assert_eq!(
                token.path,
                if stable {
                    "/_matrix/client/v1/rtc/livekit/get_token"
                } else {
                    "/_matrix/client/unstable/io.element.msc4195/rtc/livekit/get_token"
                }
            );
            assert!(token.body.get("server_name").is_none());
            let delegate = requests
                .iter()
                .find(|request| request.path == delegate_path)
                .expect("delegate request");
            assert_eq!(delegate.body["delay_id"], "delay-1");
            assert_eq!(delegate.body["member_id"], "@me:local:DEV");
            assert_eq!(delegate.body["slot_id"], CALL_SLOT);
            assert_eq!(delegate.body["url"], "wss://sfu.local");
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn homeserver_token_survives_a_stalled_delegate() {
        use crate::livekit_api::test_support::{mock_client, MockHttpServer};
        use std::sync::Condvar;
        use std::time::Instant;

        // (entered, release)
        let gate = Arc::new((Mutex::new((false, false)), Condvar::new()));
        let gate_handler = gate.clone();
        let server = MockHttpServer::start(move |request| match request.path.as_str() {
            "/_matrix/client/versions" => (
                200,
                json!({
                    "versions": ["v1.11"],
                    "unstable_features": { "org.matrix.msc4195.stable": true }
                }),
            ),
            path if path.ends_with("/rtc/livekit/get_token") => (200, json!({ "jwt": "jwt-ok" })),
            path if path.ends_with("/rtc/livekit/delegate_delayed_leave") => {
                let (lock, wake) = &*gate_handler;
                let mut state = lock.lock().unwrap();
                state.0 = true;
                wake.notify_all();
                while !state.1 {
                    let (guard, _) = wake.wait_timeout(state, Duration::from_secs(5)).unwrap();
                    state = guard;
                }
                (200, json!({}))
            }
            _ => (
                404,
                json!({ "errcode": "M_UNRECOGNIZED", "error": "unexpected" }),
            ),
        });
        let client = mock_client(&server, "@me:local", "DEV").await;
        let request = TokenRequest {
            service_url: "wss://sfu.local",
            sfu: Some("wss://sfu.local".into()),
            server_name: None,
            room_id: "!room:local",
            user_id: "@me:local",
            device_id: "DEV",
            member_id: "@me:local:DEV",
            delay: Some(("delay-1".into(), 18_000, "http://hs".into())),
        };
        let started = Instant::now();
        let body = homeserver_token(&client, &request, "wss://sfu.local", None)
            .await
            .expect("a stalled delegate must not fail the token request");
        let elapsed = started.elapsed();
        assert_eq!(body["jwt"], "jwt-ok");
        assert!(
            elapsed < Duration::from_millis(1_000),
            "token must not wait for the delegate: {elapsed:?}"
        );
        assert!(
            server.wait_for(
                |request| request
                    .path
                    .ends_with("/rtc/livekit/delegate_delayed_leave"),
                Duration::from_secs(3)
            ),
            "delegate request must be attempted in the background"
        );
        let (lock, wake) = &*gate;
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut state = lock.lock().unwrap();
        while !state.0 {
            let now = Instant::now();
            assert!(now < deadline, "delegate never reached the server");
            let (guard, _) = wake.wait_timeout(state, deadline - now).unwrap();
            state = guard;
        }
        state.1 = true;
        wake.notify_all();
        drop(state);
    }

    #[tokio::test]
    async fn homeserver_token_for_a_remote_sfu_sends_its_server_name() {
        use crate::livekit_api::test_support::mock_client;
        let server = mock_token_server(false, 200).await;
        let client = mock_client(&server, "@me:local", "DEV").await;
        let request = TokenRequest {
            service_url: "wss://sfu.remote#remote.example",
            sfu: Some("wss://sfu.remote".into()),
            server_name: Some("remote.example".into()),
            room_id: "!room:local",
            user_id: "@me:local",
            device_id: "DEV",
            member_id: "@me:local:DEV",
            delay: Some(("delay-1".into(), 18_000, "http://hs".into())),
        };
        let body = homeserver_token(
            &client,
            &request,
            "wss://sfu.remote",
            request.server_name.as_deref(),
        )
        .await
        .expect("remote token request");
        assert_eq!(body["jwt"], "jwt-ok");
        let requests = server.requests();
        let token = requests
            .iter()
            .find(|request| request.path.ends_with("/rtc/livekit/get_token"))
            .expect("token request");
        assert_eq!(token.body["server_name"], "remote.example");
        assert!(
            !requests.iter().any(|request| request
                .path
                .ends_with("/rtc/livekit/delegate_delayed_leave")),
            "delegation is only for the local SFU"
        );
    }

    fn server_error(status: u16, kind: ErrorKind) -> HttpError {
        use matrix_sdk::ruma::api::{
            client::uiaa::UiaaResponse,
            error::{Error, ErrorBody, StandardErrorBody},
        };
        HttpError::Api(Box::new(FromHttpResponseError::Server(
            UiaaResponse::MatrixError(Error::new(
                StatusCode::from_u16(status).unwrap(),
                ErrorBody::Standard(StandardErrorBody::new(kind, String::new())),
            )),
        )))
    }

    /// A 2xx answer the SDK couldn't parse, like tuwunel's `{ "event_id": … }` without `delay_id`
    fn unparseable_answer() -> HttpError {
        use matrix_sdk::ruma::api::error::DeserializationError;
        HttpError::Api(Box::new(FromHttpResponseError::Deserialization(
            DeserializationError::Json(serde_json::from_str::<Value>("{").unwrap_err()),
        )))
    }

    #[test]
    fn a_missing_delay_id_means_delayed_events_are_unsupported() {
        assert!(matches!(
            classify_delayed_schedule(&unparseable_answer()),
            Failure::Unsupported
        ));
    }

    #[test]
    fn servers_without_the_delayed_endpoint_are_unsupported() {
        for (status, kind) in [
            (400, ErrorKind::Unrecognized),
            (404, ErrorKind::Unrecognized),
            (404, ErrorKind::NotFound),
            (403, ErrorKind::Forbidden),
        ] {
            assert!(
                matches!(
                    classify_delayed_schedule(&server_error(status, kind.clone())),
                    Failure::Unsupported
                ),
                "{status} {kind:?}"
            );
        }
    }

    #[test]
    fn delayed_schedule_keeps_retrying_transient_failures() {
        assert!(matches!(
            classify_delayed_schedule(&server_error(500, ErrorKind::Unknown)),
            Failure::Network
        ));
        assert!(matches!(
            classify_delayed_schedule(&server_error(
                429,
                ErrorKind::LimitExceeded(Default::default())
            )),
            Failure::RateLimited(_)
        ));
    }

    #[test]
    fn delayed_events_need_the_capability_or_msc4140_flag() {
        use matrix_sdk::ruma::api::MatrixVersion;
        let versions = |versions: &[MatrixVersion], features: &[&str]| SupportedVersions {
            versions: versions.iter().copied().collect(),
            features: features
                .iter()
                .map(|f| matrix_sdk::ruma::api::FeatureFlag::from(*f))
                .collect(),
        };
        let cap_on = json!({ "max_delay_ms": 60_000, "max_scheduled": 5 });
        let cap_zero = json!({ "max_delay_ms": 0, "max_scheduled": 5 });
        // tuwunel: recent spec versions, no MSC4140 and no capability
        assert!(!supports_delayed_events(
            &versions(
                &[MatrixVersion::V1_1, MatrixVersion::V1_14],
                &["org.matrix.msc3916.stable"]
            ),
            None
        )
        .any());
        assert!(
            !supports_delayed_events(&versions(&[MatrixVersion::V1_19], &[]), Some(&cap_zero))
                .any()
        );
        let stable_only = supports_delayed_events(&versions(&[], &[]), Some(&cap_on));
        assert!(stable_only.stable);
        assert!(!stable_only.unstable);
        let unstable_only = supports_delayed_events(
            &versions(&[MatrixVersion::V1_11], &["org.matrix.msc4140"]),
            None,
        );
        assert!(!unstable_only.stable);
        assert!(unstable_only.unstable);
        let both = supports_delayed_events(
            &versions(&[MatrixVersion::V1_19], &["org.matrix.msc4140"]),
            Some(&cap_on),
        );
        assert!(both.stable && both.unstable);
        assert!(!supports_delayed_events(&versions(&[], &[]), None).any());
    }

    #[test]
    fn a_lost_scheduled_leave_is_not_unsupported() {
        // Updating a delayed event the server forgot must reschedule it, not give up for good
        assert!(matches!(
            classify_delayed(&server_error(404, ErrorKind::NotFound)),
            Failure::NotFound
        ));
        assert!(matches!(
            classify_delayed(&server_error(403, ErrorKind::Forbidden)),
            Failure::Unsupported
        ));
    }

    #[test]
    fn a_missing_call_device_is_given_up_on_but_others_still_retry() {
        let mut missing = vec![
            ("@a:x".to_string(), "A".to_string(), 1),
            ("@b:x".to_string(), "B".to_string(), 2),
        ];
        let mut attempts = HashMap::new();
        for _ in 0..KEY_RETRY_LIMIT {
            give_up_on_missing(&mut missing, &mut attempts);
        }
        assert_eq!(missing.len(), 2, "still retried within the cap");
        give_up_on_missing(&mut missing, &mut attempts);
        assert!(missing.is_empty(), "dropped after the cap");

        // A device that joined later gets its own attempts, not the call's old count
        let mut missing = vec![("@c:x".to_string(), "C".to_string(), 3)];
        give_up_on_missing(&mut missing, &mut attempts);
        assert_eq!(missing.len(), 1);
        assert!(!attempts.contains_key(&("@a:x".to_string(), "A".to_string(), 1)));
    }

    #[test]
    fn a_refused_token_says_why() {
        let status = reqwest::StatusCode::FORBIDDEN;
        assert_eq!(
            token_refused(status, &json!({})).to_string(),
            Error::Call("SFU token request failed (403)".into()).to_string()
        );
        assert_eq!(
            token_refused(
                status,
                &json!({ "errcode": "M_FORBIDDEN", "error": "not in the room" })
            )
            .to_string(),
            Error::Call("SFU token request failed (403 M_FORBIDDEN not in the room)".into())
                .to_string()
        );
    }

    #[test]
    fn renews_before_expiry() {
        let timings = CallTimings {
            membership_expiry: Duration::from_secs(20),
            delayed_leave: Duration::from_secs(18),
        };
        let state = SessionState {
            started_at: 1_000_000,
            expiry_iteration: 1,
            ..Default::default()
        };
        assert_eq!(state.renew_at(&timings), 1_015_000);
        assert_eq!(
            SessionState {
                started_at: 0,
                expiry_iteration: 2,
                ..Default::default()
            }
            .renew_at(&CallTimings::default()),
            2 * 60 * 60 * 1000 - 60_000
        );
    }

    fn joined_state() -> SessionState {
        let mut state = SessionState {
            run_started_at: 0,
            media: Some(MediaState::Connected),
            own_seen: true,
            ..Default::default()
        };
        assert_eq!(state.next_status(100), Some(CallStatus::Connected));
        state
    }

    #[test]
    fn no_status_or_timeout_until_the_platform_reports_media() {
        let mut state = SessionState::default();
        assert_eq!(state.next_status(MEDIA_CONNECT_TIMEOUT_MS + 1), None);
        assert!(state.fatal.is_none());
    }

    #[test]
    fn joining_shows_steps_and_times_out() {
        let mut state = SessionState {
            media: Some(MediaState::Connecting),
            ..Default::default()
        };
        assert_eq!(state.next_status(0), Some(CallStatus::JoiningMedia));
        assert_eq!(state.next_status(1_000), None);
        state.media = Some(MediaState::Connected);
        assert_eq!(
            state.next_status(2_000),
            Some(CallStatus::JoiningMembership)
        );
        state.media = Some(MediaState::Reconnecting);
        assert_eq!(state.next_status(9_000), Some(CallStatus::JoiningSlow));
        assert_eq!(state.next_status(MEDIA_CONNECT_TIMEOUT_MS + 1), None);
        assert_eq!(state.fatal.as_ref().unwrap().0, CallErrorKind::Timeout);
    }

    #[test]
    fn short_blips_never_show_as_reconnecting() {
        let mut state = joined_state();
        state.media = Some(MediaState::Reconnecting);
        state.media_since = 1_000;
        assert_eq!(state.next_status(1_500), None);
        state.media = Some(MediaState::Connected);
        assert_eq!(state.next_status(2_000), None);
    }

    #[test]
    fn reconnecting_shows_after_a_while_and_stays_briefly() {
        let mut state = joined_state();
        state.media = Some(MediaState::Reconnecting);
        state.media_since = 1_000;
        assert_eq!(state.next_status(3_000), Some(CallStatus::Reconnecting));
        state.media = Some(MediaState::Connected);
        assert_eq!(state.next_status(3_200), None);
        assert_eq!(state.next_status(4_100), Some(CallStatus::Connected));
        state.media = Some(MediaState::Disconnected);
        state.media_since = 5_000;
        assert_eq!(state.next_status(7_000), Some(CallStatus::Reconnecting));
        assert_eq!(state.next_status(5_000 + RECONNECT_GIVE_UP_MS + 1), None);
        assert_eq!(state.fatal.as_ref().unwrap().0, CallErrorKind::Disconnected);
    }

    #[test]
    fn a_missing_membership_shows_only_when_it_lasts() {
        let mut state = joined_state();
        state.own_seen = false;
        state.own_missing_since = Some(1_000);
        assert_eq!(state.next_status(5_000), None);
        assert_eq!(
            state.next_status(1_000 + MEMBERSHIP_GAP_SHOW_MS),
            Some(CallStatus::Reconnecting)
        );
    }

    #[test]
    fn disconnect_reasons_decide_what_happens() {
        assert!(media_decision(MediaState::Disconnected, "SIGNAL_CLOSE").0);
        assert!(media_decision(MediaState::Disconnected, "").0);
        assert_eq!(
            media_decision(MediaState::Disconnected, "CLIENT_INITIATED"),
            (false, None)
        );
        let (reconnect, fatal) = media_decision(MediaState::Disconnected, "DUPLICATE_IDENTITY");
        assert!(!reconnect);
        assert_eq!(
            fatal.map(|f| (f.0, f.2)),
            Some((CallErrorKind::Replaced, false))
        );
        let (_, fatal) = media_decision(MediaState::Disconnected, "PARTICIPANT_REMOVED");
        assert_eq!(
            fatal.map(|f| (f.0, f.2)),
            Some((CallErrorKind::Removed, true))
        );
        assert!(!media_decision(MediaState::Reconnecting, "").0);
    }

    #[test]
    fn renews_short_memberships_with_room_to_spare() {
        let state = SessionState {
            started_at: 0,
            expiry_iteration: 1,
            expiry_ms: NO_DELAY_MEMBERSHIP_EXPIRES_MS,
            ..Default::default()
        };
        assert_eq!(
            state.renew_at(&CallTimings::default()),
            NO_DELAY_MEMBERSHIP_EXPIRES_MS - 60_000
        );
    }

    #[test]
    fn a_failed_key_send_stays_undelivered_until_the_tick_retry_delivers_it() {
        let recipients = vec![
            ("@b:x".to_string(), "B".to_string(), 1),
            ("@c:x".to_string(), "C".to_string(), 2),
        ];
        let key = OutboundKey {
            index: 3,
            key: [7; 16],
            created_at: 100,
            shared_with: Vec::new(),
            undelivered: Vec::new(),
        };
        // A partial send shares with who got it and retries the rest
        let partial = key_after_send(key.clone(), &recipients, &recipients[..1]);
        assert_eq!(partial.shared_with.as_slice(), &recipients[..1]);
        assert_eq!(partial.undelivered.as_slice(), &recipients[1..]);

        // The send fails outright: the key and every recipient stay undelivered, which is
        // what makes the tick retry fire
        let failed = key_after_send(key, &recipients, &[]);
        assert_eq!(failed.undelivered, recipients);
        assert!(failed.shared_with.is_empty());
        assert!(has_undelivered(&Some(failed.clone())));

        // The retry takes the undelivered recipients; this time they all get the key
        let mut retrying = failed;
        let retry_recipients = std::mem::take(&mut retrying.undelivered);
        let delivered = key_after_send(retrying, &retry_recipients, &retry_recipients);
        assert_eq!(delivered.index, 3);
        assert_eq!(delivered.shared_with, recipients);
        assert!(delivered.undelivered.is_empty());
        assert!(!has_undelivered(&Some(delivered)));
    }

    #[test]
    fn key_use_delay_fits_inside_rotation_grace() {
        assert_eq!(KEY_USE_DELAY_MS, 5_000);
        const { assert!(KEY_ROTATION_GRACE_MS > KEY_USE_DELAY_MS) };
    }

    #[test]
    fn a_new_key_waits_longer_when_someone_would_lose_the_old_one() {
        let b = [("@b:x".to_string(), "B".to_string(), 1)];
        let b_and_c = [b[0].clone(), ("@c:x".to_string(), "C".to_string(), 2)];
        let key = |shared_with: &[(String, String, u64)]| OutboundKey {
            index: 0,
            key: [7; 16],
            created_at: 100,
            shared_with: shared_with.to_vec(),
            undelivered: Vec::new(),
        };
        // C joins or leaves while B stays
        assert_eq!(key_use_delay_ms(Some(&key(&b)), &b_and_c), 5_000);
        assert_eq!(key_use_delay_ms(Some(&key(&b_and_c)), &b), 5_000);
        // Joining a call, and someone answering a ring
        assert_eq!(key_use_delay_ms(None, &b), 1_000);
        assert_eq!(key_use_delay_ms(Some(&key(&[])), &b), 1_000);
        // B joined again, and lost its keys with the old membership
        let b_again = [(b[0].0.clone(), b[0].1.clone(), 9)];
        assert_eq!(key_use_delay_ms(Some(&key(&b)), &b_again), 1_000);
        // Nobody to wait for
        assert_eq!(key_use_delay_ms(None, &[]), 0);
        assert_eq!(key_use_delay_ms(Some(&key(&b)), &[]), 0);
    }

    #[test]
    fn waiting_keys_are_used_in_turn_and_never_go_back() {
        let key = |index| CallEvent::Key {
            identity: "@a:x:A".to_string(),
            index,
            key: String::new(),
        };
        let take = |waiting: &mut Vec<_>, now| match take_due_key(waiting, now) {
            Some(CallEvent::Key { index, .. }) => Some(index),
            _ => None,
        };
        // Someone leaves every 3 seconds: each key is still used 5 seconds after it was sent
        let mut waiting = vec![(5_000, key(1)), (8_000, key(2))];
        assert_eq!(take(&mut waiting, 4_999), None);
        assert_eq!(take(&mut waiting, 5_000), Some(1));
        waiting.push((11_000, key(3)));
        assert_eq!(take(&mut waiting, 8_000), Some(2));
        assert_eq!(take(&mut waiting, 8_500), None);
        // Several due at once: only the newest counts
        waiting.push((14_000, key(4)));
        assert_eq!(take(&mut waiting, 20_000), Some(4));
        assert!(waiting.is_empty());
        // The last one left while a key waited: the new key is used at once and the waiting
        // one, which they know, never
        let mut waiting = vec![(5_000, key(5)), (2_000, key(6))];
        assert_eq!(take(&mut waiting, 2_000), Some(6));
        assert_eq!(take(&mut waiting, 5_000), None);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_stalled_well_known_resolves_promptly_as_none() {
        use std::{net::TcpListener, time::Instant};

        // Accepts the connection and then never answers
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let _stream = stream;
                std::thread::sleep(Duration::from_secs(10));
            }
        });
        let started = Instant::now();
        let found =
            fetch_client_well_known(&format!("http://{addr}/.well-known/matrix/client"), 100).await;
        assert_eq!(found, None);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "stalled well-known took {:?}",
            started.elapsed()
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_well_known_fetch_returns_the_document() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut request = [0; 1024];
                let _ = stream.read(&mut request);
                let body = r#"{"m.homeserver":{"base_url":"https://x"}}"#;
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\
                     content-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        let found =
            fetch_client_well_known(&format!("http://{addr}/.well-known/matrix/client"), 2_000)
                .await
                .unwrap();
        assert_eq!(found["m.homeserver"]["base_url"], "https://x");
    }

    #[tokio::test]
    async fn a_failed_ring_notification_leaves_the_call() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let left = Arc::new(AtomicBool::new(false));
        let leaving = left.clone();
        let result = notify_or_leave_on_failure(
            async { Err(Error::Call("ring failed".into())) },
            async move {
                leaving.store(true, Ordering::SeqCst);
                Ok(())
            },
        )
        .await;
        assert!(result.is_err());
        assert!(
            left.load(Ordering::SeqCst),
            "membership must be left, not ghosted"
        );

        // A working notification leaves the call future unrun
        let left = Arc::new(AtomicBool::new(false));
        let leaving = left.clone();
        let result = notify_or_leave_on_failure(async { Ok(()) }, async move {
            leaving.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await;
        assert!(result.is_ok());
        assert!(!left.load(Ordering::SeqCst));
    }

    #[test]
    fn a_failed_hand_redaction_keeps_the_event_until_a_retry_succeeds() {
        let mut state = SessionState {
            own_hand_event_id: Some("$hand:x".to_string()),
            ..Default::default()
        };
        let failed: Result<(), Error> = Err(Error::Call("boom".into()));
        assert!(state.clear_raised_hand(failed).is_err());
        assert_eq!(
            state.own_hand_event_id.as_deref(),
            Some("$hand:x"),
            "a retry must still see the raised hand"
        );
        assert!(state.clear_raised_hand(Ok::<(), Error>(())).is_ok());
        assert_eq!(state.own_hand_event_id, None);
    }
}
