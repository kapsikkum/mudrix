//! Mudrix's client core.
//!
//! Everything a Mudrix app needs that isn't UI: signing in, syncing, the room list and room
//! timelines, built on matrix-rust-sdk. Apps talk to it only through [`MudrixClient`] and get
//! state pushed to them as [`ListDiff`]s of plain, serialisable view models, so the same core can
//! sit behind the web app (wasm), desktop (Tauri), iOS (SwiftUI) and Android (Compose).

// matrix-sdk's deeply nested futures need more than the default limit
#![recursion_limit = "256"]
// The SDK types aren't Send on wasm, but native builds need the Arcs
#![cfg_attr(target_arch = "wasm32", allow(clippy::arc_with_non_send_sync))]

mod account;
mod auth;
mod avatar_color;
mod call_history;
mod calls;
mod catch_up;
mod client;
mod content;
mod custom_state;
mod delayed_events;
mod deleted_replies;
mod diff;
mod directory;
mod encryption;
mod error;
mod event_history;
mod extras;
mod faststart;
mod features;
mod fences;
pub mod friends;
mod homeserver;
mod image_groups;
mod joining;
mod key_export;
mod key_recovery;
mod link_embed;
mod link_label;
mod link_previews;
mod live_location;
mod livekit_api;
pub mod logging;
mod media_download;
mod media_preview;
#[cfg(not(target_arch = "wasm32"))]
mod media_stream;
mod member_profile;
mod message_search;
mod net;
mod persona;
mod personas;
mod profile;
mod push;
mod qr_login;
mod readers;
mod rich_text;
mod role_tags;
mod room_admin;
mod room_details;
mod room_events;
mod room_links;
mod rooms;
pub mod rpc;
mod sections;
mod send_recovery;
mod server_threads;
mod session;
mod settings;
mod settings_sync;
mod sound_packs;
mod soundboard;
mod space_sections;
mod space_upgrade;
mod spaces;
pub(crate) mod spoilers;
#[cfg(not(target_arch = "wasm32"))]
mod store_lock;
mod store_pause;
mod thread_title;
mod timeline;
#[cfg(not(target_arch = "wasm32"))]
mod token_file;
mod trust;
mod web_push;
mod widgets;

pub use account::{RegistrationInfo, ServerFeatures, ThirdPartyId};
pub use account::{UiaAuth, UiaOutcome};
pub use auth::{
    AppInfo, IdentityProvider, LoginIdentifier, PendingLogin, ServerInfo, SessionEvent,
};
pub use call_history::{CallHistoryView, CallOutcome, CallParticipantView};
pub use calls::CallTimings;
pub use calls::{
    CallErrorKind, CallEvent, CallMember, CallSession, CallStatus, IncomingCall, IncomingCallEvent,
    MediaState, RingEnd, SfuConfig,
};
pub use client::{decode_blurhash, encode_blurhash, sniff_mime_type, LoadState};
pub use client::{MudrixClient, SyncState};
pub use content::{
    EntryContent, MediaInfo, PackChangeKind, PollAnswerView, PollView, ReplyPreview,
};
pub use custom_state::{mudrix_state_types, StateEventView};
pub use delayed_events::DelayedEvent;
pub use diff::ListDiff;
pub use directory::{PublicRoom, PublicRoomsPage, UserResult};
pub use encryption::{
    DeviceInfo, EncryptionStatus, VerificationEmoji, VerificationFlow, VerificationStatus,
};
pub use error::{Error, Result};
pub use event_history::{EventVersion, SearchDirection, TimestampEvent};
pub use extras::{ThreadInfo, ThreadPage, UrlPreview};
pub use features::{
    EmojiPack, Notification, NotificationKind, PackImage, ReactedEvent, RedactedEvent, SearchHit,
    SearchResults, ServerNotification,
};
pub use friends::{Friend, FriendRequestsOpen, FriendStatus, FRIENDSHIP_ROOM_TYPE};
pub use homeserver::HomeserverSoftware;
pub use image_groups::{
    GroupedImage, ImageGroup, MemberChange, MemberChangeKind, MemberRef, MemberSummary,
    MemberSummaryPart, TimelineDisplay,
};
pub use key_export::KeyImportResult;
pub use key_recovery::KeyRestoreProgress;
pub use link_embed::{
    link_embed, retry_link_embed, LinkEmbedBlock, LinkEmbedButton, LinkEmbedCard, LinkEmbedMedia,
    LinkEmbedMediaKind,
};
pub use link_label::link_label;
pub use link_previews::LinkPreviewChoice;
pub use live_location::{LiveLocationView, LivePlace};
pub use media_download::{DownloadProgress, MediaDownloadRequest};
pub use media_preview::MediaPreviewConfig;
#[cfg(not(target_arch = "wasm32"))]
pub use media_stream::MediaStream;
pub use member_profile::RoomMemberProfile;
pub use message_search::{MessageSearch, SearchReach};
pub use persona::PersonaView;
pub use personas::{DraftPersona, PersonaCatalog, PersonaTrigger, RoomPersona, SavedPersona};
pub use profile::{
    CustomStatus, Presence, PresenceInfo, UserProfile, MAX_STATUS_LENGTH, STATUS_FIELD,
};
pub use push::PusherConfig;
pub use qr_login::{QrLoginControl, QrLoginStatus};
pub use rich_text::{RichBlock, RichSpan};
pub use role_tags::{
    DefaultRole, MemberRole, RoleIcon, RoleTag, RoleTagChange, RoleTagCopy, RoleTagInput,
    RoomRoles, UserRole,
};
pub use room_admin::{
    EventSource, MemberEntry, ResolvedAlias, RoomSettings, RoomTag, ServerCapabilities,
    StateChange, Tombstone,
};
pub use room_details::{HistoryReaders, Member, RoomDetails, RoomPermissions};
pub use room_events::{RoomEvent, RoomEventsPage};
pub use rooms::{
    CreateRoomOptions, InviteInfo, LastMessage, LastMessageKind, RoomFilter, RoomKind, RoomSummary,
};
pub use rooms::{ThreadUnread, UnreadFeedItem, UnreadFeedKind, UnreadMention};
pub use sections::RoomSection;
pub use session::{Session, StoreConfig};
pub use settings::{MentionRule, NotificationMode, NotificationPrefs};
pub use settings_sync::SyncedSettings;
pub use sound_packs::{RoomSoundPacks, SoundPack, SoundPackSource};
pub use soundboard::{soundboard_credits, SoundCredit, SoundboardSound};
pub use space_sections::{SpaceSection, SpaceSections};
pub use space_upgrade::{SpaceUpgrade, SpaceUpgradeInfo, SpaceUpgradeState, SpaceVersion};
pub use spaces::SpaceHierarchy;
pub use spaces::{SpaceChild, SpaceLink, SpaceNode, SpaceSummary};
pub use timeline::{
    Attachment, MentionsInput, MentionsView, MessageKind, Reaction, ReadReceiptView, RoomTimeline,
    SendState, ShieldCode, ShieldColor, ShieldView, ShownUpdate, ThreadSummaryView, TimelineEntry,
    TimelineKind, TypingUser, UnreadStart,
};
pub use timeline::{UploadProgress, UploadedAttachment, UploadedGallery};
pub use trust::{IdentityChange, UserTrust};
pub use web_push::{WebPusherConfig, WebPusherState};
pub use widgets::{Widget, WidgetTemplate};
