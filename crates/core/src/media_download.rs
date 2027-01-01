//! Media downloads that report progress and can be cancelled, and reads of just the start of a
//! file. The SDK only returns a finished download, so these stream the body themselves from the
//! media endpoint and use the SDK (`MudrixClient::media`) when that isn't possible.

use std::{
    collections::{HashMap, VecDeque},
    io::Read,
    time::Duration,
};

use futures_util::{future::abortable, StreamExt};
use matrix_sdk::{
    ruma::{
        api::{client::authenticated_media::get_content, Metadata},
        events::room::{EncryptedFile, MediaSource},
        MilliSecondsSinceUnixEpoch, MxcUri,
    },
    Client,
};
use serde::Serialize;
use serde_json::Value;

use crate::{net::with_timeout, Error, MudrixClient, Result};

/// How much of a download has arrived, in bytes
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub received: u64,
    /// The size of the file, when the server (or the caller's hint) says
    pub total: Option<u64>,
}

/// Download URL and optional `Authorization` header for streaming media outside the core
/// (for example from a browser service worker).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadRequest {
    pub url: String,
    pub authorization: Option<String>,
}

/// Running downloads or uploads by the token their app gave them
#[derive(Default)]
pub(crate) struct Downloads {
    running: HashMap<String, futures_util::future::AbortHandle>,
    /// Cancels that arrived before their transfer started
    early_cancels: VecDeque<String>,
}

impl Downloads {
    pub(crate) fn begin(&mut self, token: &str, handle: futures_util::future::AbortHandle) -> bool {
        if let Some(at) = self.early_cancels.iter().position(|t| t == token) {
            self.early_cancels.remove(at);
            return false;
        }
        self.running.insert(token.to_owned(), handle);
        true
    }

    pub(crate) fn finish(&mut self, token: &str) {
        self.running.remove(token);
    }

    pub(crate) fn cancel(&mut self, token: &str) -> bool {
        match self.running.remove(token) {
            Some(handle) => {
                handle.abort();
                true
            }
            None => {
                self.early_cancels.push_back(token.to_owned());
                if self.early_cancels.len() > MAX_EARLY_CANCELS {
                    self.early_cancels.pop_front();
                }
                false
            }
        }
    }
}

pub(crate) async fn run_cancellable<T>(
    transfers: &std::sync::Mutex<Downloads>,
    token: &str,
    work: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    let (task, handle) = abortable(work);
    if !transfers.lock().unwrap().begin(token, handle) {
        return Err(Error::Cancelled);
    }
    let result = task.await;
    transfers.lock().unwrap().finish(token);
    result.unwrap_or(Err(Error::Cancelled))
}

const MAX_EARLY_CANCELS: usize = 32;
/// Never reserve more than this up front, whatever size the server claims
const MAX_PREALLOCATION: u64 = 32 * 1024 * 1024;
/// The hard ceiling on one media download, whatever the event or the server claims
pub(crate) const MAX_MEDIA_BYTES: u64 = 100 * 1024 * 1024;
/// Room above a declared size for encryption padding and servers that round sizes up
const DECLARED_SIZE_SLACK: u64 = 1024 * 1024;
/// The smallest per-request cap, so a missing or tiny declared size doesn't reject small files
const MIN_MEDIA_CAP: u64 = 10 * 1024 * 1024;
const MIN_PROGRESS_STEP: u64 = 64 * 1024;
/// How long a media request may take to answer, and its body may take in total
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Redirects followed per download before giving up to the SDK fallback
const MAX_REDIRECTS: usize = 5;
#[cfg(not(target_arch = "wasm32"))]
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The most bytes one download may receive: the size the event declared plus slack, kept
/// within [`MIN_MEDIA_CAP`] and the [`MAX_MEDIA_BYTES`] hard ceiling.
pub(crate) fn media_cap(declared: Option<u64>) -> u64 {
    match declared {
        Some(size) => size
            .saturating_add(DECLARED_SIZE_SLACK)
            .clamp(MIN_MEDIA_CAP, MAX_MEDIA_BYTES),
        None => MAX_MEDIA_BYTES,
    }
}

