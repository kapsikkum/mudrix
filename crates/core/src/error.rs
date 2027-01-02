use matrix_sdk::ruma::api::error::ErrorKind;
use serde::Serialize;

/// Errors the core reports to apps. `code` is stable so UIs can show translated messages.
#[derive(Debug, thiserror::Error, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum Error {
    #[error("couldn't reach a homeserver: {0}")]
    Homeserver(String),
    /// The server's `.well-known/matrix/client` is broken or names an unreachable homeserver
    #[error("the server's .well-known configuration is invalid")]
    WellKnownInvalid,
    #[error("wrong username or password")]
    InvalidCredentials,
    #[error("not signed in")]
    NotSignedIn,
    #[error("sync hasn't been started")]
    SyncNotStarted,
    #[error("unknown room {0}")]
    UnknownRoom(String),
    /// The address answers, but it is not a Matrix server (an ordinary website)
    #[error("this isn't a Matrix server")]
    NotMatrix,
    #[error("invalid identifier: {0}")]
    InvalidId(String),
    #[error("the server needs the account password to confirm this")]
    PasswordRequired,
    #[error("call failed: {0}")]
    Call(String),
    /// The homeserver refused, with a Matrix error code like `M_FORBIDDEN` or `M_LIMIT_EXCEEDED`
    #[error("{message}")]
    Matrix { errcode: String, message: String },
    /// A soundboard clip was refused: unsupported type, too large, too long, or a bad shortcode
    #[error("invalid soundboard sound: {0}")]
    InvalidSound(String),
    /// The app cancelled the call (a media download)
    #[error("cancelled")]
    Cancelled,
    /// A restored session's crypto store is gone from the device. Restoring over a new, empty
    /// one would create another Olm account and publish its keys over the session's own.
    #[error("this device's encryption data is missing")]
    StoreMissing,
    /// The key backup can't be read on this device: there is none, or its key isn't here yet
    #[error("this device has no key backup it can read")]
    NoKeyBackup,
    /// The pasted link doesn't fit the chosen widget
    #[error("this link can't be used for this widget")]
    InvalidWidgetLink,
    /// The room has no other member, several, or not the one asked for
    #[error("name one person from this room")]
    DmPersonNeeded,
    #[error("the recovery key or passphrase is wrong")]
    WrongRecoveryKey,
    /// Another admin, or another of the user's devices, is upgrading the space right now
    #[error("this space is being upgraded right now")]
    SpaceUpgradeRunning,
    #[error("this space was already upgraded")]
    SpaceAlreadyUpgraded,
    /// The homeserver lacks the feature (an unstable MSC it hasn't switched on, an endpoint it
    /// doesn't know); the text names it
    #[error("the homeserver doesn't support {0}")]
    UnsupportedByServer(String),
    /// Not possible on this platform (the browser) or in this room
    #[error("{0}")]
    Unsupported(String),
    /// Couldn't reach the server or the request timed out
    #[error("{0}")]
    Network(String),
    #[error("{0}")]
    Sdk(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// The homeserver's own explanation (its `error` field), as other clients show it
fn matrix_error(api: Option<&matrix_sdk::ruma::api::error::Error>, fallback: String) -> Error {
    use matrix_sdk::ruma::api::error::{ErrorBody, StandardErrorBody};
    match api.map(|e| &e.body) {
        Some(ErrorBody::Standard(StandardErrorBody { kind, message, .. })) => {
            let errcode = kind.errcode().to_string();
            Error::Matrix {
                message: if message.trim().is_empty() {
                    errcode.clone()
                } else {
                    message.clone()
                },
                errcode,
            }
        }
        _ => Error::Sdk(fallback),
    }
}

fn http_error(error: &matrix_sdk::HttpError) -> Error {
    let api = error.as_client_api_error();
    if let Some(matrix_sdk::ruma::api::error::ErrorBody::Standard(
        matrix_sdk::ruma::api::error::StandardErrorBody { kind, message, .. },
    )) = api.map(|e| &e.body)
    {
        let errcode = kind.errcode().to_string();
        return Error::Matrix {
            message: if message.trim().is_empty() {
                errcode.clone()
            } else {
                message.clone()
            },
            errcode,
        };
    }
    if matches!(error, matrix_sdk::HttpError::Reqwest(_))
        || api.is_some_and(|e| e.status_code.is_server_error())
    {
        return Error::Network(error.to_string());
    }
    Error::Sdk(error.to_string())
}

impl From<matrix_sdk::Error> for Error {
    fn from(error: matrix_sdk::Error) -> Self {
        match error {
            matrix_sdk::Error::Http(http) => http_error(&http),
            other => matrix_error(other.as_client_api_error(), other.to_string()),
        }
    }
}

impl Error {
    /// A refused sign-in means wrong credentials
    pub(crate) fn from_login(error: matrix_sdk::Error) -> Self {
        if matches!(error.client_api_error_kind(), Some(ErrorKind::Forbidden)) {
            Error::InvalidCredentials
        } else {
            error.into()
        }
    }
}

impl From<matrix_sdk::ClientBuildError> for Error {
    fn from(error: matrix_sdk::ClientBuildError) -> Self {
        Error::Homeserver(error.to_string())
    }
}

impl From<matrix_sdk::HttpError> for Error {
    fn from(error: matrix_sdk::HttpError) -> Self {
        http_error(&error)
    }
}

impl From<matrix_sdk_ui::timeline::Error> for Error {
    fn from(error: matrix_sdk_ui::timeline::Error) -> Self {
        use matrix_sdk::send_queue::RoomSendQueueError;
        match error {
            matrix_sdk_ui::timeline::Error::Sdk(error) => Error::from(error),
            matrix_sdk_ui::timeline::Error::SendQueueError(RoomSendQueueError::RoomNotJoined) => {
                Error::Matrix {
                    errcode: "M_FORBIDDEN".to_owned(),
                    message: "the room isn't in the joined state".to_owned(),
                }
            }
            other => Error::Sdk(other.to_string()),
        }
    }
}

impl From<matrix_sdk_ui::room_list_service::Error> for Error {
    fn from(error: matrix_sdk_ui::room_list_service::Error) -> Self {
        Error::Sdk(error.to_string())
    }
}

impl From<matrix_sdk_ui::sync_service::Error> for Error {
    fn from(error: matrix_sdk_ui::sync_service::Error) -> Self {
        Error::Sdk(error.to_string())
    }
}

impl From<matrix_sdk::encryption::recovery::RecoveryError> for Error {
    fn from(error: matrix_sdk::encryption::recovery::RecoveryError) -> Self {
        use matrix_sdk::encryption::{recovery::RecoveryError, secret_storage::SecretStorageError};
        match error {
            RecoveryError::SecretStorage(SecretStorageError::SecretStorageKey(_)) => {
                Error::WrongRecoveryKey
            }
            RecoveryError::Sdk(error) => error.into(),
            other => Error::Sdk(other.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::RpcError;
    use matrix_sdk::ruma::api::client::uiaa::UiaaResponse;
    use matrix_sdk::ruma::api::error::{
        Error as RumaError, ErrorBody, FromHttpResponseError, StandardErrorBody,
    };
    use matrix_sdk::HttpError;
    use reqwest::StatusCode;

    #[test]
    fn maps_matrix_forbidden_error() {
        let api = RumaError::new(
            StatusCode::FORBIDDEN,
            ErrorBody::Standard(StandardErrorBody::new(
                ErrorKind::Forbidden,
                "Auth check failed: sender does not have enough power to invite".into(),
            )),
        );
        let http_err = HttpError::Api(Box::new(FromHttpResponseError::Server(
            UiaaResponse::MatrixError(api),
        )));
        let err = Error::from(http_err);
        let rpc = RpcError::from(err);
        assert_eq!(rpc.code, "matrix");
        assert_eq!(rpc.errcode.as_deref(), Some("M_FORBIDDEN"));
        assert!(rpc.message.contains("enough power to invite"));
    }

    #[test]
    fn maps_5xx_non_standard_body_to_network() {
        let bytes = b"<html>502 Bad Gateway</html>".to_vec();
        let deserialization_error =
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap_err();
        let api = RumaError::new(
            StatusCode::BAD_GATEWAY,
            ErrorBody::NotJson {
                bytes: bytes.into(),
                deserialization_error: deserialization_error.into(),
            },
        );
        let http_err = HttpError::Api(Box::new(FromHttpResponseError::Server(
            UiaaResponse::MatrixError(api),
        )));
        let err = Error::from(http_err);
        let rpc = RpcError::from(err);
        assert_eq!(rpc.code, "network");
        assert_eq!(rpc.errcode, None);
    }
}
