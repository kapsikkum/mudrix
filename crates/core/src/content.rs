use std::collections::{HashMap, HashSet};
use std::{collections::VecDeque, sync::Mutex};

use matrix_sdk::ruma::{
    events::{
        message::TextContentBlock,
        poll::start::{PollContentBlock, PollKind},
        room::message::{FormattedBody, MessageFormat, MessageType},
    },
    html::{Html, ListBehavior, PropertiesNames, SanitizerConfig},
    OwnedUserId, UserId,
};
use matrix_sdk_crypto::types::events::UtdCause;
use matrix_sdk_ui::timeline::{
    EncryptedMessage, InReplyToDetails, MsgLikeKind, TimelineDetails, TimelineItemContent,
};
use serde::Serialize;
use serde_json::Value;

use crate::{live_location::LiveLocationView, persona::PersonaView};

/// What happened to a room pack in a state change
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum PackChangeKind {
    Created,
    AddedImages,
    RemovedImages,
    Renamed,
    Deleted,
    Changed,
}

/// What a message shows. Media keeps its source opaque; pass it to
/// [`crate::MudrixClient::media`] to get the (decrypted) bytes.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EntryContent {
    Text {
        body: String,
        html: Option<String>,
        /// The formatting in `html` as blocks to draw; `None` when it has none
        rich: Option<Vec<crate::rich_text::RichBlock>>,
        /// The text with its spoilers masked; `None` when it has none
        masked: Option<String>,
        /// Markdown with `||` around its spoilers, to edit; `None` when it has none
        editable: Option<String>,
    },
    Notice {
        body: String,
        html: Option<String>,
        /// The formatting in `html` as blocks to draw; `None` when it has none
        rich: Option<Vec<crate::rich_text::RichBlock>>,
        /// The text with its spoilers masked; `None` when it has none
        masked: Option<String>,
        /// Markdown with `||` around its spoilers, to edit; `None` when it has none
        editable: Option<String>,
    },
    Emote {
        body: String,
        html: Option<String>,
        /// The formatting in `html` as blocks to draw; `None` when it has none
        rich: Option<Vec<crate::rich_text::RichBlock>>,
        /// The text with its spoilers masked; `None` when it has none
        masked: Option<String>,
        /// Markdown with `||` around its spoilers, to edit; `None` when it has none
        editable: Option<String>,
    },
    Image {
        media: MediaInfo,
    },
    Video {
        media: MediaInfo,
    },
    Audio {
        media: MediaInfo,
    },
    File {
        media: MediaInfo,
    },
    Sticker {
        body: String,
        media: MediaInfo,
    },
    Poll {
        poll: PollView,
    },
    /// Several media items in one message (MSC4274), with `body` as the caption
    Gallery {
        body: String,
        html: Option<String>,
        /// The formatting in `html` as blocks to draw; `None` when it has none
        rich: Option<Vec<crate::rich_text::RichBlock>>,
        /// The text with its spoilers masked; `None` when it has none
        masked: Option<String>,
        /// Markdown with `||` around its spoilers, to edit; `None` when it has none
        editable: Option<String>,
        items: Vec<GalleryItem>,
    },
    #[serde(rename_all = "camelCase")]
    Location {
        body: String,
        /// `geo:lat,long`
        geo_uri: String,
        description: Option<String>,
    },
    /// Someone sharing where they are for a while, shown on the event that started it
    LiveLocation {
        share: LiveLocationView,
    },
    /// An in-room request to verify, from the sender to `to`
    VerificationRequest {
        to: String,
    },
    /// Deleted, by the sender or a moderator (`by`)
    Redacted {
        by: Option<String>,
    },
    /// `reason`: unknown, sentBeforeWeJoined, verificationViolation, unsignedDevice,
    /// unknownDevice, historicalMessageAndBackupIsDisabled, withheldForUnverifiedOrInsecureDevice,
    /// withheldBySender, historicalMessageAndDeviceIsUnverified, malformed
    UnableToDecrypt {
        #[cfg_attr(feature = "typegen", specta(type = crate::rpc::types::UtdReason))]
        reason: String,
    },
    #[serde(rename_all = "camelCase")]
    Membership {
        user_id: String,
        display_name: Option<String>,
        change: Option<String>,
        reason: Option<String>,
        /// The member's picture
        avatar_url: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ProfileChange {
        user_id: String,
        /// Set when the display name changed
        display_name: Option<DisplayNameChange>,
        /// Set when the picture changed
        avatar: Option<AvatarChange>,
        /// The member's display name after the change
        current_display_name: Option<String>,
        /// The member's picture after the change
        avatar_url: Option<String>,
    },
    /// A room emoji, sticker or cosmetic pack was changed (MSC2545 / im.ponies.room_emotes)
    #[serde(rename_all = "camelCase")]
    PackChange {
        state_key: String,
        action: PackChangeKind,
        /// The pack's display name after the change, or its last known name for a deletion
        name: Option<String>,
        /// The previous display name when a pack was renamed or deleted
        previous_name: Option<String>,
        /// MXC URLs of the images involved, for a small preview strip
        preview_urls: Vec<String>,
    },
    /// Any other state change, with its content as sent
    #[serde(rename_all = "camelCase")]
    State {
        event_type: String,
        state_key: String,
        content: Value,
        prev_content: Option<Value>,
    },
    /// A call, shown on the first of its events
    Call {
        call: crate::call_history::CallHistoryView,
    },
    /// One of a call's other events: shown as part of its `call`
    CallPart,
    Other,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    /// Opaque media source (`{ url }` or `{ file }` for encrypted media)
    pub source: Value,
    pub thumbnail_source: Option<Value>,
    pub filename: String,
    /// The text sent along with the media, if any
    pub caption: Option<String>,
    pub mimetype: Option<String>,
    pub size: Option<u64>,
    pub width: Option<u64>,
    pub height: Option<u64>,
    pub duration_ms: Option<u64>,
    /// Blurred until clicked (MSC4193)
    pub spoiler: bool,
    pub spoiler_reason: Option<String>,
    /// A recorded voice message (MSC3245)
    pub voice: bool,
    /// Loudness samples 0-1024 for drawing voice messages (MSC1767)
    pub waveform: Option<Vec<u16>>,
    pub blurhash: Option<String>,
    /// Animated image (GIF, animated WebP); play on hover when autoplay is off
    pub is_animated: bool,
    /// The caption as sanitised HTML, if it was formatted
    pub caption_html: Option<String>,
    pub caption_rich: Option<Vec<crate::rich_text::RichBlock>>,
    /// The caption with its spoilers masked; `None` when it has none
    pub caption_masked: Option<String>,
    /// The caption's Markdown with `||` around its spoilers, to edit; `None` when it has none
    pub caption_editable: Option<String>,
}

