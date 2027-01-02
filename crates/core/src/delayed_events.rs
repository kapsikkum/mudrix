//! Delayed events (Matrix v1.20 / MSC4140): events the homeserver sends later, for "send later".
//! The server has to send the plain event itself, so they can't go to encrypted rooms.

use std::{borrow::Cow, time::Duration};

use matrix_sdk::{
    config::RequestConfig,
    ruma::{
        api::{
            client::{
                delayed_events::{
                    delayed_message_event, delayed_state_event, get_all_delayed_events,
                    send_delayed_event,
                    update_delayed_event::{
                        msc4140_v1 as update_delayed_v1, msc4140_v2 as update_delayed_v2,
                        UpdateAction,
                    },
                    DelayParameters, DelayedEventData, DelayedEventStatus,
                },
                discovery::get_capabilities,
            },
            error::{ErrorKind, IntoHttpError},
            path_builder::{SinglePath, VersionHistory},
            FeatureFlag, Metadata, OutgoingRequest, SupportedVersions,
        },
        events::{MessageLikeEventType, StateEventType, TimelineEventType},
        exports::http,
        serde::Raw,
        TransactionId,
    },
    HttpError,
};
use serde::Serialize;
use serde_json::Value;

use crate::{rooms::parse_room_id, Error, MudrixClient, Result};

pub(crate) const DELAYED_EVENTS_FEATURE: &str = "org.matrix.msc4140";
pub(crate) const DELAYED_EVENTS_CAPABILITY: &str = "m.delayed_events";
const UNSUPPORTED: &str = "delayed events";

const UNSTABLE_ROOMS_PREFIX: &str = "/_matrix/client/unstable/org.matrix.msc4140/rooms/";
const STABLE_ROOMS_PREFIX: &str = "/_matrix/client/v3/rooms/";
const UNSTABLE_DELAYED_PREFIX: &str = "/_matrix/client/unstable/org.matrix.msc4140/delayed_events";
const STABLE_DELAYED_PREFIX: &str = "/_matrix/client/v1/delayed_events";

/// Which delayed-event endpoint families a homeserver advertises.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct DelayedEventsSupport {
    pub(crate) stable: bool,
    pub(crate) unstable: bool,
}

impl DelayedEventsSupport {
    pub(crate) fn any(self) -> bool {
        self.stable || self.unstable
    }
}

/// A delayed event the homeserver holds for the user
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DelayedEvent {
    /// What `cancelDelayedEvent` and `sendDelayedEventNow` take
    pub delay_id: String,
    pub room_id: String,
    pub event_type: String,
    /// Set when the delayed event is a state event
    pub state_key: Option<String>,
    /// The content to send
    pub content: Value,
    /// How long the server waits, in milliseconds
    pub delay_ms: u64,
    /// When the wait started (or was last restarted), milliseconds since the Unix epoch; the
    /// event goes out at `runningSince + delayMs`
    pub running_since: u64,
}

/// Whether the `m.delayed_events` capability allows scheduling events. Both `max_delay_ms` and
/// `max_scheduled` must be positive; bare `v1.20` without the capability is treated as unsupported
/// because servers may omit or zero it out.
pub(crate) fn delayed_events_capability_enabled(capability: Option<&Value>) -> bool {
    let Some(cap) = capability else {
        return false;
    };
    let positive = |key| cap.get(key).and_then(Value::as_u64).is_some_and(|n| n > 0);
    positive("max_delay_ms") && positive("max_scheduled")
}

pub(crate) fn delayed_events_support(
    unstable_features: &[&str],
    capability: Option<&Value>,
) -> DelayedEventsSupport {
    DelayedEventsSupport {
        stable: delayed_events_capability_enabled(capability),
        unstable: unstable_features.contains(&DELAYED_EVENTS_FEATURE),
    }
}

pub(crate) async fn fetch_delayed_events_support(
    sdk: &matrix_sdk::Client,
) -> Result<DelayedEventsSupport> {
    let features = sdk.unstable_features().await?;
    let features: Vec<&str> = features.iter().map(|f| f.as_ref()).collect();
    let caps = sdk.send(get_capabilities::v3::Request::new()).await.ok();
    let cap = caps
        .as_ref()
        .and_then(|r| r.capabilities.get(DELAYED_EVENTS_CAPABILITY));
    Ok(delayed_events_support(&features, cap.as_deref()))
}

