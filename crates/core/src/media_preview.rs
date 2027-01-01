//! Shared Matrix v1.20 media preview settings (`m.media_preview_config`, MSC4278), read with
//! fallback to the earlier `io.element.msc4278.media_preview_config` name and written under both
//! while preserving unknown keys.

use std::{collections::HashMap, sync::Mutex};

use futures_channel::mpsc::UnboundedSender;
use matrix_sdk::ruma::events::RoomAccountDataEventType;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::{Error, MudrixClient, Result};

pub(crate) const MEDIA_PREVIEW_CONFIG_STABLE: &str = "m.media_preview_config";
pub(crate) const MEDIA_PREVIEW_CONFIG_UNSTABLE: &str = "io.element.msc4278.media_preview_config";
const READ_ORDER: [&str; 2] = [MEDIA_PREVIEW_CONFIG_STABLE, MEDIA_PREVIEW_CONFIG_UNSTABLE];
const WRITTEN_EVENTS: [&str; 2] = [MEDIA_PREVIEW_CONFIG_STABLE, MEDIA_PREVIEW_CONFIG_UNSTABLE];

const KEY_MEDIA_PREVIEWS: &str = "media_previews";
const KEY_INVITE_AVATARS: &str = "invite_avatars";

/// Decoded `m.media_preview_config` values (`mediaPreviews`: `"always"`, `"private"`, or `"never"`).
/// Absent fields stay `None` when no event exists; unknown values fail closed to hidden.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MediaPreviewConfig {
    pub media_previews: Option<String>,
    pub invite_avatars: Option<bool>,
}

#[derive(Default)]
pub(crate) struct MediaPreviewState {
    write: futures_util::lock::Mutex<()>,
    known: Mutex<KnownMediaPreview>,
    listeners: Mutex<Vec<UnboundedSender<()>>>,
}

#[derive(Default)]
struct KnownMediaPreview {
    contents: HashMap<&'static str, Option<Value>>,
    own_saves: OwnSaves,
}

impl MediaPreviewState {
    fn notify(&self) {
        self.listeners
            .lock()
            .expect("media preview listeners")
            .retain(|listener| listener.unbounded_send(()).is_ok());
    }
}

/// Echoes of saves this device sent until the latest one arrives, so an older echo never reverts
/// a newer toggle.
#[derive(Default)]
struct OwnSaves(HashMap<&'static str, Vec<Value>>);

impl OwnSaves {
    fn add(&mut self, event: &'static str, content: Value) {
        self.0.entry(event).or_default().push(content);
    }

    fn remove(&mut self, event: &str, content: &Value) {
        if let Some(saves) = self.0.get_mut(event) {
            saves.retain(|saved| saved != content);
        }
    }

    fn is_outdated(&mut self, event: &str, content: Option<&Value>) -> bool {
        let Some(saves) = self.0.get_mut(event) else {
            return false;
        };
        let Some(index) = saves.iter().position(|saved| Some(saved) == content) else {
            return false;
        };
        saves.drain(..=index);
        !saves.is_empty()
    }
}

/// Spec mapping: `"on"` -> `"always"`, `"private"` -> `"private"`, `"off"` or unknown -> `"never"`.
fn decode_media_previews(value: &Value) -> &'static str {
    match value.as_str() {
        Some("on") => "always",
        Some("private") => "private",
        _ => "never",
    }
}

/// Spec mapping: `"on"` -> `true`, `"off"` or unknown -> `false`.
fn decode_invite_avatars(value: &Value) -> bool {
    matches!(value.as_str(), Some("on"))
}

fn encode_media_previews(value: &str) -> Result<&'static str> {
    match value {
        "always" => Ok("on"),
        "private" => Ok("private"),
        "never" => Ok("off"),
        other => Err(Error::Sdk(format!(
            "unsupported media_previews value: {other}"
        ))),
    }
}

fn encode_invite_avatars(show: bool) -> &'static str {
    if show {
        "on"
    } else {
        "off"
    }
}

/// Parses one `m.media_preview_config` object. Missing `invite_avatars` in a present event
/// defaults to `true` per spec; unknown strings for either field fail closed to hidden.
fn parse_event(content: Option<&Value>) -> MediaPreviewConfig {
    let Some(obj) = content.and_then(Value::as_object) else {
        return MediaPreviewConfig::default();
    };
    MediaPreviewConfig {
        media_previews: obj
            .get(KEY_MEDIA_PREVIEWS)
            .map(|v| decode_media_previews(v).to_owned()),
        invite_avatars: Some(
            obj.get(KEY_INVITE_AVATARS)
                .is_none_or(decode_invite_avatars),
        ),
    }
}

