//! The newest OAuth tokens, kept next to the store so every process using it (the app and its
//! notification extension) can read what another one just refreshed to. The server rotates the
//! refresh token on every refresh and ends the session when an old one is used again.

use std::{fs, io::Write, path::PathBuf, sync::Mutex};

use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use matrix_sdk::authentication::SessionTokens;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::StoreConfig;

const FILE_NAME: &str = "session-tokens.bin";
const NONCE_LEN: usize = 12;

#[derive(Serialize, Deserialize)]
struct Stored {
    access_token: String,
    refresh_token: Option<String>,
    /// Whose tokens these are. Absent in token files written before this was recorded. A known
    /// session never adopts such an unowned file (#442: a stale legacy file once replaced a
    /// still-valid saved session, and every request then failed); restore may still try it as
    /// a deferred candidate when the saved tokens are proven rejected. The next write stamps
    /// the owner either way.
    #[serde(default)]
    user_id: Option<String>,
    #[serde(default)]
    device_id: Option<String>,
    /// Bumped on every write. A writer whose last-seen generation is behind the file's knows
    /// another process refreshed since, so its own tokens are stale.
    #[serde(default)]
    generation: u64,
}

impl Stored {
    fn tokens(&self) -> SessionTokens {
        SessionTokens {
            access_token: self.access_token.clone(),
            refresh_token: self.refresh_token.clone(),
        }
    }

    /// Whether these tokens may belong to `owner` (the session being restored). Missing
    /// fields count as a match: used only to decide whether a write may stamp over the file,
    /// never to adopt its tokens for a known session.
    fn matches_owner(&self, owner: Option<&(String, String)>) -> bool {
        let Some((user_id, device_id)) = owner else {
            return true;
        };
        self.user_id
            .as_deref()
            .is_none_or(|u| u == user_id.as_str())
            && self
                .device_id
                .as_deref()
                .is_none_or(|d| d == device_id.as_str())
    }

    /// Whether the file was stamped for exactly this owner (both fields present and equal).
    /// Only such a file may be adopted over a saved session: a legacy file written before
    /// stamping existed carries no proof it belongs to this session (#442).
    fn strictly_owned_by(&self, owner: &(String, String)) -> bool {
        self.user_id.as_deref() == Some(owner.0.as_str())
            && self.device_id.as_deref() == Some(owner.1.as_str())
    }

    /// Whether a known session may adopt these tokens: an ownerless reader takes anything,
    /// a known owner only its own stamped tokens.
    fn adoptable(&self, owner: Option<&(String, String)>) -> bool {
        owner.is_none_or(|owner| self.strictly_owned_by(owner))
    }
}

pub(crate) struct TokenFile {
    path: PathBuf,
    cipher: ChaCha20Poly1305,
    /// The session this instance serves, when restored for a known one. Tokens recorded
    /// for anyone else are neither adopted nor overwritten.
    owner: Option<(String, String)>,
    /// The newest generation this instance has read or written.
    generation: Mutex<u64>,
}

impl TokenFile {
    /// The file without an owner, for tests of legacy (unowned) files.
    #[cfg(test)]
    pub(crate) fn new(store: &StoreConfig) -> Option<Self> {
        Self::with_owner(store, None)
    }

    /// Like [`Self::new`], for the session of `user_id` on `device_id`.
    pub(crate) fn for_owner(store: &StoreConfig, user_id: &str, device_id: &str) -> Option<Self> {
        Self::with_owner(store, Some((user_id.to_owned(), device_id.to_owned())))
    }

    fn with_owner(store: &StoreConfig, owner: Option<(String, String)>) -> Option<Self> {
        let passphrase = store.passphrase.as_deref()?;
        // One SHA-256, no stretching: every app generates this passphrase as 32 random
        // bytes (see `newStoreConfig` in the apps), so it is a high-entropy key rather
        // than a typed password and brute-forcing it is not the weak point. A stretched
        // KDF would need a salt and format version in the file; revisit if a passphrase
        // ever comes from a person.
        let key = Sha256::digest(passphrase.as_bytes());
        let cipher = ChaCha20Poly1305::new_from_slice(&key).ok()?;
        Some(Self {
            path: PathBuf::from(&store.location).join(FILE_NAME),
            cipher,
            owner,
            generation: Mutex::new(0),
        })
    }

    fn read_stored(&self) -> Option<Stored> {
        let bytes = fs::read(&self.path).ok()?;
        if bytes.len() <= NONCE_LEN {
            return None;
        }
        let (nonce, ciphertext) = bytes.split_at(NONCE_LEN);
        let plain = self
            .cipher
            .decrypt(&Nonce::try_from(nonce).ok()?, ciphertext)
            .ok()?;
        serde_json::from_slice(&plain).ok()
    }