fn unstable_versions() -> SupportedVersions {
    SupportedVersions {
        versions: Default::default(),
        features: [FeatureFlag::from(DELAYED_EVENTS_FEATURE)].into(),
    }
}

fn rewrite_path<R: OutgoingRequest<PathBuilder = VersionHistory>>(
    request: R,
    base_url: &str,
    from: &str,
    to: &str,
) -> std::result::Result<http::Request<R::Body>, IntoHttpError> {
    let mut http_req =
        request.try_into_http_request_inner(base_url, Cow::Owned(unstable_versions()))?;
    let mut parts = http_req.uri().clone().into_parts();
    let pq = parts
        .path_and_query
        .as_ref()
        .ok_or(IntoHttpError::NoUnstablePath)?;
    let pq_str = pq.as_str();
    let idx = pq_str.find(from).ok_or(IntoHttpError::NoUnstablePath)?;
    let mut rebuilt = String::with_capacity(pq_str.len());
    rebuilt.push_str(&pq_str[..idx]);
    rebuilt.push_str(to);
    rebuilt.push_str(&pq_str[idx + from.len()..]);
    parts.path_and_query = Some(
        rebuilt
            .parse()
            .map_err(|e: http::uri::InvalidUri| IntoHttpError::Http(e.into()))?,
    );
    *http_req.uri_mut() = http::Uri::from_parts(parts)
        .map_err(|e: http::uri::InvalidUriParts| IntoHttpError::Http(e.into()))?;
    Ok(http_req)
}

/// Matrix v1.20 `PUT /_matrix/client/v3/rooms/{room_id}/delayed_event/{event_type}/{txn_id}`.
/// Reuses ruma's MSC4140 body and response types until ruma ships the stable path.
#[derive(Clone, Debug)]
pub(crate) struct SendDelayedEventV3Request(pub(crate) send_delayed_event::msc4140::Request);

impl Metadata for SendDelayedEventV3Request {
    const METHOD: http::Method = send_delayed_event::msc4140::Request::METHOD;
    const RATE_LIMITED: bool = send_delayed_event::msc4140::Request::RATE_LIMITED;
    type Authentication = <send_delayed_event::msc4140::Request as Metadata>::Authentication;
    type PathBuilder = SinglePath;
    const PATH_BUILDER: Self::PathBuilder =
        SinglePath::new("/_matrix/client/v3/rooms/{room_id}/delayed_event/{event_type}/{txn_id}");
}

impl OutgoingRequest for SendDelayedEventV3Request {
    type Body = <send_delayed_event::msc4140::Request as OutgoingRequest>::Body;
    type EndpointError = <send_delayed_event::msc4140::Request as OutgoingRequest>::EndpointError;
    type IncomingResponse =
        <send_delayed_event::msc4140::Request as OutgoingRequest>::IncomingResponse;

    fn try_into_http_request_inner(
        self,
        base_url: &str,
        _path_builder_input: (),
    ) -> std::result::Result<http::Request<Self::Body>, IntoHttpError> {
        rewrite_path(self.0, base_url, UNSTABLE_ROOMS_PREFIX, STABLE_ROOMS_PREFIX)
    }
}

/// Matrix v1.20 `GET /_matrix/client/v1/delayed_events`.
#[derive(Clone, Debug)]
struct ListDelayedEventsV1Request(get_all_delayed_events::msc4140::Request);

impl Metadata for ListDelayedEventsV1Request {
    const METHOD: http::Method = get_all_delayed_events::msc4140::Request::METHOD;
    const RATE_LIMITED: bool = get_all_delayed_events::msc4140::Request::RATE_LIMITED;
    type Authentication = <get_all_delayed_events::msc4140::Request as Metadata>::Authentication;
    type PathBuilder = SinglePath;
    const PATH_BUILDER: Self::PathBuilder = SinglePath::new(STABLE_DELAYED_PREFIX);
}

