//! Web push pushers (MSC4174): the homeserver encrypts each push for the browser's own subscription
//! and hands it straight to the browser's push service, without a push gateway in between.
//!
//! ruma doesn't have the pusher kind or the endpoint that activates it, so the requests are here.

use matrix_sdk::ruma::{
    api::{
        auth_scheme::AccessToken,
        client::discovery::get_capabilities::{self, v3::Capabilities},
        error::{DeserializationError, Error as ApiError, IntoHttpError},
        path_builder::{PathBuilder, SinglePath},
        BytesBody, IncomingResponse, Metadata, OutgoingRequest,
    },
    exports::http,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{push::pusher_default_payload, Error, MudrixClient, Result};

const STABLE_CAPABILITY: &str = "m.webpush";
const UNSTABLE_CAPABILITY: &str = "org.matrix.msc4174.webpush";
const STABLE_KIND: &str = "webpush";
const UNSTABLE_KIND: &str = "org.matrix.msc4174.webpush";
const UNSUPPORTED: &str = "web push";

/// The browser's push subscription, and how the account's list of pushers names it.
// No `Debug`: the endpoint and the secret let anyone who has them reach this browser.
#[derive(Clone, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct WebPusherConfig {
    pub app_id: String,
    /// The subscription's `p256dh` key, URL-safe Base64 without padding
    pub pushkey: String,
    /// The push service's address for this subscription
    pub endpoint: String,
    /// The subscription's `auth` secret, URL-safe Base64 without padding
    pub auth: String,
    pub app_name: String,
    pub device_name: String,
    pub lang: String,
}

/// What the homeserver does with a web push pusher
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum WebPusherState {
    /// The account has no such pusher
    Missing,
    /// It waits for `ackWebPusher` and sends nothing yet
    Pending,
    Active,
}

/// The server's key for push subscriptions, and whether it knows the proposal by its final name
#[derive(Debug, PartialEq)]
struct WebPushSupport {
    vapid: String,
    stable: bool,
}

fn web_push_support(capabilities: &Capabilities) -> Option<WebPushSupport> {
    [(STABLE_CAPABILITY, true), (UNSTABLE_CAPABILITY, false)]
        .into_iter()
        .find_map(|(name, stable)| {
            let capability = capabilities.get(name)?;
            if capability.get("enabled").and_then(Value::as_bool) != Some(true) {
                return None;
            }
            let vapid = capability.get("vapid").and_then(Value::as_str)?;
            (!vapid.is_empty()).then(|| WebPushSupport {
                vapid: vapid.to_owned(),
                stable,
            })
        })
}

fn pusher_body(user_id: &str, config: WebPusherConfig, stable: bool) -> Value {
    json!({
        "app_id": config.app_id,
        "pushkey": config.pushkey,
        "kind": if stable { STABLE_KIND } else { UNSTABLE_KIND },
        "app_display_name": config.app_name,
        "device_display_name": config.device_name,
        "lang": config.lang,
        "data": {
            "url": config.endpoint,
            "auth": config.auth,
            "format": "event_id_only",
            // Browsers want a notification for every push and may drop a subscription that
            // doesn't show one, so no pushes that only carry a new unread count (MSC4076)
            "org.matrix.msc4076.disable_badge_count": true,
            "default_payload": pusher_default_payload(user_id, None),
        },
        // Accounts on one server share the browser's subscription: without this, the server would
        // remove the other accounts' pushers
        "append": true,
    })
}

fn pusher_state(pushers: &Value, app_id: &str, pushkey: &str) -> WebPusherState {
    let pusher = pushers
        .get("pushers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|p| {
            p["app_id"] == app_id
                && p["pushkey"] == pushkey
                && (p["kind"] == STABLE_KIND || p["kind"] == UNSTABLE_KIND)
        });
    match pusher {
        None => WebPusherState::Missing,
        Some(pusher) if pusher["activated"] == true => WebPusherState::Active,
        Some(_) => WebPusherState::Pending,
    }
}