    /// The stored tokens, unless they belong to another session than this one's, or carry no
    /// owner stamp for a known session (a legacy file; see [`Self::peek_unowned`]).
    pub(crate) fn read(&self) -> Option<SessionTokens> {
        let stored = self.read_stored()?;
        if !stored.adoptable(self.owner.as_ref()) {
            return None;
        }
        let mut generation = self.generation.lock().unwrap();
        *generation = (*generation).max(stored.generation);
        Some(stored.tokens())
    }

    /// Like [`Self::read`], without counting as having seen the file: a refresh in flight must
    /// still be refused if it would overwrite tokens another process stored meanwhile.
    pub(crate) fn peek(&self) -> Option<SessionTokens> {
        self.read_stored()
            .filter(|stored| stored.adoptable(self.owner.as_ref()))
            .map(|stored| stored.tokens())
    }

    /// The stored tokens of a legacy file with no owner stamp matching this session: never
    /// adopted outright, but restore may defer to them when the saved tokens are proven
    /// rejected (an older build may have refreshed since the session was saved).
    pub(crate) fn peek_unowned(&self) -> Option<SessionTokens> {
        let owner = self.owner.as_ref()?;
        self.read_stored()
            .filter(|stored| stored.matches_owner(Some(owner)) && !stored.strictly_owned_by(owner))
            .map(|stored| stored.tokens())
    }