impl OutgoingRequest for ListDelayedEventsV1Request {
    type Body = <get_all_delayed_events::msc4140::Request as OutgoingRequest>::Body;
    type EndpointError =
        <get_all_delayed_events::msc4140::Request as OutgoingRequest>::EndpointError;
    type IncomingResponse =
        <get_all_delayed_events::msc4140::Request as OutgoingRequest>::IncomingResponse;

    fn try_into_http_request_inner(
        self,
        base_url: &str,
        _path_builder_input: (),
    ) -> std::result::Result<http::Request<Self::Body>, IntoHttpError> {
        rewrite_path(
            self.0,
            base_url,
            UNSTABLE_DELAYED_PREFIX,
            STABLE_DELAYED_PREFIX,
        )
    }
}

/// Matrix v1.20 `POST /_matrix/client/v1/delayed_events/{delay_id}/{action}`.
#[derive(Clone, Debug)]
pub(crate) struct UpdateDelayedEventV1Request(pub(crate) update_delayed_v2::Request);

impl Metadata for UpdateDelayedEventV1Request {
    const METHOD: http::Method = update_delayed_v2::Request::METHOD;
    const RATE_LIMITED: bool = update_delayed_v2::Request::RATE_LIMITED;
    type Authentication = <update_delayed_v2::Request as Metadata>::Authentication;
    type PathBuilder = SinglePath;
    const PATH_BUILDER: Self::PathBuilder =
        SinglePath::new("/_matrix/client/v1/delayed_events/{delay_id}/{action}");
}

impl OutgoingRequest for UpdateDelayedEventV1Request {
    type Body = <update_delayed_v2::Request as OutgoingRequest>::Body;
    type EndpointError = <update_delayed_v2::Request as OutgoingRequest>::EndpointError;
    type IncomingResponse = <update_delayed_v2::Request as OutgoingRequest>::IncomingResponse;

    fn try_into_http_request_inner(
        self,
        base_url: &str,
        _path_builder_input: (),
    ) -> std::result::Result<http::Request<Self::Body>, IntoHttpError> {
        rewrite_path(
            self.0,
            base_url,
            UNSTABLE_DELAYED_PREFIX,
            STABLE_DELAYED_PREFIX,
        )
    }
}

/// Servers that don't have the endpoint answer M_UNRECOGNIZED
pub(crate) fn is_missing_endpoint(kind: Option<&ErrorKind>) -> bool {
    matches!(kind, Some(ErrorKind::Unrecognized))
}

fn server_error(error: HttpError) -> Error {
    if is_missing_endpoint(error.client_api_error_kind()) {
        Error::UnsupportedByServer(UNSUPPORTED.into())
    } else {
        error.into()
    }
}

fn view(data: DelayedEventData) -> Option<DelayedEvent> {
    if data.status() != DelayedEventStatus::Scheduled {
        return None;
    }
    Some(DelayedEvent {
        content: data
            .content
            .deserialize_as_unchecked()
            .unwrap_or(Value::Null),
        delay_id: data.delay_id,
        room_id: data.room_id.to_string(),
        event_type: data.event_type.to_string(),
        state_key: data.state_key,
        delay_ms: data.delay.as_millis() as u64,
        running_since: u64::from(data.running_since.0),
    })
}

/// Only the scheduled ones, soonest first
fn scheduled(events: Vec<DelayedEventData>, room_id: Option<&str>) -> Vec<DelayedEvent> {
    let mut events: Vec<DelayedEvent> = events
        .into_iter()
        .filter_map(view)
        .filter(|e| room_id.is_none_or(|room| e.room_id == room))
        .collect();
    events.sort_by_key(|e| e.running_since.saturating_add(e.delay_ms));
    events
}

impl MudrixClient {
    /// Whether the homeserver advertises delayed events via the `m.delayed_events` capability or
    /// `org.matrix.msc4140`.
    pub async fn delayed_events_supported(&self) -> Result<bool> {
        Ok(fetch_delayed_events_support(self.sdk()).await?.any())
    }

