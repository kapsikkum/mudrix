//! Link embed cards from embeds.now, so every app can show a rich card (post text, images, video)
//! for links to sites that don't allow embedding (X, Instagram, TikTok, Reddit, ...).
//!
//! `https://embeds.now/<host>/<path>` answers a bot with a page holding Open Graph tags and a
//! Discord Components V2 card as JSON. Everything in it is third-party data: it is reduced to the
//! small, plain [`LinkEmbedCard`] here, with every URL checked and every size capped, so apps
//! never see raw HTML or anything they would have to distrust.

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};

use matrix_sdk::ruma::MilliSecondsSinceUnixEpoch;
use serde::Serialize;
use serde_json::Value;
use url::{Host, Url};

use crate::{
    net::{read_limited, with_timeout},
    Error, Result,
};

const EMBEDS_HOST: &str = "embeds.now";
const BOT_USER_AGENT: &str = "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_BODY: usize = 256 * 1024;
const MAX_INPUT_URL: usize = 2000;
const MAX_MEDIA_URL: usize = 2048;
const MAX_BLOCKS: usize = 16;
const MAX_GALLERY: usize = 10;
const MAX_BUTTONS: usize = 5;
const MAX_TEXT: usize = 4000;
const MAX_DESCRIPTION: usize = 1000;
const MAX_LABEL: usize = 80;
const MAX_SERVICE: usize = 64;
const COMPONENT_SCRIPT_ID: &str = "discord:component-embed";

const PRIVATE_SUFFIXES: [&str; 9] = [
    ".local",
    ".internal",
    ".lan",
    ".home.arpa",
    ".localhost",
    ".localdomain",
    ".intranet",
    ".corp",
    ".private",
];

