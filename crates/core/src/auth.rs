use std::collections::HashMap;

use matrix_sdk::{
    authentication::oauth::{
        registration::{ApplicationType, ClientMetadata, Localized, OAuthGrantType},
        ClientId, ClientRegistrationData, CsrfToken,
    },
    config::RequestConfig,
    ruma::{
        api::{
            client::{
                account::register, discovery::get_authorization_server_metadata::v1::GrantType,
                rendezvous::discover_rendezvous, session::get_login_types::v3::LoginType,
            },
            error::FromHttpResponseError,
            FeatureFlag,
        },
        serde::Raw,
        OwnedDeviceId,
    },
    utils::UrlOrQuery,
    Client, SessionChange,
};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::{Error, MudrixClient, RegistrationInfo, Result, Session, StoreConfig};

/// How a homeserver lets people sign in
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub homeserver_url: String,
    /// Next-generation auth (MSC3861): sign-in happens on the server's own page
    pub oauth: bool,
    pub password: bool,
    pub sso: Vec<IdentityProvider>,
    /// Signing in by scanning a QR code with another device (MSC4388, or the older MSC4108)
    /// works with this server
    pub qr_login: bool,
    /// Scanning a code that a signed-in device shows works. Without `qrLogin` the server lets
    /// only signed-in devices make codes, so the new device can't show one itself.
    pub qr_login_by_scanning: bool,
    /// The server name that was asked about (as typed, without scheme or path)
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub server_name: Option<String>,
    /// What the server says it runs, asked over federation. Missing when it can't be asked
    /// (a browser can only ask servers that allow cross-site requests) or hides it.
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub software: Option<crate::HomeserverSoftware>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct IdentityProvider {
    /// `None` for the server's generic SSO without a provider list
    pub id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
}

/// Who is signing in with a password: a username (or full Matrix ID), or an email address or
/// phone number bound to the account
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LoginIdentifier {
    /// `name` or `@name:server`
    User {
        user: String,
    },
    Email {
        address: String,
    },
    /// With the country code, in any format (`+49 151 234567`): only the digits count
    Phone {
        number: String,
    },
}

impl LoginIdentifier {
    pub(crate) fn to_user_identifier(
        &self,
    ) -> Result<matrix_sdk::ruma::api::client::uiaa::UserIdentifier> {
        use matrix_sdk::ruma::api::client::uiaa::{
            EmailUserIdentifier, MatrixUserIdentifier, MsisdnUserIdentifier, UserIdentifier,
        };
        let empty = |what: &str| Error::InvalidId(format!("empty {what}"));
        Ok(match self {
            Self::User { user } => {
                let user = user.trim();
                if user.is_empty() {
                    return Err(empty("username"));
                }
                UserIdentifier::Matrix(MatrixUserIdentifier::new(user.to_owned()))
            }
            Self::Email { address } => {
                let address = address.trim();
                if address.is_empty() {
                    return Err(empty("email address"));
                }
                UserIdentifier::Email(EmailUserIdentifier::new(address.to_owned()))
            }
            Self::Phone { number } => {
                let digits: String = number.chars().filter(char::is_ascii_digit).collect();
                if digits.is_empty() {
                    return Err(empty("phone number"));
                }
                UserIdentifier::Msisdn(MsisdnUserIdentifier::new(digits))
            }
        })
    }
}

/// How the app presents itself on the server's sign-in page
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub client_uri: String,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub logo_uri: Option<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub policy_uri: Option<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub tos_uri: Option<String>,
}

/// Something that changed about the signed-in session
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    /// Tokens were refreshed: store the new session
    Refreshed { session: Session },
    /// The server no longer accepts the session (signed out elsewhere)
    #[serde(rename_all = "camelCase")]
    Invalid { soft_logout: bool },
    /// The server rejected tokens another process (the app or its notification extension) already
    /// replaced: restore the session again instead of signing out
    Superseded,
}

/// Whether a site that answered the .well-known request with this error status, and has no
/// Matrix server at its root either, isn't Matrix: a client error says so, a gateway error or a
/// busy server may be a Matrix server that is down.
fn is_not_matrix_status(status: u16) -> bool {
    matches!(status, 400..=499) && !matches!(status, 408 | 429)
}

/// Whether the server's /_matrix/client/versions answers like a Matrix server. A bad server
/// URL never answers, so callers keep failing closed.
async fn answers_versions(server: &str) -> bool {
    let Ok(server) = crate::client::normalize_homeserver(server) else {
        return false;
    };
    let base = if server.contains("://") {
        server
    } else {
        format!("https://{server}")
    };
    crate::homeserver::fetch_json(&format!("{base}/_matrix/client/versions"))
        .await
        .is_some_and(|body| {
            body.get("versions")
                .is_some_and(serde_json::Value::is_array)
        })
}

fn parse_url(url: &str) -> Result<Url> {
    Url::parse(url).map_err(|e| Error::InvalidId(format!("url: {e}")))
}

/// Whether an `UnknownToken` is worth a token refresh before the session is called invalid.
///
/// A soft logout keeps the refresh token usable, a hard one doesn't. Refreshing produces a new
/// access token; if that is the token the server just rejected again (`refreshed_token`), the
/// refresh token buys nothing and retrying would loop.
fn rescues_soft_logout(
    soft_logout: bool,
    refreshed_token: Option<&str>,
    current_token: Option<&str>,
) -> bool {
    soft_logout && current_token.is_some() && refreshed_token != current_token
}