/// Picks the first existing event in `[stable, unstable]` order.
fn resolve_pair(stable: Option<&Value>, unstable: Option<&Value>) -> MediaPreviewConfig {
    if stable.and_then(Value::as_object).is_some() {
        parse_event(stable)
    } else if unstable.and_then(Value::as_object).is_some() {
        parse_event(unstable)
    } else {
        MediaPreviewConfig::default()
    }
}

/// Room-level config overrides global config field by field (only `media_previews` is meaningful
/// inside a joined room; `invite_avatars` falls back to global when absent on the room event).
fn resolve_room(
    room_stable: Option<&Value>,
    room_unstable: Option<&Value>,
    global_stable: Option<&Value>,
    global_unstable: Option<&Value>,
) -> MediaPreviewConfig {
    let global = resolve_pair(global_stable, global_unstable);
    let room_event = [room_stable, room_unstable]
        .into_iter()
        .flatten()
        .find(|v| v.is_object());
    let Some(obj) = room_event.and_then(Value::as_object) else {
        return global;
    };
    MediaPreviewConfig {
        media_previews: obj
            .get(KEY_MEDIA_PREVIEWS)
            .map(|v| decode_media_previews(v).to_owned())
            .or(global.media_previews),
        invite_avatars: obj
            .get(KEY_INVITE_AVATARS)
            .map(decode_invite_avatars)
            .or(global.invite_avatars),
    }
}

/// Applies updates onto an existing event object while preserving any unknown keys.
fn merge_update(
    existing: Option<&Value>,
    media_previews: Option<&str>,
    invite_avatars: Option<bool>,
) -> Result<Value> {
    let mut map: Map<String, Value> = existing
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(previews) = media_previews {
        map.insert(
            KEY_MEDIA_PREVIEWS.to_owned(),
            Value::String(encode_media_previews(previews)?.to_owned()),
        );
    }
    if let Some(show) = invite_avatars {
        map.insert(
            KEY_INVITE_AVATARS.to_owned(),
            Value::String(encode_invite_avatars(show).to_owned()),
        );
    }
    Ok(Value::Object(map))
}

fn known_config(contents: &HashMap<&'static str, Option<Value>>) -> MediaPreviewConfig {
    let stable = contents
        .get(MEDIA_PREVIEW_CONFIG_STABLE)
        .and_then(Option::as_ref);
    let unstable = contents
        .get(MEDIA_PREVIEW_CONFIG_UNSTABLE)
        .and_then(Option::as_ref);
    resolve_pair(stable, unstable)
}

async fn room_account_data_content(room: &matrix_sdk::Room, event_type: &str) -> Option<Value> {
    let raw = room
        .account_data(RoomAccountDataEventType::from(event_type))
        .await
        .ok()??;
    let event = raw.deserialize_as_unchecked::<Value>().ok()?;
    event.get("content").cloned()
}

