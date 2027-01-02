//! Link previews: from the homeserver (`/preview_url`) and bundled into messages (MSC4095).

use std::{sync::Arc, time::Duration};

use matrix_sdk::{
    config::RequestConfig,
    media::{MediaFormat, MediaRequestParameters, MediaThumbnailSettings},
    ruma::{
        api::client::{
            authenticated_media::get_media_preview,
            discovery::get_capabilities::{self, v3::Capabilities},
        },
        events::room::MediaSource,
        media::Method,
        OwnedMxcUri, UInt,
    },
    Client, Room,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::sync::OnceCell;
use url::{Host, Url};

use crate::{Error, Result, UrlPreview};

const PREVIEWS_KEY: &str = "m.url_previews";
const UNSTABLE_PREVIEWS_KEY: &str = "com.beeper.linkpreviews";
const ENCRYPTED_IMAGE_KEY: &str = "matrix:image:encrypted";
const UNSTABLE_ENCRYPTED_IMAGE_KEYS: [&str; 2] =
    ["beeper:image:encryption", "matrix:image:encryption"];
/// What servers call `m.preview_url` (MSC4452) until they have Matrix 1.20
const UNSTABLE_CAPABILITY: &str = "io.element.msc4452.preview_url";
const BUNDLE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024;
/// As the web's `checkPublicHttpsUrl` (`integrationFetch.ts`): a preview address is at most this long
const MAX_PREVIEW_URL_LENGTH: usize = 2000;
/// Local-looking suffixes the web guard refuses; a single-label host (incl. `localhost`) is refused too
const LOCAL_SUFFIXES: [&str; 7] = [
    ".local",
    ".localhost",
    ".internal",
    ".lan",
    ".home",
    ".corp",
    ".intranet",
];

/// Whether `raw` may be previewed at all: a public https address, as the web enforces in
/// `checkPublicHttpsUrl`. HTTPS only, the default port only, no credentials, and never an IP
/// literal (v4 or v6, in any spelling the parser normalizes to one) or a local-looking name.
/// Applies to homeserver fetches (so an untrusted message cannot point the server at a private
/// or plain-HTTP address) and to sender-attached previews alike (so a card can never carry a
/// non-web destination for a reader to open). A public-looking name that resolves to a private
/// address is not resolved here, matching the web; the homeserver fetches, not this client.
fn is_public_https_url(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > MAX_PREVIEW_URL_LENGTH {
        return false;
    }
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "https" {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    // The default port only (the parser elides an explicit `:443`); another port is another service
    if url.port().is_some() {
        return false;
    }
    let Some(Host::Domain(domain)) = url.host() else {
        return false;
    };
    let host = domain.to_ascii_lowercase();
    if host.is_empty()
        || !host.contains('.')
        || host.ends_with('.')
        || host.bytes().all(|b| b.is_ascii_digit() || b == b'.')
    {
        return false;
    }
    !LOCAL_SUFFIXES.iter().any(|suffix| host.ends_with(suffix))
}

/// What a text message says about previews of its links (MSC4095)
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LinkPreviewChoice {
    /// Attach the homeserver's preview of `url`; sent without one if it can't be made
    Attach { url: String },
    /// The sender removed the preview: nobody should preview the message's links
    Hide,
}

/// A server that doesn't name the capability may still have previews
fn previews_enabled(capabilities: &Capabilities) -> bool {
    let unstable = capabilities.get(UNSTABLE_CAPABILITY);
    let turned_off = unstable
        .as_ref()
        .and_then(|c| c.get("enabled"))
        .and_then(Value::as_bool)
        == Some(false);
    capabilities.preview_url.enabled && !turned_off
}

/// Whether the homeserver makes previews for this account, asked once per session
#[derive(Clone, Default)]
pub(crate) struct ServerPreviews(Arc<OnceCell<bool>>);

impl ServerPreviews {
    async fn enabled(&self, client: &Client) -> bool {
        self.0
            .get_or_try_init(|| async {
                client
                    .send(get_capabilities::v3::Request::new())
                    .with_request_config(RequestConfig::new().disable_retry())
                    .await
                    .map(|response| previews_enabled(&response.capabilities))
            })
            .await
            .copied()
            .unwrap_or(true)
    }
}

/// In the EU, YouTube Music sends homeservers to a cookie page; the same video on YouTube doesn't
fn previewable_url(url: &str) -> String {
    let Ok(mut parsed) = Url::parse(url) else {
        return url.to_owned();
    };
    if parsed.host_str() != Some("music.youtube.com")
        || parsed.path() != "/watch"
        || parsed.set_host(Some("www.youtube.com")).is_err()
    {
        return url.to_owned();
    }
    parsed.into()
}

/// YouTube's cookie page instead of the linked one. Only real pages have a site name.
fn is_youtube_consent(url: &str, og: &Value) -> bool {
    let on_youtube = Url::parse(url).is_ok_and(|u| {
        u.host_str()
            .is_some_and(|h| h == "youtu.be" || h == "youtube.com" || h.ends_with(".youtube.com"))
    });
    on_youtube
        && text(og, "og:site_name").is_none()
        && text(og, "og:title").is_some_and(|t| t.starts_with("Before you continue"))
}

async fn open_graph(client: &Client, server: &ServerPreviews, url: &str) -> Result<Option<Value>> {
    // The one choke point for asking the homeserver: never point it at a non-public-https address
    if !is_public_https_url(url) || !server.enabled(client).await {
        return Ok(None);
    }
    let response = client
        .send(get_media_preview::v1::Request::new(previewable_url(url)))
        .await?;
    let Some(data) = response.data else {
        return Ok(None);
    };
    let og = serde_json::from_str(data.get()).map_err(|e| Error::Sdk(e.to_string()))?;
    Ok(Some(og).filter(|og| !is_youtube_consent(url, og)))
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn has_content(preview: &UrlPreview) -> bool {
    preview.title.is_some() || preview.description.is_some() || preview.image_source.is_some()
}

fn preview_of(url: &str, og: &Value) -> UrlPreview {
    let image_url = text(og, "og:image").filter(|u| u.starts_with("mxc://"));
    UrlPreview {
        url: url.to_owned(),
        title: text(og, "og:title"),
        description: text(og, "og:description"),
        site_name: text(og, "og:site_name"),
        image_source: image_url.as_ref().map(|mxc| json!({ "url": mxc })),
        image_url,
        image_width: og.get("og:image:width").and_then(Value::as_u64),
        image_height: og.get("og:image:height").and_then(Value::as_u64),
    }
}

/// The homeserver's preview of `url`, if it can make one.
pub(crate) async fn fetch(
    client: &Client,
    server: &ServerPreviews,
    url: &str,
) -> Result<Option<UrlPreview>> {
    Ok(open_graph(client, server, url)
        .await?
        .map(|og| preview_of(url, &og))
        .filter(has_content))
}

fn previews_in(content: &Value) -> Option<&Vec<Value>> {
    content
        .get(PREVIEWS_KEY)
        .or_else(|| content.get(UNSTABLE_PREVIEWS_KEY))
        .and_then(Value::as_array)
}

fn bundled_preview(entry: &Value, body: &str) -> Option<UrlPreview> {
    let matched = text(entry, "matrix:matched_url").or_else(|| text(entry, "matched_url"))?;
    // An attached preview is untrusted sender data: only a public https destination is kept, so
    // it can never carry an `intent:`/`tel:`/private address a reader's client would open
    if !is_public_https_url(&matched) || !body.contains(&matched) {
        return None;
    }
    let encrypted = std::iter::once(ENCRYPTED_IMAGE_KEY)
        .chain(UNSTABLE_ENCRYPTED_IMAGE_KEYS)
        .find_map(|key| entry.get(key).filter(|file| file.is_object()));
    let image_url = text(entry, "og:image")
        .or_else(|| text(entry, "og:image:url"))
        .filter(|u| u.starts_with("mxc://"));
    let image_source = match encrypted {
        Some(file) => Some(json!({ "file": file })),
        None => image_url.as_ref().map(|mxc| json!({ "url": mxc })),
    };
    Some(UrlPreview {
        url: matched,
        title: text(entry, "og:title"),
        description: text(entry, "og:description"),
        site_name: text(entry, "og:site_name"),
        image_url: if encrypted.is_some() { None } else { image_url },
        image_source,
        image_width: entry.get("og:image:width").and_then(Value::as_u64),
        image_height: entry.get("og:image:height").and_then(Value::as_u64),
    })
}

/// The previews a message carries, for the links still in `body`. `None` when it carries none
/// (fall back to the homeserver where that's allowed), empty when the sender hid them. An entry
/// with only its URL asks the reader to make the preview themselves. Edits without previews
/// keep the original's.
pub(crate) fn bundled(
    latest: Option<&Value>,
    original: Option<&Value>,
    body: &str,
) -> Option<Vec<UrlPreview>> {
    fn content_of(raw: Option<&Value>) -> Option<&Value> {
        raw.and_then(|r| r.get("content"))
    }
    let edited = content_of(latest)
        .and_then(|c| c.get("m.new_content"))
        .and_then(previews_in);
    let entries = edited.or_else(|| content_of(original).and_then(previews_in))?;
    Some(
        entries
            .iter()
            .filter_map(|entry| bundled_preview(entry, body))
            .collect(),
    )
}

async fn image_entry(room: &Room, mxc: &str, encrypted: bool) -> Option<Map<String, Value>> {
    let client = room.client();
    let request = MediaRequestParameters {
        source: MediaSource::Plain(OwnedMxcUri::from(mxc)),
        format: MediaFormat::Thumbnail(MediaThumbnailSettings::with_method(
            Method::Scale,
            UInt::from(800u32),
            UInt::from(600u32),
        )),
    };
    let bytes = client
        .media()
        .get_media_content(&request, true)
        .await
        .ok()?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let format = image::guess_format(&bytes).ok()?;
    let mimetype = format.to_mime_type();
    let (width, height) = image::ImageReader::with_format(std::io::Cursor::new(&bytes), format)
        .into_dimensions()
        .ok()?;
    let mut entry = Map::new();
    entry.insert("og:image:type".into(), json!(mimetype));
    entry.insert("og:image:width".into(), json!(width));
    entry.insert("og:image:height".into(), json!(height));
    entry.insert("matrix:image:size".into(), json!(bytes.len()));
    // The preview's own mxc is the homeserver's cache entry and may expire, so it's uploaded again
    if encrypted {
        let mut reader = std::io::Cursor::new(bytes);
        let file = client.upload_encrypted_file(&mut reader).await.ok()?;
        entry.insert(ENCRYPTED_IMAGE_KEY.into(), serde_json::to_value(file).ok()?);
    } else {
        let mime: mime::Mime = mimetype.parse().ok()?;
        let response = client.media().upload(&mime, bytes, None).await.ok()?;
        entry.insert("og:image".into(), json!(response.content_uri));
    }
    Some(entry)
}

async fn bundle_entry(room: &Room, server: &ServerPreviews, url: &str) -> Option<Value> {
    let og = open_graph(&room.client(), server, url).await.ok()??;
    let preview = preview_of(url, &og);
    if !has_content(&preview) {
        return None;
    }
    let mut entry = Map::new();
    entry.insert("matrix:matched_url".into(), json!(url));
    for key in ["og:url", "og:title", "og:description", "og:site_name"] {
        if let Some(value) = text(&og, key) {
            entry.insert(key.into(), json!(value));
        }
    }
    if let Some(mxc) = &preview.image_url {
        let encrypted = room
            .latest_encryption_state()
            .await
            .is_ok_and(|state| state.is_encrypted());
        if let Some(image) = image_entry(room, mxc, encrypted).await {
            entry.extend(image);
        }
    }
    Some(Value::Object(entry))
}

/// The fields to add to a message's content for `choice`; `None` when there's nothing to add.
pub(crate) async fn content_for(
    room: &Room,
    server: &ServerPreviews,
    choice: LinkPreviewChoice,
) -> Option<Map<String, Value>> {
    let previews = match choice {
        LinkPreviewChoice::Hide => vec![],
        LinkPreviewChoice::Attach { url } => {
            let entry =
                matrix_sdk::timeout::timeout(bundle_entry(room, server, &url), BUNDLE_TIMEOUT)
                    .await
                    .ok()
                    .flatten()?;
            vec![entry]
        }
    };
    let mut fields = Map::new();
    fields.insert(PREVIEWS_KEY.into(), Value::Array(previews));
    Some(fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(content: Value) -> Value {
        json!({ "content": content })
    }

    #[test]
    fn reads_stable_and_unstable_previews() {
        let stable = event(json!({
            "body": "look https://example.org",
            "m.url_previews": [{
                "matrix:matched_url": "https://example.org",
                "og:title": "Example",
                "og:image": "mxc://server/abc",
                "og:image:width": 800,
            }],
        }));
        let previews = bundled(None, Some(&stable), "look https://example.org").unwrap();
        assert_eq!(previews.len(), 1);
        assert_eq!(previews[0].title.as_deref(), Some("Example"));
        assert_eq!(
            previews[0].image_source,
            Some(json!({ "url": "mxc://server/abc" }))
        );
        assert_eq!(previews[0].image_width, Some(800));

        let unstable = event(json!({
            "com.beeper.linkpreviews": [{
                "matched_url": "https://example.org",
                "og:title": "Example",
                "beeper:image:encryption": { "url": "mxc://server/enc" },
            }],
        }));
        let previews = bundled(None, Some(&unstable), "https://example.org").unwrap();
        assert_eq!(
            previews[0].image_source,
            Some(json!({ "file": { "url": "mxc://server/enc" } }))
        );
        assert_eq!(previews[0].image_url, None);
    }

    #[test]
    fn youtube_music_videos_are_previewed_from_youtube() {
        assert_eq!(
            previewable_url("https://music.youtube.com/watch?v=jNQXAC9IVRw&si=abc"),
            "https://www.youtube.com/watch?v=jNQXAC9IVRw&si=abc"
        );
        for url in [
            "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            "https://m.youtube.com/watch?v=jNQXAC9IVRw",
            "https://youtu.be/jNQXAC9IVRw",
            "https://www.youtube.com/shorts/jNQXAC9IVRw",
            "https://music.youtube.com/playlist?list=abc",
            "https://music.youtube.com.example.org/watch?v=jNQXAC9IVRw",
            "https://example.org",
            "not a url",
        ] {
            assert_eq!(previewable_url(url), url);
        }
    }

    #[test]
    fn youtube_cookie_pages_are_no_preview() {
        let consent = json!({
            "og:title": "Before you continue",
            "og:description": "Sign in\n\nA Google company",
            "og:image": "mxc://server/logo",
            "og:image:width": 118,
        });
        assert!(is_youtube_consent(
            "https://music.youtube.com/playlist?list=abc",
            &consent
        ));
        assert!(!is_youtube_consent("https://example.org", &consent));
        let video = json!({ "og:title": "Before you continue", "og:site_name": "YouTube" });
        assert!(!is_youtube_consent("https://youtu.be/jNQXAC9IVRw", &video));
    }

    #[test]
    fn hidden_missing_and_stale_previews() {
        let hidden = event(json!({ "m.url_previews": [] }));
        assert_eq!(
            bundled(None, Some(&hidden), "https://a.org").map(|p| p.len()),
            Some(0)
        );
        assert!(bundled(None, Some(&event(json!({}))), "https://a.org").is_none());
        let other = event(json!({
            "m.url_previews": [{ "matrix:matched_url": "https://b.org", "og:title": "B" }],
        }));
        assert_eq!(
            bundled(None, Some(&other), "https://a.org").map(|p| p.len()),
            Some(0)
        );
    }

    #[test]
    fn edits_keep_the_original_previews_unless_they_carry_their_own() {
        let original = event(json!({
            "m.url_previews": [{ "matrix:matched_url": "https://a.org", "og:title": "A" }],
        }));
        let plain_edit = event(json!({ "m.new_content": { "body": "https://a.org !" } }));
        let kept = bundled(Some(&plain_edit), Some(&original), "https://a.org !").unwrap();
        assert_eq!(kept[0].title.as_deref(), Some("A"));
        let hiding_edit = event(json!({ "m.new_content": { "m.url_previews": [] } }));
        assert_eq!(
            bundled(Some(&hiding_edit), Some(&original), "https://a.org").map(|p| p.len()),
            Some(0)
        );
    }

    #[test]
    fn only_public_https_addresses_are_previewable() {
        for good in [
            "https://example.org",
            "https://example.org/a?b=1#frag",
            "https://sub.example.co.uk/x",
            "https://EXAMPLE.org/x",
            // The default port, as the web's URL parser also elides it
            "https://example.org:443/x",
        ] {
            assert!(is_public_https_url(good), "accepted wanted: {good}");
        }
        for bad in [
            "http://example.org/x",
            "intent://example.org/#Intent;scheme=https;end",
            "intent:foo",
            "javascript:alert(1)",
            "tel:+123",
            "ftp://example.org/x",
            "//example.org/x",
            "example.org/x",
            "",
            "not a url",
            "https://127.0.0.1/x",
            "https://192.168.0.1/x",
            "https://10.0.0.1/x",
            // Any IP literal is refused, public ones included, as on the web
            "https://8.8.8.8/x",
            "https://[::1]/x",
            "https://[2606:4700:4700::1111]/x",
            "https://localhost/x",
            "https://printer.local/x",
            "https://example.local/x",
            "https://example.internal/x",
            "https://host.lan/x",
            "https://singlelabel/x",
            "https://example.org./x",
            "https://user@example.org/x",
            "https://user:pw@example.org/x",
            "https://example.org:8443/x",
            "https:///x",
        ] {
            assert!(!is_public_https_url(bad), "rejected wanted: {bad}");
        }
        assert!(!is_public_https_url(&format!(
            "https://example.org/{}",
            "a".repeat(3000)
        )));
    }

    #[test]
    fn attached_previews_with_non_public_https_destinations_are_dropped() {
        // A sender can hide a non-web scheme inside a body that also carries a real link
        for matched in [
            "intent:foo",
            "tel:+123",
            "http://example.org",
            "https://127.0.0.1/admin",
            "https://user:pw@example.org/",
            "https://example.org:8443/",
        ] {
            let body = format!("see https://example.org and {matched}");
            let message = event(json!({
                "m.url_previews": [{
                    "matrix:matched_url": matched,
                    "og:title": "Evil",
                }],
            }));
            let previews = bundled(None, Some(&message), &body).unwrap();
            assert_eq!(previews.len(), 0, "kept wanted dropped: {matched}");
        }

        let good = event(json!({
            "m.url_previews": [{
                "matrix:matched_url": "https://example.org",
                "og:title": "Example",
            }],
        }));
        let previews = bundled(None, Some(&good), "see https://example.org").unwrap();
        assert_eq!(previews.len(), 1);
        assert_eq!(previews[0].url, "https://example.org");
    }

    fn capabilities(value: Value) -> Capabilities {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn only_a_server_that_says_no_has_no_previews() {
        for (caps, enabled) in [
            (json!({}), true),
            (json!({ "m.preview_url": { "enabled": true } }), true),
            (json!({ "m.preview_url": { "enabled": false } }), false),
            (json!({ UNSTABLE_CAPABILITY: { "enabled": true } }), true),
            (json!({ UNSTABLE_CAPABILITY: { "enabled": false } }), false),
        ] {
            assert_eq!(
                previews_enabled(&capabilities(caps.clone())),
                enabled,
                "{caps}"
            );
        }
    }

    /// How often two links make the app ask for the capabilities and for a preview
    #[cfg(not(target_arch = "wasm32"))]
    async fn requests(name: &str, capabilities: Value) -> (usize, usize, Option<UrlPreview>) {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let counts = Arc::new([AtomicUsize::new(0), AtomicUsize::new(0)]);
        let served = counts.clone();
        let url = crate::catch_up::tests::serve_with(move |request| {
            let line = request.lines().next().unwrap_or_default();
            if line.contains("/capabilities") {
                served[0].fetch_add(1, Ordering::SeqCst);
                return capabilities.clone();
            }
            if line.contains("/preview_url") {
                served[1].fetch_add(1, Ordering::SeqCst);
                return json!({ "og:title": "Example" });
            }
            json!({ "versions": ["v1.11"] })
        });
        let (client, dir) = crate::catch_up::tests::client(name, url).await;
        let (first, _) = tokio::join!(
            client.url_preview("https://example.org/a"),
            client.url_preview("https://example.org/b"),
        );
        let _ = std::fs::remove_dir_all(dir);
        (
            counts[0].load(Ordering::SeqCst),
            counts[1].load(Ordering::SeqCst),
            first.unwrap(),
        )
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_with_previews_off_is_not_asked_for_them() {
        let off = json!({ "capabilities": { "m.preview_url": { "enabled": false } } });
        let (asked, previews, first) = requests("previews-off", off).await;
        assert_eq!((asked, previews), (1, 0));
        assert!(first.is_none());
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_that_does_not_say_is_asked_for_previews() {
        let (asked, previews, first) =
            requests("previews-unsaid", json!({ "capabilities": {} })).await;
        assert_eq!((asked, previews), (1, 2));
        assert_eq!(first.unwrap().title.as_deref(), Some("Example"));
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[tokio::test(flavor = "multi_thread")]
    async fn previews_still_load_when_the_capabilities_do_not() {
        let (_, previews, first) = requests("previews-unknown", json!([])).await;
        assert_eq!(previews, 2);
        assert_eq!(first.unwrap().title.as_deref(), Some("Example"));
    }
}