/// One item of a gallery message (MSC4274)
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GalleryItem {
    pub kind: GalleryItemKind,
    pub media: MediaInfo,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum GalleryItemKind {
    Image,
    Video,
    Audio,
    File,
}

/// The stable type of a gallery message (MSC4274) and the one in use until it is accepted
pub(crate) const GALLERY_MSGTYPES: [&str; 2] = ["m.gallery", "dm.filament.gallery"];

type SentSpoiler = ((String, u64), Option<String>);

const SENT_SPOILERS_KEPT: usize = 64;

static SENT_SPOILERS: Mutex<VecDeque<SentSpoiler>> = Mutex::new(VecDeque::new());

/// Pending messages don't carry the extra fields they are sent with
pub(crate) fn remember_spoiler(filename: &str, size: u64, spoiler: bool, reason: Option<&str>) {
    let mut sent = SENT_SPOILERS.lock().expect("sent spoilers");
    sent.retain(|((name, bytes), _)| name != filename || *bytes != size);
    if !spoiler {
        return;
    }
    let reason = reason.filter(|r| !r.trim().is_empty());
    sent.push_back(((filename.to_owned(), size), reason.map(ToOwned::to_owned)));
    while sent.len() > SENT_SPOILERS_KEPT {
        sent.pop_front();
    }
}

pub(crate) fn restore_sent_spoiler(content: &mut EntryContent) {
    let (EntryContent::Image { media } | EntryContent::Video { media }) = content else {
        return;
    };
    let sent = SENT_SPOILERS.lock().expect("sent spoilers");
    let found = sent
        .iter()
        .find(|((name, size), _)| *name == media.filename && Some(*size) == media.size);
    if let Some((_, reason)) = found {
        media.spoiler = true;
        media.spoiler_reason = reason.clone();
    }
}

/// Fills in what typed contents drop: spoilers, voice and waveform, blurhash
fn enrich_media(media: &mut MediaInfo, raw: Option<&Value>) {
    let Some(raw) = raw else { return };
    let flag = raw
        .get("m.spoiler")
        .or_else(|| raw.get("page.codeberg.everypizza.msc4193.spoiler"));
    media.spoiler =
        matches!(flag, Some(Value::Bool(true))) || flag.and_then(Value::as_str) == Some("true");
    media.spoiler_reason = raw
        .get("m.spoiler.reason")
        .or_else(|| raw.get("page.codeberg.everypizza.msc4193.spoiler.reason"))
        .and_then(Value::as_str)
        .filter(|r| !r.is_empty())
        .map(ToOwned::to_owned);
    media.voice = raw.get("org.matrix.msc3245.voice").is_some() || raw.get("m.voice").is_some();
    media.waveform = raw
        .pointer("/org.matrix.msc1767.audio/waveform")
        .or_else(|| raw.pointer("/m.audio_details/waveform"))
        .and_then(Value::as_array)
        .map(|w| {
            w.iter()
                .filter_map(Value::as_u64)
                .map(|v| v.min(1024) as u16)
                .collect()
        });
    if media.duration_ms.is_none() {
        media.duration_ms = raw
            .pointer("/org.matrix.msc1767.audio/duration")
            .and_then(Value::as_u64);
    }
    if media.caption.is_some()
        && raw.get("format").and_then(Value::as_str) == Some("org.matrix.custom.html")
    {
        media.caption_html = raw
            .get("formatted_body")
            .and_then(Value::as_str)
            .map(sanitize);
    }
    enrich_image(media, raw);
}

fn read_caption(media: &mut MediaInfo) {
    (media.caption_rich, media.caption_masked) = rich_and_masked(media.caption_html.as_deref());
    media.caption_editable = editable(
        media.caption_rich.as_deref(),
        media.caption_masked.as_deref(),
    );
}

fn editable(rich: Option<&[crate::rich_text::RichBlock]>, masked: Option<&str>) -> Option<String> {
    masked.and(rich).map(crate::spoilers::editable)
}

fn rich_and_masked(
    html: Option<&str>,
) -> (Option<Vec<crate::rich_text::RichBlock>>, Option<String>) {
    let rich = html.and_then(crate::rich_text::rich_blocks);
    let masked = rich.as_deref().and_then(crate::rich_text::masked_text);
    (rich, masked)
}

/// A raw message content's text for showing outside the message, with spoilers masked
pub(crate) fn preview_body(content: &Value, fallback: Option<&str>) -> Option<String> {
    masked_body(content, fallback).or_else(|| {
        let body = content.get("body")?.as_str()?;
        Some(crate::persona::strip_body_fallback(body, fallback))
    })
}

pub(crate) fn masked_body(content: &Value, fallback: Option<&str>) -> Option<String> {
    let html = content.get("formatted_body")?.as_str()?;
    if !html.contains("data-mx-spoiler") {
        return None;
    }
    let html = crate::persona::strip_html_fallback(&sanitize(html), fallback);
    rich_and_masked(Some(&html)).1
}

fn enrich_image(media: &mut MediaInfo, raw: &Value) {
    let flag = |key: &str| match raw.pointer(key) {
        Some(Value::Bool(b)) => Some(*b),
        Some(Value::String(s)) if s == "true" => Some(true),
        _ => None,
    };
    media.is_animated = flag("/info/is_animated")
        .or_else(|| flag("/info/org.matrix.msc4230.is_animated"))
        .unwrap_or_else(|| {
            matches!(
                media.mimetype.as_deref().map(str::to_lowercase).as_deref(),
                Some("image/gif" | "image/webp" | "image/apng" | "image/avif")
            )
        });
    media.blurhash = raw
        .pointer("/info/xyz.amorgan.blurhash")
        .or_else(|| raw.pointer("/info/blurhash"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
}

/// A display name change: `from` is null when there was no name, `to` when it was removed
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DisplayNameChange {
    pub from: Option<String>,
    pub to: Option<String>,
}

/// What happened to a picture: the new one isn't named, as it is shown from the member list
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum AvatarChange {
    Changed,
    Removed,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PollView {
    pub question: String,
    /// Results are only shown once the poll ends
    pub undisclosed: bool,
    pub max_selections: u64,
    pub answers: Vec<PollAnswerView>,
    /// Answer IDs the user voted for
    pub my_votes: Vec<String>,
    pub total_votes: usize,
    pub ended: bool,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PollAnswerView {
    pub id: String,
    pub text: String,
    pub votes: usize,
}

/// The message a reply points at, as far as it's known yet
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ReplyPreview {
    #[serde(rename_all = "camelCase")]
    Ready {
        event_id: String,
        sender: String,
        sender_name: Option<String>,
        summary: String,
        /// The replied-to message as far as it's known (formatting, media, decryption failure)
        content: Box<EntryContent>,
        /// Per-message profile (MSC4144) the replied-to message was sent with
        persona: Option<PersonaView>,
    },
    /// Not loaded yet: call `loadReplyDetails(eventId)`
    #[serde(rename_all = "camelCase")]
    Unavailable { event_id: String },
    #[serde(rename_all = "camelCase")]
    Pending { event_id: String },
}

/// Matrix-spec sanitising plus what clients commonly send: `matrix:` links and custom emoji
pub(crate) fn sanitize(html: &str) -> String {
    let config = SanitizerConfig::compat()
        .remove_reply_fallback()
        .allow_attributes(
            [
                PropertiesNames {
                    parent: "img",
                    properties: &["data-mx-emoticon"],
                },
                PropertiesNames {
                    parent: "ol",
                    properties: &["type"],
                },
            ],
            ListBehavior::Add,
        );
    let html = Html::parse(html);
    html.sanitize_with(&config);
    html.to_string()
}

/// The text of a message's formatted body without its formatting, or `None` when it has none
pub(crate) fn formatted_text(html: &str) -> Option<String> {
    crate::rich_text::rich_blocks(&sanitize(html))
        .map(|blocks| crate::rich_text::plain_text(&blocks))
        .filter(|text| !text.trim().is_empty())
}

/// The HTML a message's Markdown turns into, as sending it without HTML would produce; `None`
/// when it has no formatting
pub fn markdown_to_html(body: &str) -> Option<String> {
    FormattedBody::markdown(crate::fences::on_own_lines(body)).map(|formatted| formatted.body)
}

/// Sanitised once here so every app renders the same safe subset
pub(crate) fn sanitized(formatted: Option<&FormattedBody>) -> Option<String> {
    let formatted = formatted?;
    (formatted.format == MessageFormat::Html).then(|| sanitize(&formatted.body))
}

fn media_source(json: &Value, plain: &str, encrypted: &str) -> Option<Value> {
    if let Some(url) = json.get(plain) {
        Some(serde_json::json!({ "url": url }))
    } else {
        json.get(encrypted)
            .map(|file| serde_json::json!({ "file": file }))
    }
}

fn media_info(msgtype: &MessageType) -> Option<MediaInfo> {
    let json = serde_json::to_value(msgtype).ok()?;
    let info = json.get("info").cloned().unwrap_or(Value::Null);
    let body = json
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let filename = json
        .get("filename")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    // Per spec, `body` is the caption when a separate filename is given
    let caption = filename
        .as_ref()
        .filter(|name| **name != body)
        .map(|_| body.clone());
    let number = |key: &str| info.get(key).and_then(Value::as_u64);
    Some(MediaInfo {
        source: media_source(&json, "url", "file")?,
        thumbnail_source: media_source(&info, "thumbnail_url", "thumbnail_file"),
        filename: filename.unwrap_or(body),
        caption,
        mimetype: info
            .get("mimetype")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        size: number("size"),
        width: number("w"),
        height: number("h"),
        duration_ms: number("duration"),
        spoiler: false,
        spoiler_reason: None,
        voice: false,
        waveform: None,
        blurhash: None,
        is_animated: false,
        caption_html: None,
        caption_rich: None,
        caption_masked: None,
        caption_editable: None,
    })
}

fn gallery_item(item: &Value) -> Option<GalleryItem> {
    let itemtype = item.get("itemtype")?.as_str()?;
    let mut json = item.clone();
    let object = json.as_object_mut()?;
    object.remove("itemtype");
    object.insert("msgtype".into(), itemtype.into());
    let msgtype: MessageType = serde_json::from_value(json).ok()?;
    let mut media = media_info(&msgtype)?;
    enrich_media(&mut media, Some(item));
    read_caption(&mut media);
    let kind = match msgtype {
        // An SVG is never drawn inline, so it is listed like any other file
        MessageType::Image(_) if media.mimetype.as_deref() == Some("image/svg+xml") => {
            GalleryItemKind::File
        }
        MessageType::Image(_) => {
            enrich_image(&mut media, item);
            GalleryItemKind::Image
        }
        MessageType::Video(_) => GalleryItemKind::Video,
        MessageType::Audio(_) => GalleryItemKind::Audio,
        MessageType::File(_) => GalleryItemKind::File,
        _ => return None,
    };
    Some(GalleryItem { kind, media })
}

fn gallery_content(content: &Value, body: &str, html: Option<String>) -> EntryContent {
    let items = content
        .get("itemtypes")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(gallery_item).collect())
        .unwrap_or_default();
    let (rich, masked) = rich_and_masked(html.as_deref());
    EntryContent::Gallery {
        body: body.to_owned(),
        editable: editable(rich.as_deref(), masked.as_deref()),
        html,
        rich,
        masked,
        items,
    }
}

fn message_content(
    msgtype: &MessageType,
    body: &str,
    raw: Option<&Value>,
    fallback: Option<&str>,
) -> EntryContent {
    let strip_html = |html: &str| crate::persona::strip_html_fallback(html, fallback);
    let stripped_body = crate::persona::strip_body_fallback(body, fallback);
    let body = stripped_body.as_str();
    // The SDK already sanitised the typed content (dropping custom emoji), so start over from
    // the event as sent where there is one
    let raw_html = raw
        .map(|r| r.get("m.new_content").unwrap_or(r))
        .filter(|c| c.get("format").and_then(Value::as_str) == Some("org.matrix.custom.html"))
        .and_then(|c| c.get("formatted_body"))
        .and_then(Value::as_str)
        .map(|html| sanitize(&strip_html(html)));
    let text = |formatted: Option<&FormattedBody>| {
        let html = sanitized(formatted).map(|typed| raw_html.clone().unwrap_or(strip_html(&typed)));
        (body.to_owned(), html)
    };
    let media = || {
        media_info(msgtype).map(|mut media| {
            enrich_media(&mut media, raw);
            if fallback.is_some() {
                media.caption = media
                    .caption
                    .map(|caption| crate::persona::strip_body_fallback(&caption, fallback))
                    .filter(|caption| !caption.is_empty());
                media.caption_html = media.caption_html.map(|html| strip_html(&html));
            }
            read_caption(&mut media);
            media
        })
    };
    match msgtype {
        MessageType::Text(c) => {
            let (body, html) = text(c.formatted.as_ref());
            let (rich, masked) = rich_and_masked(html.as_deref());
            EntryContent::Text {
                body,
                html,
                editable: editable(rich.as_deref(), masked.as_deref()),
                rich,
                masked,
            }
        }
        MessageType::Notice(c) => {
            let (body, html) = text(c.formatted.as_ref());
            let (rich, masked) = rich_and_masked(html.as_deref());
            EntryContent::Notice {
                body,
                html,
                editable: editable(rich.as_deref(), masked.as_deref()),
                rich,
                masked,
            }
        }
        MessageType::Emote(c) => {
            let (body, html) = text(c.formatted.as_ref());
            let (rich, masked) = rich_and_masked(html.as_deref());
            EntryContent::Emote {
                body,
                html,
                editable: editable(rich.as_deref(), masked.as_deref()),
                rich,
                masked,
            }
        }
        MessageType::Image(_) => {
            media().map_or(EntryContent::Other, |media| EntryContent::Image { media })
        }
        MessageType::Video(_) => {
            media().map_or(EntryContent::Other, |media| EntryContent::Video { media })
        }
        MessageType::Audio(audio) => media().map_or(EntryContent::Other, |mut media| {
            media.voice |= audio.voice.is_some();
            EntryContent::Audio { media }
        }),
        MessageType::File(_) => {
            media().map_or(EntryContent::Other, |media| EntryContent::File { media })
        }
        MessageType::Location(c) => EntryContent::Location {
            body: c.body.clone(),
            geo_uri: c.geo_uri.clone(),
            description: raw
                .and_then(|r| {
                    r.pointer("/org.matrix.msc3488.location/description")
                        .or_else(|| r.get("title"))
                        .or_else(|| r.get("org.matrix.msc3488.body"))
                })
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
        },
        MessageType::VerificationRequest(c) => EntryContent::VerificationRequest {
            to: c.to.to_string(),
        },
        _ if GALLERY_MSGTYPES.contains(&msgtype.msgtype()) => {
            let typed = serde_json::to_value(msgtype).unwrap_or(Value::Null);
            let content = raw
                .map(|r| r.get("m.new_content").unwrap_or(r))
                .unwrap_or(&typed);
            let html = raw_html.clone().or_else(|| {
                (typed.get("format").and_then(Value::as_str) == Some("org.matrix.custom.html"))
                    .then(|| typed.get("formatted_body").and_then(Value::as_str))
                    .flatten()
                    .map(|html| sanitize(&strip_html(html)))
            });
            gallery_content(content, body, html)
        }
        _ => EntryContent::Text {
            body: body.to_owned(),
            html: None,
            rich: None,
            masked: None,
            editable: None,
        },
    }
}

fn utd_reason(cause: UtdCause) -> &'static str {
    match cause {
        UtdCause::Unknown => "unknown",
        UtdCause::SentBeforeWeJoined => "sentBeforeWeJoined",
        UtdCause::VerificationViolation => "verificationViolation",
        UtdCause::UnsignedDevice => "unsignedDevice",
        UtdCause::UnknownDevice => "unknownDevice",
        UtdCause::HistoricalMessageAndBackupIsDisabled => "historicalMessageAndBackupIsDisabled",
        UtdCause::WithheldForUnverifiedOrInsecureDevice => "withheldForUnverifiedOrInsecureDevice",
        UtdCause::WithheldBySender => "withheldBySender",
        UtdCause::Malformed => "malformed",
        UtdCause::HistoricalMessageAndDeviceIsUnverified => {
            "historicalMessageAndDeviceIsUnverified"
        }
        #[allow(unreachable_patterns)]
        _ => "unknown",
    }
}

const PACK_STATE_TYPES: [&str; 2] = ["im.ponies.room_emotes", "m.room.image_pack"];
/// Keep a room timeline row small; the UI shows at most this many previews
const PACK_PREVIEW_LIMIT: usize = 6;

fn pack_type(event_type: &str) -> bool {
    PACK_STATE_TYPES.contains(&event_type)
}

#[derive(PartialEq, Eq)]
struct PackSnapshot {
    name: Option<String>,
    avatar: Option<String>,
    images: Vec<(String, String)>,
}

impl PackSnapshot {
    fn parse(value: Option<&Value>) -> Self {
        let Some(value) = value else {
            return Self {
                name: None,
                avatar: None,
                images: Vec::new(),
            };
        };
        let pack = value.get("pack");
        let string = |key: &str| {
            pack.and_then(|p| p.get(key))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(ToOwned::to_owned)
        };
        let mut images: Vec<(String, String)> = value
            .get("images")
            .and_then(Value::as_object)
            .map(|images| {
                images
                    .iter()
                    .filter_map(|(shortcode, image)| {
                        let url = image.get("url").and_then(Value::as_str)?;
                        (!url.is_empty()).then(|| (shortcode.clone(), url.to_owned()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        images.sort_by(|a, b| a.0.cmp(&b.0));
        Self {
            name: string("display_name"),
            avatar: string("avatar_url"),
            images,
        }
    }

    fn is_empty(&self) -> bool {
        self.name.is_none() && self.avatar.is_none() && self.images.is_empty()
    }

    fn image_urls(&self) -> impl Iterator<Item = &str> {
        self.images.iter().map(|(_, url)| url.as_str())
    }
}

fn preview_urls<'a>(urls: impl Iterator<Item = &'a str>, fallback: Option<&'a str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for url in urls.chain(fallback) {
        if out.len() >= PACK_PREVIEW_LIMIT {
            break;
        }
        if !url.is_empty() && !out.iter().any(|seen| seen == url) {
            out.push(url.to_owned());
        }
    }
    out
}

/// A room emoji/sticker/cosmetic pack state change in words the apps can show with previews.
/// `prev_content` comes from the state event's unsigned data.
fn pack_change(state_key: &str, current: &Value, previous: Option<&Value>) -> Option<EntryContent> {
    let now = PackSnapshot::parse(Some(current));
    let before = PackSnapshot::parse(previous);
    if now.is_empty() && before.is_empty() {
        return None;
    }
    let added: Vec<&str> = now
        .images
        .iter()
        .filter(|(key, url)| {
            before
                .images
                .iter()
                .find(|(old_key, _)| old_key == key)
                .is_none_or(|(_, old_url)| old_url != url)
        })
        .map(|(_, url)| url.as_str())
        .collect();
    let removed: Vec<&str> = before
        .images
        .iter()
        .filter(|(key, url)| {
            now.images
                .iter()
                .find(|(new_key, _)| new_key == key)
                .is_none_or(|(_, new_url)| new_url != url)
        })
        .map(|(_, url)| url.as_str())
        .collect();
    let renamed = before.name.is_some() && now.name.is_some() && before.name != now.name;
    let (action, previews): (PackChangeKind, Vec<String>) = if before.is_empty() {
        (
            PackChangeKind::Created,
            preview_urls(now.image_urls(), now.avatar.as_deref()),
        )
    } else if now.is_empty() {
        (
            PackChangeKind::Deleted,
            preview_urls(before.image_urls(), before.avatar.as_deref()),
        )
    } else if renamed {
        (
            PackChangeKind::Renamed,
            preview_urls(now.image_urls(), now.avatar.as_deref()),
        )
    } else if !added.is_empty() && removed.is_empty() {
        (
            PackChangeKind::AddedImages,
            preview_urls(added.into_iter(), now.avatar.as_deref()),
        )
    } else if !removed.is_empty() && added.is_empty() {
        (
            PackChangeKind::RemovedImages,
            preview_urls(removed.into_iter(), before.avatar.as_deref()),
        )
    } else if !added.is_empty() || !removed.is_empty() {
        (
            PackChangeKind::Changed,
            preview_urls(added.into_iter().chain(removed), now.avatar.as_deref()),
        )
    } else if now != before || previous != Some(current) {
        (
            PackChangeKind::Changed,
            preview_urls(now.image_urls(), now.avatar.as_deref()),
        )
    } else {
        return None;
    };
    let name = now.name.clone().or(before.name.clone());
    let previous_name = if matches!(action, PackChangeKind::Renamed | PackChangeKind::Deleted) {
        before.name.clone()
    } else {
        None
    };
    Some(EntryContent::PackChange {
        state_key: state_key.to_owned(),
        action,
        name,
        previous_name,
        preview_urls: previews,
    })
}

/// `raw` is the event as sent (decrypted), for what the typed content leaves out
/// `fallback`: the per-message display name the sender put in front of the body
pub(crate) fn content_with_fallback(
    content: &TimelineItemContent,
    own_user: Option<&UserId>,
    raw: Option<&Value>,
    fallback: Option<&str>,
) -> EntryContent {
    let raw_content = raw.and_then(|r| r.get("content"));
    match content {
        TimelineItemContent::MsgLike(msg_like) => match &msg_like.kind {
            MsgLikeKind::Message(message) => {
                message_content(message.msgtype(), message.body(), raw_content, fallback)
            }
            MsgLikeKind::Sticker(sticker) => {
                let content = sticker.content();
                let json = serde_json::to_value(content).unwrap_or(Value::Null);
                let info = json.get("info").cloned().unwrap_or(Value::Null);
                match media_source(&json, "url", "file") {
                    Some(source) => {
                        let mut media = MediaInfo {
                            source,
                            thumbnail_source: None,
                            filename: content.body.clone(),
                            caption: None,
                            mimetype: info
                                .get("mimetype")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            size: info.get("size").and_then(Value::as_u64),
                            width: info.get("w").and_then(Value::as_u64),
                            height: info.get("h").and_then(Value::as_u64),
                            duration_ms: None,
                            spoiler: false,
                            spoiler_reason: None,
                            voice: false,
                            waveform: None,
                            blurhash: None,
                            is_animated: false,
                            caption_html: None,
                            caption_rich: None,
                            caption_masked: None,
                            caption_editable: None,
                        };
                        enrich_image(&mut media, raw_content.unwrap_or(&json));
                        EntryContent::Sticker {
                            body: content.body.clone(),
                            media,
                        }
                    }
                    None => EntryContent::Other,
                }
            }
            MsgLikeKind::Poll(state) => {
                let result = state.results();
                let my_votes = own_user
                    .map(|own| {
                        result
                            .votes
                            .iter()
                            .filter(|(_, voters)| voters.iter().any(|v| v == own.as_str()))
                            .map(|(answer, _)| answer.clone())
                            .collect()
                    })
                    .unwrap_or_default();
                let voters: std::collections::HashSet<&matrix_sdk::ruma::OwnedUserId> =
                    result.votes.values().flatten().collect();
                EntryContent::Poll {
                    poll: PollView {
                        question: result.question.clone(),
                        undisclosed: result.kind == PollKind::Undisclosed,
                        max_selections: result.max_selections,
                        answers: result
                            .answers
                            .iter()
                            .map(|a| PollAnswerView {
                                id: a.id.clone(),
                                text: a.text.clone(),
                                votes: result.votes.get(&a.id).map_or(0, Vec::len),
                            })
                            .collect(),
                        my_votes,
                        total_votes: voters.len(),
                        ended: result.end_time.is_some(),
                    },
                }
            }
            MsgLikeKind::Redacted => EntryContent::Redacted {
                by: raw
                    .and_then(|r| r.pointer("/unsigned/redacted_because/sender"))
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
            },
            MsgLikeKind::UnableToDecrypt(message) => EntryContent::UnableToDecrypt {
                reason: match message {
                    EncryptedMessage::MegolmV1AesSha2 { cause, .. } => utd_reason(*cause),
                    _ => "unknown",
                }
                .to_owned(),
            },
            MsgLikeKind::Other(other) if other.event_type().to_string() == "m.poll.start" => {
                if let Some(block) = parse_stable_poll(raw_content) {
                    EntryContent::Poll {
                        poll: poll_view_from_block(&block, None, own_user, false),
                    }
                } else {
                    fallback_text(raw_content).map_or(EntryContent::Other, |body| {
                        EntryContent::Text {
                            body,
                            html: None,
                            rich: None,
                            masked: None,
                            editable: None,
                        }
                    })
                }
            }
            MsgLikeKind::LiveLocation(state) => {
                let sender = raw.and_then(|r| r.get("sender")).and_then(Value::as_str);
                EntryContent::LiveLocation {
                    share: LiveLocationView::ended(
                        raw.and_then(|r| r.get("event_id")).and_then(Value::as_str),
                        sender.unwrap_or_default(),
                        own_user.is_some_and(|own| sender == Some(own.as_str())),
                        raw.and_then(|r| r.get("origin_server_ts"))
                            .and_then(Value::as_u64)
                            .unwrap_or_else(|| state.ts().0.into()),
                        state.timeout(),
                    ),
                }
            }
            _ => EntryContent::Other,
        },
        TimelineItemContent::MembershipChange(change) => EntryContent::Membership {
            user_id: change.user_id().to_string(),
            display_name: change.display_name(),
            change: change.change().map(|c| format!("{c:?}")),
            reason: raw_content
                .and_then(|c| c.get("reason"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            avatar_url: change.avatar_url().map(|u| u.to_string()),
        },
        TimelineItemContent::ProfileChange(change) => EntryContent::ProfileChange {
            user_id: change.user_id().to_string(),
            display_name: change.displayname_change().map(|c| DisplayNameChange {
                from: c.old.clone().filter(|n| !n.is_empty()),
                to: c.new.clone().filter(|n| !n.is_empty()),
            }),
            avatar: change.avatar_url_change().map(|c| {
                if c.new.is_some() {
                    AvatarChange::Changed
                } else {
                    AvatarChange::Removed
                }
            }),
            current_display_name: raw_content
                .and_then(|c| c.get("displayname"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            avatar_url: raw_content
                .and_then(|c| c.get("avatar_url"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
        },
        content
            if crate::call_history::is_call_item(
                content,
                raw.and_then(|r| r.get("type")).and_then(Value::as_str),
            ) =>
        {
            EntryContent::CallPart
        }
        TimelineItemContent::OtherState(state) => {
            let event_type = raw
                .and_then(|r| r.get("type"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let content = raw_content.cloned().unwrap_or(Value::Null);
            let prev_content = raw
                .and_then(|r| r.pointer("/unsigned/prev_content"))
                .cloned();
            if pack_type(&event_type) {
                if let Some(change) =
                    pack_change(state.state_key(), &content, prev_content.as_ref())
                {
                    return change;
                }
            }
            EntryContent::State {
                event_type,
                state_key: state.state_key().to_owned(),
                content,
                prev_content,
            }
        }
        _ => EntryContent::Other,
    }
}

pub(crate) fn text_block_plain(text: &TextContentBlock) -> String {
    text.find_plain()
        .or_else(|| text.first().map(|r| r.body.as_str()))
        .unwrap_or_default()
        .to_owned()
}

pub(crate) fn parse_stable_poll(raw_content: Option<&Value>) -> Option<PollContentBlock> {
    let block = raw_content?.get("m.poll")?;
    serde_json::from_value(block.clone()).ok()
}

pub(crate) fn poll_view_from_block(
    block: &PollContentBlock,
    votes: Option<&HashMap<String, HashSet<OwnedUserId>>>,
    own_user: Option<&UserId>,
    ended: bool,
) -> PollView {
    let my_votes = match (votes, own_user) {
        (Some(votes), Some(own)) => block
            .answers
            .iter()
            .filter(|a| votes.get(&a.id).is_some_and(|voters| voters.contains(own)))
            .map(|a| a.id.clone())
            .collect(),
        _ => Vec::new(),
    };
    let total_votes = votes.map_or(0, |votes| {
        let voters: HashSet<&OwnedUserId> = votes.values().flatten().collect();
        voters.len()
    });
    PollView {
        question: text_block_plain(&block.question.text),
        undisclosed: block.kind == PollKind::Undisclosed,
        max_selections: u64::from(block.max_selections).max(1),
        answers: block
            .answers
            .iter()
            .map(|a| PollAnswerView {
                id: a.id.clone(),
                text: text_block_plain(&a.text),
                votes: votes.and_then(|v| v.get(&a.id)).map_or(0, HashSet::len),
            })
            .collect(),
        my_votes,
        total_votes,
        ended,
    }
}

/// The plain-text fallback of extensible events (stable polls)
fn fallback_text(content: Option<&Value>) -> Option<String> {
    let content = content?;
    content
        .get("body")
        .or_else(|| content.get("org.matrix.msc1767.text"))
        .and_then(Value::as_str)
        .or_else(|| {
            content
                .get("m.text")
                .and_then(Value::as_array)
                .and_then(|texts| texts.first())
                .and_then(|t| t.get("body"))
                .and_then(Value::as_str)
        })
        .map(ToOwned::to_owned)
}

/// A one-line plain-text summary, for reply previews and notifications
pub(crate) fn summary_of_with_raw(
    content: &TimelineItemContent,
    raw: Option<&Value>,
    fallback: Option<&str>,
) -> String {
    match content_with_fallback(content, None, raw, fallback) {
        EntryContent::Text { body, rich, .. }
        | EntryContent::Notice { body, rich, .. }
        | EntryContent::Emote { body, rich, .. } => rich
            .as_deref()
            .and_then(crate::rich_text::first_line)
            .unwrap_or_else(|| body.lines().next().unwrap_or_default().to_owned()),
        EntryContent::Sticker { body, .. } => body.lines().next().unwrap_or_default().to_owned(),
        EntryContent::Image { media }
        | EntryContent::Video { media }
        | EntryContent::Audio { media }
        | EntryContent::File { media } => media
            .caption_html
            .as_deref()
            .and_then(crate::rich_text::rich_blocks)
            .as_deref()
            .and_then(crate::rich_text::first_line)
            .or(media.caption)
            .unwrap_or(media.filename),
        EntryContent::Poll { poll } => poll.question,
        EntryContent::Location { body, .. } => body,
        EntryContent::Gallery {
            body, rich, items, ..
        } => rich
            .as_deref()
            .and_then(crate::rich_text::first_line)
            .or_else(|| body.lines().next().map(ToOwned::to_owned))
            .filter(|line| !line.is_empty())
            .or_else(|| items.into_iter().next().map(|item| item.media.filename))
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// `persona`: the replied-to message's per-message profile, if it's loaded and has one
pub(crate) fn reply_preview_with_raw(
    details: &InReplyToDetails,
    persona: Option<PersonaView>,
    raw: Option<&Value>,
) -> ReplyPreview {
    let event_id = details.event_id.to_string();
    match &details.event {
        TimelineDetails::Ready(event) => {
            let fallback = persona.as_ref().and_then(PersonaView::fallback_name);
            ReplyPreview::Ready {
                event_id,
                sender: event.sender.to_string(),
                sender_name: match &event.sender_profile {
                    TimelineDetails::Ready(profile) => profile.display_name.clone(),
                    _ => None,
                },
                summary: summary_of_with_raw(&event.content, raw, fallback),
                content: Box::new(content_with_fallback(&event.content, None, raw, fallback)),
                persona,
            }
        }
        TimelineDetails::Pending => ReplyPreview::Pending { event_id },
        _ => ReplyPreview::Unavailable { event_id },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use matrix_sdk::ruma::events::room::message::{
        AudioMessageEventContent, ImageMessageEventContent, TextMessageEventContent,
        UnstableVoiceContentBlock,
    };
    use matrix_sdk::ruma::{events::room::MediaSource, mxc_uri};

    #[test]
    fn pending_media_keeps_its_spoiler() {
        let pending = |size: u32| {
            let mut content = serde_json::json!({ "msgtype": "m.image", "body": "pending-spoiler.png",
                "url": "mxc://x/y", "info": { "size": size } });
            content["filename"] = content["body"].clone();
            let msgtype: MessageType = serde_json::from_value(content).unwrap();
            let mut content = message_content(&msgtype, "pending-spoiler.png", None, None);
            restore_sent_spoiler(&mut content);
            match content {
                EntryContent::Image { media } => (media.spoiler, media.spoiler_reason),
                _ => panic!("not an image"),
            }
        };
        remember_spoiler("pending-spoiler.png", 10, true, Some("the ending"));
        assert_eq!(pending(10), (true, Some("the ending".into())));
        assert_eq!(pending(11), (false, None));
        remember_spoiler("pending-spoiler.png", 10, false, None);
        assert_eq!(pending(10), (false, None));
    }

    fn gallery_json(msgtype: &str) -> Value {
        serde_json::json!({
            "msgtype": msgtype,
            "body": "Trip **photos**",
            "format": "org.matrix.custom.html",
            "formatted_body": "Trip <strong>photos</strong>",
            "itemtypes": [
                { "itemtype": "m.image", "body": "a.png", "url": "mxc://x/a",
                  "info": { "mimetype": "image/png", "w": 10, "h": 20 } },
                { "itemtype": "m.image", "body": "b.png", "file": {
                    "url": "mxc://x/b", "v": "v2", "iv": "AAAAAAAAAAAAAAAAAAAAAA",
                    "hashes": { "sha256": "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU" },
                    "key": { "kty": "oct", "key_ops": ["encrypt", "decrypt"], "alg": "A256CTR",
                             "k": "qcHVMSgYg-71CauWBezXI5qkaRb0LuIy-Wx5kIaHMIA", "ext": true } } },
                { "itemtype": "m.video", "body": "c.mp4", "url": "mxc://x/c" },
                { "itemtype": "m.file", "body": "d.txt", "url": "mxc://x/d" },
                { "itemtype": "m.image", "body": "e.svg", "url": "mxc://x/e",
                  "info": { "mimetype": "image/svg+xml" } },
                { "itemtype": "m.text", "body": "skipped" }
            ]
        })
    }

    #[test]
    fn galleries_list_their_items_under_both_msgtypes() {
        for msgtype in GALLERY_MSGTYPES {
            let raw = gallery_json(msgtype);
            let typed: MessageType = serde_json::from_value(raw.clone()).expect("msgtype");
            for raw in [Some(&raw), None] {
                let EntryContent::Gallery {
                    body, html, items, ..
                } = message_content(&typed, typed.body(), raw, None)
                else {
                    panic!("{msgtype} is not a gallery");
                };
                assert_eq!(body, "Trip **photos**");
                assert_eq!(html.as_deref(), Some("Trip <strong>photos</strong>"));
                let kinds: Vec<_> = items.iter().map(|i| i.kind).collect();
                assert_eq!(
                    kinds,
                    [
                        GalleryItemKind::Image,
                        GalleryItemKind::Image,
                        GalleryItemKind::Video,
                        GalleryItemKind::File,
                        GalleryItemKind::File
                    ]
                );
                assert_eq!(items[0].media.source["url"], "mxc://x/a");
                assert_eq!(items[0].media.height, Some(20));
                assert_eq!(items[1].media.source["file"]["url"], "mxc://x/b");
            }
        }
    }

    #[test]
    fn profile_fallbacks_are_stripped_from_text_and_captions() {
        let raw = serde_json::json!({
            "msgtype": "m.text", "body": "cat: Hello",
            "format": "org.matrix.custom.html",
            "formatted_body": "<p><strong data-mx-profile-fallback>cat: </strong>Hello</p>"
        });
        let typed: MessageType = serde_json::from_value(raw.clone()).expect("msgtype");
        for raw in [Some(&raw), None] {
            let EntryContent::Text { body, html, .. } =
                message_content(&typed, typed.body(), raw, Some("cat"))
            else {
                panic!("not text");
            };
            assert_eq!(body, "Hello");
            assert_eq!(html.as_deref(), Some("<p>Hello</p>"));
        }
        let image: MessageType = serde_json::from_value(serde_json::json!({
            "msgtype": "m.image", "body": "cat: look", "filename": "a.png", "url": "mxc://x/a"
        }))
        .expect("msgtype");
        let EntryContent::Image { media } =
            message_content(&image, image.body(), None, Some("cat"))
        else {
            panic!("not an image");
        };
        assert_eq!(media.caption.as_deref(), Some("look"));
    }

    #[test]
    fn caption_spoilers_are_formatting() {
        let raw = serde_json::json!({
            "msgtype": "m.image", "body": "[Spoiler]", "filename": "a.png", "url": "mxc://x/a",
            "format": "org.matrix.custom.html",
            "formatted_body": "<span data-mx-spoiler>secret</span>"
        });
        let image: MessageType = serde_json::from_value(raw.clone()).expect("msgtype");
        let EntryContent::Image { media } = message_content(&image, image.body(), Some(&raw), None)
        else {
            panic!("not an image");
        };
        assert_eq!(media.caption_masked.as_deref(), Some("[Spoiler]"));
        let rich = media.caption_rich.expect("rich caption");
        let crate::rich_text::RichBlock::Paragraph { spans } = &rich[0] else {
            panic!("{rich:?}");
        };
        assert!(spans[0].spoiler && spans[0].text == "secret");
    }

    #[test]
    fn previews_mask_both_ways_of_sending_spoilers() {
        for body in ["it was [Spoiler]", "it was secret"] {
            let content = serde_json::json!({
                "msgtype": "m.text", "body": body, "format": "org.matrix.custom.html",
                "formatted_body": "it was <span data-mx-spoiler>secret</span>"
            });
            assert_eq!(
                preview_body(&content, None).as_deref(),
                Some("it was [Spoiler]")
            );
        }
        let plain = serde_json::json!({ "msgtype": "m.text", "body": "hi" });
        assert_eq!(preview_body(&plain, None).as_deref(), Some("hi"));
        assert_eq!(masked_body(&plain, None), None);
    }

    #[test]
    fn unknown_msgtypes_show_their_body() {
        let typed: MessageType = serde_json::from_value(serde_json::json!({
            "msgtype": "org.example.custom", "body": "fallback"
        }))
        .expect("msgtype");
        assert!(matches!(
            message_content(&typed, typed.body(), None, None),
            EntryContent::Text { body, .. } if body == "fallback"
        ));
    }

    #[test]
    fn html_is_sanitised_and_scripts_dropped() {
        let html = sanitized(Some(&FormattedBody::html(
            "<b>hi</b><script>alert(1)</script><img src=x onerror=alert(2)>",
        )))
        .unwrap();
        assert!(html.starts_with("<b>hi</b>"));
        assert!(!html.contains("<script") && !html.contains("onerror"));
    }

    #[test]
    fn formulas_keep_their_source_and_nothing_else() {
        let clean = |html: &str| sanitized(Some(&FormattedBody::html(html))).unwrap();
        let formula = r#"<span data-mx-maths="\href{javascript:a}{&lt;b&gt;}">x</span>"#;
        assert_eq!(clean(formula), formula);
        assert_eq!(
            clean(
                r#"<div data-mx-maths="x" class="katex" style="position:fixed" onclick="a()">x</div>"#
            ),
            r#"<div data-mx-maths="x">x</div>"#
        );
        assert_eq!(clean(r#"<p data-mx-maths="x">x</p>"#), "<p>x</p>");
    }

    #[test]
    fn plain_text_has_no_html() {
        let content = message_content(
            &MessageType::Text(TextMessageEventContent::plain("hey")),
            "hey",
            None,
            None,
        );
        assert!(matches!(content, EntryContent::Text { html: None, .. }));
    }

    #[test]
    fn voice_flag_survives_without_the_raw_event() {
        let mut audio = AudioMessageEventContent::new(
            "voice.ogg".into(),
            MediaSource::Plain(mxc_uri!("mxc://localhost/voice").to_owned()),
        );
        audio.voice = Some(UnstableVoiceContentBlock::new());
        let content = message_content(&MessageType::Audio(audio), "voice.ogg", None, None);
        assert!(matches!(content, EntryContent::Audio { media } if media.voice));
    }

    #[test]
    fn image_media_info_keeps_the_source_and_caption() {
        let mut image = ImageMessageEventContent::new(
            "look at this".into(),
            MediaSource::Plain(mxc_uri!("mxc://localhost/abc").to_owned()),
        );
        image.filename = Some("cat.png".into());
        let info = media_info(&MessageType::Image(image)).expect("media info");
        assert_eq!(
            info.source,
            serde_json::json!({ "url": "mxc://localhost/abc" })
        );
        assert_eq!(info.filename, "cat.png");
        assert_eq!(info.caption.as_deref(), Some("look at this"));
    }

    #[test]
    fn an_empty_formatted_body_has_no_text() {
        assert_eq!(formatted_text("<pre></pre>"), None);
        assert_eq!(formatted_text("<p></p>"), None);
    }

    #[test]
    fn pack_changes_tell_created_added_removed_renamed_deleted() {
        let one = serde_json::json!({ "url": "mxc://example/one" });
        let two = serde_json::json!({ "url": "mxc://example/two" });
        let pack = |name: &str, images: serde_json::Value| serde_json::json!({ "pack": { "display_name": name, "usage": ["sticker"] }, "images": images });
        let before = pack("Cats", serde_json::json!({ "a": one }));
        let after = pack("Cats", serde_json::json!({ "a": one, "b": two }));
        let entry =
            |content: &serde_json::Value, prev: Option<&serde_json::Value>| match pack_change(
                "cats", content, prev,
            )
            .expect("a change")
            {
                EntryContent::PackChange {
                    state_key,
                    action,
                    name,
                    previous_name,
                    preview_urls,
                } => (state_key, action, name, previous_name, preview_urls),
                _ => panic!("not a pack change"),
            };
        let (_, action, name, _, previews) = entry(&before, None);
        assert_eq!(action, PackChangeKind::Created);
        assert_eq!(name.as_deref(), Some("Cats"));
        assert_eq!(previews, ["mxc://example/one"]);

        let (_, action, _, _, previews) = entry(&after, Some(&before));
        assert_eq!(action, PackChangeKind::AddedImages);
        assert_eq!(previews, ["mxc://example/two"]);

        let same_images = pack("Cats", serde_json::json!({ "a": one }));
        let mut retagged = same_images.clone();
        retagged["pack"]["usage"] = serde_json::json!(["emoticon"]);
        let (_, action, _, _, previews) = entry(&retagged, Some(&same_images));
        assert_eq!(action, PackChangeKind::Changed);
        assert_eq!(previews, ["mxc://example/one"]);

        let (_, action, _, _, previews) = entry(&before, Some(&after));
        assert_eq!(action, PackChangeKind::RemovedImages);
        assert_eq!(previews, ["mxc://example/two"]);

        let renamed = pack("Dogs", serde_json::json!({ "a": one }));
        let (_, action, name, previous, _) = entry(&renamed, Some(&before));
        assert_eq!(action, PackChangeKind::Renamed);
        assert_eq!(
            (name.as_deref(), previous.as_deref()),
            (Some("Dogs"), Some("Cats"))
        );

        let empty = serde_json::json!({ "images": {} });
        let (_, action, name, previous, previews) = entry(&empty, Some(&before));
        assert_eq!(action, PackChangeKind::Deleted);
        assert_eq!(
            (name.as_deref(), previous.as_deref()),
            (Some("Cats"), Some("Cats"))
        );
        assert_eq!(previews, ["mxc://example/one"]);
        assert!(pack_change("cats", &empty, Some(&empty)).is_none());
    }

    #[test]
    fn renders_markdown_like_sending_does() {
        let html = markdown_to_html("**bold** and ~~gone~~").unwrap();
        assert!(html.contains("<strong>bold</strong>"), "{html}");
        assert!(html.contains("<del>gone</del>"), "{html}");
        assert_eq!(markdown_to_html("just text"), None);
        assert_eq!(
            markdown_to_html("[smh](https://a.b)").as_deref(),
            Some(r#"<a href="https://a.b">smh</a>"#)
        );
    }

    fn stable_poll_item() -> TimelineItemContent {
        use matrix_sdk_ui::timeline::{MsgLikeContent, OtherMessageLike};
        TimelineItemContent::MsgLike(MsgLikeContent {
            kind: MsgLikeKind::Other(OtherMessageLike::from_event_type("m.poll.start".into())),
            thread_root: None,
            in_reply_to: None,
            thread_summary: None,
        })
    }

    #[test]
    fn parses_disclosed_and_undisclosed_stable_polls() {
        let disclosed = serde_json::json!({
            "type": "m.poll.start",
            "content": {
                "m.poll": {
                    "question": { "m.text": [{ "body": "Lunch?", "mimetype": "text/plain" }] },
                    "kind": "m.disclosed",
                    "max_selections": 2,
                    "answers": [
                        { "m.id": "a", "m.text": [{ "body": "Tacos" }] },
                        { "m.id": "b", "m.text": [{ "body": "Ramen" }] },
                    ]
                },
                "m.text": [{ "body": "Lunch?" }]
            }
        });
        let EntryContent::Poll { poll } =
            content_with_fallback(&stable_poll_item(), None, Some(&disclosed), None)
        else {
            panic!("expected Poll");
        };
        assert_eq!(poll.question, "Lunch?");
        assert!(!poll.undisclosed);
        assert_eq!(poll.max_selections, 2);
        assert_eq!(
            poll.answers
                .iter()
                .map(|a| (a.id.as_str(), a.text.as_str(), a.votes))
                .collect::<Vec<_>>(),
            vec![("a", "Tacos", 0), ("b", "Ramen", 0)]
        );
        assert!(!poll.ended);
        assert_eq!(
            summary_of_with_raw(&stable_poll_item(), Some(&disclosed), None),
            "Lunch?"
        );

        let undisclosed = serde_json::json!({
            "type": "m.poll.start",
            "content": {
                "m.poll": {
                    "question": { "m.text": [{ "body": "Secret?" }] },
                    "answers": [
                        { "m.id": "y", "m.text": [{ "body": "Yes" }] },
                    ]
                }
            }
        });
        let EntryContent::Poll { poll } =
            content_with_fallback(&stable_poll_item(), None, Some(&undisclosed), None)
        else {
            panic!("expected Poll");
        };
        assert!(poll.undisclosed);
        assert_eq!(poll.max_selections, 1);
        assert_eq!(poll.question, "Secret?");
    }

    #[test]
    fn malformed_stable_poll_falls_back_to_text() {
        let broken = serde_json::json!({
            "type": "m.poll.start",
            "content": {
                "m.poll": { "answers": [] },
                "m.text": [{ "body": "Fallback question" }]
            }
        });
        match content_with_fallback(&stable_poll_item(), None, Some(&broken), None) {
            EntryContent::Text { body, .. } => assert_eq!(body, "Fallback question"),
            other => panic!("expected Text fallback, got {other:?}"),
        }
        assert_eq!(
            summary_of_with_raw(&stable_poll_item(), Some(&broken), None),
            "Fallback question"
        );
    }
}
