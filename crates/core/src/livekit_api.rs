//! Calls to the homeserver's LiveKit endpoints (MSC4195).
//!
//! Matrix-sdk 0.21 knows both route families, but this module keeps the choice explicit: use
//! the stable `/_matrix/client/v1/rtc/` routes when the homeserver advertises
//! `org.matrix.msc4195.stable`, and the older `io.element.msc4195` routes otherwise.

use matrix_sdk::{
    ruma::{
        api::{
            client::rtc::livekit::{delegate_delayed_leave, get_token},
            error::IntoHttpError,
            path_builder::PathBuilder,
            FeatureFlag, Metadata, OutgoingRequest,
        },
        exports::http,
        OwnedRoomId, OwnedServerName,
    },
    Client, HttpResult,
};

const STABLE_FEATURE: &str = "org.matrix.msc4195.stable";
const UNSTABLE_RTC_PREFIX: &str = "/_matrix/client/unstable/io.element.msc4195/rtc/";
const STABLE_RTC_PREFIX: &str = "/_matrix/client/v1/rtc/";

/// Whether the stable MSC4195 route family may be used.
fn advertises_stable(features: &std::collections::BTreeSet<FeatureFlag>) -> bool {
    features
        .iter()
        .any(|feature| feature.as_ref() == STABLE_FEATURE)
}

async fn has_stable_api(client: &Client) -> bool {
    client
        .unstable_features()
        .await
        .is_ok_and(|features| advertises_stable(&features))
}

fn rewrite_rtc_path(uri: &http::Uri) -> Option<http::Uri> {
    let rest = uri.path().strip_prefix(UNSTABLE_RTC_PREFIX)?;
    let mut parts = uri.clone().into_parts();
    let query = parts
        .path_and_query
        .as_ref()
        .and_then(|path| path.query())
        .map(|query| format!("?{query}"))
        .unwrap_or_default();
    let path: http::uri::PathAndQuery = format!("{STABLE_RTC_PREFIX}{rest}{query}").parse().ok()?;
    parts.path_and_query = Some(path);
    http::Uri::from_parts(parts).ok()
}

#[derive(Clone, Debug)]
struct Stable<R>(R);

impl<R: Metadata> Metadata for Stable<R> {
    const METHOD: http::Method = R::METHOD;
    const RATE_LIMITED: bool = R::RATE_LIMITED;
    type Authentication = R::Authentication;
    type PathBuilder = R::PathBuilder;
    const PATH_BUILDER: Self::PathBuilder = R::PATH_BUILDER;
}

impl<R: OutgoingRequest> OutgoingRequest for Stable<R> {
    type Body = R::Body;
    type EndpointError = R::EndpointError;
    type IncomingResponse = R::IncomingResponse;

    fn try_into_http_request_inner(
        self,
        base_url: &str,
        path_builder_input: <Self::PathBuilder as PathBuilder>::Input<'_>,
    ) -> Result<http::Request<Self::Body>, IntoHttpError> {
        let mut request = self
            .0
            .try_into_http_request_inner(base_url, path_builder_input)?;
        if let Some(uri) = rewrite_rtc_path(request.uri()) {
            *request.uri_mut() = uri;
        }
        Ok(request)
    }
}

pub(crate) async fn token(
    client: &Client,
    url: &str,
    server: Option<OwnedServerName>,
    room_id: OwnedRoomId,
    slot_id: &str,
    member_id: &str,
) -> HttpResult<String> {
    let mut request =
        get_token::v1::Request::new(url.into(), room_id, slot_id.into(), member_id.into());
    request.server_name = server;
    let response = if has_stable_api(client).await {
        client.send(Stable(request)).await?
    } else {
        client.send(request).await?
    };
    Ok(response.jwt)
}