/// A link's embed card
#[derive(Clone, Debug, Serialize, PartialEq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LinkEmbedCard {
    /// The site's name ("X/Twitter", "Instagram")
    pub service: String,
    /// The link's canonical address, as the service reports it
    pub url: String,
    /// The card's accent color, `0xRRGGBB`
    pub accent: Option<u32>,
    pub blocks: Vec<LinkEmbedBlock>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LinkEmbedBlock {
    /// Text in Discord's markdown (`**bold**`, `[label](url)`, `-# small line`), with an optional
    /// small picture beside it (an avatar, a cover)
    Text {
        markdown: String,
        thumbnail: Option<LinkEmbedMedia>,
    },
    /// Pictures and videos, in order
    Gallery {
        items: Vec<LinkEmbedMedia>,
    },
    Separator,
    /// Link buttons
    Buttons {
        buttons: Vec<LinkEmbedButton>,
    },
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LinkEmbedMedia {
    /// An `https` address
    pub url: String,
    pub kind: LinkEmbedMediaKind,
    pub description: Option<String>,
    /// The still picture of a video, an `https` address
    pub poster: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum LinkEmbedMediaKind {
    Image,
    Video,
    Audio,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LinkEmbedButton {
    pub label: String,
    /// An `https` address
    pub url: String,
}

/// The embed card for a link, or `None` when the service has none (unsupported or unavailable
/// links, links that can't be sent to it, answers it gave without a card). Fails only when the
/// service couldn't be reached in time.
///
/// Links written with the service's own address (`embeds.now/x.com/…`, `x.embeds.now/…`) are
/// looked up like the link they stand for.
///
/// Works without a Matrix session. In the browser the request is subject to CORS and a page
/// can't pose as a bot, so it is expected to fail there; it never waits longer than 8 seconds.
pub async fn link_embed(url: String) -> Result<Option<LinkEmbedCard>> {
    let Some(link) = EmbedLink::new(&url) else {
        return Ok(None);
    };
    let now = || u64::from(MilliSecondsSinceUnixEpoch::now().get());
    if failed_lately(&link.request, now()) {
        return Err(Error::Sdk("link embed: failed a moment ago".into()));
    }
    // The service keeps a failure of its own for a while, unless it is told to look again
    let card = match ask(&link, false).await {
        Ok(Answer::Retry) => ask(&link, true).await,
        answer => answer,
    };
    settle(card, link, now())
}

/// [`link_embed`] for a person who pressed "Retry": asks at once, whatever failed just before
pub async fn retry_link_embed(url: String) -> Result<Option<LinkEmbedCard>> {
    let Some(link) = EmbedLink::new(&url) else {
        return Ok(None);
    };
    let card = ask(&link, true).await;
    settle(card, link, MilliSecondsSinceUnixEpoch::now().get().into())
}

/// Remembers a failure, and turns an answer that is still "try again" into one
fn settle(answer: Result<Answer>, link: EmbedLink, now: u64) -> Result<Option<LinkEmbedCard>> {
    let card = match answer {
        Ok(Answer::Card(card)) => Ok(card.map(|card| *card)),
        Ok(Answer::Retry) => Err(Error::Sdk("link embed: not loaded yet".into())),
        Err(e) => Err(e),
    };
    match &card {
        Ok(_) => forget_failure(&link.request),
        Err(_) => note_failure(link.request, now),
    }
    card
}

enum Answer {
    Card(Option<Box<LinkEmbedCard>>),
    /// The service couldn't read the link: a hiccup of its own, or a deleted post
    Retry,
}

async fn ask(link: &EmbedLink, refresh: bool) -> Result<Answer> {
    let request = if refresh {
        link.refreshed()
    } else {
        link.request.clone()
    };
    let Some(page) = fetch_page(&request).await? else {
        return Ok(Answer::Card(None));
    };
    Ok(match notice(&page) {
        Some(Notice::Retry) => Answer::Retry,
        Some(Notice::NoCard) => Answer::Card(None),
        None => Answer::Card(parse_page(&page, &link.canonical).map(Box::new)),
    })
}

/// When a link's request failed last (ms since 1970). The apps ask again each time the message
/// scrolls into view, which the service answers with "too many requests".
static FAILURES: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);
const RETRY_AFTER_MS: u64 = 30_000;

fn failed_lately(request: &str, now: u64) -> bool {
    let failures = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    failures
        .get(request)
        .is_some_and(|at| now.abs_diff(*at) < RETRY_AFTER_MS)
}

fn note_failure(request: String, now: u64) {
    let mut failures = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    failures.retain(|_, at| now.abs_diff(*at) < RETRY_AFTER_MS);
    failures.insert(request, now);
}

fn forget_failure(request: &str) {
    let mut failures = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    failures.remove(request);
}

/// A page that says why there is no card instead of being one
#[derive(Debug, PartialEq)]
enum Notice {
    /// The service couldn't read the link this time
    Retry,
    NoCard,
}

fn notice(html: &str) -> Option<Notice> {
    let lower = html.to_ascii_lowercase();
    let meta = Meta::scan(html, &lower);
    // Cards carry the name of the link's site; only the service's own messages carry its name
    if !meta
        .get("og:site_name")
        .is_some_and(|name| name.trim().eq_ignore_ascii_case(EMBEDS_HOST))
    {
        return None;
    }
    Some(if lower.contains("?refresh") {
        Notice::Retry
    } else {
        Notice::NoCard
    })
}

/// A link that may be sent to the service
#[derive(Debug, PartialEq)]
struct EmbedLink {
    /// The link without its fragment
    canonical: String,
    /// The service's address for it
    request: String,
}

impl EmbedLink {
    fn new(input: &str) -> Option<Self> {
        let input = input.trim();
        if input.len() > MAX_INPUT_URL {
            return None;
        }
        let mut url = Url::parse(input).ok()?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
        {
            return None;
        }
        if let Some(original) = original_link(&url) {
            return Self::new(&original);
        }
        let Some(Host::Domain(host)) = url.host() else {
            return None;
        };
        let host = host.to_ascii_lowercase();
        if !is_public_domain(&host) || is_service_host(&host) {
            return None;
        }
        url.set_fragment(None);
        let mut request = format!("https://{EMBEDS_HOST}/{host}{}", url.path());
        if let Some(query) = url.query() {
            request.push('?');
            request.push_str(query);
        }
        Some(EmbedLink {
            canonical: url.into(),
            request,
        })
    }
}

impl EmbedLink {
    /// The address that makes the service look at the link again instead of repeating itself
    fn refreshed(&self) -> String {
        let separator = if self.request.contains('?') { '&' } else { '?' };
        format!("{}{separator}refresh", self.request)
    }
}

/// The service's short addresses: `x.embeds.now/user` stands for `x.com/user`
const SHORT_HOSTS: [(&str, &str); 23] = [
    ("sp", "open.spotify.com"),
    ("sl", "spotify.link"),
    ("x", "x.com"),
    ("tw", "twitter.com"),
    ("i", "instagram.com"),
    ("ig", "instagram.com"),
    ("tt", "tiktok.com"),
    ("vm", "vm.tiktok.com"),
    ("vt", "vt.tiktok.com"),
    ("r", "reddit.com"),
    ("rd", "redd.it"),
    ("fb", "facebook.com"),
    ("fw", "fb.watch"),
    ("th", "threads.com"),
    ("bs", "bsky.app"),
    ("ma", "mastodon.social"),
    ("pi", "pinterest.com"),
    ("pn", "pin.it"),
    ("li", "linkedin.com"),
    ("ld", "lnkd.in"),
    ("tb", "tumblr.com"),
    ("mw", "makerworld.com"),
    ("yt", "youtube.com"),
];

/// Spotify's paths are distinctive enough for the service to accept them without the site
const SPOTIFY_PATHS: [&str; 6] = ["track", "album", "artist", "playlist", "episode", "show"];

fn is_service_host(host: &str) -> bool {
    host == EMBEDS_HOST || host.ends_with(&format!(".{EMBEDS_HOST}"))
}

/// The link that one with the service's address stands for; `None` for every other link
fn original_link(url: &Url) -> Option<String> {
    let host = url.host_str()?.to_ascii_lowercase();
    if !is_service_host(&host) {
        return None;
    }
    let path = url.path().trim_start_matches('/');
    let rest = match host.strip_suffix(&format!(".{EMBEDS_HOST}")) {
        Some(short) if short != "www" => {
            let (_, site) = SHORT_HOSTS.iter().find(|(name, _)| *name == short)?;
            format!("{site}/{path}")
        }
        _ => {
            // A whole link may follow; the slashes of its scheme are often merged into one
            let path = ["https:", "http:"]
                .into_iter()
                .find_map(|scheme| path.strip_prefix(scheme))
                .unwrap_or(path)
                .trim_start_matches('/');
            let (first, after) = path.split_once('/')?;
            if after.is_empty() {
                return None;
            }
            if SPOTIFY_PATHS.contains(&first) {
                format!("open.spotify.com/{path}")
            } else if first.contains('.') {
                path.to_owned()
            } else {
                return None;
            }
        }
    };
    let query = url.query().map(|q| format!("?{q}")).unwrap_or_default();
    // Never the service again, which would be read forever
    let site = rest.split('/').next()?.to_ascii_lowercase();
    (!is_service_host(&site)).then(|| format!("https://{rest}{query}"))
}

/// A DNS name on the public internet (not an address, `localhost` or a local-network name)
fn is_public_domain(host: &str) -> bool {
    if host.len() > 253 || !host.contains('.') {
        return false;
    }
    if PRIVATE_SUFFIXES
        .iter()
        .any(|suffix| host.ends_with(suffix) || host == &suffix[1..])
    {
        return false;
    }
    let mut labels = host.split('.').peekable();
    while let Some(label) = labels.next() {
        let valid = !label.is_empty()
            && label.len() <= 63
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !valid {
            return false;
        }
        // "1.2.3.4"-like names are addresses whatever the URL parser made of them
        if labels.peek().is_none() && label.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    true
}

/// Busy or broken for now, which says nothing about the link. After about ten links in a minute the
/// service sends everything on to its original address, also links it has a card for.
fn is_busy(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status.is_server_error()
        || status.is_redirection()
}

/// The service's page for a link; `None` for everything but a plain HTML answer
async fn fetch_page(request_url: &str) -> Result<Option<String>> {
    // Redirects lead to the link's own site and must not be followed; the browser decides about
    // those itself. No cookie store is enabled, and no `Referer` is sent.
    #[cfg(not(target_arch = "wasm32"))]
    let builder = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none());
    #[cfg(target_arch = "wasm32")]
    let builder = reqwest::Client::builder();
    let client = builder
        .build()
        .map_err(|e| Error::Sdk(format!("link embed: {e}")))?;
    let request = async {
        let response = client
            .get(request_url)
            .header(reqwest::header::USER_AGENT, BOT_USER_AGENT)
            .header(reqwest::header::ACCEPT, "text/html")
            .send()
            .await
            .map_err(|e| Error::Sdk(format!("link embed: {e}")))?;
        let status = response.status();
        if is_busy(status) {
            return Err(Error::Sdk(format!("link embed: {status}")));
        }
        if status != reqwest::StatusCode::OK {
            return Ok(None);
        }
        let is_html = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                value
                    .trim_start()
                    .to_ascii_lowercase()
                    .starts_with("text/html")
            });
        if !is_html {
            return Ok(None);
        }
        let body = read_limited(response, MAX_BODY)
            .await
            .map_err(|e| Error::Sdk(format!("link embed: {e}")))?;
        Ok(Some(String::from_utf8_lossy(&body).into_owned()))
    };
    with_timeout(request, REQUEST_TIMEOUT)
        .await
        .unwrap_or_else(|| Err(Error::Sdk("link embed: timed out".into())))
}