/// Whether `watch_session` already reported the session invalid for the token it currently
/// holds. `reported` is the access token captured when `Invalid`/`Superseded` was last
/// reported (`Some(None)` when no session could be read then, `None` when nothing was
/// reported yet); the token is only ever compared, never logged or reported. Suppressing
/// by token — not by a one-shot flag — keeps the duplicate revalidation broadcast for the
/// same token from spinning, while a rejection of a later token (adopted from another
/// tab/process, or refreshed since) is reported again.
fn invalid_already_reported(reported: &Option<Option<String>>, current: Option<&str>) -> bool {
    match reported {
        None => false,
        Some(None) => true,
        Some(Some(token)) => current.is_none() || current == Some(token.as_str()),
    }
}

/// Whether the token a refresh just produced replaces the one a reported rejection was
/// about, so that report no longer suppresses later ones. A refresh that produced the very
/// token already reported changes nothing.
fn token_change_clears_invalid_report(
    reported: &Option<Option<String>>,
    new_token: Option<&str>,
) -> bool {
    match reported {
        None => false,
        Some(None) => new_token.is_some(),
        Some(Some(token)) => new_token.is_some_and(|new| new != token.as_str()),
    }
}

/// Whether a failed `whoami` proves the server rejected the current token, as opposed to a
/// network or server failure, which proves nothing. The SDK's send wrapper turns an
/// `UnknownToken` into a refresh attempt and retries once, so a rejection surfaces either as a
/// fresh `UnknownToken` (the refreshed token was rejected too) or as a `RefreshToken` error
/// (the refresh itself was refused).
fn token_rejected(error: &matrix_sdk::HttpError) -> bool {
    matches!(error, matrix_sdk::HttpError::RefreshToken(_))
        || matches!(
            error.client_api_error_kind(),
            Some(matrix_sdk::ruma::api::error::ErrorKind::UnknownToken(_))
        )
}

/// Whether a failed request *proves* the server rejected this session's tokens, as opposed
/// to a network or server failure. Stricter than [`token_rejected`]: a refresh that merely
/// didn't get through (offline, 5xx) proves nothing and must not end a session. The legacy
/// Matrix refresh rejection matters here: servers answer a rotated-out refresh token with
/// `403 M_FORBIDDEN`, which the SDK's own session-rejection check (401 `M_UNKNOWN_TOKEN`
/// only) lets pass unbroadcast — the loop behind #442.
pub(crate) fn proven_token_rejection(error: &matrix_sdk::HttpError) -> bool {
    use matrix_sdk::ruma::api::error::ErrorKind;
    match error {
        matrix_sdk::HttpError::Cached(inner) => proven_token_rejection(inner),
        matrix_sdk::HttpError::RefreshToken(
            matrix_sdk::RefreshTokenError::RefreshTokenRequired,
        ) => true,
        matrix_sdk::HttpError::RefreshToken(matrix_sdk::RefreshTokenError::MatrixAuth(inner)) => {
            // The refresh itself was refused by the server: unknown token (401), or the
            // refresh token no longer recognized (403 M_FORBIDDEN / "Refresh token is
            // unrecognized"). A network failure inside `inner` has no client API error.
            inner.as_client_api_error().is_some_and(|api| {
                matches!(api.error_kind(), Some(ErrorKind::UnknownToken(_)))
                    || api.status_code.as_u16() == 401
                    || (api.status_code.as_u16() == 403
                        && matches!(api.error_kind(), Some(ErrorKind::Forbidden)))
            })
        }
        matrix_sdk::HttpError::RefreshToken(matrix_sdk::RefreshTokenError::OAuth(inner)) => {
            oauth_refresh_rejected(inner)
        }
        _ => error.as_client_api_error().is_some_and(|api| {
            api.status_code.as_u16() == 401
                || matches!(api.error_kind(), Some(ErrorKind::UnknownToken(_)))
        }),
    }
}

/// Whether an OAuth refresh was refused with `invalid_grant`: the refresh token is gone.
fn oauth_refresh_rejected(error: &matrix_sdk::authentication::oauth::error::OAuthError) -> bool {
    use matrix_sdk::authentication::oauth::error::{
        BasicErrorResponseType, OAuthError, RequestTokenError,
    };
    matches!(
        error,
        OAuthError::RefreshToken(RequestTokenError::ServerResponse(response))
            if *response.error() == BasicErrorResponseType::InvalidGrant
    )
}

/// A random one-time value that ties an SSO callback to the login that started it.
fn new_sso_nonce() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|e| Error::Sdk(format!("no randomness for the sign-in nonce: {e}")))?;
    let mut nonce = String::with_capacity(bytes.len() * 2);
    use std::fmt::Write as _;
    for byte in bytes {
        let _ = write!(nonce, "{byte:02x}");
    }
    Ok(nonce)
}

/// Puts `nonce` in the redirect URI's query, before any fragment, so the homeserver returns it
/// next to the `loginToken` (with `&` when the URI already has a query).
fn redirect_with_nonce(redirect_uri: &str, nonce: &str) -> String {
    let (base, fragment) = match redirect_uri.split_once('#') {
        Some((base, fragment)) => (base, Some(fragment)),
        None => (redirect_uri, None),
    };
    let separator = if !base.contains('?') {
        "?"
    } else if base.ends_with('?') || base.ends_with('&') {
        ""
    } else {
        "&"
    };
    let mut url = format!("{base}{separator}nonce={nonce}");
    if let Some(fragment) = fragment {
        url.push('#');
        url.push_str(fragment);
    }
    url
}

