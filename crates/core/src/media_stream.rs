//! Media files served by byte range while they download, so players can start before the end.
//! Encrypted files are decrypted per range (AES-CTR) and their hash is checked once complete.

use std::sync::{Arc, Mutex, Weak};

use aes::cipher::{KeyIvInit, StreamCipher, StreamCipherSeek};
use futures_util::future::{abortable, AbortHandle};
use matrix_sdk::executor::spawn;
use matrix_sdk::ruma::{
    api::{client::authenticated_media, Metadata},
    events::room::{EncryptedFileHash, EncryptedFileHashAlgorithm, EncryptedFileInfo, MediaSource},
    OwnedMxcUri,
};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use crate::{Error, MudrixClient, Result};

type Aes256Ctr = ctr::Ctr128BE<aes::Aes256>;

/// The shared stream client. A stalled server must not hold a stream open forever, hence the
/// connect and total timeouts.
fn stream_http() -> std::result::Result<&'static reqwest::Client, &'static String> {
    static HTTP: std::sync::OnceLock<std::result::Result<reqwest::Client, String>> =
        std::sync::OnceLock::new();
    HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(30))
            .timeout(std::time::Duration::from_secs(10 * 60))
            .build()
            .map_err(|e| e.to_string())
    })
    .as_ref()
}

struct Cipher {
    key: [u8; 32],
    iv: [u8; 16],
    sha256: [u8; 32],
}

#[derive(Clone, Default)]
struct Progress {
    len: u64,
    total: Option<u64>,
    done: bool,
    failed: Option<String>,
}

pub struct MediaStream {
    url: String,
    /// The SDK client, kept so the access token is read when the download starts (and again
    /// after a refresh), not when the stream was created: a token rotated in between would
    /// otherwise 401 the one download this stream ever makes.
    client: matrix_sdk::Client,
    cipher: Option<Cipher>,
    data: Mutex<Vec<u8>>,
    progress: watch::Sender<Progress>,
    download: Mutex<Option<AbortHandle>>,
}

impl Drop for MediaStream {
    fn drop(&mut self) {
        if let Some(download) = self.download.lock().unwrap().take() {
            download.abort();
        }
    }
}

impl MudrixClient {
    /// Prepares a message's media for ranged reads; nothing downloads until the first read
    pub async fn media_stream(&self, source: serde_json::Value) -> Result<Arc<MediaStream>> {
        let source: MediaSource = serde_json::from_value(source)
            .map_err(|e| Error::InvalidId(format!("media source: {e}")))?;
        let (uri, cipher) = match source {
            MediaSource::Plain(uri) => (uri, None),
            MediaSource::Encrypted(file) => {
                let EncryptedFileInfo::V2(info) = &file.info else {
                    return Err(Error::Sdk("unknown attachment encryption version".into()));
                };
                let Some(EncryptedFileHash::Sha256(hash)) =
                    file.hashes.get(&EncryptedFileHashAlgorithm::Sha256)
                else {
                    return Err(Error::Sdk("encrypted attachment is missing a hash".into()));
                };
                let cipher = Cipher {
                    key: *info.k.as_inner(),
                    iv: *info.iv.as_inner(),
                    sha256: *hash.as_inner(),
                };
                (file.url.clone(), Some(cipher))
            }
        };
        let versions = self.sdk().supported_versions().await?;
        let authenticated =
            authenticated_media::get_content::v1::Request::PATH_BUILDER.is_supported(&versions);
        Ok(Arc::new(MediaStream {
            url: download_url(&self.sdk().homeserver(), &uri, authenticated)?,
            client: self.sdk().clone(),
            cipher,
            data: Mutex::default(),
            progress: watch::Sender::new(Progress::default()),
            download: Mutex::default(),
        }))
    }
}

fn download_url(homeserver: &url::Url, uri: &OwnedMxcUri, authenticated: bool) -> Result<String> {
    let (server, id) = uri
        .parts()
        .map_err(|e| Error::InvalidId(format!("media url: {e}")))?;
    let path = if authenticated {
        "_matrix/client/v1/media/download"
    } else {
        "_matrix/media/v3/download"
    };
    let base = homeserver.as_str().trim_end_matches('/');
    Ok(format!("{base}/{path}/{server}/{id}"))
}