fn parse_page(html: &str, link: &str) -> Option<LinkEmbedCard> {
    let lower = html.to_ascii_lowercase();
    let meta = Meta::scan(html, &lower);
    let service = meta
        .get("og:site_name")
        .map(|name| single_line(name, MAX_SERVICE))
        .filter(|name| !name.is_empty())
        .or_else(|| {
            let host = Url::parse(link).ok()?.host_str()?.to_owned();
            Some(host.strip_prefix("www.").unwrap_or(&host).to_owned())
        })?;
    let url = meta
        .get("og:url")
        .and_then(clean_url)
        .unwrap_or_else(|| link.to_owned());

    let component = script_json(html, &lower);
    let (accent, mut blocks) = match component.as_ref().and_then(parse_component) {
        Some(parsed) => parsed,
        None => (
            meta.get("theme-color").and_then(parse_hex_color),
            open_graph_blocks(&meta)?,
        ),
    };
    if let Some(cover) = meta.get("og:image").and_then(clean_url) {
        add_cover(&mut blocks, &cover);
    }
    Some(LinkEmbedCard {
        service,
        url,
        accent,
        blocks,
    })
}

/// Puts the page's picture where the card leaves it out: on its only video, or beside the text of
/// a song or podcast clip
fn add_cover(blocks: &mut [LinkEmbedBlock], cover: &str) {
    let mut media = blocks.iter_mut().filter_map(|block| match block {
        LinkEmbedBlock::Gallery { items } => Some(items),
        _ => None,
    });
    let (Some(items), None) = (media.next(), media.next()) else {
        return;
    };
    let [item] = items.as_mut_slice() else {
        return;
    };
    match item.kind {
        LinkEmbedMediaKind::Video => item.poster = Some(cover.to_owned()),
        LinkEmbedMediaKind::Audio => {
            let text = blocks.iter_mut().find_map(|block| match block {
                LinkEmbedBlock::Text { thumbnail, .. } => Some(thumbnail),
                _ => None,
            });
            if let Some(thumbnail @ None) = text {
                *thumbnail = Some(LinkEmbedMedia {
                    url: cover.to_owned(),
                    kind: LinkEmbedMediaKind::Image,
                    description: None,
                    poster: None,
                });
            }
        }
        LinkEmbedMediaKind::Image => {}
    }
}

/// The card's accent and blocks; `None` when it has no block worth showing
fn parse_component(root: &Value) -> Option<(Option<u32>, Vec<LinkEmbedBlock>)> {
    let component = root.get("component")?;
    let accent = component
        .get("accent_color")
        .and_then(Value::as_u64)
        .filter(|color| *color <= 0xFF_FFFF)
        .map(|color| color as u32);
    let mut blocks = Vec::new();
    match component.get("components").and_then(Value::as_array) {
        Some(children) if component.get("type").and_then(Value::as_u64) == Some(17) => {
            for child in children {
                push_block(&mut blocks, parse_child(child));
            }
        }
        _ => push_block(&mut blocks, parse_child(component)),
    }
    while matches!(blocks.last(), Some(LinkEmbedBlock::Separator)) {
        blocks.pop();
    }
    blocks.truncate(MAX_BLOCKS);
    if blocks.is_empty() {
        return None;
    }
    Some((accent, blocks))
}

fn push_block(blocks: &mut Vec<LinkEmbedBlock>, block: Option<LinkEmbedBlock>) {
    match block {
        // A separator starts nothing and doubles nothing
        Some(LinkEmbedBlock::Separator)
            if blocks.is_empty() || matches!(blocks.last(), Some(LinkEmbedBlock::Separator)) => {}
        Some(block) => blocks.push(block),
        None => {}
    }
}

fn parse_child(child: &Value) -> Option<LinkEmbedBlock> {
    match child.get("type")?.as_u64()? {
        9 => {
            let markdown = join_texts(child.get("components"));
            if markdown.is_empty() {
                return None;
            }
            let thumbnail = child
                .get("accessory")
                .filter(|accessory| accessory.get("type").and_then(Value::as_u64) == Some(11))
                .and_then(parse_media);
            Some(LinkEmbedBlock::Text {
                markdown,
                thumbnail,
            })
        }
        10 => {
            let markdown = clean_text(child.get("content")?.as_str()?, MAX_TEXT);
            (!markdown.trim().is_empty()).then_some(LinkEmbedBlock::Text {
                markdown,
                thumbnail: None,
            })
        }
        12 => {
            let items: Vec<_> = child
                .get("items")?
                .as_array()?
                .iter()
                .filter_map(parse_media)
                .take(MAX_GALLERY)
                .collect();
            (!items.is_empty()).then_some(LinkEmbedBlock::Gallery { items })
        }
        14 => Some(LinkEmbedBlock::Separator),
        1 => {
            let buttons: Vec<_> = child
                .get("components")?
                .as_array()?
                .iter()
                .filter_map(parse_button)
                .take(MAX_BUTTONS)
                .collect();
            (!buttons.is_empty()).then_some(LinkEmbedBlock::Buttons { buttons })
        }
        _ => None,
    }
}