    async fn require_delayed_events(&self) -> Result<DelayedEventsSupport> {
        let support = fetch_delayed_events_support(self.sdk()).await?;
        if support.any() {
            Ok(support)
        } else {
            Err(Error::UnsupportedByServer(UNSUPPORTED.into()))
        }
    }

    async fn send_delayed_unstable(
        &self,
        room_id: matrix_sdk::ruma::OwnedRoomId,
        event_type: &str,
        content: &Value,
        delay_ms: u64,
        state_key: Option<String>,
    ) -> Result<String> {
        let delay = DelayParameters::Timeout {
            timeout: Duration::from_millis(delay_ms),
        };
        let raw = Raw::new(content).map_err(|e| Error::Sdk(e.to_string()))?;
        let sdk = self.sdk();
        let once = RequestConfig::new().disable_retry();
        let delay_id = match state_key {
            Some(state_key) => {
                let request = delayed_state_event::msc4140::Request::new_raw(
                    room_id,
                    state_key,
                    StateEventType::from(event_type),
                    delay,
                    raw.cast_unchecked(),
                );
                sdk.send(request)
                    .with_request_config(once)
                    .await
                    .map_err(server_error)?
                    .delay_id
            }
            None => {
                let request = delayed_message_event::msc4140::Request::new_raw(
                    room_id,
                    TransactionId::new(),
                    MessageLikeEventType::from(event_type),
                    delay,
                    raw.cast_unchecked(),
                );
                sdk.send(request)
                    .with_request_config(once)
                    .await
                    .map_err(server_error)?
                    .delay_id
            }
        };
        Ok(delay_id)
    }

    /// Asks the homeserver to send an event after `delay_ms`; returns the delay id. Fails with
    /// `unsupportedByServer` when it hasn't switched delayed events on and with `unsupported`
    /// in an encrypted room.
    pub async fn send_delayed_event(
        &self,
        room_id: &str,
        event_type: &str,
        content: Value,
        delay_ms: u64,
        state_key: Option<String>,
    ) -> Result<String> {
        let room = self.room(room_id)?;
        if room.latest_encryption_state().await?.is_encrypted() {
            return Err(Error::Unsupported(
                "delayed events can't be sent to an encrypted room".into(),
            ));
        }
        // Without the capability or feature a server may ignore the delay and send at once
        let support = self.require_delayed_events().await?;
        let room_id = parse_room_id(room_id)?.to_owned();
        if support.stable {
            let raw = Raw::new(&content)
                .map_err(|e| Error::Sdk(e.to_string()))?
                .cast_unchecked();
            let inner = send_delayed_event::msc4140::Request::new_raw(
                TimelineEventType::from(event_type),
                room_id.clone(),
                TransactionId::new(),
                Duration::from_millis(delay_ms),
                state_key.clone(),
                raw,
            )
            .map_err(|e| Error::Sdk(e.to_string()))?;
            match self
                .sdk()
                .send(SendDelayedEventV3Request(inner))
                .with_request_config(RequestConfig::new().disable_retry())
                .await
            {
                Ok(response) => return Ok(response.delay_id),
                Err(error)
                    if is_missing_endpoint(error.client_api_error_kind()) && support.unstable => {}
                Err(error) => return Err(server_error(error)),
            }
        }
        self.send_delayed_unstable(room_id, event_type, &content, delay_ms, state_key)
            .await
    }

    /// The user's scheduled delayed events, soonest first; only one room's with `room_id`.
    pub async fn list_delayed_events(&self, room_id: Option<&str>) -> Result<Vec<DelayedEvent>> {
        let support = self.require_delayed_events().await?;
        if support.stable {
            let request =
                ListDelayedEventsV1Request(get_all_delayed_events::msc4140::Request::new());
            match self.sdk().send(request).await {
                Ok(response) => return Ok(scheduled(response.delayed_events, room_id)),
                Err(error)
                    if is_missing_endpoint(error.client_api_error_kind()) && support.unstable => {}
                Err(error) => return Err(server_error(error)),
            }
        }
        let response = self
            .sdk()
            .send(get_all_delayed_events::msc4140::Request::new())
            .await
            .map_err(server_error)?;
        Ok(scheduled(response.delayed_events, room_id))
    }