/// The error for media that would take more than `limit` bytes
pub(crate) fn media_too_large(limit: u64) -> Error {
    Error::Sdk(format!(
        "media is larger than the {} MiB limit",
        limit / (1024 * 1024)
    ))
}

/// Decrypts `ciphertext`, reading at most `limit` bytes (less when the file is shorter).
/// `prefix` says the ciphertext may be only the start of a larger file: its hash can't be
/// checked against a partial ciphertext, so the decryptor must not be told to read to the end.
fn decrypt_media(
    ciphertext: Vec<u8>,
    file: EncryptedFile,
    limit: u64,
    prefix: bool,
) -> Result<Vec<u8>> {
    let mut cursor = std::io::Cursor::new(ciphertext);
    let mut reader = matrix_sdk_crypto::AttachmentDecryptor::new(&mut cursor, file.into())
        .map_err(|e| Error::Sdk(e.to_string()))?;
    let read_limit = if prefix {
        limit
    } else {
        limit.saturating_add(1)
    };
    let mut plain = Vec::with_capacity(limit.min(MAX_PREALLOCATION) as usize);
    reader
        .by_ref()
        .take(read_limit)
        .read_to_end(&mut plain)
        .map_err(|e| Error::Sdk(e.to_string()))?;
    if plain.len() as u64 > limit {
        return Err(media_too_large(limit));
    }
    Ok(plain)
}

/// Decides which chunks are worth reporting: about every percent, and not below 64 KB. On a slow
/// line a percent can take minutes, so bytes that arrive are also reported every few seconds:
/// the app takes a long silence for a stalled download.
pub(crate) struct Throttle {
    step: u64,
    next: u64,
    reported: u64,
    reported_at: u64,
}

const MAX_SILENCE_MS: u64 = 5_000;

fn now_ms() -> u64 {
    MilliSecondsSinceUnixEpoch::now().get().into()
}

impl Throttle {
    pub(crate) fn new(total: Option<u64>) -> Self {
        Throttle {
            step: (total.unwrap_or(0) / 100).max(MIN_PROGRESS_STEP),
            next: 0,
            reported: 0,
            reported_at: now_ms(),
        }
    }

    pub(crate) fn due(&mut self, received: u64) -> bool {
        self.due_at(received, now_ms())
    }

    fn due_at(&mut self, received: u64, now: u64) -> bool {
        let silent =
            received > self.reported && now.saturating_sub(self.reported_at) >= MAX_SILENCE_MS;
        if received < self.next && !silent {
            return false;
        }
        self.next = received + self.step;
        self.reported = received;
        self.reported_at = now;
        true
    }
}

/// The path of a download on the homeserver, authenticated or the legacy open one
fn download_path(authenticated: bool, server: &str, media_id: &str) -> Vec<String> {
    let prefix: [&str; 4] = if authenticated {
        ["_matrix", "client", "v1", "media"]
    } else {
        ["_matrix", "media", "v3", ""]
    };
    prefix
        .iter()
        .filter(|s| !s.is_empty())
        .map(|s| (*s).to_owned())
        .chain([
            "download".to_owned(),
            server.to_owned(),
            media_id.to_owned(),
        ])
        .collect()
}

/// The `Range` header for the first `length` bytes
fn range_header(length: u64) -> String {
    format!("bytes=0-{}", length.saturating_sub(1))
}