    /// Stores `tokens` for the next reader, stamped with the next generation. Returns
    /// `false` (writing nothing) when the file holds another session's tokens, or tokens
    /// another process refreshed to after this instance last read or wrote: writing ours
    /// would resurrect a pair the server has already rotated out. The check and the
    /// replace are not atomic across processes; for OAuth the SDK's cross-process refresh
    /// lock is the real guard, this only stops confident overwrites.
    pub(crate) fn write(&self, tokens: &SessionTokens) -> std::io::Result<bool> {
        let mut generation = self.generation.lock().unwrap();
        if let Some(existing) = self.read_stored() {
            if !existing.matches_owner(self.owner.as_ref()) {
                return Ok(false);
            }
            let same = existing.access_token == tokens.access_token
                && existing.refresh_token == tokens.refresh_token;
            if !same && existing.generation > *generation {
                return Ok(false);
            }
            *generation = (*generation).max(existing.generation);
        }
        *generation += 1;
        let plain = serde_json::to_vec(&Stored {
            access_token: tokens.access_token.clone(),
            refresh_token: tokens.refresh_token.clone(),
            user_id: self.owner.as_ref().map(|owner| owner.0.clone()),
            device_id: self.owner.as_ref().map(|owner| owner.1.clone()),
            generation: *generation,
        })?;
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).map_err(std::io::Error::other)?;
        let ciphertext = self
            .cipher
            .encrypt(&Nonce::from(nonce), plain.as_slice())
            .map_err(|_| std::io::Error::other("couldn't encrypt the tokens"))?;
        let mut bytes = nonce.to_vec();
        bytes.extend_from_slice(&ciphertext);
        // A unique sibling file then an atomic replace, so another process reading this never
        // sees half a file. `NamedTempFile::persist` replaces the destination on Windows as well;
        // `fs::rename` alone fails there when the token file already exists.
        let parent = self
            .path
            .parent()
            .ok_or_else(|| std::io::Error::other("the token file has no directory"))?;
        let mut temp = tempfile::Builder::new()
            .prefix("session-tokens")
            .tempfile_in(parent)?;
        temp.write_all(&bytes)?;
        temp.persist(&self.path).map_err(|err| err.error)?;
        Ok(true)
    }

    pub(crate) fn path(&self) -> &PathBuf {
        &self.path
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(dir: &std::path::Path, passphrase: &str) -> StoreConfig {
        StoreConfig {
            location: dir.to_string_lossy().into_owned(),
            passphrase: Some(passphrase.to_owned()),
            exclude_insecure_devices: false,
            manual_encryption_setup: false,
            process_name: None,
            push_room: None,
            cache_location: None,
        }
    }

    #[test]
    fn round_trips_and_needs_the_passphrase() {
        let dir = std::env::temp_dir().join(format!("mudrix-token-file-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = TokenFile::new(&store(&dir, "secret")).unwrap();
        assert!(file.read().is_none());
        file.write(&SessionTokens {
            access_token: "access".into(),
            refresh_token: Some("refresh".into()),
        })
        .unwrap();
        let read = file.read().unwrap();
        assert_eq!(read.access_token, "access");
        assert_eq!(read.refresh_token.as_deref(), Some("refresh"));
        assert!(TokenFile::new(&store(&dir, "other"))
            .unwrap()
            .read()
            .is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn replaces_an_existing_token_file() {
        let dir = std::env::temp_dir().join(format!("mudrix-token-replace-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = TokenFile::new(&store(&dir, "secret")).unwrap();
        file.write(&SessionTokens {
            access_token: "first".into(),
            refresh_token: Some("first-refresh".into()),
        })
        .unwrap();
        file.write(&SessionTokens {
            access_token: "second".into(),
            refresh_token: Some("second-refresh".into()),
        })
        .unwrap();
        let read = file.read().unwrap();
        assert_eq!(read.access_token, "second");
        assert_eq!(read.refresh_token.as_deref(), Some("second-refresh"));
        fs::remove_dir_all(&dir).unwrap();
    }

    fn tokens(access: &str) -> SessionTokens {
        SessionTokens {
            access_token: access.into(),
            refresh_token: Some(format!("{access}-refresh")),
        }
    }

    #[test]
    fn another_sessions_tokens_are_neither_adopted_nor_overwritten() {
        let dir = std::env::temp_dir().join(format!("mudrix-token-owner-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let config = store(&dir, "secret");
        let owner = TokenFile::for_owner(&config, "@ash:x.org", "DEV1").unwrap();
        assert!(owner.write(&tokens("access")).unwrap());
        let other = TokenFile::for_owner(&config, "@eve:x.org", "DEV2").unwrap();
        assert!(other.read().is_none());
        assert!(!other.write(&tokens("eve-access")).unwrap());
        assert_eq!(owner.read().unwrap().access_token, "access");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_stale_writer_cannot_overwrite_newer_tokens() {
        let dir = std::env::temp_dir().join(format!("mudrix-token-stale-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let config = store(&dir, "secret");
        let stale = TokenFile::for_owner(&config, "@ash:x.org", "DEV1").unwrap();
        let fresh = TokenFile::for_owner(&config, "@ash:x.org", "DEV1").unwrap();
        assert!(fresh.write(&tokens("first")).unwrap());
        assert_eq!(fresh.read_stored().unwrap().generation, 1);
        assert!(fresh.write(&tokens("second")).unwrap());
        assert_eq!(fresh.read_stored().unwrap().generation, 2);
        // The stale instance never saw generation 2, so its older tokens are refused.
        assert!(!stale.write(&tokens("first")).unwrap());
        assert_eq!(fresh.read().unwrap().access_token, "second");
        // Only peeking at the file (to tell a superseded session) doesn't count as seeing it.
        assert_eq!(stale.peek().unwrap().access_token, "second");
        assert!(!stale.write(&tokens("first")).unwrap());
        // Once it has re-read the file, writing the successor tokens works again.
        stale.read().unwrap();
        assert!(stale.write(&tokens("third")).unwrap());
        assert_eq!(fresh.read_stored().unwrap().generation, 3);
        fs::remove_dir_all(&dir).unwrap();
    }

    fn write_legacy(dir: &std::path::Path, file: &TokenFile, access: &str) {
        let plain = serde_json::to_vec(&serde_json::json!({
            "access_token": access,
            "refresh_token": format!("{access}-refresh"),
        }))
        .unwrap();
        let nonce = [7u8; NONCE_LEN];
        let ciphertext = file
            .cipher
            .encrypt(&Nonce::from(nonce), plain.as_slice())
            .unwrap();
        let mut bytes = nonce.to_vec();
        bytes.extend_from_slice(&ciphertext);
        fs::write(dir.join(FILE_NAME), bytes).unwrap();
    }

    #[test]
    fn a_legacy_file_without_owner_or_generation_is_deferred_not_adopted() {
        // #442: a stale legacy file must not replace the saved session, report itself as a
        // newer superseding session, or be adopted through the reload path; restore may
        // still reach it through peek_unowned, and the next write stamps it for the owner.
        let dir = std::env::temp_dir().join(format!("mudrix-token-legacy-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let config = store(&dir, "secret");
        let file = TokenFile::for_owner(&config, "@ash:x.org", "DEV1").unwrap();
        write_legacy(&dir, &file, "old");
        assert!(file.read().is_none());
        assert!(file.peek().is_none());
        assert_eq!(file.peek_unowned().unwrap().access_token, "old");
        assert_eq!(
            file.peek_unowned().unwrap().refresh_token.as_deref(),
            Some("old-refresh")
        );
        // An ownerless reader (the pre-stamp tests) still takes the file as-is.
        assert_eq!(
            TokenFile::new(&config)
                .unwrap()
                .peek()
                .unwrap()
                .access_token,
            "old"
        );
        assert!(file.write(&tokens("new")).unwrap());
        let stored = file.read_stored().unwrap();
        assert_eq!(stored.user_id.as_deref(), Some("@ash:x.org"));
        assert_eq!(stored.device_id.as_deref(), Some("DEV1"));
        assert_eq!(stored.generation, 1);
        assert_eq!(file.read().unwrap().access_token, "new");
        assert!(file.peek_unowned().is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_partially_stamped_file_is_unowned_too() {
        let dir = std::env::temp_dir().join(format!("mudrix-token-partial-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let config = store(&dir, "secret");
        let file = TokenFile::for_owner(&config, "@ash:x.org", "DEV1").unwrap();
        let plain = serde_json::to_vec(&serde_json::json!({
            "access_token": "old",
            "refresh_token": "old-refresh",
            "user_id": "@ash:x.org",
        }))
        .unwrap();
        let nonce = [3u8; NONCE_LEN];
        let ciphertext = file
            .cipher
            .encrypt(&Nonce::from(nonce), plain.as_slice())
            .unwrap();
        let mut bytes = nonce.to_vec();
        bytes.extend_from_slice(&ciphertext);
        fs::write(dir.join(FILE_NAME), bytes).unwrap();
        assert!(file.read().is_none());
        assert_eq!(file.peek_unowned().unwrap().access_token, "old");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_store_without_a_passphrase_has_no_token_file() {
        let mut config = store(std::env::temp_dir().as_path(), "unused");
        config.passphrase = None;
        assert!(TokenFile::new(&config).is_none());
    }

    #[test]
    fn a_truncated_or_corrupt_file_reads_as_none() {
        let dir = std::env::temp_dir().join(format!("mudrix-token-corrupt-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = TokenFile::new(&store(&dir, "secret")).unwrap();
        fs::write(dir.join(FILE_NAME), b"short").unwrap();
        assert!(file.read().is_none());
        fs::write(dir.join(FILE_NAME), vec![0u8; NONCE_LEN + 4]).unwrap();
        assert!(file.read().is_none());
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod live {
    use super::*;
    use crate::MudrixClient;

    fn test_store(dir: &std::path::Path) -> StoreConfig {
        StoreConfig {
            location: dir.to_string_lossy().into_owned(),
            passphrase: Some("test-passphrase".to_owned()),
            exclude_insecure_devices: false,
            manual_encryption_setup: true,
            process_name: None,
            push_room: None,
            cache_location: None,
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn stale_session_picks_up_the_newest_tokens() {
        let server =
            std::env::var("MUDRIX_TEST_SERVER").unwrap_or_else(|_| "http://localhost:8008".into());
        let user = std::env::var("MUDRIX_TEST_USER").expect("MUDRIX_TEST_USER");
        let pass = std::env::var("MUDRIX_TEST_PASS").expect("MUDRIX_TEST_PASS");
        let dir = std::env::temp_dir().join(format!("mudrix-stale-session-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();

        let (first, saved) =
            MudrixClient::login_password(&server, &user, &pass, "stale-test", test_store(&dir))
                .await
                .unwrap();
        assert!(
            saved.refresh_token.is_some(),
            "the server didn't hand out a refresh token"
        );
        drop(first);

        let app = MudrixClient::restore(saved.clone(), test_store(&dir))
            .await
            .unwrap();
        app.sdk().refresh_access_token().await.unwrap();
        app.sdk().whoami().await.unwrap();
        app.sdk().refresh_access_token().await.unwrap();
        app.sdk().whoami().await.unwrap();
        drop(app);

        let restarted = MudrixClient::restore(saved.clone(), test_store(&dir))
            .await
            .unwrap();
        restarted
            .sdk()
            .whoami()
            .await
            .expect("the restored session should still work");
        restarted
            .sdk()
            .refresh_access_token()
            .await
            .expect("refreshing should still work");
        restarted.sdk().whoami().await.unwrap();
        drop(restarted);

        fs::remove_file(dir.join(FILE_NAME)).unwrap();
        let without = MudrixClient::restore(saved, test_store(&dir))
            .await
            .unwrap();
        assert!(
            without.sdk().refresh_access_token().await.is_err(),
            "the rotated-out refresh token should have been rejected"
        );
        fs::remove_dir_all(&dir).ok();
    }
}