/// The `loginToken` of an SSO callback, after checking that the callback carries this login's
/// `nonce` (an unsolicited redirect must not sign the app into someone else's account).
fn sso_callback_token(callback: &Url, expected_nonce: &str) -> Result<String> {
    let mut nonce = None;
    let mut token = None;
    for (key, value) in callback.query_pairs() {
        match key.as_ref() {
            "nonce" => nonce = Some(value.into_owned()),
            "loginToken" => token = Some(value.into_owned()),
            _ => {}
        }
    }
    match nonce {
        None => return Err(Error::Sdk("the redirect carries no sign-in nonce".into())),
        Some(nonce) if nonce != expected_nonce => {
            return Err(Error::Sdk(
                "the redirect doesn't belong to this sign-in (nonce mismatch)".into(),
            ));
        }
        Some(_) => {}
    }
    token.ok_or_else(|| Error::Sdk("the redirect carries no login token".into()))
}

/// A sign-in that continues in the browser (OAuth or SSO) and finishes with the redirect URL
pub struct PendingLogin {
    client: Client,
    store: StoreConfig,
    url: String,
    kind: PendingKind,
}

enum PendingKind {
    OAuth { state: CsrfToken },
    Sso { nonce: String },
}

impl MudrixClient {
    /// Finds out which sign-in methods a server offers and what it runs (without signing in).
    /// Fails with `wellKnownInvalid` when the server's `.well-known` points nowhere usable,
    /// `notMatrix` when the address answers but isn't a Matrix server, and `homeserver` when
    /// it can't be reached.
    pub async fn discover(server: &str) -> Result<ServerInfo> {
        let server = crate::client::normalize_homeserver(server)?;
        let server_name = crate::homeserver::server_name_of(&server);
        let software = async {
            match &server_name {
                Some(name) => crate::homeserver::lookup_quickly(name).await,
                None => None,
            }
        };
        let (info, software) =
            futures_util::future::join(Self::discover_sign_in(&server), software).await;
        let mut info = info?;
        info.server_name = server_name;
        info.software = software;
        Ok(info)
    }

    async fn discover_sign_in(server: &str) -> Result<ServerInfo> {
        let client = match Client::builder()
            .server_name_or_homeserver_url(server)
            .build()
            .await
        {
            Ok(client) => client,
            Err(error) => return Err(Self::discovery_failure(server, error).await),
        };
        let metadata = client.oauth().server_metadata().await.ok();
        let oauth = metadata.is_some();
        // Needs the device authorization grant and a rendezvous
        let (qr_login, qr_login_by_scanning) = match &metadata {
            Some(m) if m.grant_types_supported.contains(&GrantType::DeviceCode) => {
                Self::rendezvous(&client).await
            }
            _ => (false, false),
        };
        let login_types = match client.matrix_auth().get_login_types().await {
            Ok(response) => response.flows,
            Err(_) if oauth => Vec::new(),
            // Found through the .well-known, but the homeserver it names doesn't answer
            Err(_) if client.server().is_some() => return Err(Error::WellKnownInvalid),
            Err(error) => return Err(Error::Homeserver(error.to_string())),
        };
        let token_login = login_types.iter().any(|t| matches!(t, LoginType::Token(_)));
        let mut password = false;
        let mut sso = Vec::new();
        for login_type in login_types {
            match login_type {
                LoginType::Password(_) => password = true,
                // CAS servers redirect through the same SSO endpoints
                other if other.login_type() == "m.login.cas" => {
                    if sso.is_empty() {
                        sso.push(IdentityProvider {
                            id: None,
                            name: String::new(),
                            icon: None,
                        });
                    }
                }
                LoginType::Sso(sso_type) => {
                    if sso_type.identity_providers.is_empty() {
                        sso.push(IdentityProvider {
                            id: None,
                            name: String::new(),
                            icon: None,
                        });
                    }
                    sso.extend(sso_type.identity_providers.into_iter().map(|idp| {
                        IdentityProvider {
                            id: Some(idp.id),
                            name: idp.name,
                            icon: idp.icon.map(|icon| icon.to_string()),
                        }
                    }));
                }
                _ => {}
            }
        }
        Ok(ServerInfo {
            homeserver_url: client.homeserver().to_string(),
            // With next-generation auth the legacy flows only exist for compatibility
            password: password && !oauth,
            // SSO ends with a login token, so it needs token login too
            sso: if oauth || !token_login {
                Vec::new()
            } else {
                sso
            },
            oauth,
            qr_login,
            qr_login_by_scanning,
            server_name: None,
            software: None,
        })
    }

    /// Whether a device that isn't signed in can show a QR code, and whether it can scan one.
    /// MSC4108 has a flag; MSC4388 has an endpoint that says who may make a code.
    async fn rendezvous(client: &Client) -> (bool, bool) {
        let (features, msc4388) = futures_util::future::join(client.unstable_features(), async {
            client
                .send(discover_rendezvous::msc4388::Request::new())
                .with_request_config(RequestConfig::new().disable_retry())
                .await
        })
        .await;
        let msc4108 = features.is_ok_and(|f| f.contains(&FeatureFlag::from("org.matrix.msc4108")));
        match msc4388 {
            Ok(found) => (msc4108 || found.create_available, true),
            Err(_) => (msc4108, msc4108),
        }
    }