impl MudrixClient {
    /// Downloads a message's media (decrypting it if needed), reporting how much has arrived.
    /// `token` is picked by the caller and unique per download; `cancel_media_download` with it
    /// ends the download with [`Error::Cancelled`]. `size_hint` (the size in the event) stands
    /// in for the total when the server doesn't send a length a browser may read.
    pub async fn download_media(
        &self,
        source: Value,
        size_hint: Option<u64>,
        token: &str,
        mut on_progress: impl FnMut(DownloadProgress),
    ) -> Result<Vec<u8>> {
        self.cancellable(
            token,
            self.fetch_media(source, None, size_hint, &mut on_progress),
        )
        .await
    }

    /// Runs a download that `cancel_media_download` can end with `token`
    pub(crate) async fn cancellable<T>(
        &self,
        token: &str,
        download: impl std::future::Future<Output = Result<T>>,
    ) -> Result<T> {
        run_cancellable(&self.downloads, token, download).await
    }

    /// Stops the download that was started with `token`
    pub fn cancel_media_download(&self, token: &str) {
        let _ = self.downloads.lock().unwrap().cancel(token);
    }

    /// Resolves the download URL and optional bearer header for a message's media source so a
    /// browser service worker can stream it by range without buffering the whole file in the core.
    pub async fn media_download_request(&self, source: Value) -> Result<MediaDownloadRequest> {
        let parsed: MediaSource = serde_json::from_value(source)
            .map_err(|e| Error::InvalidId(format!("media source: {e}")))?;
        let uri = match parsed {
            MediaSource::Plain(uri) => uri,
            MediaSource::Encrypted(file) => file.url,
        };
        let (url, authenticated) = resolve_download_url(self.sdk(), &uri).await?;
        let authorization = if authenticated {
            let token = self
                .sdk()
                .access_token()
                .ok_or_else(|| Error::Sdk("missing access token".into()))?;
            Some(format!("Bearer {token}"))
        } else {
            None
        };
        Ok(MediaDownloadRequest {
            url: url.to_string(),
            authorization,
        })
    }

    /// The first `length` bytes of a message's media (all of it when it is shorter). The fetch
    /// is ranged and only that prefix is read, encrypted or not, so a head of a large file stays
    /// cheap: an encrypted file's ciphertext prefix decrypts on its own, as AES-CTR counts its
    /// keystream from the start.
    pub async fn media_head(&self, source: Value, length: u64) -> Result<Vec<u8>> {
        if length == 0 {
            return Ok(Vec::new());
        }
        if length > MAX_MEDIA_BYTES {
            return Err(Error::Sdk(format!(
                "can't read {length} bytes of media at once; the limit is {MAX_MEDIA_BYTES}"
            )));
        }
        self.fetch_media(source, Some(length), None, &mut |_| {})
            .await
    }