/// The text displays of a section, one per line
fn join_texts(components: Option<&Value>) -> String {
    let texts: Vec<&str> = components
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|part| part.get("type").and_then(Value::as_u64) == Some(10))
        .filter_map(|part| part.get("content")?.as_str())
        .collect();
    let joined = clean_text(&texts.join("\n"), MAX_TEXT);
    if joined.trim().is_empty() {
        String::new()
    } else {
        joined
    }
}

/// A gallery item or thumbnail: `{ "media": { "url" }, "description" }`
fn parse_media(item: &Value) -> Option<LinkEmbedMedia> {
    let url = clean_url(item.get("media")?.get("url")?.as_str()?)?;
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .map(|text| single_line(text, MAX_DESCRIPTION))
        .filter(|text| !text.is_empty());
    Some(LinkEmbedMedia {
        kind: media_kind(&url),
        url,
        description,
        poster: None,
    })
}

fn parse_button(button: &Value) -> Option<LinkEmbedButton> {
    if button.get("type")?.as_u64()? != 2 {
        return None;
    }
    let url = clean_url(button.get("url")?.as_str()?)?;
    if is_service_host(Url::parse(&url).ok()?.host_str()?) {
        return None;
    }
    let label = single_line(button.get("label")?.as_str()?, MAX_LABEL);
    (!label.is_empty()).then_some(LinkEmbedButton { label, url })
}

/// Cards for pages that have Open Graph tags but no component card
fn open_graph_blocks(meta: &Meta) -> Option<Vec<LinkEmbedBlock>> {
    let title = meta
        .get("og:title")
        .map(|text| single_line(text, MAX_TEXT))
        .filter(|text| !text.is_empty());
    let description = meta
        .get("og:description")
        .map(|text| clean_text(text, MAX_TEXT))
        .filter(|text| !text.trim().is_empty());
    let mut blocks = Vec::new();
    let markdown = match (title, description) {
        (Some(title), Some(description)) => Some(format!("**{title}**\n{description}")),
        (Some(title), None) => Some(format!("**{title}**")),
        (None, Some(description)) => Some(description),
        (None, None) => None,
    };
    if let Some(markdown) = markdown {
        blocks.push(LinkEmbedBlock::Text {
            markdown: clean_text(&markdown, MAX_TEXT),
            thumbnail: None,
        });
    }
    let video = ["og:video:secure_url", "og:video", "og:video:url"]
        .into_iter()
        .find_map(|key| meta.get(key).and_then(clean_url));
    let media = match video {
        Some(url) => Some(LinkEmbedMedia {
            kind: media_kind(&url),
            url,
            description: None,
            poster: None,
        }),
        None => ["og:image:secure_url", "og:image", "og:image:url"]
            .into_iter()
            .find_map(|key| meta.get(key).and_then(clean_url))
            .map(|url| LinkEmbedMedia {
                kind: LinkEmbedMediaKind::Image,
                url,
                description: meta
                    .get("og:image:alt")
                    .map(|text| single_line(text, MAX_DESCRIPTION))
                    .filter(|text| !text.is_empty()),
                poster: None,
            }),
    };
    if let Some(media) = media {
        blocks.push(LinkEmbedBlock::Gallery { items: vec![media] });
    }
    (!blocks.is_empty()).then_some(blocks)
}

/// The kind of file a media URL points to, from its path's extension
fn media_kind(url: &str) -> LinkEmbedMediaKind {
    let parsed = Url::parse(url).ok();
    // The service wraps Spotify's sound clips in a video of the cover, for apps that only play those
    let is_clip = parsed.as_ref().is_some_and(|url| {
        url.host_str() == Some(EMBEDS_HOST)
            && ["/media/track-", "/media/episode-"]
                .iter()
                .any(|start| url.path().starts_with(start))
    });
    if is_clip {
        return LinkEmbedMediaKind::Audio;
    }
    let extension = parsed
        .and_then(|url| {
            let name = url.path().rsplit('/').next()?.to_ascii_lowercase();
            name.rsplit_once('.')
                .map(|(_, extension)| extension.to_owned())
        })
        .unwrap_or_default();
    match extension.as_str() {
        "mp4" | "m4v" | "webm" | "mov" => LinkEmbedMediaKind::Video,
        "mp3" | "m4a" | "aac" | "ogg" | "wav" | "opus" => LinkEmbedMediaKind::Audio,
        _ => LinkEmbedMediaKind::Image,
    }
}