    /// Why building a client for the server failed: no answer at all, a site that isn't
    /// Matrix, or a Matrix server whose .well-known is broken.
    async fn discovery_failure(server: &str, error: matrix_sdk::ClientBuildError) -> Error {
        use matrix_sdk::RumaApiError;
        let verdict = match &error {
            matrix_sdk::ClientBuildError::AutoDiscovery(failure) => match failure.as_ref() {
                // The site answered the .well-known request with something that isn't one. A
                // Matrix server with a broken file still answers /versions, other sites don't.
                FromHttpResponseError::Deserialization(_) => {
                    Some(if answers_versions(server).await {
                        Error::WellKnownInvalid
                    } else {
                        Error::NotMatrix
                    })
                }
                FromHttpResponseError::Server(RumaApiError::MatrixError(e)) => {
                    is_not_matrix_status(e.status_code.as_u16()).then_some(Error::NotMatrix)
                }
                _ => None,
            },
            _ => None,
        };
        verdict.unwrap_or_else(|| error.into())
    }

    /// Whether and how the server lets people register. Fails when the server can't tell (only
    /// a refusal means registration is closed), like when it's rate limited.
    pub async fn sign_up_info(server: &str) -> Result<RegistrationInfo> {
        let server = crate::client::normalize_homeserver(server)?;
        let client = Client::builder()
            .server_name_or_homeserver_url(&server)
            .build()
            .await
            .map_err(|e| Error::Homeserver(e.to_string()))?;
        match client.send(register::v3::Request::new()).await {
            Ok(_) => Ok(RegistrationInfo {
                enabled: true,
                flows: Vec::new(),
                terms: Vec::new(),
            }),
            Err(error) if error.as_uiaa_response().is_some() => {
                Self::registration_info(client.homeserver().as_str()).await
            }
            Err(error)
                if matches!(
                    error.client_api_error_kind(),
                    Some(matrix_sdk::ruma::api::error::ErrorKind::Forbidden)
                ) =>
            {
                Ok(RegistrationInfo {
                    enabled: false,
                    flows: Vec::new(),
                    terms: Vec::new(),
                })
            }
            Err(error) => Err(error.into()),
        }
    }

    /// Creates an account and signs in. Completes the dummy and terms steps, and a
    /// registration-token step with `token`; steps the user has to do (captcha, email) make
    /// it fail. This is [`Self::register`] under the name the apps call it by.
    pub async fn create_account(
        server: &str,
        username: &str,
        password: &str,
        device_name: &str,
        token: Option<&str>,
        store: StoreConfig,
    ) -> Result<(Self, Session)> {
        Self::register(server, username, password, device_name, token, store).await
    }

    /// Starts an OAuth sign-in: open `url()` (in a popup) and pass the redirect to `finish`.
    /// `known_clients` maps homeserver URLs to client IDs this app registered there before
    /// (from earlier sessions' `oauthClientId`), so it isn't registered again every time.
    pub async fn start_oauth_login(
        server: &str,
        store: StoreConfig,
        redirect_uri: &str,
        app: AppInfo,
        create_account: bool,
        known_clients: HashMap<String, String>,
    ) -> Result<PendingLogin> {
        let server = crate::client::normalize_homeserver(server)?;
        let client = Self::build_client(&server, &store).await?;
        Self::enable_refresh_lock(&client).await?;
        let redirect = parse_url(redirect_uri)?;
        // Native apps receive the redirect on a loopback port that changes every time; servers
        // match such redirects to the registered URI ignoring the port (RFC 8252)
        let loopback = redirect.scheme() == "http"
            && matches!(
                redirect.host_str(),
                Some("127.0.0.1" | "[::1]" | "localhost")
            );
        let mut registered = redirect.clone();
        if loopback {
            let _ = registered.set_port(None);
        }
        // Mobile apps get the redirect on their own private-use scheme (`org.example:/callback`),
        // which is also a native redirect; only https redirects belong to web clients
        let application_type = if loopback || !matches!(redirect.scheme(), "http" | "https") {
            ApplicationType::Native
        } else {
            ApplicationType::Web
        };
        let mut registration = registration_data(
            &app,
            application_type,
            vec![OAuthGrantType::AuthorizationCode {
                redirect_uris: vec![registered],
            }],
        )?;
        let known: HashMap<Url, ClientId> = known_clients
            .into_iter()
            .filter_map(|(server, id)| Some((Url::parse(&server).ok()?, ClientId::new(id))))
            .collect();
        if !known.is_empty() {
            registration.static_registrations = Some(known);
        }
        use matrix_sdk::ruma::api::client::discovery::get_authorization_server_metadata::v1::Prompt;
        let oauth = client.oauth();
        let mut builder = oauth.login(redirect, None::<OwnedDeviceId>, Some(registration), None);
        if create_account {
            builder = builder.prompt(vec![Prompt::Create]);
        }
        let data = builder
            .build()
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?;
        Ok(PendingLogin {
            client,
            store,
            url: data.url.to_string(),
            kind: PendingKind::OAuth { state: data.state },
        })
    }

    /// Starts a legacy SSO sign-in with an optional identity provider.
    pub async fn start_sso_login(
        server: &str,
        store: StoreConfig,
        redirect_uri: &str,
        idp_id: Option<&str>,
    ) -> Result<PendingLogin> {
        let server = crate::client::normalize_homeserver(server)?;
        let client = Self::build_client(&server, &store).await?;
        let nonce = new_sso_nonce()?;
        let redirect_uri = redirect_with_nonce(redirect_uri, &nonce);
        let url = client
            .matrix_auth()
            .get_sso_login_url(&redirect_uri, idp_id)
            .await?;
        Ok(PendingLogin {
            client,
            store,
            url,
            kind: PendingKind::Sso { nonce },
        })
    }