impl MudrixClient {
    async fn media_preview_contents(&self) -> Result<HashMap<&'static str, Option<Value>>> {
        let mut contents = self
            .media_preview
            .known
            .lock()
            .expect("media preview known")
            .contents
            .clone();
        for event in READ_ORDER {
            if !contents.contains_key(event) {
                contents.insert(event, self.account_data(event).await?);
            }
        }
        Ok(contents)
    }

    /// Reads the account's global `m.media_preview_config` (falling back to
    /// `io.element.msc4278.media_preview_config`).
    pub async fn media_preview_config(&self) -> Result<MediaPreviewConfig> {
        let mut contents = HashMap::new();
        for event in READ_ORDER {
            let value = match self.cached_account_data(event).await? {
                Some(v) => Some(v),
                None => self.account_data(event).await?,
            };
            contents.insert(event, value);
        }
        Ok(known_config(&contents))
    }

    /// Reads a room's effective media preview config: room account data over global account data,
    /// preferring `m.media_preview_config` over `io.element.msc4278.media_preview_config`.
    pub async fn room_media_preview_config(&self, room_id: &str) -> Result<MediaPreviewConfig> {
        let room = self.room(room_id)?;
        let room_stable = room_account_data_content(&room, MEDIA_PREVIEW_CONFIG_STABLE).await;
        let room_unstable = room_account_data_content(&room, MEDIA_PREVIEW_CONFIG_UNSTABLE).await;
        let global_stable = match self
            .cached_account_data(MEDIA_PREVIEW_CONFIG_STABLE)
            .await?
        {
            Some(v) => Some(v),
            None => self.account_data(MEDIA_PREVIEW_CONFIG_STABLE).await?,
        };
        let global_unstable = match self
            .cached_account_data(MEDIA_PREVIEW_CONFIG_UNSTABLE)
            .await?
        {
            Some(v) => Some(v),
            None => self.account_data(MEDIA_PREVIEW_CONFIG_UNSTABLE).await?,
        };
        Ok(resolve_room(
            room_stable.as_ref(),
            room_unstable.as_ref(),
            global_stable.as_ref(),
            global_unstable.as_ref(),
        ))
    }

    /// Writes `media_previews` (`"always"`, `"private"`, `"never"`) and/or `invite_avatars` under
    /// both `m.media_preview_config` and `io.element.msc4278.media_preview_config`, preserving
    /// unknown fields already present in each event.
    pub async fn set_media_preview_config(
        &self,
        media_previews: Option<&str>,
        invite_avatars: Option<bool>,
    ) -> Result<()> {
        if media_previews.is_none() && invite_avatars.is_none() {
            return Ok(());
        }
        let _write = self.media_preview.write.lock().await;
        let contents = self.media_preview_contents().await?;
        let mut writes = Vec::new();
        for event in WRITTEN_EVENTS {
            let existing = contents.get(event).and_then(Option::as_ref);
            let next = merge_update(existing, media_previews, invite_avatars)?;
            if existing != Some(&next) {
                writes.push((event, next));
            }
        }
        if writes.is_empty() {
            return Ok(());
        }
        {
            let mut known = self
                .media_preview
                .known
                .lock()
                .expect("media preview known");
            for (event, content) in &writes {
                known.own_saves.add(event, content.clone());
                known.contents.insert(event, Some(content.clone()));
            }
        }
        let mut result = Ok(());
        for (event, content) in writes {
            if let Err(error) = self.set_account_data(event, content.clone()).await {
                let mut known = self
                    .media_preview
                    .known
                    .lock()
                    .expect("media preview known");
                known.own_saves.remove(event, &content);
                if known.contents.get(event) == Some(&Some(content)) {
                    match contents.get(event) {
                        Some(before) => known.contents.insert(event, before.clone()),
                        None => known.contents.remove(event),
                    };
                }
                result = Err(error);
            }
        }
        self.media_preview.notify();
        result
    }

    /// Calls `on_change` with the effective global `m.media_preview_config` once both event names
    /// are loaded and whenever either changes, ignoring stale echoes of saves made here.
    pub async fn watch_media_preview_config(
        &self,
        mut on_change: impl FnMut(MediaPreviewConfig),
    ) -> Result<()> {
        use futures_util::{future, StreamExt};
        let (sender, mut updates) = futures_channel::mpsc::unbounded();
        self.media_preview
            .listeners
            .lock()
            .expect("media preview listeners")
            .push(sender.clone());
        let received = |event: &'static str, content: Option<Value>| {
            {
                let mut known = self
                    .media_preview
                    .known
                    .lock()
                    .expect("media preview known");
                if known.own_saves.is_outdated(event, content.as_ref()) {
                    return;
                }
                known.contents.insert(event, content);
            }
            let _ = sender.unbounded_send(());
        };
        let received = &received;
        let watched = future::try_join_all(
            READ_ORDER.map(|event| self.watch_account_data(event, move |c| received(event, c))),
        );
        let emit = async {
            let mut shown: Option<MediaPreviewConfig> = None;
            while updates.next().await.is_some() {
                let next = {
                    let known = self
                        .media_preview
                        .known
                        .lock()
                        .expect("media preview known");
                    if !READ_ORDER.iter().all(|e| known.contents.contains_key(e)) {
                        continue;
                    }
                    known_config(&known.contents)
                };
                if shown.as_ref() != Some(&next) {
                    on_change(next.clone());
                    shown = Some(next);
                }
            }
        };
        futures_util::pin_mut!(watched, emit);
        match future::select(watched, emit).await {
            future::Either::Left((watched, _)) => watched.map(|_| ()),
            future::Either::Right(_) => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn decodes_known_and_unknown_values_fail_closed() {
        assert_eq!(decode_media_previews(&json!("on")), "always");
        assert_eq!(decode_media_previews(&json!("private")), "private");
        assert_eq!(decode_media_previews(&json!("off")), "never");
        assert_eq!(decode_media_previews(&json!("future_mode")), "never");
        assert_eq!(decode_media_previews(&json!(123)), "never");

        assert!(decode_invite_avatars(&json!("on")));
        assert!(!decode_invite_avatars(&json!("off")));
        assert!(!decode_invite_avatars(&json!("blur")));
        assert!(!decode_invite_avatars(&json!(true)));
    }

    #[test]
    fn absent_invite_avatars_defaults_true_inside_present_event() {
        assert_eq!(
            parse_event(Some(&json!({ "media_previews": "on" }))),
            MediaPreviewConfig {
                media_previews: Some("always".into()),
                invite_avatars: Some(true),
            }
        );
        assert_eq!(parse_event(None), MediaPreviewConfig::default());
        assert_eq!(
            parse_event(Some(&json!({
                "media_previews": "weird",
                "invite_avatars": "weird",
            }))),
            MediaPreviewConfig {
                media_previews: Some("never".into()),
                invite_avatars: Some(false),
            }
        );
    }

    #[test]
    fn stable_event_takes_precedence_over_unstable() {
        let stable = json!({ "media_previews": "off", "invite_avatars": "off" });
        let unstable = json!({ "media_previews": "on", "invite_avatars": "on" });
        assert_eq!(
            resolve_pair(Some(&stable), Some(&unstable)),
            MediaPreviewConfig {
                media_previews: Some("never".into()),
                invite_avatars: Some(false),
            }
        );
        assert_eq!(
            resolve_pair(None, Some(&unstable)),
            MediaPreviewConfig {
                media_previews: Some("always".into()),
                invite_avatars: Some(true),
            }
        );
        assert_eq!(resolve_pair(None, None), MediaPreviewConfig::default());
    }

    #[test]
    fn room_config_overrides_global_per_field() {
        let global = json!({ "media_previews": "off", "invite_avatars": "off" });
        let room_unstable = json!({ "media_previews": "private" });
        assert_eq!(
            resolve_room(None, Some(&room_unstable), Some(&global), None),
            MediaPreviewConfig {
                media_previews: Some("private".into()),
                invite_avatars: Some(false),
            }
        );
        let room_stable = json!({ "media_previews": "on" });
        assert_eq!(
            resolve_room(
                Some(&room_stable),
                Some(&room_unstable),
                Some(&global),
                None
            ),
            MediaPreviewConfig {
                media_previews: Some("always".into()),
                invite_avatars: Some(false),
            }
        );
        assert_eq!(
            resolve_room(None, None, Some(&global), None),
            MediaPreviewConfig {
                media_previews: Some("never".into()),
                invite_avatars: Some(false),
            }
        );
    }

    #[test]
    fn write_preserves_unknown_fields_and_rejects_bad_values() {
        let existing = json!({
            "media_previews": "on",
            "invite_avatars": "on",
            "io.example.extra": { "keep": true },
        });
        assert_eq!(
            merge_update(Some(&existing), Some("private"), Some(false)).unwrap(),
            json!({
                "media_previews": "private",
                "invite_avatars": "off",
                "io.example.extra": { "keep": true },
            })
        );
        assert_eq!(
            merge_update(Some(&existing), Some("never"), None).unwrap(),
            json!({
                "media_previews": "off",
                "invite_avatars": "on",
                "io.example.extra": { "keep": true },
            })
        );
        assert_eq!(
            merge_update(None, Some("always"), Some(true)).unwrap(),
            json!({ "media_previews": "on", "invite_avatars": "on" })
        );
        assert!(merge_update(None, Some("invalid"), None).is_err());
    }

    #[test]
    fn outdated_own_save_echo_is_ignored() {
        let first = json!({ "media_previews": "off" });
        let second = json!({ "media_previews": "on" });
        let mut saves = OwnSaves::default();
        saves.add(MEDIA_PREVIEW_CONFIG_STABLE, first.clone());
        saves.add(MEDIA_PREVIEW_CONFIG_STABLE, second.clone());
        assert!(!saves.is_outdated(MEDIA_PREVIEW_CONFIG_UNSTABLE, Some(&first)));
        assert!(saves.is_outdated(MEDIA_PREVIEW_CONFIG_STABLE, Some(&first)));
        assert!(!saves.is_outdated(MEDIA_PREVIEW_CONFIG_STABLE, Some(&second)));
    }
}
