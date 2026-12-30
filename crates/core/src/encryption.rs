use std::{collections::BTreeMap, sync::Mutex};

use futures_util::{pin_mut, stream, StreamExt};
use matrix_sdk::{
    encryption::{
        recovery::{RecoveryError, RecoveryState},
        verification::{
            CancelInfo, SasState, SasVerification, Verification, VerificationRequest,
            VerificationRequestState,
        },
        VerificationState,
    },
    ruma::{
        events::{
            key::verification::request::ToDeviceKeyVerificationRequestEvent,
            room::message::{MessageType, OriginalSyncRoomMessageEvent},
        },
        OwnedDeviceId,
    },
    Client,
};
use serde::Serialize;

use crate::{Error, MudrixClient, Result};

/// The account's end-to-end encryption setup, as far as the UI needs it
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct EncryptionStatus {
    /// `enabled` once a recovery key protects the keys; `incomplete` if it needs repairing
    pub recovery: String,
    /// Whether this device is verified (trusted by the account's other devices)
    pub device_verified: bool,
    pub backup_enabled: bool,
    /// This device holds all three cross-signing private keys
    pub cross_signing_complete: bool,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub device_id: String,
    pub display_name: Option<String>,
    pub last_seen_ip: Option<String>,
    pub last_seen_ts: Option<u64>,
    pub is_current: bool,
    pub is_verified: bool,
    /// Signed by the account's cross-signing identity (trusted by the owner)
    pub cross_signed_by_owner: bool,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct VerificationEmoji {
    pub symbol: String,
    pub description: String,
}

/// Where a verification stands, flattened from the request and SAS state machines
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum VerificationStatus {
    /// Waiting for the other side to accept the request
    Requested,
    /// The other side asked to verify; call `accept()`
    #[serde(rename_all = "camelCase")]
    Incoming {
        other_user: String,
        is_self: bool,
    },
    /// Both sides are ready; the initiator calls `startSas()`
    Ready,
    /// The other side started comparing emojis; call `acceptSas()`
    SasIncoming,
    /// Comparing is being set up
    SasStarted,
    /// Compare these with the other device, then `confirm()` or `mismatch()`
    Emojis {
        emojis: Vec<VerificationEmoji>,
        decimals: [u16; 3],
    },
    /// Confirmed here, waiting for the other device
    Confirmed,
    Done,
    #[serde(rename_all = "camelCase")]
    Cancelled {
        /// The Matrix code: `m.user`, `m.timeout`, `m.key_mismatch`, ...
        code: String,
        reason: String,
        by_us: bool,
    },
}

/// Whether the `keys` the server publishes for a device (`ed25519:<id>` and `curve25519:<id>`
/// to the base64 key) differ from the local ones. A device the server has no keys for (not
/// listed, or listed without keys) is no mismatch; one with keys that lacks one of the two, or
/// holds another, is.
fn published_keys_differ(
    published: Option<&BTreeMap<String, String>>,
    device_id: &str,
    ed25519: &str,
    curve25519: &str,
) -> bool {
    let Some(published) = published.filter(|keys| !keys.is_empty()) else {
        return false;
    };
    let same = |algorithm: &str, local: &str| {
        published
            .get(&format!("{algorithm}:{device_id}"))
            .is_some_and(|key| key == local)
    };
    !(same("ed25519", ed25519) && same("curve25519", curve25519))
}

fn recovery_name(state: RecoveryState) -> &'static str {
    match state {
        RecoveryState::Enabled => "enabled",
        RecoveryState::Disabled => "disabled",
        RecoveryState::Incomplete => "incomplete",
        _ => "unknown",
    }
}

async fn status_of(client: &Client) -> EncryptionStatus {
    let encryption = client.encryption();
    EncryptionStatus {
        recovery: recovery_name(encryption.recovery().state()).to_owned(),
        device_verified: matches!(
            encryption.verification_state().get(),
            VerificationState::Verified
        ),
        backup_enabled: encryption.backups().are_enabled().await,
        cross_signing_complete: encryption
            .cross_signing_status()
            .await
            .is_some_and(|s| s.is_complete()),
    }
}