    pub(crate) fn session_of(client: &Client) -> Result<Session> {
        if let Some(session) = client.oauth().full_session() {
            return Ok(Session {
                homeserver_url: client.homeserver().to_string(),
                user_id: session.user.meta.user_id.to_string(),
                device_id: session.user.meta.device_id.to_string(),
                access_token: session.user.tokens.access_token,
                refresh_token: session.user.tokens.refresh_token,
                oauth_client_id: Some(session.client_id.as_str().to_owned()),
            });
        }
        let session = client.matrix_auth().session().ok_or(Error::NotSignedIn)?;
        Ok(Session {
            homeserver_url: client.homeserver().to_string(),
            user_id: session.meta.user_id.to_string(),
            device_id: session.meta.device_id.to_string(),
            access_token: session.tokens.access_token,
            refresh_token: session.tokens.refresh_token,
            oauth_client_id: None,
        })
    }

    /// Reports refreshed tokens (to persist) and sessions the server stopped accepting.
    pub async fn watch_session(&self, mut on_event: impl FnMut(SessionEvent)) {
        let mut changes = self.sdk().subscribe_to_session_changes();
        // A soft logout only means the access token is stale, not that the session is gone: the
        // refresh token can still buy a new one, so try that before reporting the session as
        // invalid (which signs the user out and drops their local encryption store).
        //
        // `refreshed_token` is the access token such a refresh produced. If the server rejects
        // that one too, refreshing again would find a new token, fail again and loop: so one
        // rescue per token. Tokens refreshed by the SDK on its own give a token we didn't
        // rescue with, which allows the next soft logout to be rescued again.
        let mut refreshed_token: Option<String> = None;
        // The access token `Invalid`/`Superseded` was last reported for: the revalidation
        // below makes the SDK broadcast the same rejection again, and reporting it (and
        // re-checking) forever would spin — but only for that token. Once the session holds
        // a different token (adopted or refreshed since), its rejection must be reported
        // afresh, which a one-shot flag suppressed forever.
        let mut invalid_reported_for: Option<Option<String>> = None;
        // A proven rejected token found outside the broadcast (restore validation, or the
        // sync probe in `watch_sync_state`: the SDK does not broadcast a 403 refresh
        // rejection, #442) lands here: `token_rejected` is set and this channel wakes the
        // loop. The flag check at the top also covers a rejection proven before this
        // watcher subscribed.
        let mut fatal = self.token_fatal.subscribe();
        loop {
            use std::sync::atomic::Ordering;
            let current_token = self.session().ok().map(|session| session.access_token);
            if self.token_rejected.load(Ordering::SeqCst)
                && !invalid_already_reported(&invalid_reported_for, current_token.as_deref())
            {
                invalid_reported_for = Some(current_token.clone());
                if self.stored_tokens_differ() {
                    on_event(SessionEvent::Superseded);
                } else {
                    on_event(SessionEvent::Invalid { soft_logout: false });
                }
                continue;
            }
            let change = changes.recv();
            let rejection = fatal.recv();
            futures_util::pin_mut!(change, rejection);
            let change = match futures_util::future::select(change, rejection).await {
                futures_util::future::Either::Left((change, _)) => change,
                // Woken by a proven rejection (or a lagged notice; the flag decides):
                // loop back to the check above.
                futures_util::future::Either::Right(_) => continue,
            };
            match change {
                Ok(SessionChange::TokensRefreshed) => {
                    if let Ok(session) = self.session() {
                        if token_change_clears_invalid_report(
                            &invalid_reported_for,
                            Some(session.access_token.as_str()),
                        ) {
                            invalid_reported_for = None;
                        }
                        on_event(SessionEvent::Refreshed { session });
                    }
                }
                Ok(SessionChange::UnknownToken(data)) => {
                    let token = self.session().ok().map(|session| session.access_token);
                    if invalid_already_reported(&invalid_reported_for, token.as_deref()) {
                        continue;
                    }
                    // Another process refreshed and stored tokens this one never loaded: they
                    // are the only ones the server still accepts, and refreshing here with the
                    // rotated-out refresh token would end the session for both
                    if self.stored_tokens_differ() {
                        invalid_reported_for = Some(token.clone());
                        on_event(SessionEvent::Superseded);
                        continue;
                    }
                    if rescues_soft_logout(
                        data.soft_logout,
                        refreshed_token.as_deref(),
                        token.as_deref(),
                    ) {
                        tracing::debug!("soft logout: refreshing the access token first");
                        match self.sdk().refresh_access_token().await {
                            Ok(()) => {
                                let session = self.session().ok();
                                refreshed_token = session.as_ref().map(|s| s.access_token.clone());
                                if let Some(session) = session {
                                    on_event(SessionEvent::Refreshed { session });
                                }
                                continue;
                            }
                            Err(error) => {
                                tracing::debug!(
                                    %error,
                                    "soft logout: refreshing the access token failed"
                                );
                            }
                        }
                    }
                    // The event carries no token id, so a queued duplicate for the token a
                    // rescue just replaced looks exactly like the new token being rejected.
                    // Asking the server about the current token tells them apart; without
                    // this, that duplicate signs the user out and drops their store while
                    // holding a perfectly good session. Only a proven rejection is invalid:
                    // a network or server failure signs nobody out.
                    match self.sdk().whoami().await {
                        Ok(_) => {
                            if let Ok(session) = self.session() {
                                if token_change_clears_invalid_report(
                                    &invalid_reported_for,
                                    Some(session.access_token.as_str()),
                                ) {
                                    invalid_reported_for = None;
                                }
                                on_event(SessionEvent::Refreshed { session });
                            }
                        }
                        Err(error) if token_rejected(&error) => {
                            invalid_reported_for = Some(token.clone());
                            on_event(SessionEvent::Invalid {
                                soft_logout: data.soft_logout,
                            });
                        }
                        Err(error) => {
                            tracing::debug!(
                                %error,
                                "session check inconclusive; not reporting the session invalid"
                            );
                        }
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(missed)) => {
                    // Events were dropped, possibly a `TokensRefreshed` carrying the newest
                    // (rotated) tokens: re-read the current session so they still reach the
                    // app instead of vanishing with the missed events.
                    tracing::debug!(missed, "session events dropped; re-reading the session");
                    if let Ok(session) = self.session() {
                        if token_change_clears_invalid_report(
                            &invalid_reported_for,
                            Some(session.access_token.as_str()),
                        ) {
                            invalid_reported_for = None;
                        }
                        on_event(SessionEvent::Refreshed { session });
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    }

    /// Where the user manages their account on servers with next-generation auth.
    pub async fn account_management_url(&self) -> Option<String> {
        self.sdk()
            .oauth()
            .server_metadata()
            .await
            .ok()
            .and_then(|metadata| metadata.account_management_uri)
            .map(|url| url.to_string())
    }
}

impl PendingLogin {
    /// The page to open for signing in
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Completes the sign-in with the URL the server redirected back to.
    pub async fn finish(
        self,
        callback_url: &str,
        device_name: &str,
    ) -> Result<(MudrixClient, Session)> {
        let callback = parse_url(callback_url)?;
        let client = match self.kind {
            PendingKind::OAuth { .. } => {
                self.client
                    .oauth()
                    .finish_login(UrlOrQuery::Url(callback))
                    .await
                    .map_err(|e| Error::Sdk(e.to_string()))?;
                MudrixClient::signed_in(self.client, &self.store)?
            }
            PendingKind::Sso { nonce } => {
                let token = sso_callback_token(&callback, &nonce)?;
                self.client
                    .matrix_auth()
                    .login_token(&token)
                    .initial_device_display_name(device_name)
                    .request_refresh_token()
                    .await?;
                MudrixClient::from_sdk(self.client)
            }
        };
        let session = client.session()?;
        Ok((client, session))
    }

    /// Gives up on the sign-in (popup closed).
    pub async fn abort(self) {
        if let PendingKind::OAuth { state } = &self.kind {
            self.client.oauth().abort_login(state).await;
        }
    }
}

/// Our OAuth client registration, with the grant types a flow needs
pub(crate) fn registration_data(
    app: &AppInfo,
    application_type: ApplicationType,
    grant_types: Vec<OAuthGrantType>,
) -> Result<ClientRegistrationData> {
    let mut metadata = ClientMetadata::new(
        application_type,
        grant_types,
        Localized::new(parse_url(&app.client_uri)?, []),
    );
    metadata.client_name = Some(Localized::new(app.name.clone(), []));
    metadata.logo_uri = app
        .logo_uri
        .as_deref()
        .map(parse_url)
        .transpose()?
        .map(|u| Localized::new(u, []));
    metadata.policy_uri = app
        .policy_uri
        .as_deref()
        .map(parse_url)
        .transpose()?
        .map(|u| Localized::new(u, []));
    metadata.tos_uri = app
        .tos_uri
        .as_deref()
        .map(parse_url)
        .transpose()?
        .map(|u| Localized::new(u, []));
    Ok(ClientRegistrationData::new(
        Raw::new(&metadata).map_err(|e| Error::Sdk(e.to_string()))?,
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn wire(identifier: LoginIdentifier) -> serde_json::Value {
        serde_json::to_value(identifier.to_user_identifier().unwrap()).unwrap()
    }

    #[test]
    fn login_identifiers_become_matrix_identifiers() {
        assert_eq!(
            wire(LoginIdentifier::User {
                user: " @ash:x.org ".into()
            }),
            json!({ "type": "m.id.user", "user": "@ash:x.org" })
        );
        assert_eq!(
            wire(LoginIdentifier::Email {
                address: "a@b.org".into()
            }),
            json!({ "type": "m.id.thirdparty", "medium": "email", "address": "a@b.org" })
        );
        assert_eq!(
            wire(LoginIdentifier::Phone {
                number: "+49 (151) 234-567".into()
            }),
            json!({ "type": "m.id.thirdparty", "medium": "msisdn", "address": "49151234567" })
        );
    }

    #[test]
    fn empty_identifiers_are_refused() {
        for identifier in [
            LoginIdentifier::User { user: "  ".into() },
            LoginIdentifier::Email {
                address: String::new(),
            },
            LoginIdentifier::Phone {
                number: "+ -".into(),
            },
        ] {
            assert!(identifier.to_user_identifier().is_err(), "{identifier:?}");
        }
    }

    #[test]
    fn only_client_errors_mean_not_matrix() {
        for status in [400, 403, 404, 410] {
            assert!(is_not_matrix_status(status), "{status}");
        }
        for status in [200, 302, 408, 429, 500, 502, 503, 521] {
            assert!(!is_not_matrix_status(status), "{status}");
        }
    }

    #[test]
    fn only_a_soft_logout_with_an_untried_token_is_refreshed() {
        // A hard logout means the session is gone; refreshing can't bring it back.
        assert!(!rescues_soft_logout(false, None, Some("t1")));
        // A soft logout with a token nobody has rescued yet is worth one refresh.
        assert!(rescues_soft_logout(true, None, Some("t1")));
        // The token a refresh just bought is rejected again: refreshing doesn't help.
        assert!(!rescues_soft_logout(true, Some("t2"), Some("t2")));
        // The SDK refreshed on its own in the meantime, so rescue once more.
        assert!(rescues_soft_logout(true, Some("t2"), Some("t3")));
        // No session means no refresh token to spend.
        assert!(!rescues_soft_logout(true, None, None));
    }

    #[test]
    fn a_reported_rejection_suppresses_only_that_token() {
        // Nothing reported yet: the first rejection is always reported.
        assert!(!invalid_already_reported(&None, Some("t1")));
        assert!(!invalid_already_reported(&None, None));
        // The duplicate broadcast for the token already reported stays suppressed …
        let reported = Some(Some("t1".to_owned()));
        assert!(invalid_already_reported(&reported, Some("t1")));
        // … including while the session cannot be read (same incident, no spin) …
        assert!(invalid_already_reported(&reported, None));
        // … but a different token adopted/refreshed since is a new rejection to report:
        // this is the later rejection a one-shot flag suppressed forever.
        assert!(!invalid_already_reported(&reported, Some("t2")));
        // A report made without a readable session suppresses until a token change clears it.
        assert!(invalid_already_reported(&Some(None), Some("t2")));
        assert!(invalid_already_reported(&Some(None), None));
    }

    #[test]
    fn only_a_token_change_clears_a_reported_rejection() {
        let reported = Some(Some("t1".to_owned()));
        // Re-reading/refreshing to the very token reported changes nothing.
        assert!(!token_change_clears_invalid_report(&reported, Some("t1")));
        assert!(!token_change_clears_invalid_report(&reported, None));
        // A genuinely new token ends the suppression.
        assert!(token_change_clears_invalid_report(&reported, Some("t2")));
        // With nothing reported there is nothing to clear …
        assert!(!token_change_clears_invalid_report(&None, Some("t2")));
        // … and an unreadable-at-report-time token is cleared by any produced token.
        assert!(token_change_clears_invalid_report(&Some(None), Some("t2")));
        assert!(!token_change_clears_invalid_report(&Some(None), None));
    }

    fn matrix_error(
        status: u16,
        kind: matrix_sdk::ruma::api::error::ErrorKind,
    ) -> matrix_sdk::HttpError {
        use matrix_sdk::ruma::api::{
            client::uiaa::UiaaResponse,
            error::{Error, ErrorBody, FromHttpResponseError, StandardErrorBody},
        };
        use matrix_sdk::ruma::exports::http::StatusCode;
        matrix_sdk::HttpError::Api(Box::new(FromHttpResponseError::Server(
            UiaaResponse::MatrixError(Error::new(
                StatusCode::from_u16(status).unwrap(),
                ErrorBody::Standard(StandardErrorBody::new(
                    kind,
                    "Refresh token is unrecognized.".into(),
                )),
            )),
        )))
    }

    #[test]
    fn a_rejected_refresh_token_is_proven_rejection() {
        use matrix_sdk::ruma::api::error::{ErrorKind, UnknownTokenErrorData};
        use matrix_sdk::{HttpError, RefreshTokenError};
        let wrap = |http: HttpError| -> HttpError {
            HttpError::RefreshToken(RefreshTokenError::MatrixAuth(http.into()))
        };
        // #442's shape: the adopted access token is unknown (401), the refresh with the
        // stale file's refresh token is refused 403 M_FORBIDDEN.
        assert!(proven_token_rejection(&wrap(matrix_error(
            403,
            ErrorKind::Forbidden
        ))));
        assert!(proven_token_rejection(&wrap(matrix_error(
            401,
            ErrorKind::UnknownToken(UnknownTokenErrorData::default())
        ))));
        // A refresh that never got through (5xx here) proves nothing.
        assert!(!proven_token_rejection(&wrap(matrix_error(
            500,
            ErrorKind::Forbidden
        ))));
        // No refresh token at all: nothing can rescue this access token.
        assert!(proven_token_rejection(&HttpError::RefreshToken(
            RefreshTokenError::RefreshTokenRequired
        )));
        // Direct answers: 401 / M_UNKNOWN_TOKEN prove rejection; a plain 403 (a permission
        // refusal on some other request) does not.
        let direct = |status: u16, kind: ErrorKind| -> HttpError { matrix_error(status, kind) };
        assert!(proven_token_rejection(&direct(
            401,
            ErrorKind::UnknownToken(UnknownTokenErrorData::default())
        )));
        assert!(proven_token_rejection(&direct(401, ErrorKind::Forbidden)));
        assert!(!proven_token_rejection(&direct(403, ErrorKind::Forbidden)));
        assert!(!proven_token_rejection(&direct(
            404,
            ErrorKind::Unrecognized
        )));
    }

    #[test]
    fn identifiers_are_read_from_json() {
        let id: LoginIdentifier =
            serde_json::from_value(json!({ "type": "phone", "number": "123" })).unwrap();
        assert_eq!(
            id,
            LoginIdentifier::Phone {
                number: "123".into()
            }
        );
    }

    #[test]
    fn sso_redirects_carry_the_nonce_in_the_query() {
        assert_eq!(
            redirect_with_nonce("https://app.example/callback", "abc123"),
            "https://app.example/callback?nonce=abc123"
        );
        assert_eq!(
            redirect_with_nonce("https://app.example/callback?theme=dark", "abc123"),
            "https://app.example/callback?theme=dark&nonce=abc123"
        );
        assert_eq!(
            redirect_with_nonce("https://app.example/callback?", "abc123"),
            "https://app.example/callback?nonce=abc123"
        );
        assert_eq!(
            redirect_with_nonce("org.example:/callback#fragment", "abc123"),
            "org.example:/callback?nonce=abc123#fragment"
        );
        assert_eq!(
            redirect_with_nonce("org.example:/callback?x=1#fragment", "abc123"),
            "org.example:/callback?x=1&nonce=abc123#fragment"
        );
    }

    #[test]
    fn sso_callbacks_must_carry_the_started_logins_nonce() {
        let callback =
            |query: &str| parse_url(&format!("https://app.example/callback?{query}")).unwrap();
        for query in [
            "nonce=abc123&loginToken=token",
            "loginToken=token&nonce=abc123",
            "theme=dark&nonce=abc123&loginToken=token",
        ] {
            assert_eq!(
                sso_callback_token(&callback(query), "abc123").unwrap(),
                "token"
            );
        }
        assert!(sso_callback_token(&callback("loginToken=token"), "abc123").is_err());
        assert!(sso_callback_token(&callback("nonce=wrong&loginToken=token"), "abc123").is_err());
        assert!(sso_callback_token(&callback("nonce=abc123"), "abc123").is_err());
    }

    #[test]
    fn sso_nonces_are_random_hex() {
        let nonce = new_sso_nonce().unwrap();
        assert_eq!(nonce.len(), 32);
        assert!(nonce.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(nonce, new_sso_nonce().unwrap());
    }

    #[test]
    fn oauth_registration_includes_the_logo_without_changing_redirects_or_grants() {
        let app = AppInfo {
            name: "Mudrix".into(),
            client_uri: "https://github.com/kapsikkum/mudrix".into(),
            logo_uri: Some(
                "https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png"
                    .into(),
            ),
            policy_uri: None,
            tos_uri: None,
        };
        let redirect = parse_url("https://app.example/auth/callback").unwrap();
        let registration = registration_data(
            &app,
            ApplicationType::Web,
            vec![OAuthGrantType::AuthorizationCode {
                redirect_uris: vec![redirect],
            }],
        )
        .unwrap();
        let metadata: serde_json::Value =
            serde_json::from_str(registration.metadata.json().get()).unwrap();
        assert_eq!(metadata["client_name"], json!("Mudrix"));
        assert_eq!(
            metadata["client_uri"],
            json!("https://github.com/kapsikkum/mudrix")
        );
        assert_eq!(
            metadata["logo_uri"],
            json!("https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png")
        );
        assert_eq!(
            metadata["redirect_uris"],
            json!(["https://app.example/auth/callback"])
        );
        assert_eq!(metadata["application_type"], json!("web"));
        assert_eq!(metadata["token_endpoint_auth_method"], json!("none"));
        assert_eq!(
            metadata["grant_types"],
            json!(["authorization_code", "refresh_token"])
        );
        assert!(registration.static_registrations.is_none());
    }

    #[test]
    fn oauth_registration_omits_an_absent_logo_and_rejects_a_bad_logo_url() {
        let mut app = AppInfo {
            name: "Mudrix".into(),
            client_uri: "https://github.com/kapsikkum/mudrix".into(),
            logo_uri: None,
            policy_uri: None,
            tos_uri: None,
        };
        let registration = registration_data(
            &app,
            ApplicationType::Native,
            vec![OAuthGrantType::DeviceCode],
        )
        .unwrap();
        let metadata: serde_json::Value =
            serde_json::from_str(registration.metadata.json().get()).unwrap();
        assert!(metadata.get("logo_uri").is_none());

        app.logo_uri = Some("not a url".into());
        assert!(matches!(
            registration_data(
                &app,
                ApplicationType::Native,
                vec![OAuthGrantType::DeviceCode],
            ),
            Err(Error::InvalidId(_))
        ));
    }

    /// A homeserver with OAuth sign-in: `msc4108` in its flags, and what the MSC4388 endpoint says
    #[cfg(not(target_arch = "wasm32"))]
    async fn qr_support(msc4108: bool, can_create: Option<bool>) -> (bool, bool) {
        let url = crate::catch_up::tests::serve_with(move |request| {
            let line = request.lines().next().unwrap_or_default();
            if line.contains("/io.element.msc4388/rendezvous") {
                return match can_create {
                    Some(available) => json!({ "create_available": available }),
                    None => json!({ "errcode": "M_UNRECOGNIZED" }),
                };
            }
            if line.contains("/auth_metadata") {
                return json!({
                    "issuer": "https://auth.example/",
                    "authorization_endpoint": "https://auth.example/authorize",
                    "token_endpoint": "https://auth.example/token",
                    "registration_endpoint": "https://auth.example/registration",
                    "revocation_endpoint": "https://auth.example/revoke",
                    "device_authorization_endpoint": "https://auth.example/device",
                    "response_types_supported": ["code"],
                    "response_modes_supported": ["query", "fragment"],
                    "grant_types_supported": [
                        "authorization_code",
                        "refresh_token",
                        "urn:ietf:params:oauth:grant-type:device_code",
                    ],
                    "code_challenge_methods_supported": ["S256"],
                });
            }
            json!({
                "versions": ["v1.15"],
                "unstable_features": { "org.matrix.msc4108": msc4108 },
                "flows": [],
            })
        });
        let info = MudrixClient::discover_sign_in(&url).await.unwrap();
        assert!(info.oauth);
        (info.qr_login, info.qr_login_by_scanning)
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn either_rendezvous_offers_qr_sign_in() {
        assert_eq!(qr_support(false, None).await, (false, false));
        assert_eq!(qr_support(true, None).await, (true, true));
        assert_eq!(qr_support(false, Some(true)).await, (true, true));
        // Only signed-in devices may make a code, so the new device has to scan theirs
        assert_eq!(qr_support(false, Some(false)).await, (false, true));
        assert_eq!(qr_support(true, Some(false)).await, (true, true));
    }
}