    async fn update_delayed_event(&self, delay_id: &str, action: UpdateAction) -> Result<()> {
        let support = fetch_delayed_events_support(self.sdk()).await?;
        if support.stable {
            let request = UpdateDelayedEventV1Request(update_delayed_v2::Request::new(
                delay_id.to_owned(),
                action.clone(),
            ));
            match self.sdk().send(request).await {
                Ok(_) => return Ok(()),
                Err(error)
                    if is_missing_endpoint(error.client_api_error_kind()) && support.unstable => {}
                Err(error) => return Err(server_error(error)),
            }
        }
        if support.unstable {
            self.sdk()
                .send(update_delayed_v1::Request::new(delay_id.to_owned(), action))
                .await
                .map_err(server_error)?;
            return Ok(());
        }
        Err(Error::UnsupportedByServer(UNSUPPORTED.into()))
    }

    /// Calls a delayed event off.
    pub async fn cancel_delayed_event(&self, delay_id: &str) -> Result<()> {
        self.update_delayed_event(delay_id, UpdateAction::Cancel)
            .await
    }

    /// Has the server send a delayed event now instead of when it is due.
    pub async fn send_delayed_event_now(&self, delay_id: &str) -> Result<()> {
        self.update_delayed_event(delay_id, UpdateAction::Send)
            .await
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use matrix_sdk::ruma::{owned_event_id, owned_room_id, MilliSecondsSinceUnixEpoch, UInt};
    use serde_json::json;

    use super::*;

    fn data(id: &str, room: &str, running_since: u64, delay_ms: u64) -> DelayedEventData {
        DelayedEventData::new(
            id.to_owned(),
            matrix_sdk::ruma::RoomId::parse(room).unwrap(),
            "m.room.message".into(),
            None,
            Raw::new(&json!({ "msgtype": "m.text", "body": id }))
                .unwrap()
                .cast_unchecked(),
            Duration::from_millis(delay_ms),
            MilliSecondsSinceUnixEpoch(UInt::new(running_since).unwrap()),
        )
    }

    #[test]
    fn capability_needs_positive_limits() {
        assert!(delayed_events_capability_enabled(Some(&json!({
            "max_delay_ms": 86_400_000,
            "max_scheduled": 100
        }))));
        assert!(!delayed_events_capability_enabled(Some(&json!({
            "max_delay_ms": 0,
            "max_scheduled": 100
        }))));
        assert!(!delayed_events_capability_enabled(Some(&json!({
            "max_delay_ms": 86_400_000,
            "max_scheduled": 0
        }))));
        assert!(!delayed_events_capability_enabled(Some(&json!({}))));
        assert!(!delayed_events_capability_enabled(Some(&json!(true))));
        assert!(!delayed_events_capability_enabled(None));
    }

    #[test]
    fn support_tracks_stable_capability_and_msc4140_flag() {
        let cap_on = json!({ "max_delay_ms": 60_000, "max_scheduled": 10 });
        let cap_zero = json!({ "max_delay_ms": 0, "max_scheduled": 0 });
        assert_eq!(
            delayed_events_support(&[], Some(&cap_on)),
            DelayedEventsSupport {
                stable: true,
                unstable: false
            }
        );
        assert_eq!(
            delayed_events_support(&["org.matrix.msc4140"], None),
            DelayedEventsSupport {
                stable: false,
                unstable: true
            }
        );
        assert_eq!(
            delayed_events_support(&["org.matrix.msc4140"], Some(&cap_on)),
            DelayedEventsSupport {
                stable: true,
                unstable: true
            }
        );
        assert_eq!(
            delayed_events_support(&[], Some(&cap_zero)),
            DelayedEventsSupport {
                stable: false,
                unstable: false
            }
        );
        assert_eq!(
            delayed_events_support(&["org.matrix.msc4380"], None),
            DelayedEventsSupport {
                stable: false,
                unstable: false
            }
        );
        assert!(!delayed_events_support(&[], None).any());
    }

    #[test]
    fn stable_requests_use_v1_20_paths() {
        use matrix_sdk::ruma::api::OutgoingBody;

        let raw = Raw::new(&json!({ "msgtype": "m.text", "body": "later" }))
            .unwrap()
            .cast_unchecked();
        let inner = send_delayed_event::msc4140::Request::new_raw(
            TimelineEventType::from("m.room.message"),
            owned_room_id!("!room:example.org"),
            "txn1".into(),
            Duration::from_millis(5_000),
            None,
            raw,
        )
        .unwrap();
        let req = SendDelayedEventV3Request(inner)
            .try_into_http_request_inner("https://homeserver.tld", ())
            .unwrap();
        assert_eq!(req.method(), http::Method::PUT);
        assert_eq!(
            req.uri().to_string(),
            "https://homeserver.tld/_matrix/client/v3/rooms/!room:example.org/delayed_event/m.room.message/txn1"
        );
        let body: Vec<u8> = req.into_body().try_into_buf().unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({ "content": { "msgtype": "m.text", "body": "later" }, "delay_ms": 5_000 })
        );

        let list = ListDelayedEventsV1Request(get_all_delayed_events::msc4140::Request::new())
            .try_into_http_request_inner("https://homeserver.tld/matrix/", ())
            .unwrap();
        assert_eq!(list.method(), http::Method::GET);
        assert_eq!(
            list.uri().to_string(),
            "https://homeserver.tld/matrix/_matrix/client/v1/delayed_events"
        );

        for (action, name) in [
            (UpdateAction::Restart, "restart"),
            (UpdateAction::Send, "send"),
            (UpdateAction::Cancel, "cancel"),
        ] {
            let update =
                UpdateDelayedEventV1Request(update_delayed_v2::Request::new("d123".into(), action))
                    .try_into_http_request_inner("https://homeserver.tld", ())
                    .unwrap();
            assert_eq!(update.method(), http::Method::POST);
            assert_eq!(
                update.uri().to_string(),
                format!("https://homeserver.tld/_matrix/client/v1/delayed_events/d123/{name}")
            );
        }
    }