    async fn fetch_media(
        &self,
        source: Value,
        head: Option<u64>,
        size_hint: Option<u64>,
        on_progress: &mut impl FnMut(DownloadProgress),
    ) -> Result<Vec<u8>> {
        let parsed: MediaSource = serde_json::from_value(source.clone())
            .map_err(|e| Error::InvalidId(format!("media source: {e}")))?;
        let (uri, file) = match &parsed {
            MediaSource::Plain(uri) => (uri.clone(), None),
            MediaSource::Encrypted(file) => (file.url.clone(), Some(file.clone())),
        };
        // The event's own size (plus slack) bounds the whole download; a head only ever reads
        // the range it asks for, whatever the file's full size is.
        let cap = media_cap(size_hint);
        let range = head;
        let Some(response) = open_download(self.sdk(), &uri, range).await else {
            // The SDK fallback returns a finished buffer, so it may only be used within a
            // bound: a full download stays under the declared-size cap, and a head (which may
            // legitimately ask for the prefix of a larger file) under the hard ceiling. A size
            // the event already announces beyond that bound is refused before anything is
            // buffered. The size is re-checked after the fallback too, since the server may
            // send more than the event declared.
            let fallback_limit = match head {
                Some(_) => MAX_MEDIA_BYTES,
                None => cap,
            };
            if size_hint.is_some_and(|size| size > fallback_limit) {
                return Err(media_too_large(fallback_limit));
            }
            let mut bytes = self.media(source, None).await?;
            if bytes.len() as u64 > fallback_limit {
                return Err(media_too_large(fallback_limit));
            }
            if let Some(head) = head {
                bytes.truncate(head.min(bytes.len() as u64) as usize);
            }
            let size = bytes.len() as u64;
            on_progress(DownloadProgress {
                received: size,
                total: Some(size),
            });
            return Ok(bytes);
        };
        // A length the server already announces beyond the cap is refused before any body is
        // read. A ranged response may legitimately be longer than the prefix we will read.
        let announced = response.content_length();
        if range.is_none() && announced.is_some_and(|length| length > cap) {
            return Err(media_too_large(cap));
        }
        let total = if range.is_some() {
            None
        } else {
            announced.or(size_hint)
        };
        let mut body = Vec::with_capacity(total.unwrap_or(0).min(MAX_PREALLOCATION) as usize);
        let mut stream = Box::pin(response.bytes_stream());
        let mut throttle = Throttle::new(total);
        on_progress(DownloadProgress { received: 0, total });
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| Error::Sdk(e.to_string()))?;
            match range {
                Some(head) => {
                    let room = (head as usize).saturating_sub(body.len());
                    body.extend_from_slice(&chunk[..room.min(chunk.len())]);
                    if body.len() as u64 >= head {
                        break;
                    }
                }
                None => {
                    if body.len() as u64 + chunk.len() as u64 > cap {
                        return Err(media_too_large(cap));
                    }
                    body.extend_from_slice(&chunk);
                }
            }
            if throttle.due(body.len() as u64) {
                on_progress(DownloadProgress {
                    received: body.len() as u64,
                    total,
                });
            }
        }
        drop(stream);
        // A head decrypts only its prefix; the whole file is checked against its hash.
        let mut body = match file {
            Some(file) => decrypt_media(body, *file, head.unwrap_or(cap), head.is_some())?,
            None => body,
        };
        if let Some(head) = head {
            body.truncate(head as usize);
        }
        let size = body.len() as u64;
        on_progress(DownloadProgress {
            received: size,
            total: Some(size),
        });
        Ok(body)
    }
}

/// The one download client for the process: building a `reqwest::Client` per download throws
/// away its connection pool, so every file paid a fresh TCP+TLS handshake to the homeserver.
/// The client itself does not follow redirects: `open_download` follows them manually so the
/// access token is never sent to another origin. The timeout also covers reading the body, so
/// a request without a deadline cannot hang forever.
#[cfg(not(target_arch = "wasm32"))]
fn download_http() -> Option<&'static reqwest::Client> {
    static HTTP: std::sync::OnceLock<Result<reqwest::Client, String>> = std::sync::OnceLock::new();
    HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(DOWNLOAD_TIMEOUT)
            .build()
            .map_err(|e| e.to_string())
    })
    .as_ref()
    .ok()
}

/// Builds the authenticated or legacy media download URL for `uri` on the client's homeserver.
async fn resolve_download_url(client: &Client, uri: &MxcUri) -> Result<(url::Url, bool)> {
    let (server, media_id) = uri
        .parts()
        .map_err(|e| Error::InvalidId(format!("media url: {e}")))?;
    let versions = client.supported_versions().await?;
    let authenticated = get_content::v1::Request::PATH_BUILDER.is_supported(&versions);
    let mut url = client.homeserver();
    url.path_segments_mut()
        .map_err(|_| Error::InvalidId("homeserver URL cannot be a base".into()))?
        .pop_if_empty()
        .extend(download_path(authenticated, server.as_str(), media_id));
    Ok((url, authenticated))
}