/// One verification (of this device, or another device/user), driven by the UI
pub struct VerificationFlow {
    request: VerificationRequest,
    sas: Mutex<Option<SasVerification>>,
}

fn cancelled(info: &CancelInfo) -> VerificationStatus {
    let (code, by_us) = (info.cancel_code().as_str(), info.cancelled_by_us());
    tracing::warn!(code, by_us, "verification cancelled: {}", info.reason());
    VerificationStatus::Cancelled {
        code: code.to_owned(),
        reason: info.reason().to_owned(),
        by_us,
    }
}

fn can_confirm(state: &SasState) -> bool {
    matches!(state, SasState::KeysExchanged { .. })
}

fn sas_status(_sas: &SasVerification, state: SasState) -> VerificationStatus {
    match state {
        // The other side proposed the comparison and it's ours to accept. This doesn't follow
        // who sent the request: when both sides start (Element does), theirs can replace ours
        SasState::Started { .. } => VerificationStatus::SasIncoming,
        SasState::Created { .. } | SasState::Accepted { .. } => VerificationStatus::SasStarted,
        SasState::KeysExchanged { emojis, decimals } => VerificationStatus::Emojis {
            emojis: emojis
                .map(|e| {
                    e.emojis
                        .iter()
                        .map(|emoji| VerificationEmoji {
                            symbol: emoji.symbol.to_owned(),
                            description: emoji.description.to_owned(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            decimals: [decimals.0, decimals.1, decimals.2],
        },
        SasState::Confirmed => VerificationStatus::Confirmed,
        SasState::Done { .. } => VerificationStatus::Done,
        SasState::Cancelled(info) => cancelled(&info),
    }
}

impl VerificationFlow {
    pub(crate) fn from_request(request: VerificationRequest) -> Self {
        Self::new(request)
    }

    fn new(request: VerificationRequest) -> Self {
        Self {
            request,
            sas: Mutex::new(None),
        }
    }

    pub fn other_user_id(&self) -> String {
        self.request.other_user_id().to_string()
    }

    pub fn is_self_verification(&self) -> bool {
        self.request.is_self_verification()
    }

    /// Reports every step until the verification is done or cancelled.
    pub async fn watch(&self, mut on_change: impl FnMut(VerificationStatus)) {
        let changes = self.request.changes();
        pin_mut!(changes);
        let mut current = self.request.state();
        loop {
            match current {
                VerificationRequestState::Created { .. } => {
                    on_change(VerificationStatus::Requested)
                }
                VerificationRequestState::Requested { .. } => {
                    on_change(VerificationStatus::Incoming {
                        other_user: self.request.other_user_id().to_string(),
                        is_self: self.request.is_self_verification(),
                    })
                }
                VerificationRequestState::Ready { .. } => on_change(VerificationStatus::Ready),
                VerificationRequestState::Transitioned { verification } => {
                    let Verification::SasV1(mut sas) = verification else {
                        return;
                    };
                    // When both sides start comparing emojis at once, the crypto layer keeps one
                    // side's verification and replaces the other, so follow the request too
                    enum Step {
                        Sas(SasState),
                        Request(VerificationRequestState),
                    }
                    loop {
                        *self.sas.lock().unwrap() = Some(sas.clone());
                        on_change(sas_status(&sas, sas.state()));
                        let replaced = {
                            let steps = stream::select(
                                sas.changes().map(Step::Sas),
                                changes.as_mut().map(Step::Request),
                            );
                            pin_mut!(steps);
                            loop {
                                match steps.next().await {
                                    Some(Step::Sas(state)) => {
                                        let done = matches!(
                                            state,
                                            SasState::Done { .. } | SasState::Cancelled(_)
                                        );
                                        on_change(sas_status(&sas, state));
                                        if done {
                                            return;
                                        }
                                    }
                                    Some(Step::Request(
                                        VerificationRequestState::Transitioned {
                                            verification: Verification::SasV1(next),
                                        },
                                    )) => break next,
                                    Some(Step::Request(VerificationRequestState::Cancelled(
                                        info,
                                    ))) => {
                                        on_change(cancelled(&info));
                                        return;
                                    }
                                    Some(Step::Request(_)) => {}
                                    None => return,
                                }
                            }
                        };
                        sas = replaced;
                    }
                }
                VerificationRequestState::Done => {
                    on_change(VerificationStatus::Done);
                    return;
                }
                VerificationRequestState::Cancelled(info) => {
                    on_change(cancelled(&info));
                    return;
                }
            }
            match changes.next().await {
                Some(state) => current = state,
                None => return,
            }
        }
    }

    pub async fn accept(&self) -> Result<()> {
        Ok(self.request.accept().await?)
    }

    /// Starts comparing emojis (by the side that sent the request, once it's ready).
    pub async fn start_sas(&self) -> Result<()> {
        self.request
            .start_sas()
            .await?
            .ok_or_else(|| Error::Sdk("emoji verification unavailable".into()))?;
        Ok(())
    }

    /// The emoji verification in progress. The request is asked first: when both sides start,
    /// the other side's can replace ours while our start is still being sent
    fn sas(&self) -> Result<SasVerification> {
        if let VerificationRequestState::Transitioned {
            verification: Verification::SasV1(sas),
        } = self.request.state()
        {
            return Ok(sas);
        }
        self.sas
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| Error::Sdk("no emoji verification in progress".into()))
    }

    pub async fn accept_sas(&self) -> Result<()> {
        Ok(self.sas()?.accept().await?)
    }

    /// The emojis or numbers match. The SDK ignores a confirmation before the keys were
    /// exchanged, so refuse it here instead of reporting a success that did nothing.
    pub async fn confirm(&self) -> Result<()> {
        let sas = self.sas()?;
        if !can_confirm(&sas.state()) {
            return Err(Error::Sdk("there is nothing to confirm yet".into()));
        }
        Ok(sas.confirm().await?)
    }

    /// The emojis don't match: cancels, as someone may be intercepting.
    pub async fn mismatch(&self) -> Result<()> {
        Ok(self.sas()?.mismatch().await?)
    }

    pub async fn cancel(&self) -> Result<()> {
        if let Ok(sas) = self.sas() {
            return Ok(sas.cancel().await?);
        }
        Ok(self.request.cancel().await?)
    }
}

impl MudrixClient {
    pub async fn encryption_status(&self) -> EncryptionStatus {
        status_of(self.sdk()).await
    }

    /// Whether the keys the server publishes for this session differ from the ones in its own
    /// crypto store. Asks the server directly (the SDK would reject such an update and keep
    /// quiet), so other devices refuse to verify this session while this is true. A server
    /// without device keys for it, as before the first upload, is no mismatch; a failed request
    /// is an error.
    pub async fn session_keys_mismatch(&self) -> Result<bool> {
        use matrix_sdk::ruma::api::client::keys::get_keys::v3::Request;
        let client = self.sdk();
        let user_id = client.user_id().ok_or(Error::NotSignedIn)?.to_owned();
        let device_id = client.device_id().ok_or(Error::NotSignedIn)?.to_owned();
        let encryption = client.encryption();
        let (Some(ed25519), Some(curve25519)) = (
            encryption.ed25519_key().await,
            encryption.curve25519_key().await,
        ) else {
            return Err(Error::Sdk(
                "this session's encryption isn't set up".to_owned(),
            ));
        };

        let mut request = Request::new();
        request
            .device_keys
            .insert(user_id.clone(), vec![device_id.clone()]);
        let mut response = client.send(request).await?;
        let keys = response
            .device_keys
            .remove(&user_id)
            .and_then(|mut devices| devices.remove(&device_id))
            .map(|raw| raw.get_field::<BTreeMap<String, String>>("keys"))
            .transpose()
            .map_err(|e| Error::Sdk(format!("unreadable device keys: {e}")))?
            .map(Option::unwrap_or_default);
        let mismatch = published_keys_differ(
            keys.as_ref(),
            device_id.as_str(),
            &ed25519,
            &curve25519.to_base64(),
        );
        if mismatch {
            tracing::warn!(%device_id, "the server publishes other keys for this session than its crypto store holds");
        }
        Ok(mismatch)
    }

    /// Makes sure signing out loses no messages: the recovery key opens the account's stored
    /// keys, those keys fit the key backup on the server, and every room key of this session is
    /// in that backup. Waits for the upload. Fails with `wrongRecoveryKey`, or with
    /// `noKeyBackup` when the account keeps no backup that the recovery key can open.
    ///
    /// Reads only where it can. [`Self::recover`] would also sign this session's keys, which the
    /// session this is for (see [`Self::session_keys_mismatch`]) must not publish.
    pub async fn check_recovery_key(&self, recovery_key: &str) -> Result<()> {
        use matrix_sdk::ruma::{
            api::client::backup::get_latest_backup_info::v3::Request,
            events::secret::request::SecretName,
        };
        use matrix_sdk_base::crypto::{
            store::types::BackupDecryptionKey, types::RoomKeyBackupInfo,
        };

        let encryption = self.sdk().encryption();
        let store = encryption
            .secret_storage()
            .open_secret_store(recovery_key.trim())
            .await
            .map_err(RecoveryError::from)?;
        // The new session is verified with this one
        let identity = store
            .get_secret(SecretName::CrossSigningSelfSigningKey)
            .await
            .map_err(RecoveryError::from)?;
        let backup_key = store
            .get_secret(SecretName::RecoveryKey)
            .await
            .map_err(RecoveryError::from)?
            .and_then(|key| BackupDecryptionKey::from_base64(&key).ok());
        let (Some(_), Some(backup_key)) = (identity, backup_key) else {
            return Err(Error::NoKeyBackup);
        };
        let latest = match self.sdk().send(Request::new()).await {
            Ok(latest) => latest,
            Err(error)
                if error
                    .as_client_api_error()
                    .is_some_and(|e| e.status_code == 404) =>
            {
                return Err(Error::NoKeyBackup)
            }
            Err(error) => return Err(error.into()),
        };
        let info: RoomKeyBackupInfo = latest
            .algorithm
            .deserialize_as_unchecked()
            .map_err(|e| Error::Sdk(format!("unreadable key backup: {e}")))?;
        if !backup_key.backup_key_matches(&info) {
            return Err(Error::NoKeyBackup);
        }

        let backups = encryption.backups();
        if !backups.are_enabled().await {
            // Only importing the keys turns the backup on
            self.recover(recovery_key).await?;
            if !backups.are_enabled().await {
                return Err(Error::NoKeyBackup);
            }
        }
        backups
            .wait_for_steady_state()
            .await
            .map_err(|e| Error::Sdk(e.to_string()))
    }

    /// Reports the encryption status now and whenever recovery or verification changes.
    pub async fn watch_encryption_status(&self, mut on_change: impl FnMut(EncryptionStatus)) {
        let client = self.sdk().clone();
        let encryption = client.encryption();
        let changes = stream::select(
            encryption.recovery().state_stream().map(|_| ()),
            encryption.verification_state().map(|_| ()),
        );
        pin_mut!(changes);
        let mut last = status_of(&client).await;
        on_change(last.clone());
        while changes.next().await.is_some() {
            let status = status_of(&client).await;
            if status != last {
                last = status.clone();
                on_change(status);
            }
        }
    }

    /// Protects the encryption keys with a new recovery key, which is returned to show once.
    pub async fn enable_recovery(&self) -> Result<String> {
        self.require_identity_keys().await?;
        Ok(self
            .sdk()
            .encryption()
            .recovery()
            .enable()
            .wait_for_backups_to_upload()
            .await?)
    }

    /// Replaces the recovery key (when the old one is lost but this device still has the keys).
    pub async fn reset_recovery_key(&self) -> Result<String> {
        self.require_identity_keys().await?;
        Ok(self.sdk().encryption().recovery().reset_key().await?)
    }

    // A recovery key made without them stores only the message backup and can never verify
    // another device
    async fn require_identity_keys(&self) -> Result<()> {
        let complete = self
            .sdk()
            .encryption()
            .cross_signing_status()
            .await
            .is_some_and(|status| status.is_complete());
        if complete {
            Ok(())
        } else {
            Err(Error::Sdk(
                "this device doesn't hold the account's identity keys".into(),
            ))
        }
    }

    /// Unlocks the account's keys on this device with the recovery key, which also verifies it.
    pub async fn recover(&self, recovery_key: &str) -> Result<()> {
        Ok(self
            .sdk()
            .encryption()
            .recovery()
            .recover(recovery_key.trim())
            .await?)
    }

    /// Asks the account's other devices to verify this one.
    pub async fn request_self_verification(&self) -> Result<VerificationFlow> {
        let user_id = self.sdk().user_id().ok_or(Error::NotSignedIn)?.to_owned();
        let identity = self
            .sdk()
            .encryption()
            .get_user_identity(&user_id)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?
            .ok_or_else(|| Error::Sdk("this account has no cross-signing identity yet".into()))?;
        Ok(VerificationFlow::new(
            identity
                .request_verification()
                .await
                .map_err(|e| Error::Sdk(e.to_string()))?,
        ))
    }

    /// Hands every verification request that arrives (from other devices or users, sent to
    /// this device or in a room) to `on_request`.
    pub async fn watch_verification_requests(&self, mut on_request: impl FnMut(VerificationFlow)) {
        let (sender, mut receiver) = futures_channel::mpsc::unbounded();
        let to_device = sender.clone();
        let handle = self.sdk().add_event_handler(
            move |event: ToDeviceKeyVerificationRequestEvent, client: Client| {
                let sender = to_device.clone();
                async move {
                    let request = client
                        .encryption()
                        .get_verification_request(&event.sender, &event.content.transaction_id)
                        .await;
                    if let Some(request) = request {
                        let _ = sender.unbounded_send(request);
                    }
                }
            },
        );
        let _guard = self.sdk().event_handler_drop_guard(handle);
        // Verifying another person happens in a room (usually the DM); the crypto layer only
        // keeps requests that are recent enough to answer
        let in_room = self.sdk().add_event_handler(
            move |event: OriginalSyncRoomMessageEvent, client: Client| {
                let sender = sender.clone();
                async move {
                    let MessageType::VerificationRequest(content) = &event.content.msgtype else {
                        return;
                    };
                    let own = client.user_id();
                    if own != Some(content.to.as_ref()) || own == Some(event.sender.as_ref()) {
                        return;
                    }
                    let request = client
                        .encryption()
                        .get_verification_request(&event.sender, &event.event_id)
                        .await;
                    if let Some(request) = request {
                        let _ = sender.unbounded_send(request);
                    }
                }
            },
        );
        let _in_room_guard = self.sdk().event_handler_drop_guard(in_room);
        while let Some(request) = receiver.next().await {
            on_request(VerificationFlow::new(request));
        }
    }

    /// The account's signed-in devices, this one first.
    pub async fn devices(&self) -> Result<Vec<DeviceInfo>> {
        let client = self.sdk();
        let own_user = client.user_id().ok_or(Error::NotSignedIn)?.to_owned();
        let own_device = client.device_id().map(ToOwned::to_owned);
        // The SDK always trusts its own device locally, so this device counts as verified only
        // once the account's cross-signing identity vouches for it
        let this_verified = matches!(
            client.encryption().verification_state().get(),
            VerificationState::Verified
        );
        let mut devices = Vec::new();
        for device in client.devices().await?.devices {
            let crypto = client
                .encryption()
                .get_device(&own_user, &device.device_id)
                .await
                .ok()
                .flatten();
            let is_current = Some(&device.device_id) == own_device.as_ref();
            devices.push(DeviceInfo {
                is_current,
                is_verified: if is_current {
                    this_verified
                } else {
                    crypto
                        .as_ref()
                        .is_some_and(|d| d.is_locally_trusted() || d.is_cross_signed_by_owner())
                },
                cross_signed_by_owner: crypto.is_some_and(|d| d.is_cross_signed_by_owner()),
                device_id: device.device_id.to_string(),
                display_name: device.display_name,
                last_seen_ip: device.last_seen_ip,
                last_seen_ts: device.last_seen_ts.map(|ts| u64::from(ts.0)),
            });
        }
        devices.sort_by_key(|d| (!d.is_current, std::cmp::Reverse(d.last_seen_ts)));
        Ok(devices)
    }

    pub async fn rename_device(&self, device_id: &str, name: &str) -> Result<()> {
        let device_id: OwnedDeviceId = device_id.into();
        self.sdk().rename_device(&device_id, name).await?;
        Ok(())
    }

    /// Names this device `name` unless it already has a name of its own: servers that sign in
    /// through OAuth name it after whatever user agent they saw, or "Unknown Device".
    pub async fn ensure_device_name(&self, name: &str) -> Result<()> {
        let client = self.sdk();
        let Some(own) = client.device_id().map(ToOwned::to_owned) else {
            return Ok(());
        };
        let current = client
            .devices()
            .await?
            .devices
            .into_iter()
            .find(|d| d.device_id == own)
            .and_then(|d| d.display_name);
        if current
            .as_deref()
            .is_some_and(|n| !is_fallback_device_name(n))
        {
            return Ok(());
        }
        client.rename_device(&own, name).await?;
        Ok(())
    }
}

/// Whether a device name is one the user never chose: empty, or the "Unknown Device" a server
/// falls back to when it can't tell what signed in.
fn is_fallback_device_name(name: &str) -> bool {
    let name = name.trim();
    name.is_empty() || name.to_lowercase().ends_with("unknown device")
}

#[cfg(test)]
mod verification_tests {
    use matrix_sdk::encryption::verification::SasState;

    use super::can_confirm;

    #[test]
    fn only_exchanged_keys_can_be_confirmed() {
        assert!(can_confirm(&SasState::KeysExchanged {
            emojis: None,
            decimals: (1000, 2000, 3000),
        }));
        assert!(!can_confirm(&SasState::Confirmed));
    }
}

#[cfg(test)]
mod device_name_tests {
    use super::is_fallback_device_name;

    #[test]
    fn recognises_fallback_names() {
        assert!(is_fallback_device_name(""));
        assert!(is_fallback_device_name("  "));
        assert!(is_fallback_device_name("Mudrix on Unknown Device"));
        assert!(is_fallback_device_name("unknown device"));
        assert!(!is_fallback_device_name("Mudrix on Firefox for macOS"));
        assert!(!is_fallback_device_name("my laptop"));
    }
}

#[cfg(test)]
mod session_keys_tests {
    use std::collections::BTreeMap;

    use super::published_keys_differ;

    fn published(keys: &[(&str, &str)]) -> BTreeMap<String, String> {
        keys.iter()
            .map(|(id, key)| ((*id).to_owned(), (*key).to_owned()))
            .collect()
    }

    fn differ(published: Option<&BTreeMap<String, String>>) -> bool {
        published_keys_differ(published, "DEV", "signing", "identity")
    }

    #[test]
    fn same_keys_are_no_mismatch() {
        let keys = published(&[("ed25519:DEV", "signing"), ("curve25519:DEV", "identity")]);
        assert!(!differ(Some(&keys)));
    }

    #[test]
    fn other_signing_key_is_a_mismatch() {
        let keys = published(&[("ed25519:DEV", "other"), ("curve25519:DEV", "identity")]);
        assert!(differ(Some(&keys)));
    }

    #[test]
    fn other_identity_key_is_a_mismatch() {
        let keys = published(&[("ed25519:DEV", "signing"), ("curve25519:DEV", "other")]);
        assert!(differ(Some(&keys)));
    }

    #[test]
    fn missing_device_is_no_mismatch() {
        assert!(!differ(None));
    }

    #[test]
    fn missing_key_is_a_mismatch() {
        let only_signing = published(&[("ed25519:DEV", "signing")]);
        assert!(differ(Some(&only_signing)));
        let only_identity = published(&[("curve25519:DEV", "identity")]);
        assert!(differ(Some(&only_identity)));
    }

    #[test]
    fn a_device_listed_without_keys_is_no_mismatch() {
        assert!(!differ(Some(&BTreeMap::new())));
    }

    #[test]
    fn keys_of_another_device_do_not_count() {
        let keys = published(&[
            ("ed25519:OTHER", "signing"),
            ("curve25519:OTHER", "identity"),
        ]);
        assert!(differ(Some(&keys)));
    }
}