/// An address an app may load or open: `https`, a public host, no credentials, not too long
fn clean_url(raw: impl AsRef<str>) -> Option<String> {
    let raw = raw.as_ref().trim();
    if raw.len() > MAX_MEDIA_URL {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let Some(Host::Domain(host)) = url.host() else {
        return None;
    };
    if !is_public_domain(host) {
        return None;
    }
    let url = String::from(url);
    (url.len() <= MAX_MEDIA_URL).then_some(url)
}

fn is_unsafe_char(c: char) -> bool {
    // Controls (but not the newline) and the characters that reorder text or hide it
    (c.is_control() && c != '\n')
        || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

/// Text without control characters, cut to `limit` characters (the last one `…` when cut)
fn clean_text(text: &str, limit: usize) -> String {
    let mut out = String::new();
    for (count, c) in text.chars().filter(|c| !is_unsafe_char(*c)).enumerate() {
        if count == limit {
            out.pop();
            out.push('…');
            return out;
        }
        out.push(c);
    }
    out
}

/// Like [`clean_text`], on one line, whitespace collapsed
fn single_line(text: &str, limit: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    clean_text(&flat, limit).trim().to_owned()
}

fn parse_hex_color(value: impl AsRef<str>) -> Option<u32> {
    let hex = value.as_ref().trim().strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

/// The JSON of the page's `<script id="discord:component-embed">`
fn script_json(html: &str, lower: &str) -> Option<Value> {
    let mut from = 0;
    while let Some(found) = lower[from..].find("<script") {
        let start = from + found;
        let (attributes, body_start) = parse_tag(html, start + "<script".len())?;
        from = body_start;
        if !attributes
            .iter()
            .any(|(name, value)| name == "id" && value == COMPONENT_SCRIPT_ID)
        {
            continue;
        }
        let end = lower[body_start..].find("</script")?;
        return serde_json::from_str(&html[body_start..body_start + end]).ok();
    }
    None
}

/// The attributes of the tag whose name ended at `from`, and where the tag ends. Names are
/// lowercased; values are as written, with quotes removed.
fn parse_tag(html: &str, from: usize) -> Option<(Vec<(String, String)>, usize)> {
    let bytes = html.as_bytes();
    let mut attributes = Vec::new();
    let mut i = from;
    loop {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if bytes.get(i)? == &b'>' {
            return Some((attributes, i + 1));
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && !matches!(bytes[i], b'=' | b'>' | b'/')
        {
            i += 1;
        }
        let name = html[name_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if bytes.get(i) == Some(&b'=') {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            match bytes.get(i)? {
                quote @ (b'"' | b'\'') => {
                    let start = i + 1;
                    let length = html[start..].find(*quote as char)?;
                    value = html[start..start + length].to_owned();
                    i = start + length + 1;
                }
                _ => {
                    let start = i;
                    while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                        i += 1;
                    }
                    value = html[start..i].to_owned();
                }
            }
        }
        if !name.is_empty() {
            attributes.push((name, value));
        }
    }
}

/// The `<meta>` tags of a page's head, keyed by `property` (or `name`)
struct Meta(Vec<(String, String)>);

impl Meta {
    fn scan(html: &str, lower: &str) -> Self {
        // Only the head: the component script comes after it, and its JSON isn't markup
        let head = lower.find("<script").unwrap_or(lower.len());
        let head = lower[..head].find("</head").unwrap_or(head);
        let mut tags = Vec::new();
        let mut from = 0;
        while from < head {
            let Some(found) = lower[from..head].find("<meta") else {
                break;
            };
            let start = from + found + "<meta".len();
            let Some((attributes, end)) = parse_tag(html, start) else {
                break;
            };
            from = end;
            let key = attributes
                .iter()
                .find(|(name, _)| name == "property")
                .or_else(|| attributes.iter().find(|(name, _)| name == "name"));
            let content = attributes.iter().find(|(name, _)| name == "content");
            if let (Some((_, key)), Some((_, content))) = (key, content) {
                tags.push((key.to_ascii_lowercase(), decode_entities(content)));
            }
        }
        Meta(tags)
    }

    /// The first non-empty value of `key`
    fn get(&self, key: &str) -> Option<&String> {
        self.0
            .iter()
            .find(|(name, value)| name == key && !value.trim().is_empty())
            .map(|(_, value)| value)
    }
}

/// Attribute values as text: the five named entities and numeric ones
fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest.find(';').filter(|end| *end <= 10).and_then(|end| {
            let entity = &rest[1..end];
            let c = match entity {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                _ => {
                    let number = entity.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => number.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((c, end + 1))
        });
        match decoded {
            Some((c, length)) => {
                out.push(c);
                rest = &rest[length..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const X_PAGE: &str = include_str!("link_embed/fixtures/x.html");
    const X: &str = include_str!("link_embed/fixtures/x.json");
    const INSTAGRAM: &str = include_str!("link_embed/fixtures/instagram.json");
    const REDDIT: &str = include_str!("link_embed/fixtures/reddit.json");
    const MASTODON: &str = include_str!("link_embed/fixtures/mastodon.json");
    const SPOTIFY: &str = include_str!("link_embed/fixtures/spotify.json");
    const SPOTIFY_TRACK: &str = include_str!("link_embed/fixtures/spotifyTrack.json");
    const UNSUPPORTED: &str = include_str!("link_embed/fixtures/unsupported.html");

    const LINK: &str = "https://example.com/post/1";

    fn page(json: &str) -> String {
        format!(
            r#"<!DOCTYPE html><html><head><meta property="og:site_name" content="Example"/><script id="discord:component-embed" type="application/json">{json}</script></head></html>"#
        )
    }

    fn card(json: &str) -> LinkEmbedCard {
        parse_page(&page(json), LINK).expect("a card")
    }

    fn component(children: &str) -> String {
        format!(r#"{{"component":{{"type":17,"accent_color":255,"components":[{children}]}}}}"#)
    }

    fn texts(card: &LinkEmbedCard) -> Vec<&str> {
        card.blocks
            .iter()
            .filter_map(|block| match block {
                LinkEmbedBlock::Text { markdown, .. } => Some(markdown.as_str()),
                _ => None,
            })
            .collect()
    }

    fn gallery(card: &LinkEmbedCard) -> &[LinkEmbedMedia] {
        card.blocks
            .iter()
            .find_map(|block| match block {
                LinkEmbedBlock::Gallery { items } => Some(items.as_slice()),
                _ => None,
            })
            .unwrap_or_default()
    }

    fn buttons(card: &LinkEmbedCard) -> Vec<&LinkEmbedButton> {
        card.blocks
            .iter()
            .flat_map(|block| match block {
                LinkEmbedBlock::Buttons { buttons } => buttons.iter().collect(),
                _ => Vec::new(),
            })
            .collect()
    }

    #[test]
    fn x_post_has_text_with_avatar_video_and_button() {
        let card = parse_page(X_PAGE, "https://x.com/fallback").expect("a card");
        assert_eq!(card.service, "X/Twitter");
        assert_eq!(
            card.url,
            "https://x.com/JesseCohenInv/status/2120962452137431338"
        );
        assert_eq!(card.accent, Some(1_940_464));
        assert_eq!(card.blocks.len(), 3);
        let LinkEmbedBlock::Text {
            markdown,
            thumbnail: Some(avatar),
        } = &card.blocks[0]
        else {
            panic!("text with an avatar first: {:?}", card.blocks[0]);
        };
        assert!(markdown
            .starts_with("**[Jesse Cohen (@JesseCohenInv)](https://x.com/JesseCohenInv)**\n"));
        assert!(markdown.contains("\n-# 12 November 2026\n"));
        assert_eq!(avatar.kind, LinkEmbedMediaKind::Image);
        assert_eq!(avatar.description.as_deref(), Some("Jesse Cohen"));
        let video = &gallery(&card)[0];
        assert_eq!(video.kind, LinkEmbedMediaKind::Video);
        assert!(video.url.starts_with("https://video.twimg.com/"));
        assert_eq!(
            buttons(&card)[0],
            &LinkEmbedButton {
                label: "Open on X".into(),
                url: "https://x.com/JesseCohenInv/status/2120962452137431338".into()
            }
        );
        // The same card from the bare JSON
        assert_eq!(texts(&card), texts(&self::card(X)));
    }

    #[test]
    fn instagram_keeps_bare_text_and_video_and_drops_the_donate_button() {
        let card = card(INSTAGRAM);
        assert_eq!(texts(&card), ["**@mellythesciencegeek**"]);
        assert_eq!(gallery(&card)[0].kind, LinkEmbedMediaKind::Video);
        assert_eq!(
            gallery(&card)[0].url,
            "https://embeds.now/media/ig/Df7kllksYsl/1.mp4"
        );
        assert!(matches!(card.blocks[2], LinkEmbedBlock::Separator));
        let buttons = buttons(&card);
        assert_eq!(buttons.len(), 1);
        assert_eq!(buttons[0].label, "Open on Instagram");
        assert_eq!(card.accent, Some(15_436_852));
    }

    #[test]
    fn reddit_gallery_has_all_ten_images() {
        let card = card(REDDIT);
        let items = gallery(&card);
        assert_eq!(items.len(), 10);
        assert!(items
            .iter()
            .all(|item| item.kind == LinkEmbedMediaKind::Image
                && item.url.starts_with("https://i.redd.it/")));
        assert_eq!(buttons(&card).len(), 1);
    }

    #[test]
    fn mastodon_has_an_avatar_and_a_video() {
        let card = card(MASTODON);
        assert!(matches!(
            &card.blocks[0],
            LinkEmbedBlock::Text {
                thumbnail: Some(avatar),
                ..
            } if avatar.description.as_deref() == Some("Mastodon (@Mastodon)")
        ));
        assert_eq!(gallery(&card)[0].kind, LinkEmbedMediaKind::Video);
        assert_eq!(
            buttons(&card)[0].url,
            "https://mastodon.social/@Mastodon/116839714185151652"
        );
    }

    #[test]
    fn spotify_album_keeps_both_buttons() {
        let card = card(SPOTIFY);
        assert!(matches!(
            &card.blocks[0],
            LinkEmbedBlock::Text {
                thumbnail: Some(cover),
                ..
            } if cover.description.as_deref() == Some("Everybody Scream Tour Live cover")
        ));
        let labels: Vec<_> = buttons(&card).iter().map(|b| b.label.clone()).collect();
        assert_eq!(labels, ["Open on Spotify", "See artist"]);
        let track = self::card(SPOTIFY_TRACK);
        assert_eq!(track.blocks.len(), 3);
        assert_eq!(gallery(&track)[0].kind, LinkEmbedMediaKind::Audio);
    }

    #[test]
    fn redirect_pages_and_pages_without_a_card_are_none() {
        assert_eq!(parse_page(UNSUPPORTED, LINK), None);
        assert_eq!(parse_page("", LINK), None);
        assert_eq!(
            parse_page("<html><head><title>Hi</title></head></html>", LINK),
            None
        );
        // Broken and empty cards
        assert_eq!(parse_page(&page("{not json"), LINK), None);
        assert_eq!(parse_page(&page("{}"), LINK), None);
        assert_eq!(
            parse_page(&page(&component(r#"{"type":99},{"type":14}"#)), LINK),
            None
        );
    }

    #[test]
    fn open_graph_tags_make_a_card_without_the_component() {
        let html = r##"<html><head>
            <meta property="og:site_name" content="Blog &amp; Co"/>
            <meta property="og:url" content="https://blog.example/p?a=1&amp;b=2"/>
            <meta property="og:title" content="A &quot;title&quot;"/>
            <meta property="og:description" content='Line one -> two'/>
            <meta name="theme-color" content="#1d9bf0"/>
            <meta property="og:image" content="https://blog.example/cover.jpg"/>
            <meta property="og:image:alt" content="A cover"/>
            </head><body><script id="discord:component-embed">{"component":{"type":17}}</script></body></html>"##;
        let card = parse_page(html, LINK).expect("a card");
        assert_eq!(card.service, "Blog & Co");
        assert_eq!(card.url, "https://blog.example/p?a=1&b=2");
        assert_eq!(card.accent, Some(0x1d9bf0));
        assert_eq!(texts(&card), ["**A \"title\"**\nLine one -> two"]);
        assert_eq!(
            gallery(&card),
            [LinkEmbedMedia {
                url: "https://blog.example/cover.jpg".into(),
                kind: LinkEmbedMediaKind::Image,
                description: Some("A cover".into()),
                poster: None,
            }]
        );
    }

    #[test]
    fn open_graph_video_wins_over_the_poster_image() {
        let html = r#"<head><meta property="og:title" content="Clip"/>
            <meta property="og:image" content="https://cdn.example/poster.jpg"/>
            <meta property="og:video" content="http://cdn.example/clip.mp4"/>
            <meta property="og:video:secure_url" content="https://cdn.example/clip.mp4"/></head>"#;
        let card = parse_page(html, "https://www.example.com/clip").expect("a card");
        assert_eq!(card.service, "example.com");
        assert_eq!(card.url, "https://www.example.com/clip");
        assert_eq!(gallery(&card)[0].url, "https://cdn.example/clip.mp4");
        assert_eq!(gallery(&card)[0].kind, LinkEmbedMediaKind::Video);
        assert_eq!(
            parse_page(
                r#"<head><meta property="og:type" content="x"/></head>"#,
                LINK
            ),
            None
        );
    }

    #[test]
    fn song_clips_are_audio_beside_their_cover() {
        let html = format!(
            r#"<head><meta property="og:site_name" content="Spotify"/><meta property="og:image" content="https://i.scdn.co/image/cover"/><script id="discord:component-embed" type="application/json">{SPOTIFY_TRACK}</script></head>"#
        );
        let card = parse_page(&html, LINK).expect("a card");
        assert_eq!(gallery(&card)[0].kind, LinkEmbedMediaKind::Audio);
        let LinkEmbedBlock::Text { thumbnail, .. } = &card.blocks[0] else {
            panic!("text first");
        };
        assert_eq!(
            thumbnail.as_ref().map(|media| media.url.as_str()),
            Some("https://i.scdn.co/image/cover")
        );
    }

    #[test]
    fn a_single_video_has_the_page_picture_as_its_poster() {
        let card = parse_page(X_PAGE, LINK).expect("a card");
        let video = &gallery(&card)[0];
        assert_eq!(video.kind, LinkEmbedMediaKind::Video);
        assert!(video.poster.is_some());
    }

    #[test]
    fn messages_of_the_service_are_not_cards() {
        let says = |text: &str| {
            format!(
                r#"<head><meta property="og:site_name" content="embeds.now"/><script id="discord:component-embed">{{"component":{{"type":17,"components":[{{"type":10,"content":"{text}"}}]}}}}</script></head>"#
            )
        };
        assert_eq!(
            notice(&says(
                "Sorry, this link couldn't be loaded. Add ?refresh to the end"
            )),
            Some(Notice::Retry)
        );
        assert_eq!(
            notice(&says("This doesn't exist anymore, is private")),
            Some(Notice::NoCard)
        );
        assert_eq!(notice(X_PAGE), None);
    }

    #[test]
    fn a_failed_link_is_left_alone_for_a_while() {
        let request = "https://embeds.now/example.com/failed";
        assert!(!failed_lately(request, 1_000));
        note_failure(request.into(), 1_000);
        assert!(failed_lately(request, 1_000 + RETRY_AFTER_MS - 1));
        assert!(!failed_lately(
            "https://embeds.now/example.com/other",
            1_000
        ));
        assert!(!failed_lately(request, 1_000 + RETRY_AFTER_MS));
    }

    #[test]
    fn an_answer_settles_the_failure() {
        let link = || EmbedLink::new("https://x.com/settle/status/1").unwrap();
        assert!(settle(Ok(Answer::Retry), link(), 1_000).is_err());
        assert!(failed_lately(&link().request, 2_000));
        assert_eq!(settle(Ok(Answer::Card(None)), link(), 2_000).unwrap(), None);
        assert!(!failed_lately(&link().request, 2_000));
    }

    #[test]
    fn a_redirect_is_not_an_answer() {
        let busy = |code: u16| is_busy(reqwest::StatusCode::from_u16(code).unwrap());
        assert!(busy(302) && busy(429) && busy(503));
        assert!(!busy(200) && !busy(404));
    }

    #[test]
    fn looking_again_keeps_the_query() {
        let refreshed = |url: &str| EmbedLink::new(url).unwrap().refreshed();
        assert_eq!(
            refreshed("https://x.com/a/status/1"),
            "https://embeds.now/x.com/a/status/1?refresh"
        );
        assert_eq!(
            refreshed("https://x.com/a/status/1?R5="),
            "https://embeds.now/x.com/a/status/1?R5=&refresh"
        );
    }

    #[test]
    fn links_with_the_service_address_stand_for_the_original() {
        let canonical = |url: &str| EmbedLink::new(url).map(|link| link.canonical);
        for (written, original) in [
            ("embeds.now/x.com/jack/status/20", "x.com/jack/status/20"),
            (
                "www.embeds.now/https://x.com/jack/status/20",
                "x.com/jack/status/20",
            ),
            ("embeds.now/https:/x.com/jack", "x.com/jack"),
            ("x.embeds.now/jack/status/20", "x.com/jack/status/20"),
            (
                "ig.embeds.now/p/abcde/?img_index=2",
                "instagram.com/p/abcde/?img_index=2",
            ),
            ("embeds.now/track/abc", "open.spotify.com/track/abc"),
            ("sp.embeds.now/track/abc", "open.spotify.com/track/abc"),
        ] {
            assert_eq!(
                canonical(&format!("https://{written}")),
                Some(format!("https://{original}")),
                "{written}"
            );
        }
        for nothing in [
            "embeds.now",
            "embeds.now/nvidia",
            "embeds.now/changelog",
            "embeds.now/embeds.now/x.com/jack",
            "embeds.now/localhost/admin",
            "embeds.now/192.168.1.1/admin",
            "nope.embeds.now/jack",
        ] {
            assert_eq!(canonical(&format!("https://{nothing}")), None, "{nothing}");
        }
    }

    #[test]
    fn malicious_cards_are_cleaned() {
        let big = "x".repeat(10_000);
        let gallery_items: String = (0..100)
            .map(|i| format!(r#"{{"media":{{"url":"https://cdn.example/{i}.png"}}}}"#))
            .collect::<Vec<_>>()
            .join(",");
        let blocks: String = (0..40)
            .map(|i| format!(r#"{{"type":10,"content":"block {i}"}}"#))
            .collect::<Vec<_>>()
            .join(",");
        let json = component(&format!(
            r#"{{"type":9,"components":[{{"type":10,"content":"a\u0007b\tc\r\nd\u202eE{big}"}}],
                "accessory":{{"type":11,"media":{{"url":"http://cdn.example/a.png"}}}}}},
            {{"type":12,"items":[{{"media":{{"url":"http://cdn.example/a.mp4"}}}},
                {{"media":{{"url":"javascript:alert(1)"}}}},
                {{"media":{{"url":"https://user:pw@cdn.example/a.png"}}}},
                {{"media":{{"url":"https://127.0.0.1/a.png"}}}},
                {{"media":{{"url":"https://localhost/a.png"}}}},
                {{"media":{{"url":"https://cdn.example/{long}.png"}}}},
                {gallery_items}]}},
            {{"type":1,"components":[
                {{"type":2,"style":5,"url":"javascript:alert(1)","label":"Evil"}},
                {{"type":2,"style":5,"url":"http://example.com/","label":"Plain"}},
                {{"type":2,"style":5,"url":"https://embeds.now/go/support","label":"Donate"}},
                {{"type":2,"style":5,"url":"https://www.embeds.now/x","label":"Donate"}},
                {{"type":2,"style":2,"custom_id":"x","label":"No url"}},
                {{"type":2,"style":5,"url":"https://a.example/1","label":"1"}},
                {{"type":2,"style":5,"url":"https://a.example/2","label":"2"}},
                {{"type":2,"style":5,"url":"https://a.example/3","label":"3"}},
                {{"type":2,"style":5,"url":"https://a.example/4","label":"4"}},
                {{"type":2,"style":5,"url":"https://a.example/5","label":"5"}},
                {{"type":2,"style":5,"url":"https://a.example/6","label":"6"}}]}},
            {blocks}"#,
            long = "a".repeat(3000),
        ));
        let json = json.replace("accent_color\":255", "accent_color\":16777216");
        let card = card(&json);
        assert_eq!(card.accent, None);
        assert_eq!(card.blocks.len(), MAX_BLOCKS);
        let LinkEmbedBlock::Text {
            markdown,
            thumbnail,
        } = &card.blocks[0]
        else {
            panic!("text first");
        };
        assert_eq!(markdown.chars().count(), MAX_TEXT);
        assert!(markdown.ends_with('…'));
        assert!(markdown.starts_with("abc\ndE"));
        assert_eq!(*thumbnail, None);
        let items = gallery(&card);
        assert_eq!(items.len(), MAX_GALLERY);
        assert!(
            items
                .iter()
                .all(|item| item.url.starts_with("https://cdn.example/")
                    && item.url.ends_with(".png"))
        );
        let buttons = buttons(&card);
        assert_eq!(buttons.len(), MAX_BUTTONS);
        assert!(buttons
            .iter()
            .all(|b| b.url.starts_with("https://a.example/")));
    }

    #[test]
    fn accent_and_separators() {
        let json = |color: &str| {
            format!(
                r#"{{"component":{{"type":17,"accent_color":{color},"components":[{{"type":14}},{{"type":10,"content":"hi"}},{{"type":14}},{{"type":14}},{{"type":14}}]}}}}"#
            )
        };
        let card = card(&json("16777215"));
        assert_eq!(card.accent, Some(0xFF_FFFF));
        // Separators neither lead, double nor trail
        assert_eq!(card.blocks.len(), 1);
        assert_eq!(self::card(&json("-1")).accent, None);
        assert_eq!(self::card(&json("1.5")).accent, None);
    }

    #[test]
    fn media_kinds_follow_the_extension() {
        use media_kind as kind;
        assert_eq!(
            kind("https://a.example/v.MP4?x=.png"),
            LinkEmbedMediaKind::Video
        );
        assert_eq!(kind("https://a.example/v.webm"), LinkEmbedMediaKind::Video);
        assert_eq!(kind("https://a.example/v.mov"), LinkEmbedMediaKind::Video);
        assert_eq!(kind("https://a.example/s.opus"), LinkEmbedMediaKind::Audio);
        assert_eq!(kind("https://a.example/s.m4a"), LinkEmbedMediaKind::Audio);
        assert_eq!(kind("https://a.example/i.jpg"), LinkEmbedMediaKind::Image);
        assert_eq!(kind("https://a.example/avatar"), LinkEmbedMediaKind::Image);
        assert_eq!(kind("https://a.mp4/avatar"), LinkEmbedMediaKind::Image);
    }

    #[test]
    fn text_is_cut_on_character_boundaries() {
        assert_eq!(clean_text("héllo", 10), "héllo");
        assert_eq!(clean_text("héllo", 5), "héllo");
        assert_eq!(clean_text("héllo wörld", 5), "héll…");
        assert_eq!(clean_text("日本語のテキスト", 3), "日本…");
        assert_eq!(single_line("  a\nb \r\n c ", 20), "a b c");
    }

    #[test]
    fn script_parsing_survives_odd_markup() {
        let html = r#"<script src=x></script><SCRIPT type='application/json' ID='discord:component-embed'>{"component":{"type":17,"components":[{"type":10,"content":"hi </b>"}]}}</SCRIPT>"#;
        let json = script_json(html, &html.to_ascii_lowercase()).expect("json");
        let (_, blocks) = parse_component(&json).expect("blocks");
        assert_eq!(
            blocks,
            [LinkEmbedBlock::Text {
                markdown: "hi </b>".into(),
                thumbnail: None
            }]
        );
        assert_eq!(
            script_json(
                "<script id=\"discord:component-embed\">{",
                "<script id=\"discord:component-embed\">{"
            ),
            None
        );
        assert_eq!(script_json("<script id=\"x\" ", "<script id=\"x\" "), None);
    }

    #[test]
    fn links_are_validated() {
        for bad in [
            "http://x.com/a",
            "https://127.0.0.1/a",
            "https://0x7f.1/a",
            "https://[::1]/a",
            "https://192.168.1.2/a",
            "https://localhost/a",
            "https://intranet/a",
            "https://printer.local/a",
            "https://nas.internal/a",
            "https://box.lan/a",
            "https://router.home.arpa/a",
            "https://app.localhost/a",
            "https://user@x.com/a",
            "https://user:pw@x.com/a",
            "https://x.com:8443/a",
            "https://x.com../a",
            "https://1.2.3.999/a",
            "ftp://x.com/a",
            "javascript:alert(1)",
            "x.com/a",
            "",
        ] {
            assert_eq!(EmbedLink::new(bad), None, "{bad}");
        }
        let too_long = format!("https://x.com/{}", "a".repeat(MAX_INPUT_URL));
        assert_eq!(EmbedLink::new(&too_long), None);
        // The default port is the same as none
        assert!(EmbedLink::new("https://x.com:443/a").is_some());
    }

    #[test]
    fn requests_keep_the_path_and_query() {
        let link = EmbedLink::new("https://X.com/User/status/1?s=20&t=a%20b#frag").unwrap();
        assert_eq!(link.canonical, "https://x.com/User/status/1?s=20&t=a%20b");
        assert_eq!(
            link.request,
            "https://embeds.now/x.com/User/status/1?s=20&t=a%20b"
        );
        let bare = EmbedLink::new("  https://WWW.Instagram.com  ").unwrap();
        assert_eq!(bare.request, "https://embeds.now/www.instagram.com/");
        let encoded = EmbedLink::new("https://bsky.app/profile/x/post/3?q=%E3%81%82").unwrap();
        assert_eq!(
            encoded.request,
            "https://embeds.now/bsky.app/profile/x/post/3?q=%E3%81%82"
        );
        let slashes = EmbedLink::new("https://x.com//a//").unwrap();
        assert_eq!(slashes.request, "https://embeds.now/x.com//a//");
        assert!(!bare.request.contains("embeds.now//"));
    }

    #[test]
    fn entities_decode() {
        assert_eq!(
            decode_entities("a &amp; b &lt;&gt; &#39;x&#x27; &#65;"),
            "a & b <> 'x' A"
        );
        assert_eq!(
            decode_entities("&bogus; & &#xZZ; &amp"),
            "&bogus; & &#xZZ; &amp"
        );
    }
}