/// Starts the download of an `mxc://` file from the homeserver; `None` when it can't be started
/// this way (the caller then uses the SDK).
async fn open_download(
    client: &Client,
    uri: &MxcUri,
    range: Option<u64>,
) -> Option<reqwest::Response> {
    let (mut url, authenticated) = resolve_download_url(client, uri).await.ok()?;
    #[cfg(not(target_arch = "wasm32"))]
    let http = download_http()?;
    // The browser decides about redirects for a fetch
    #[cfg(target_arch = "wasm32")]
    let http = reqwest::Client::builder().build().ok()?;
    // Homeservers that redirect media (to storage or a CDN) used to send every download down
    // the SDK fallback, which buffers the whole file before returning anything — ranged heads
    // included. Follow such redirects here, resending the Range but never the access token to
    // another origin.
    let homeserver = url.clone();
    let mut send_auth = authenticated;
    let mut refreshed = false;
    for _ in 0..=MAX_REDIRECTS {
        let mut request = http.get(url.clone());
        if send_auth {
            request = request.bearer_auth(client.access_token()?);
        }
        if let Some(length) = range {
            request = request.header(reqwest::header::RANGE, range_header(length));
        }
        let response = with_timeout(request.send(), REQUEST_TIMEOUT).await?.ok()?;
        if response.status().is_success() {
            return Some(response);
        }
        if matches!(
            response.status(),
            reqwest::StatusCode::MOVED_PERMANENTLY
                | reqwest::StatusCode::FOUND
                | reqwest::StatusCode::SEE_OTHER
                | reqwest::StatusCode::TEMPORARY_REDIRECT
                | reqwest::StatusCode::PERMANENT_REDIRECT
        ) {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())?;
            url = url.join(location).ok()?;
            if !redirect_keeps_auth(&homeserver, &url) {
                send_auth = false;
            }
            continue;
        }
        // An expired token: any request of the SDK's own refreshes it, then try again
        if !refreshed && send_auth && response.status() == reqwest::StatusCode::UNAUTHORIZED {
            refreshed = true;
            let _ = client.whoami().await;
            continue;
        }
        return None;
    }
    None
}