    #[test]
    fn only_an_unrecognized_endpoint_means_unsupported() {
        assert!(is_missing_endpoint(Some(&ErrorKind::Unrecognized)));
        assert!(!is_missing_endpoint(Some(&ErrorKind::Forbidden)));
        assert!(!is_missing_endpoint(None));
    }

    #[test]
    fn lists_scheduled_events_soonest_first() {
        let events = vec![
            data("$late", "!a:x", 1_000, 5_000),
            data("$soon", "!a:x", 1_000, 1_000),
            data("$other", "!b:x", 0, 10),
        ];
        let all = scheduled(events.clone(), None);
        let ids: Vec<&str> = all.iter().map(|e| e.delay_id.as_str()).collect();
        assert_eq!(ids, ["$other", "$soon", "$late"]);

        let room = scheduled(events, Some("!a:x"));
        assert_eq!(room.len(), 2);
        assert_eq!(room[0].delay_id, "$soon");
        assert_eq!(room[0].content["body"], "$soon");
        assert_eq!(room[0].delay_ms, 1_000);
        assert_eq!(room[0].running_since, 1_000);
        assert_eq!(room[0].event_type, "m.room.message");
    }

    #[test]
    fn finished_events_are_left_out() {
        let mut sent = data("$sent", "!a:x", 0, 10);
        sent.event_id = Some(owned_event_id!("$e:x"));
        sent.finalized_ts = Some(MilliSecondsSinceUnixEpoch(UInt::new(10).unwrap()));
        let mut cancelled = data("$cancelled", "!a:x", 0, 10);
        cancelled.finalized_ts = Some(MilliSecondsSinceUnixEpoch(UInt::new(5).unwrap()));
        assert!(scheduled(vec![sent, cancelled], None).is_empty());
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn serve_status(
        answer: impl Fn(&str) -> (u16, Value) + Send + Sync + 'static,
    ) -> String {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;

        let answer = Arc::new(answer);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let answer = answer.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let request = String::from_utf8_lossy(&buf[..n]);
                    let (status, body) = answer(&request);
                    let body = body.to_string();
                    let reason = if status == 200 { "OK" } else { "Not Found" };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\n\
                         content-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                });
            }
        });
        url
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn stable_server_uses_v1_delayed_events_endpoints() {
        use std::sync::{Arc, Mutex};

        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_srv = seen.clone();
        let url = serve_status(move |request| {
            let line = request.lines().next().unwrap_or_default().to_owned();
            seen_srv.lock().unwrap().push(line.clone());
            if line.contains("/versions") {
                return (
                    200,
                    json!({ "versions": ["v1.20"], "unstable_features": {} }),
                );
            }
            if line.contains("/capabilities") {
                return (
                    200,
                    json!({ "capabilities": { "m.delayed_events": { "max_delay_ms": 60_000, "max_scheduled": 5 } } }),
                );
            }
            if line.starts_with("GET /_matrix/client/v1/delayed_events ") {
                return (200, json!({ "delayed_events": [] }));
            }
            if line.starts_with("POST /_matrix/client/v1/delayed_events/d1/cancel ")
                || line.starts_with("POST /_matrix/client/v1/delayed_events/d1/send ")
            {
                return (200, json!({}));
            }
            (404, json!({ "errcode": "M_UNRECOGNIZED", "error": "nope" }))
        });
        let (client, dir) = crate::catch_up::tests::client("delayed-stable", url).await;
        assert!(client.delayed_events_supported().await.unwrap());
        assert!(client.list_delayed_events(None).await.unwrap().is_empty());
        client.cancel_delayed_event("d1").await.unwrap();
        client.send_delayed_event_now("d1").await.unwrap();
        let _ = std::fs::remove_dir_all(dir);
        let hits = seen.lock().unwrap().clone();
        assert!(hits
            .iter()
            .any(|l| l.starts_with("GET /_matrix/client/v1/delayed_events ")));
        assert!(hits
            .iter()
            .any(|l| l.starts_with("POST /_matrix/client/v1/delayed_events/d1/cancel ")));
        assert!(hits
            .iter()
            .any(|l| l.starts_with("POST /_matrix/client/v1/delayed_events/d1/send ")));
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn dual_server_falls_back_to_msc4140_on_unrecognized() {
        use std::sync::{Arc, Mutex};

        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_srv = seen.clone();
        let url = serve_status(move |request| {
            let line = request.lines().next().unwrap_or_default().to_owned();
            seen_srv.lock().unwrap().push(line.clone());
            if line.contains("/versions") {
                return (
                    200,
                    json!({
                        "versions": ["v1.20"],
                        "unstable_features": { "org.matrix.msc4140": true }
                    }),
                );
            }
            if line.contains("/capabilities") {
                return (
                    200,
                    json!({ "capabilities": { "m.delayed_events": { "max_delay_ms": 60_000, "max_scheduled": 5 } } }),
                );
            }
            if line.starts_with("GET /_matrix/client/unstable/org.matrix.msc4140/delayed_events ") {
                return (200, json!({ "delayed_events": [] }));
            }
            if line
                .starts_with("POST /_matrix/client/unstable/org.matrix.msc4140/delayed_events/d1 ")
            {
                return (200, json!({}));
            }
            (404, json!({ "errcode": "M_UNRECOGNIZED", "error": "nope" }))
        });
        let (client, dir) = crate::catch_up::tests::client("delayed-fallback", url).await;
        assert!(client.list_delayed_events(None).await.unwrap().is_empty());
        client.cancel_delayed_event("d1").await.unwrap();
        let _ = std::fs::remove_dir_all(dir);
        let hits = seen.lock().unwrap().clone();
        assert!(hits
            .iter()
            .any(|l| l.starts_with("GET /_matrix/client/v1/delayed_events ")));
        assert!(hits
            .iter()
            .any(|l| l
                .starts_with("GET /_matrix/client/unstable/org.matrix.msc4140/delayed_events ")));
        assert!(hits
            .iter()
            .any(|l| l.starts_with("POST /_matrix/client/v1/delayed_events/d1/cancel ")));
        assert!(hits.iter().any(|l| l
            .starts_with("POST /_matrix/client/unstable/org.matrix.msc4140/delayed_events/d1 ")));
    }
}