/// A token the server no longer knows, or that belongs to another account of this browser
fn is_stale_token(errcode: &str) -> bool {
    matches!(
        errcode,
        "M_NOT_FOUND"
            | "M_EXPIRED_ACTIVATION_TOKEN"
            | "M_UNKNOWN_ACTIVATION_TOKEN"
            | "ORG.MATRIX.MSC4174_EXPIRED_ACTIVATION_TOKEN"
            | "ORG.MATRIX.MSC4174_UNKNOWN_ACTIVATION_TOKEN"
    )
}

/// The body of a successful answer, whatever it holds
#[derive(Debug)]
struct JsonResponse(Value);

impl IncomingResponse for JsonResponse {
    type EndpointError = ApiError;

    fn try_from_http_response_inner(
        response: http::Response<&[u8]>,
    ) -> std::result::Result<Self, DeserializationError> {
        Ok(Self(serde_json::from_slice(response.body())?))
    }
}

macro_rules! json_request {
    ($name:ident, $method:ident, $path:literal) => {
        #[derive(Clone)]
        struct $name(Option<Value>);

        // The SDK wants one, and may log it: the body holds the subscription's secrets
        impl std::fmt::Debug for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(stringify!($name))
            }
        }

        impl Metadata for $name {
            const METHOD: http::Method = http::Method::$method;
            const RATE_LIMITED: bool = false;
            type Authentication = AccessToken;
            type PathBuilder = SinglePath;
            const PATH_BUILDER: SinglePath = SinglePath::new($path);
        }

        impl OutgoingRequest for $name {
            type Body = BytesBody;
            type EndpointError = ApiError;
            type IncomingResponse = JsonResponse;

            fn try_into_http_request_inner(
                self,
                base_url: &str,
                path_builder_input: (),
            ) -> std::result::Result<http::Request<BytesBody>, IntoHttpError> {
                let url =
                    Self::PATH_BUILDER.make_endpoint_url(path_builder_input, base_url, &[], "")?;
                let body = match self.0 {
                    Some(body) => serde_json::to_vec(&body)?,
                    None => Vec::new(),
                };
                Ok(http::Request::builder()
                    .method(Self::METHOD)
                    .uri(url)
                    .header(http::header::CONTENT_TYPE, "application/json")
                    .body(BytesBody(body))?)
            }
        }
    };
}

json_request!(ListPushers, GET, "/_matrix/client/v3/pushers");
json_request!(SetPusher, POST, "/_matrix/client/v3/pushers/set");
json_request!(AckPusher, POST, "/_matrix/client/v3/pushers/ack");
json_request!(
    UnstableAckPusher,
    POST,
    "/_matrix/client/unstable/org.matrix.msc4174/pushers/ack"
);

impl MudrixClient {
    async fn web_push_support(&self) -> Result<Option<WebPushSupport>> {
        let response = self
            .sdk()
            .send(get_capabilities::v3::Request::new())
            .await?;
        Ok(web_push_support(&response.capabilities))
    }

    /// The key a browser's push subscription has to be made with, or `None` when the homeserver
    /// doesn't push to browsers.
    pub async fn web_push_key(&self) -> Result<Option<String>> {
        Ok(self.web_push_support().await?.map(|s| s.vapid))
    }

    /// Has the homeserver push this account's notifications to a browser, as event IDs only. A new
    /// subscription first gets a push with a token for [`Self::ack_web_pusher`]; the server sends
    /// nothing else before that.
    pub async fn set_web_pusher(&self, config: WebPusherConfig) -> Result<()> {
        let user_id = self.user_id().ok_or(Error::NotSignedIn)?;
        let support = self
            .web_push_support()
            .await?
            .ok_or_else(|| Error::UnsupportedByServer(UNSUPPORTED.into()))?;
        let body = pusher_body(&user_id, config, support.stable);
        self.sdk().send(SetPusher(Some(body))).await?;
        if let Err(error) = self.add_reference_push_rule().await {
            tracing::warn!("couldn't add the push rule for poll answers: {error}");
        }
        if let Err(error) = self.add_ring_push_rule().await {
            tracing::warn!("couldn't add the push rule for calls: {error}");
        }
        self.update_room_mention_sounds().await;
        Ok(())
    }