/// Whether a redirect target is still the homeserver's own origin, so the access token may be
/// sent there. Another host, a scheme downgrade or another port all lose it.
fn redirect_keeps_auth(homeserver: &url::Url, next: &url::Url) -> bool {
    homeserver.origin() == next.origin()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_prefixes_decrypt_without_the_whole_files_hash() {
        use matrix_sdk_crypto::AttachmentEncryptor;

        let plain = b"the start of a file that is much larger than this prefix".to_vec();
        let mut cursor = std::io::Cursor::new(plain.clone());
        let mut encryptor = AttachmentEncryptor::new(&mut cursor);
        let mut ciphertext = Vec::new();
        encryptor.read_to_end(&mut ciphertext).unwrap();
        let info = encryptor.finish();
        let file = EncryptedFile::new(
            "mxc://example.org/abc".into(),
            info.encryption_info,
            info.hashes,
        );

        // The ciphertext prefix a head request fetches decrypts on its own; the hash can't be
        // checked against a prefix, so it must not be (that would reject every head).
        let head = 16;
        let decrypted =
            decrypt_media(ciphertext[..head].to_vec(), file.clone(), head as u64, true).unwrap();
        assert_eq!(decrypted, plain[..head]);

        // A whole download is checked against the hash, and a tampered one is refused.
        let full = decrypt_media(
            ciphertext.clone(),
            file.clone(),
            ciphertext.len() as u64,
            false,
        )
        .unwrap();
        assert_eq!(full, plain);
        let mut tampered = ciphertext;
        tampered[0] ^= 1;
        assert!(decrypt_media(tampered, file, 1000, false).is_err());
    }

    #[test]
    fn download_caps_follow_the_declared_size_up_to_the_hard_ceiling() {
        assert_eq!(media_cap(None), MAX_MEDIA_BYTES);
        assert_eq!(media_cap(Some(0)), MIN_MEDIA_CAP);
        assert_eq!(media_cap(Some(5 * 1024 * 1024)), MIN_MEDIA_CAP);
        assert_eq!(media_cap(Some(50 * 1024 * 1024)), 51 * 1024 * 1024);
        assert_eq!(media_cap(Some(100 * 1024 * 1024)), MAX_MEDIA_BYTES);
        assert_eq!(media_cap(Some(u64::MAX)), MAX_MEDIA_BYTES);
    }

    #[test]
    fn progress_is_reported_about_every_percent() {
        let mut throttle = Throttle::new(Some(100_000_000));
        let due: Vec<u64> = (0..=100)
            .map(|i| i * 500_000)
            .filter(|n| throttle.due(*n))
            .collect();
        assert_eq!(due.len(), 51);
        assert_eq!(due[0], 0);
        assert_eq!(due[1], 1_000_000);
    }

    #[test]
    fn a_slow_download_is_reported_every_few_seconds() {
        let mut throttle = Throttle::new(Some(1 << 30));
        let start = now_ms();
        assert!(throttle.due_at(0, start));
        assert!(!throttle.due_at(256 * 1024, start + 1_000));
        assert!(throttle.due_at(1024 * 1024, start + MAX_SILENCE_MS));
        // Nothing new arrived, so that is a stall
        assert!(!throttle.due_at(1024 * 1024, start + 3 * MAX_SILENCE_MS));
    }

    #[test]
    fn small_and_unknown_sizes_report_every_64_kb() {
        for total in [None, Some(1000)] {
            let mut throttle = Throttle::new(total);
            assert!(throttle.due(0));
            assert!(!throttle.due(16 * 1024));
            assert!(!throttle.due(65_535));
            assert!(throttle.due(65_536));
            assert!(!throttle.due(65_540));
        }
    }

    #[test]
    fn download_paths_follow_the_media_api_in_use() {
        assert_eq!(
            download_path(true, "example.org", "abc"),
            [
                "_matrix",
                "client",
                "v1",
                "media",
                "download",
                "example.org",
                "abc"
            ]
        );
        assert_eq!(
            download_path(false, "example.org", "abc"),
            ["_matrix", "media", "v3", "download", "example.org", "abc"]
        );
    }

    #[test]
    fn a_redirect_keeps_the_token_only_on_the_homeservers_origin() {
        let homeserver = url::Url::parse("https://example.org").unwrap();
        let at = |raw: &str| url::Url::parse(raw).unwrap();
        assert!(redirect_keeps_auth(
            &homeserver,
            &at("https://example.org/file")
        ));
        assert!(!redirect_keeps_auth(
            &homeserver,
            &at("https://cdn.example.net/file")
        ));
        assert!(!redirect_keeps_auth(
            &homeserver,
            &at("http://example.org/file")
        ));
        assert!(!redirect_keeps_auth(
            &homeserver,
            &at("https://example.org:8443/file")
        ));
    }

    #[test]
    fn range_asks_for_the_first_bytes() {
        assert_eq!(range_header(65_536), "bytes=0-65535");
        assert_eq!(range_header(1), "bytes=0-0");
        assert_eq!(range_header(0), "bytes=0-0");
    }

    #[tokio::test]
    async fn cancellable_aborts_in_flight_transfer_and_handles_early_cancel() {
        use std::sync::{Arc, Mutex};

        let transfers = Arc::new(Mutex::new(Downloads::default()));
        let active = Arc::clone(&transfers);
        let task = tokio::spawn(async move {
            run_cancellable(&active, "tok-1", std::future::pending::<Result<()>>()).await
        });
        tokio::task::yield_now().await;
        assert!(transfers.lock().unwrap().cancel("tok-1"));
        assert!(matches!(task.await.unwrap(), Err(Error::Cancelled)));

        assert!(!transfers.lock().unwrap().cancel("tok-early"));
        let early = run_cancellable(&transfers, "tok-early", async { Ok(()) }).await;
        assert!(matches!(early, Err(Error::Cancelled)));
    }
}
