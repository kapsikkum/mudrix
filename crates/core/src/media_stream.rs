//! Media files served by byte range while they download, so players can start before the end. The
//! download goes to a temporary file, so its size is not bounded by memory.
//! Encrypted files are decrypted per range (AES-CTR) and their hash is checked once complete.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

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

use crate::{
    media_download::{DownloadProgress, Throttle},
    Error, MudrixClient, Result,
};

/// Stops a server that never ends its answer from filling the disk
const MAX_STREAM_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const COPY_CHUNK: usize = 256 * 1024;

type Aes256Ctr = ctr::Ctr128BE<aes::Aes256>;

/// The shared stream client. A stalled server must not hold a stream open forever, but a long
/// video on a slow line may take as long as it needs while it keeps arriving.
fn stream_http() -> std::result::Result<&'static reqwest::Client, &'static String> {
    static HTTP: std::sync::OnceLock<std::result::Result<reqwest::Client, String>> =
        std::sync::OnceLock::new();
    HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            // Also covers a homeserver that first fetches the file from another one
            .read_timeout(Duration::from_secs(2 * 60))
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
    /// Whether `total` is more than what the message says
    confirmed: bool,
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
    /// The size the message gives, for servers that don't send one
    size_hint: Option<u64>,
    /// What has arrived, still encrypted. The file has no name and goes with its handle.
    data: Mutex<File>,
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
    /// Prepares a message's media for ranged reads; nothing downloads until the first read. `dir`
    /// is where the temporary file goes, and `size_hint` the size in the event.
    pub async fn media_stream(
        &self,
        source: serde_json::Value,
        size_hint: Option<u64>,
        dir: &Path,
    ) -> Result<Arc<MediaStream>> {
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
            size_hint: size_hint.filter(|size| (1..=MAX_STREAM_BYTES).contains(size)),
            data: Mutex::new(tempfile::tempfile_in(dir).map_err(disk_error)?),
            progress: watch::Sender::new(Progress::default()),
            download: Mutex::default(),
        }))
    }

    /// Downloads a message's media to a temporary file in `dir`, whatever its size, and checks an
    /// encrypted one. `token` and `size_hint` are as for `download_media`.
    pub async fn download_media_to_disk(
        &self,
        source: serde_json::Value,
        size_hint: Option<u64>,
        token: &str,
        dir: &Path,
        on_progress: impl FnMut(DownloadProgress),
    ) -> Result<Arc<MediaStream>> {
        self.cancellable(token, async {
            let stream = self.media_stream(source, size_hint, dir).await?;
            stream.finish(on_progress).await?;
            Ok(stream)
        })
        .await
    }
}

fn disk_error(error: std::io::Error) -> Error {
    Error::Sdk(format!("media file: {error}"))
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
                // The end of an encrypted file waits for its hash, and one whose size only the
                // message gives for the size to turn out right
                let verify = verify || !p.confirmed;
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
        // A retry after a failure can have emptied the file since the wait above
        let bytes = self
            .read_at(start, (end - start) as usize)
            .map_err(disk_error)?;
        Ok((bytes, total))
    }

    /// Bytes that have arrived, decrypted
    fn read_at(&self, start: u64, len: usize) -> std::io::Result<Vec<u8>> {
        let mut bytes = vec![0; len];
        {
            let mut data = self.data.lock().unwrap();
            data.seek(SeekFrom::Start(start))?;
            data.read_exact(&mut bytes)?;
        }
        if let Some(cipher) = &self.cipher {
            let mut aes = Aes256Ctr::new(&cipher.key.into(), &cipher.iv.into());
            aes.seek(start);
            aes.apply_keystream(&mut bytes);
        }
        Ok(bytes)
    }

    /// Waits until the whole file is here and, when it is encrypted, matches its hash
    pub async fn finish(
        self: &Arc<Self>,
        mut on_progress: impl FnMut(DownloadProgress),
    ) -> Result<()> {
        let mut changes = self.progress.subscribe();
        let mut throttle = Throttle::new(self.size_hint);
        self.start();
        loop {
            let progress = changes.borrow_and_update().clone();
            if let Some(failed) = progress.failed {
                return Err(Error::Sdk(failed));
            }
            if progress.done || throttle.due(progress.len) {
                on_progress(DownloadProgress {
                    received: progress.len,
                    total: progress.total,
                });
            }
            if progress.done {
                return Ok(());
            }
            changes
                .changed()
                .await
                .map_err(|_| Error::Sdk("media download stopped".into()))?;
        }
    }

    /// Copies a file that is all here (see [`Self::finish`]). Blocks on the disk.
    pub fn copy_to(&self, out: &mut impl Write) -> std::io::Result<()> {
        let len = self.progress.borrow().len;
        let mut at = 0;
        while at < len {
            let bytes = self.read_at(at, COPY_CHUNK.min((len - at) as usize))?;
            out.write_all(&bytes)?;
            at += bytes.len() as u64;
        }
        Ok(())
    }

    fn start(self: &Arc<Self>) {
        let mut download = self.download.lock().unwrap();
        if download.is_some() || self.progress.borrow().done {
            return;
        }
        // Starting (again, after a failure cleared the handle below): drop whatever a failed
        // attempt left behind, so the retry downloads from the beginning instead of appending
        // to a partial file, and clear the failure a reader may still be holding.
        let _ = self.data.lock().unwrap().set_len(0);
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
        let announced = response.content_length();
        if let Some(stream) = this.upgrade() {
            stream.progress.send_modify(|p| {
                p.total = announced.or(stream.size_hint);
                p.confirmed = announced.is_some();
            });
        }
        let mut sha = Sha256::new();
        let mut len = 0u64;
        loop {
            let chunk = match response.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(e) => return fail(format!("media download failed: {e}")),
            };
            let Some(stream) = this.upgrade() else { return };
            sha.update(&chunk);
            if len + chunk.len() as u64 > MAX_STREAM_BYTES {
                return fail("media is too large".into());
            }
            let written = {
                let mut data = stream.data.lock().unwrap();
                data.seek(SeekFrom::Start(len))
                    .and_then(|_| data.write_all(&chunk))
            };
            if let Err(e) = written {
                return fail(disk_error(e).to_string());
            }
            len += chunk.len() as u64;
            stream.progress.send_modify(|p| {
                p.len = len;
                // The size in the message was wrong
                if p.total.is_some_and(|total| total < len) {
                    p.total = None;
                }
            });
        }
        let Some(stream) = this.upgrade() else { return };
        if let Some(cipher) = &stream.cipher {
            if sha.finalize().as_slice() != cipher.sha256 {
                return fail("encrypted attachment hash mismatch".into());
            }
        }
        stream.progress.send_modify(|p| {
            p.total = Some(p.len);
            p.confirmed = true;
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