    pub async fn web_pusher_state(&self, app_id: &str, pushkey: &str) -> Result<WebPusherState> {
        let pushers = self.sdk().send(ListPushers(None)).await?;
        Ok(pusher_state(&pushers.0, app_id, pushkey))
    }

    /// Answers the token pushed to a new subscription. `false` when it isn't for this account (the
    /// push doesn't name one) or is too old: setting the pusher again sends another.
    pub async fn ack_web_pusher(&self, app_id: &str, ack_token: &str) -> Result<bool> {
        let support = self
            .web_push_support()
            .await?
            .ok_or_else(|| Error::UnsupportedByServer(UNSUPPORTED.into()))?;
        let body = Some(json!({ "app_id": app_id, "ack_token": ack_token }));
        let answer = if support.stable {
            self.sdk().send(AckPusher(body)).await
        } else {
            self.sdk().send(UnstableAckPusher(body)).await
        };
        match answer {
            Ok(_) => Ok(true),
            Err(error)
                if error
                    .client_api_error_kind()
                    .is_some_and(|kind| is_stale_token(kind.errcode().as_str())) =>
            {
                Ok(false)
            }
            Err(error) => Err(error.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VAPID: &str = "BBH-bbgYIWsPZHQ41zMDYE2cCGycL6x_ngloXKQ4zrJgtoreEQ3dH43CbVkgDhax";

    fn support(value: Value) -> Option<WebPushSupport> {
        web_push_support(&serde_json::from_value(value).unwrap())
    }

    fn config() -> WebPusherConfig {
        WebPusherConfig {
            app_id: "chat.mudrix.web".into(),
            pushkey: "key".into(),
            endpoint: "https://push.example/secret".into(),
            auth: "auth".into(),
            app_name: "Mudrix".into(),
            device_name: "Mudrix Web".into(),
            lang: "en".into(),
        }
    }

    #[test]
    fn only_an_enabled_capability_with_a_key_counts() {
        let found = support(json!({ UNSTABLE_CAPABILITY: { "enabled": true, "vapid": VAPID } }));
        assert_eq!(
            found,
            Some(WebPushSupport {
                vapid: VAPID.into(),
                stable: false
            })
        );
        let both = json!({
            UNSTABLE_CAPABILITY: { "enabled": true, "vapid": "old" },
            STABLE_CAPABILITY: { "enabled": true, "vapid": VAPID },
        });
        assert!(support(both).unwrap().stable);
        for off in [
            json!({}),
            json!({ STABLE_CAPABILITY: { "vapid": VAPID } }),
            json!({ STABLE_CAPABILITY: { "enabled": false, "vapid": VAPID } }),
            json!({ STABLE_CAPABILITY: { "enabled": true } }),
            json!({ STABLE_CAPABILITY: { "enabled": true, "vapid": "" } }),
        ] {
            assert_eq!(support(off.clone()), None, "{off}");
        }
    }

    #[test]
    fn a_pusher_asks_for_ids_only_and_keeps_the_other_accounts() {
        let body = pusher_body("@me:x", config(), false);
        assert_eq!(body["kind"], UNSTABLE_KIND);
        assert_eq!(body["append"], true);
        assert_eq!(body["data"]["format"], "event_id_only");
        assert_eq!(body["data"]["url"], "https://push.example/secret");
        assert_eq!(body["data"]["auth"], "auth");
        assert_eq!(body["data"]["default_payload"]["user_id"], "@me:x");
        assert_eq!(body["data"]["org.matrix.msc4076.disable_badge_count"], true);
        assert_eq!(pusher_body("@me:x", config(), true)["kind"], STABLE_KIND);
    }

    #[test]
    fn the_subscription_stays_out_of_debug_output() {
        let request = SetPusher(Some(pusher_body("@me:x", config(), false)));
        assert_eq!(format!("{request:?}"), "SetPusher");
    }

    #[test]
    fn a_pusher_is_active_only_once_the_server_says_so() {
        let list = |activated: Value| {
            json!({ "pushers": [
                { "app_id": "chat.mudrix.web", "pushkey": "other", "kind": "webpush", "activated": true },
                { "app_id": "chat.mudrix.web", "pushkey": "key", "kind": UNSTABLE_KIND, "activated": activated },
            ] })
        };
        let state = |pushers: &Value| pusher_state(pushers, "chat.mudrix.web", "key");
        assert_eq!(state(&list(json!(true))), WebPusherState::Active);
        assert_eq!(state(&list(json!(false))), WebPusherState::Pending);
        assert_eq!(state(&list(Value::Null)), WebPusherState::Pending);
        assert_eq!(state(&json!({ "pushers": [] })), WebPusherState::Missing);
        assert_eq!(state(&json!({})), WebPusherState::Missing);
        let http = json!({ "pushers": [
            { "app_id": "chat.mudrix.web", "pushkey": "key", "kind": "http" },
        ] });
        assert_eq!(state(&http), WebPusherState::Missing);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn talks_to_the_server_under_the_name_it_knows() {
        use std::sync::{Arc, Mutex};

        for (capability, ack_path) in [
            (STABLE_CAPABILITY, "/_matrix/client/v3/pushers/ack"),
            (
                UNSTABLE_CAPABILITY,
                "/_matrix/client/unstable/org.matrix.msc4174/pushers/ack",
            ),
        ] {
            let seen = Arc::new(Mutex::new(Vec::<String>::new()));
            let seen_srv = seen.clone();
            let url = crate::delayed_events::tests::serve_status(move |request| {
                let line = request.lines().next().unwrap_or_default().to_owned();
                seen_srv.lock().unwrap().push(line.clone());
                if line.contains("/versions") {
                    return (200, json!({ "versions": ["v1.11"] }));
                }
                if line.contains("/capabilities") {
                    return (
                        200,
                        json!({ "capabilities": { capability: { "enabled": true, "vapid": VAPID } } }),
                    );
                }
                if line.starts_with(&format!("POST {ack_path} ")) {
                    return if request.contains("good") {
                        (200, json!({}))
                    } else {
                        (
                            400,
                            json!({ "errcode": "ORG.MATRIX.MSC4174_UNKNOWN_ACTIVATION_TOKEN", "error": "" }),
                        )
                    };
                }
                if line.contains("/pushers") || line.contains("/pushrules/") {
                    return (200, json!({}));
                }
                (404, json!({ "errcode": "M_UNRECOGNIZED", "error": "nope" }))
            });
            let (client, dir) =
                crate::catch_up::tests::client(&format!("web-{capability}"), url).await;
            assert_eq!(client.web_push_key().await.unwrap().as_deref(), Some(VAPID));
            client.set_web_pusher(config()).await.unwrap();
            assert!(client.ack_web_pusher("app", "good").await.unwrap());
            assert!(!client.ack_web_pusher("app", "stale").await.unwrap());
            assert_eq!(
                client.web_pusher_state("app", "key").await.unwrap(),
                WebPusherState::Missing
            );
            let _ = std::fs::remove_dir_all(dir);
            let hits = seen.lock().unwrap().clone();
            assert!(hits
                .iter()
                .any(|l| l.starts_with("POST /_matrix/client/v3/pushers/set ")));
            assert!(hits.iter().any(|l| {
                l.contains("/pushrules/global/override/org.wizardchat.suppress_references ")
            }));
            assert!(hits.iter().any(|l| {
                l.contains(
                    "/pushrules/global/underride/io.github.kapsikkum.mudrix.rtc_notification ",
                )
            }));
        }
    }
}