/// Lets the homeserver send the delayed leave as soon as the SFU loses us.
pub(crate) async fn delegate_leave(
    client: &Client,
    url: &str,
    room_id: OwnedRoomId,
    slot_id: &str,
    member_id: &str,
    delay_id: &str,
) -> HttpResult<()> {
    let request = delegate_delayed_leave::v1::Request::new(
        url.into(),
        room_id,
        slot_id.into(),
        member_id.into(),
        delay_id.into(),
    );
    if has_stable_api(client).await {
        client.send(Stable(request)).await?;
    } else {
        client.send(request).await?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Condvar, Mutex,
        },
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };

    use matrix_sdk::{
        authentication::{matrix::MatrixSession, SessionTokens},
        store::RoomLoadSettings,
        Client, SessionMeta,
    };
    use serde_json::Value;

    #[derive(Clone, Debug)]
    pub(crate) struct RecordedRequest {
        pub(crate) method: String,
        pub(crate) path: String,
        pub(crate) body: Value,
    }

    pub(crate) struct MockHttpServer {
        pub(crate) url: String,
        pub(crate) requests: Arc<Mutex<Vec<RecordedRequest>>>,
        changed: Arc<Condvar>,
        change_lock: Arc<Mutex<()>>,
        stop: Arc<AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl MockHttpServer {
        pub(crate) fn start(
            handler: impl Fn(&RecordedRequest) -> (u16, Value) + Send + Sync + 'static,
        ) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock homeserver");
            listener
                .set_nonblocking(true)
                .expect("non-blocking listener");
            let addr = listener.local_addr().expect("mock homeserver address");
            let requests = Arc::new(Mutex::new(Vec::new()));
            let changed = Arc::new(Condvar::new());
            let change_lock = Arc::new(Mutex::new(()));
            let stop = Arc::new(AtomicBool::new(false));
            let thread_requests = requests.clone();
            let thread_changed = changed.clone();
            let thread_change_lock = change_lock.clone();
            let thread_stop = stop.clone();
            let thread = thread::spawn(move || {
                while !thread_stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                            let _ = handle(
                                stream,
                                &handler,
                                &thread_requests,
                                &thread_change_lock,
                                &thread_changed,
                            );
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(5));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                url: format!("http://{addr}"),
                requests,
                changed,
                change_lock,
                stop,
                thread: Some(thread),
            }
        }

        pub(crate) fn requests(&self) -> Vec<RecordedRequest> {
            self.requests.lock().unwrap().clone()
        }

        pub(crate) fn wait_for(
            &self,
            predicate: impl Fn(&RecordedRequest) -> bool,
            timeout: Duration,
        ) -> bool {
            let deadline = Instant::now() + timeout;
            let mut wake = self.change_lock.lock().unwrap();
            loop {
                if self.requests.lock().unwrap().iter().any(&predicate) {
                    return true;
                }
                let now = Instant::now();
                if now >= deadline {
                    return false;
                }
                let (guard, _) = self.changed.wait_timeout(wake, deadline - now).unwrap();
                wake = guard;
            }
        }
    }

    impl Drop for MockHttpServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            {
                let _wake = self.change_lock.lock().unwrap();
                self.changed.notify_all();
            }
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    fn handle(
        mut stream: TcpStream,
        handler: &(impl Fn(&RecordedRequest) -> (u16, Value) + Send + Sync),
        requests: &Arc<Mutex<Vec<RecordedRequest>>>,
        change_lock: &Arc<Mutex<()>>,
        changed: &Arc<Condvar>,
    ) -> std::io::Result<()> {
        let mut bytes = Vec::new();
        let header_end = loop {
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk)?;
            if read == 0 {
                return Ok(());
            }
            bytes.extend_from_slice(&chunk[..read]);
            if let Some(index) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let headers = String::from_utf8_lossy(&bytes[..header_end]).into_owned();
        let request_line = headers.lines().next().unwrap_or_default();
        let mut request_parts = request_line.split_whitespace();
        let method = request_parts.next().unwrap_or_default().to_owned();
        let path = request_parts
            .next()
            .unwrap_or_default()
            .split('?')
            .next()
            .unwrap_or_default()
            .to_owned();
        let content_length = headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            })
            .unwrap_or(0);
        while bytes.len() < header_end + content_length {
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk)?;
            if read == 0 {
                break;
            }
            bytes.extend_from_slice(&chunk[..read]);
        }
        let body_bytes = &bytes[header_end..bytes.len().min(header_end + content_length)];
        let body = if body_bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(body_bytes).unwrap_or(Value::Null)
        };
        let request = RecordedRequest { method, path, body };
        requests.lock().unwrap().push(request.clone());
        {
            let _wake = change_lock.lock().unwrap();
            changed.notify_all();
        }
        let (status, response) = handler(&request);
        let body = serde_json::to_vec(&response).unwrap_or_else(|_| b"{}".to_vec());
        let reason = match status {
            200..=299 => "OK",
            400..=499 => "Bad Request",
            _ => "Error",
        };
        write!(
            stream,
            "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\n\
             content-length: {}\r\nconnection: close\r\n\r\n",
            body.len()
        )?;
        stream.write_all(&body)?;
        stream.flush()
    }

    pub(crate) async fn mock_client(
        server: &MockHttpServer,
        user_id: &str,
        device_id: &str,
    ) -> Client {
        let client = Client::builder()
            .homeserver_url(&server.url)
            .disable_well_known_lookup(true)
            .build()
            .await
            .expect("build mock client");
        client
            .matrix_auth()
            .restore_session(
                MatrixSession {
                    meta: SessionMeta {
                        user_id: user_id.parse().expect("valid user id"),
                        device_id: device_id.into(),
                    },
                    tokens: SessionTokens {
                        access_token: "test-access-token".into(),
                        refresh_token: None,
                    },
                },
                RoomLoadSettings::default(),
            )
            .await
            .expect("restore mock session");
        client
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::borrow::Cow;

    use matrix_sdk::ruma::{
        api::{auth_scheme::SendAccessToken, OutgoingRequestExt, SupportedVersions},
        owned_room_id, owned_server_name,
    };
    use serde_json::Value;

    use test_support::MockHttpServer;

    fn unsupported_versions() -> SupportedVersions {
        SupportedVersions {
            versions: Default::default(),
            features: Default::default(),
        }
    }

    #[test]
    fn stable_flag_is_recognised() {
        let versions = |features: &[&str]| -> std::collections::BTreeSet<FeatureFlag> {
            features
                .iter()
                .map(|feature| FeatureFlag::from(*feature))
                .collect()
        };
        assert!(!advertises_stable(&versions(&[])));
        assert!(!advertises_stable(&versions(&[
            "org.matrix.msc4143.stable"
        ])));
        assert!(advertises_stable(&versions(&[STABLE_FEATURE])));
        assert_eq!(
            FeatureFlag::from(STABLE_FEATURE),
            FeatureFlag::Msc4195Stable
        );
    }

    #[test]
    fn stable_wrapper_rewrites_get_token_and_delegate_paths() {
        let room_id = owned_room_id!("!room:local");
        let request = get_token::v1::Request::new(
            "wss://sfu.local".into(),
            room_id.clone(),
            "m.call#ROOM".into(),
            "@me:local:DEV".into(),
        );
        let (parts, body) = request
            .clone()
            .try_into_http_request::<Vec<u8>>(
                "https://hs.local",
                SendAccessToken::Always("token"),
                Cow::Owned(unsupported_versions()),
            )
            .unwrap()
            .into_parts();
        assert_eq!(
            parts.uri.path(),
            "/_matrix/client/unstable/io.element.msc4195/rtc/livekit/get_token"
        );
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert!(body.get("server_name").is_none());

        let (parts, body) = Stable(request)
            .try_into_http_request::<Vec<u8>>(
                "https://hs.local",
                SendAccessToken::Always("token"),
                Cow::Owned(unsupported_versions()),
            )
            .unwrap()
            .into_parts();
        assert_eq!(parts.uri.path(), "/_matrix/client/v1/rtc/livekit/get_token");
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["url"], "wss://sfu.local");

        let delegate = delegate_delayed_leave::v1::Request::new(
            "wss://sfu.local".into(),
            room_id,
            "m.call#ROOM".into(),
            "@me:local:DEV".into(),
            "delay-1".into(),
        );
        let (parts, body) = Stable(delegate)
            .try_into_http_request::<Vec<u8>>(
                "https://hs.local",
                SendAccessToken::Always("token"),
                Cow::Owned(unsupported_versions()),
            )
            .unwrap()
            .into_parts();
        assert_eq!(
            parts.uri.path(),
            "/_matrix/client/v1/rtc/livekit/delegate_delayed_leave"
        );
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["delay_id"], "delay-1");
    }

    #[test]
    fn path_rewrite_preserves_the_query() {
        let uri =
            "https://hs.local/_matrix/client/unstable/io.element.msc4195/rtc/livekit/get_token?x=1"
                .parse::<http::Uri>()
                .unwrap();
        let rewritten = rewrite_rtc_path(&uri).unwrap();
        assert_eq!(
            rewritten.to_string(),
            "https://hs.local/_matrix/client/v1/rtc/livekit/get_token?x=1"
        );
    }

    async fn exercise_endpoints(stable: bool) {
        let prefix = if stable {
            "/_matrix/client/v1/rtc/"
        } else {
            "/_matrix/client/unstable/io.element.msc4195/rtc/"
        };
        let expected_prefix = prefix.to_owned();
        let server = MockHttpServer::start(move |request| {
            match (request.method.as_str(), request.path.as_str()) {
                ("GET", "/_matrix/client/versions") => (
                    200,
                    serde_json::json!({
                        "versions": ["v1.11"],
                        "unstable_features": if stable {
                            serde_json::json!({ STABLE_FEATURE: true })
                        } else {
                            serde_json::json!({})
                        }
                    }),
                ),
                ("POST", path) if path == format!("{expected_prefix}livekit/get_token") => {
                    (200, serde_json::json!({ "jwt": "jwt-ok" }))
                }
                ("POST", path)
                    if path == format!("{expected_prefix}livekit/delegate_delayed_leave") =>
                {
                    (200, serde_json::json!({}))
                }
                _ => (
                    404,
                    serde_json::json!({ "errcode": "M_UNRECOGNIZED", "error": "unexpected" }),
                ),
            }
        });
        let client = test_support::mock_client(&server, "@me:local", "DEV").await;
        let room_id = owned_room_id!("!room:local");
        let jwt = token(
            &client,
            "wss://sfu.local",
            None,
            room_id.clone(),
            "m.call#ROOM",
            "@me:local:DEV",
        )
        .await
        .unwrap();
        assert_eq!(jwt, "jwt-ok");
        delegate_leave(
            &client,
            "wss://sfu.local",
            room_id,
            "m.call#ROOM",
            "@me:local:DEV",
            "delay-1",
        )
        .await
        .unwrap();
        let requests = server.requests();
        let versions: Vec<_> = requests
            .iter()
            .filter(|request| request.path == "/_matrix/client/versions")
            .collect();
        assert_eq!(
            versions.len(),
            1,
            "feature check is cached once per session"
        );
        let get_token = requests
            .iter()
            .find(|request| request.path.ends_with("/rtc/livekit/get_token"))
            .expect("get_token request");
        assert_eq!(
            get_token.path,
            format!("{prefix}livekit/get_token"),
            "stable={stable}"
        );
        assert!(get_token.body.get("server_name").is_none());
        assert_eq!(get_token.body["url"], "wss://sfu.local");
        assert_eq!(get_token.body["room_id"], "!room:local");
        assert_eq!(get_token.body["slot_id"], "m.call#ROOM");
        assert_eq!(get_token.body["member_id"], "@me:local:DEV");
        let delegate = requests
            .iter()
            .find(|request| {
                request
                    .path
                    .ends_with("/rtc/livekit/delegate_delayed_leave")
            })
            .expect("delegate request");
        assert_eq!(
            delegate.path,
            format!("{prefix}livekit/delegate_delayed_leave"),
            "stable={stable}"
        );
        assert_eq!(delegate.body["delay_id"], "delay-1");
    }

    #[tokio::test]
    async fn routes_follow_the_stable_feature_flag() {
        exercise_endpoints(true).await;
        exercise_endpoints(false).await;
    }

    #[tokio::test]
    async fn token_sends_server_name_for_another_homeserver() {
        let server = MockHttpServer::start(|request| match request.path.as_str() {
            "/_matrix/client/versions" => (
                200,
                serde_json::json!({
                    "versions": ["v1.11"],
                    "unstable_features": { STABLE_FEATURE: true }
                }),
            ),
            "/_matrix/client/v1/rtc/livekit/get_token" => {
                (200, serde_json::json!({ "jwt": "jwt-ok" }))
            }
            _ => (
                404,
                serde_json::json!({ "errcode": "M_UNRECOGNIZED", "error": "unexpected" }),
            ),
        });
        let client = test_support::mock_client(&server, "@me:local", "DEV").await;
        let jwt = token(
            &client,
            "wss://sfu.remote",
            Some(owned_server_name!("remote.example")),
            owned_room_id!("!room:local"),
            "m.call#ROOM",
            "@me:local:DEV",
        )
        .await
        .unwrap();
        assert_eq!(jwt, "jwt-ok");
        let requests = server.requests();
        let get_token = requests
            .iter()
            .find(|request| request.path.ends_with("/rtc/livekit/get_token"))
            .expect("get_token request");
        assert_eq!(get_token.body["server_name"], "remote.example");
    }
}