impl MediaStream {
    /// Up to `max` bytes from `start` once they've arrived, and the file's size when known
    pub async fn read(self: &Arc<Self>, start: u64, max: u64) -> Result<(Vec<u8>, Option<u64>)> {
        self.start();
        let want = start.saturating_add(max);
        let verify = self.cipher.is_some();
        let mut progress = self.progress.subscribe();
        let ready = progress
            .wait_for(|p| {
                let reaches_end = p.total.is_some_and(|total| want >= total);
                p.failed.is_some()
                    || p.done
                    || (!(verify && reaches_end)
                        && p.len >= p.total.map_or(want, |total| want.min(total)))
            })
            .await
            .map_err(|_| Error::Sdk("media download stopped".into()))?
            .clone();
        if let Some(failed) = ready.failed {
            return Err(Error::Sdk(failed));
        }
        let total = ready.total.or(ready.done.then_some(ready.len));
        let end = want.min(ready.len);
        if start >= end {
            return Ok((Vec::new(), total));
        }
        let (start_index, end_index) = (
            usize::try_from(start).map_err(|_| Error::Sdk("media offset out of range".into()))?,
            usize::try_from(end).map_err(|_| Error::Sdk("media offset out of range".into()))?,
        );
        // A retry after a failure can have emptied the buffer since the wait above
        let mut bytes = self
            .data
            .lock()
            .unwrap()
            .get(start_index..end_index)
            .ok_or_else(|| Error::Sdk("media download restarted".into()))?
            .to_vec();
        if let Some(cipher) = &self.cipher {
            let mut aes = Aes256Ctr::new(&cipher.key.into(), &cipher.iv.into());
            aes.seek(start);
            aes.apply_keystream(&mut bytes);
        }
        Ok((bytes, total))
    }

    fn start(self: &Arc<Self>) {
        let mut download = self.download.lock().unwrap();
        if download.is_some() || self.progress.borrow().done {
            return;
        }
        // Starting (again, after a failure cleared the handle below): drop whatever a failed
        // attempt left behind, so the retry downloads from the beginning instead of appending
        // to a partial file, and clear the failure a reader may still be holding.
        self.data.lock().unwrap().clear();
        self.progress.send_modify(|p| {
            p.failed = None;
            p.len = 0;
            p.total = None;
        });
        let (task, handle) = abortable(Self::fetch(Arc::downgrade(self)));
        *download = Some(handle);
        spawn(task);
    }

    async fn fetch(this: Weak<Self>) {
        let Some(stream) = this.upgrade() else { return };
        let (url, client) = (stream.url.clone(), stream.client.clone());
        drop(stream);
        // Report the failure, then clear the download handle: keeping it made `start` a no-op
        // forever, so no later read could retry this stream. Clearing happens after the
        // failure is published, so a reader woken by it can't race a fresh attempt.
        let fail = |message: String| {
            if let Some(stream) = this.upgrade() {
                stream.progress.send_modify(|p| p.failed = Some(message));
                *stream.download.lock().unwrap() = None;
            }
        };
        // One client for every stream: building it per fetch throws away its connection pool,
        // so each video paid a fresh TCP+TLS handshake to the homeserver.
        let http = match stream_http() {
            Ok(http) => http,
            Err(e) => return fail(format!("media client: {e}")),
        };
        let mut response = match fetch_response(http, &url, &client).await {
            Ok(response) => response,
            Err(message) => return fail(message),
        };
        let cap = crate::media_download::MAX_MEDIA_BYTES;
        let total = response.content_length();
        if total.is_some_and(|total| total > cap) {
            return fail(format!(
                "media is larger than the {} MiB limit",
                cap / (1024 * 1024)
            ));
        }
        if let Some(stream) = this.upgrade() {
            if let Some(total) = total.and_then(|total| usize::try_from(total).ok()) {
                stream.data.lock().unwrap().reserve_exact(total);
            }
            stream.progress.send_modify(|p| p.total = total);
        }
        let mut sha = Sha256::new();
        loop {
            let chunk = match response.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(e) => return fail(format!("media download failed: {e}")),
            };
            let Some(stream) = this.upgrade() else { return };
            sha.update(&chunk);
            let len = {
                let mut data = stream.data.lock().unwrap();
                if data.len() as u64 + chunk.len() as u64 > cap {
                    drop(data);
                    return fail(format!(
                        "media is larger than the {} MiB limit",
                        cap / (1024 * 1024)
                    ));
                }
                data.extend_from_slice(&chunk);
                data.len() as u64
            };
            stream.progress.send_modify(|p| p.len = len);
        }
        let Some(stream) = this.upgrade() else { return };
        if let Some(cipher) = &stream.cipher {
            if sha.finalize().as_slice() != cipher.sha256 {
                return fail("encrypted attachment hash mismatch".into());
            }
        }
        stream.progress.send_modify(|p| {
            p.total = Some(p.len);
            p.done = true;
        });
        *stream.download.lock().unwrap() = None;
    }
}

/// Starts the download with the client's current access token. On a 401 any request of the
/// SDK's own refreshes the token (as in `media_download::open_download`), so read it again
/// and retry once instead of failing the stream for good.
async fn fetch_response(
    http: &reqwest::Client,
    url: &str,
    client: &matrix_sdk::Client,
) -> std::result::Result<reqwest::Response, String> {
    for attempt in 0..2 {
        let mut request = http.get(url);
        if let Some(token) = client.access_token() {
            request = request.bearer_auth(token);
        }
        match request.send().await {
            Ok(response) if response.status().is_success() => return Ok(response),
            Ok(response)
                if response.status() == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 =>
            {
                let _ = client.whoami().await;
            }
            Ok(response) => {
                return Err(format!("media download failed: {}", response.status()));
            }
            Err(e) => return Err(format!("media download failed: {e}")),
        }
    }
    Err("media download failed: 401 Unauthorized".into())
}
