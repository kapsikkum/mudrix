use std::future::Future;

use matrix_sdk::{
    ruma::{
        api::client::membership::get_mutual_rooms,
        events::room::member::MembershipState,
        presence::PresenceState,
        profile::{ProfileFieldName, ProfileFieldValue},
        Int, MilliSecondsSinceUnixEpoch, OwnedMxcUri, OwnedRoomId,
    },
    HttpError,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::{rooms::parse_user_id, Error, MudrixClient, Result};

/// The custom status, stored as an extended profile field (MSC4133)
pub const STATUS_FIELD: &str = "io.github.kapsikkum.mudrix.status";
/// Where earlier Mudrix versions kept it: read after the current name, never written
const OLDER_STATUS_FIELD: &str = "chat.mudrix.status";
/// Where the upstream base kept it: read last, never written
const UPSTREAM_STATUS_FIELD: &str = "org.wizardchat.status";
/// Every status field besides the current one, all removed when the status is cleared
const LEGACY_STATUS_FIELDS: [&str; 2] = [OLDER_STATUS_FIELD, UPSTREAM_STATUS_FIELD];
/// The status field Matrix clients share (MSC4426), which the upstream base moved to: read, and
/// removed when the status is cleared, never written
const SHARED_STATUS_FIELD: &str = "org.matrix.msc4426.status";
const SHARED_STATUS_EXPIRES_KEY: &str = "org.wizardchat.expires_at";
/// Set when the emoji only fills in for a status that has none, as other clients want one
const SHARED_STATUS_NO_EMOJI_KEY: &str = "org.wizardchat.no_emoji";
const MAX_STATUS_EMOJI_BYTES: usize = 32;
/// Where the expiry lives: `expires` is what the web and Android clients write (milliseconds
/// since the Unix epoch); `expires_at` is what earlier core versions wrote and is still read,
/// so statuses already stored that way expire too.
const STATUS_EXPIRY_KEYS: [&str; 2] = ["expires", "expires_at"];
const STATUS_EXPIRES_KEY: &str = "expires";
/// A presence override (`dnd` or `idle`) that the web and Android clients keep in the same
/// object as the text and emoji
const STATUS_MODE_KEY: &str = "mode";
const STATUS_MODES: [&str; 2] = ["dnd", "idle"];
pub const MAX_STATUS_LENGTH: usize = 128;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CustomStatus {
    pub text: String,
    /// Milliseconds since the Unix epoch; `None` keeps it until cleared
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub expires_at: Option<u64>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Presence {
    Online,
    Unavailable,
    Offline,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PresenceInfo {
    pub state: Presence,
    pub currently_active: bool,
    pub last_active_ago_ms: Option<u64>,
    pub status_msg: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub user_id: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub custom_status: Option<CustomStatus>,
    /// `None` when the server doesn't share presence
    pub presence: Option<PresenceInfo>,
    pub is_ignored: bool,
}

fn now_ms() -> u64 {
    u64::from(MilliSecondsSinceUnixEpoch::now().0)
}

/// When a status expires, from whichever expiry key it was stored under
fn status_expiry(value: &Value) -> Option<u64> {
    STATUS_EXPIRY_KEYS
        .iter()
        .find_map(|key| expiry_ms(value.get(*key)?))
}

fn expiry_ms(at: &Value) -> Option<u64> {
    at.as_u64()
        .or_else(|| at.as_f64().filter(|at| *at > 0.0).map(|at| at as u64))
}

/// A status to show, unless it is empty or has run out
fn live_status(text: &str, expires_at: Option<u64>) -> Option<CustomStatus> {
    let text = text.trim();
    if text.is_empty() || expires_at.is_some_and(|at| at <= now_ms()) {
        return None;
    }
    Some(CustomStatus {
        text: text.chars().take(MAX_STATUS_LENGTH).collect(),
        expires_at,
    })
}

/// Reads the stored status, dropping empty and expired ones. A status with only an emoji shows
/// that emoji as its text; with both, the emoji stays out, as the apps show it from the field.
pub(crate) fn parse_status(value: Option<&Value>) -> Option<CustomStatus> {
    let value = value?;
    let string = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("").trim();
    let emoji = Some(string("emoji")).filter(|emoji| emoji.len() <= MAX_STATUS_EMOJI_BYTES);
    let text = Some(string("text"))
        .filter(|text| !text.is_empty())
        .or(emoji)
        .unwrap_or("");
    live_status(text, status_expiry(value))
}

/// Reads the shared status. Its emoji goes in front of the text; text equal to the emoji is how a
/// lone emoji is stored, since other clients ignore a status without text.
fn parse_shared_status(value: Option<&Value>) -> Option<CustomStatus> {
    let value = value?;
    let string = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("").trim();
    let text = string("text");
    let filled_in = value.get(SHARED_STATUS_NO_EMOJI_KEY) == Some(&Value::Bool(true));
    let emoji = Some(string("emoji"))
        .filter(|emoji| !filled_in && *emoji != text && emoji.len() <= MAX_STATUS_EMOJI_BYTES)
        .unwrap_or("");
    let expires_at = value.get(SHARED_STATUS_EXPIRES_KEY).and_then(expiry_ms);
    live_status(&format!("{emoji} {text}"), expires_at)
}

/// The stored status as an object, so the keys other clients keep in it (`mode`, `emoji`, ...)
/// survive a write
fn status_object(value: Option<&Value>) -> Map<String, Value> {
    value
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// The field value for a status: replaces the text and the expiry, keeps every other key. A lone
/// emoji comes back as the text, so the emoji key it came from goes, or it would show twice.
fn status_value(existing: Option<&Value>, text: &str, expires_at: Option<u64>) -> Value {
    let mut value = status_object(existing);
    if value.get("emoji").and_then(Value::as_str).map(str::trim) == Some(text) {
        value.remove("emoji");
    }
    value.insert("text".to_owned(), Value::String(text.to_owned()));
    for key in STATUS_EXPIRY_KEYS {
        value.remove(key);
    }
    if let Some(at) = expires_at {
        value.insert(STATUS_EXPIRES_KEY.to_owned(), json!(at));
    }
    Value::Object(value)
}

/// Clearing the status drops its text, emoji and expiry but keeps a stored presence mode: `dnd`
/// overrides the presence dot rather than being part of the status text, and the web and Android
/// clients keep it when the text is cleared. `None` means nothing would be left, so the field is
/// deleted instead of left behind empty.
fn cleared_status_value(existing: Option<&Value>) -> Option<Value> {
    let mode = existing?
        .as_object()?
        .get(STATUS_MODE_KEY)
        .and_then(Value::as_str)
        .filter(|mode| STATUS_MODES.contains(mode))?;
    let mut value = Map::new();
    value.insert(STATUS_MODE_KEY.to_owned(), Value::String(mode.to_owned()));
    Some(Value::Object(value))
}

/// The status in a profile, the first live one of: the Mudrix field, the shared field, the upstream
/// name. The older Mudrix name only stands in for a missing current one: beside it, it is a copy
/// that newer versions no longer update. The web, Android and iOS readers follow the same order.
fn status_of_profile<'a>(field: impl Fn(&str) -> Option<&'a Value>) -> Option<CustomStatus> {
    let own = [STATUS_FIELD, OLDER_STATUS_FIELD]
        .iter()
        .find_map(|name| field(name).filter(|value| !value.is_null()));
    parse_status(own)
        .or_else(|| parse_shared_status(field(SHARED_STATUS_FIELD)))
        .or_else(|| parse_status(field(UPSTREAM_STATUS_FIELD)))
}

fn presence_of(state: &PresenceState) -> Presence {
    match state {
        PresenceState::Online => Presence::Online,
        PresenceState::Unavailable => Presence::Unavailable,
        _ => Presence::Offline,
    }
}

/// Up to this many joined members, a room's member list is fetched to answer whether a user is
/// in it; bigger rooms only check the members already known
const MUTUAL_ROOM_MEMBER_FETCH_LIMIT: u64 = 1000;
/// No more pages of mutual rooms than this, so a server that never stops can't keep the call going
const MUTUAL_ROOM_PAGE_LIMIT: usize = 100;

/// One page of mutual rooms and the token of the next one
type MutualRoomsPage = (Vec<OwnedRoomId>, Option<String>);

/// Every page of a mutual rooms answer. A page that fails fails the list: a part of it would
/// look like all of it.
async fn all_mutual_rooms<F, Fut>(page: F) -> Result<Vec<String>, HttpError>
where
    F: Fn(Option<String>) -> Fut,
    Fut: Future<Output = Result<MutualRoomsPage, HttpError>>,
{
    let mut rooms = Vec::new();
    let mut from = None;
    for _ in 0..MUTUAL_ROOM_PAGE_LIMIT {
        let (joined, next) = page(from.clone()).await?;
        rooms.extend(joined.into_iter().map(String::from));
        if next.is_none() || next == from {
            break;
        }
        from = next;
    }
    Ok(rooms)
}

/// Whether the server doesn't have the address asked, rather than failing to answer
fn is_missing_address(error: &HttpError) -> bool {
    matches!(error, HttpError::IntoHttp(_))
        || error
            .as_client_api_error()
            .is_some_and(|e| matches!(e.status_code.as_u16(), 404 | 405))
}

impl MudrixClient {
    pub async fn presence(&self, user_id: &str) -> Option<PresenceInfo> {
        let user_id = parse_user_id(user_id).ok()?.to_owned();
        let response = self.sdk().fetch_presence(&user_id).await.ok()?;
        Some(PresenceInfo {
            state: presence_of(&response.presence),
            currently_active: response.currently_active.unwrap_or(false),
            last_active_ago_ms: response.last_active_ago.map(|d| d.as_millis() as u64),
            status_msg: response.status_msg.filter(|m| !m.is_empty()),
        })
    }

    /// Someone's profile, custom status and presence, fetched from their server.
    pub async fn user_profile(&self, user_id: &str) -> Result<UserProfile> {
        let id = parse_user_id(user_id)?.to_owned();
        let profile = self.sdk().account().fetch_user_profile_of(&id).await?.data;
        let is_ignored = self.sdk().is_user_ignored(&id).await;
        Ok(UserProfile {
            user_id: id.to_string(),
            display_name: profile
                .get("displayname")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            avatar_url: profile
                .get("avatar_url")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            custom_status: status_of_profile(|name| profile.get(name)),
            presence: self.presence(user_id).await,
            is_ignored,
        })
    }

    pub async fn own_profile(&self) -> Result<UserProfile> {
        let user_id = self.user_id().ok_or(Error::NotSignedIn)?;
        self.user_profile(&user_id).await
    }

    pub async fn set_display_name(&self, name: &str) -> Result<()> {
        let name = name.trim();
        Ok(self
            .sdk()
            .account()
            .set_display_name(Some(name).filter(|n| !n.is_empty()))
            .await?)
    }

    /// Uploads a new avatar and sets it; resolves to its `mxc://` URI.
    pub async fn set_avatar(&self, bytes: Vec<u8>, mimetype: &str) -> Result<String> {
        let mimetype: mime::Mime = mimetype.parse().unwrap_or(mime::IMAGE_PNG);
        let uri: OwnedMxcUri = self.sdk().account().upload_avatar(&mimetype, bytes).await?;
        Ok(uri.to_string())
    }

    pub async fn remove_avatar(&self) -> Result<()> {
        Ok(self.sdk().account().set_avatar_url(None).await?)
    }

    /// The raw status field as stored now, so a write can keep the keys other clients put in it.
    /// `None` is a field that is not there; a failed read is an error, so a write never starts
    /// from a field it could not see.
    async fn stored_status(&self) -> Result<Option<Value>> {
        let user_id = self.user_id().ok_or(Error::NotSignedIn)?;
        self.profile_field(&user_id, STATUS_FIELD).await
    }

    /// Sets the custom status, also as presence message for clients without profile fields.
    ///
    /// The field is rewritten from the one already stored, so the keys the other clients keep
    /// there (`mode`, `emoji`, ...) are preserved: only the text and the expiry are replaced. The
    /// expiry is written as `expires` in milliseconds since the Unix epoch, the key the web and
    /// Android clients read and write.
    pub async fn set_custom_status(
        &self,
        text: &str,
        expires_at: Option<u64>,
        presence: Presence,
    ) -> Result<()> {
        let text: String = text.trim().chars().take(MAX_STATUS_LENGTH).collect();
        if text.is_empty() {
            return self.clear_custom_status(presence).await;
        }
        let existing = self.stored_status().await?;
        let value = status_value(existing.as_ref(), &text, expires_at);
        let field =
            ProfileFieldValue::new(STATUS_FIELD, value).map_err(|e| Error::Sdk(e.to_string()))?;
        let stored = self.sdk().account().set_profile_field(field).await;
        self.set_presence(presence, Some(&text)).await?;
        stored.map_err(Error::from)
    }

    /// Clears the custom status.
    ///
    /// A stored presence mode (`dnd`, `idle`) is kept: it overrides the presence dot rather than
    /// being part of the status text, and the web and Android clients keep it when the text is
    /// cleared. Without one the field is deleted. The other names the status is read from go
    /// too, or one of them would show again.
    pub async fn clear_custom_status(&self, presence: Presence) -> Result<()> {
        let existing = self.stored_status().await?;
        let removed = match cleared_status_value(existing.as_ref()) {
            Some(kept) => {
                let field = ProfileFieldValue::new(STATUS_FIELD, kept)
                    .map_err(|e| Error::Sdk(e.to_string()))?;
                self.sdk().account().set_profile_field(field).await
            }
            None => {
                self.sdk()
                    .account()
                    .delete_profile_field(ProfileFieldName::from(STATUS_FIELD))
                    .await
            }
        };
        for legacy in std::iter::once(SHARED_STATUS_FIELD).chain(LEGACY_STATUS_FIELDS) {
            let _ = self
                .sdk()
                .account()
                .delete_profile_field(ProfileFieldName::from(legacy))
                .await;
        }
        self.set_presence(presence, None).await?;
        removed.map_err(Error::from)
    }

    pub async fn set_presence(&self, presence: Presence, status_msg: Option<&str>) -> Result<()> {
        let state = match presence {
            Presence::Online => PresenceState::Online,
            Presence::Unavailable => PresenceState::Unavailable,
            Presence::Offline => PresenceState::Offline,
        };
        Ok(self
            .sdk()
            .set_presence(state, status_msg.map(ToOwned::to_owned), true)
            .await?)
    }

    /// Whether the server shares presence: going online must show up when read back.
    pub async fn presence_supported(&self) -> bool {
        let Some(user_id) = self.user_id() else {
            return false;
        };
        if self.set_presence(Presence::Online, None).await.is_err() {
            return false;
        }
        self.presence(&user_id)
            .await
            .is_some_and(|p| p.state == Presence::Online)
    }

    /// The rooms and spaces the user shares with `user_id`, as the server lists them (MSC2666).
    /// `None` when the server can't list them.
    pub async fn mutual_rooms(&self, user_id: &str) -> Result<Option<Vec<String>>> {
        let id = parse_user_id(user_id)?.to_owned();
        let sdk = self.sdk();
        let stable = all_mutual_rooms(|from| {
            let mut request = get_mutual_rooms::v1::Request::new(id.clone());
            request.from = from;
            async move { sdk.send(request).await.map(|r| (r.joined, r.next_batch)) }
        })
        .await;
        let listed = match stable {
            // Servers from before Matrix 1.19 only have the trial address
            Err(e) if is_missing_address(&e) => {
                all_mutual_rooms(|from| {
                    let mut request = get_mutual_rooms::msc2666::Request::new(id.clone());
                    request.from = from;
                    async move { sdk.send(request).await.map(|r| (r.joined, r.next_batch)) }
                })
                .await
            }
            listed => listed,
        };
        match listed {
            Ok(rooms) => Ok(Some(rooms)),
            Err(e) if is_missing_address(&e) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    /// Whether the user shares a joined room with `user_id`: the server's answer (MSC2666) when
    /// it has one, else the rooms this device knows. `None` when that can't be told for sure.
    pub async fn shares_room_with(&self, user_id: &str) -> Result<Option<bool>> {
        let id = parse_user_id(user_id)?.to_owned();
        match self.mutual_rooms(user_id).await {
            Ok(Some(rooms)) => return Ok(Some(!rooms.is_empty())),
            Ok(None) => tracing::info!("Server can't list mutual rooms, checking locally"),
            Err(e) => tracing::info!("Listing mutual rooms failed, checking locally: {e}"),
        }
        let mut complete = true;
        for room in self.sdk().joined_rooms() {
            let member = if room.joined_members_count() <= MUTUAL_ROOM_MEMBER_FETCH_LIMIT {
                room.get_member(&id).await
            } else {
                room.get_member_no_sync(&id).await
            };
            match member {
                Ok(Some(m)) if *m.membership() == MembershipState::Join => return Ok(Some(true)),
                Ok(_) => complete &= room.are_members_synced(),
                Err(_) => complete = false,
            }
        }
        Ok(complete.then_some(false))
    }

    /// Ignores a user and declines their pending invites. Also ends any friendship with
    /// them (best-effort: a failure is logged, never fails the ignore).
    pub async fn ignore_user(&self, user_id: &str) -> Result<()> {
        let user_id = parse_user_id(user_id)?;
        self.sdk().account().ignore_user(user_id).await?;
        if let Err(error) = self.end_friendship_after_ignore(user_id.as_str()).await {
            tracing::warn!(
                "ending the friendship with {user_id} after ignoring them failed: {error}"
            );
        }
        for room in self.sdk().invited_rooms() {
            let Ok(invite) = room.invite_details().await else {
                continue;
            };
            if invite.inviter_id != user_id {
                continue;
            }
            if let Err(e) = room.leave().await {
                tracing::warn!("Couldn't decline an invite from an ignored user: {e}");
            }
        }
        Ok(())
    }

    pub async fn unignore_user(&self, user_id: &str) -> Result<()> {
        Ok(self
            .sdk()
            .account()
            .unignore_user(parse_user_id(user_id)?)
            .await?)
    }

    /// Changes someone's power level in a room (0 member, 50 moderator, 100 admin).
    pub async fn set_power_level(&self, room_id: &str, user_id: &str, level: i64) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        let level =
            Int::new(level).ok_or_else(|| Error::InvalidId("power level out of range".into()))?;
        self.room(room_id)?
            .update_power_levels(vec![(&user, level)])
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use matrix_sdk::ruma::api::error::IntoHttpError;

    use super::*;

    fn room_ids(ids: &[&str]) -> Vec<OwnedRoomId> {
        ids.iter().map(|id| (*id).try_into().unwrap()).collect()
    }

    #[tokio::test]
    async fn mutual_rooms_are_read_page_by_page() {
        let rooms = all_mutual_rooms(|from| async move {
            Ok(match from.as_deref() {
                None => (room_ids(&["!a:x", "!b:x"]), Some("two".into())),
                Some("two") => (room_ids(&["!c:x"]), Some("three".into())),
                _ => (room_ids(&["!d:x"]), None),
            })
        })
        .await;
        assert_eq!(rooms.unwrap(), ["!a:x", "!b:x", "!c:x", "!d:x"]);
    }

    #[tokio::test]
    async fn mutual_rooms_stop_at_a_repeated_token() {
        let rooms =
            all_mutual_rooms(|_| async { Ok((room_ids(&["!a:x"]), Some("same".into()))) }).await;
        assert_eq!(rooms.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_failed_page_is_not_a_shorter_list() {
        let rooms = all_mutual_rooms(|from| async move {
            match from {
                None => Ok((room_ids(&["!a:x"]), Some("two".into()))),
                Some(_) => Err(HttpError::IntoHttp(IntoHttpError::NoUnstablePath)),
            }
        })
        .await;
        assert!(rooms.is_err());
    }

    #[test]
    fn the_mudrix_status_wins_over_older_names() {
        let profile = json!({
            "org.wizardchat.status": { "text": "old" },
            "chat.mudrix.status": { "text": "mid" },
        });
        let get = |name: &str| profile.get(name);
        assert_eq!(status_of_profile(get).unwrap().text, "mid");
        let both = json!({
            "org.wizardchat.status": { "text": "old" },
            "io.github.kapsikkum.mudrix.status": { "text": "new" },
        });
        assert_eq!(status_of_profile(|n| both.get(n)).unwrap().text, "new");
        let expired = json!({
            "io.github.kapsikkum.mudrix.status": { "text": "x", "expires_at": 1 },
            "org.wizardchat.status": { "text": "legacy" },
        });
        assert_eq!(
            status_of_profile(|n| expired.get(n)).unwrap().text,
            "legacy"
        );
        assert_eq!(status_of_profile(|_| None), None);
    }

    #[test]
    fn the_shared_status_shows_when_mudrix_has_none() {
        let shared = json!({ "text": "Lunch", "emoji": "🍜" });
        let profile = json!({
            "org.matrix.msc4426.status": shared,
            "org.wizardchat.status": { "text": "old" },
        });
        assert_eq!(
            status_of_profile(|n| profile.get(n)).unwrap().text,
            "🍜 Lunch"
        );
        let both = json!({
            "org.matrix.msc4426.status": shared,
            "io.github.kapsikkum.mudrix.status": { "text": "new" },
        });
        assert_eq!(status_of_profile(|n| both.get(n)).unwrap().text, "new");
        // Only the dot mode is set in Mudrix, so the shared text still shows
        let mode = json!({
            "org.matrix.msc4426.status": shared,
            "io.github.kapsikkum.mudrix.status": { "mode": "dnd" },
        });
        assert_eq!(status_of_profile(|n| mode.get(n)).unwrap().text, "🍜 Lunch");
    }

    #[test]
    fn the_fields_are_read_in_one_order() {
        let past = 1;
        let profile = json!({
            "io.github.kapsikkum.mudrix.status": { "text": "own", "expires": past },
            "chat.mudrix.status": { "text": "stale copy" },
            "org.matrix.msc4426.status": { "text": "shared", "org.wizardchat.expires_at": past },
            "org.wizardchat.status": { "text": "upstream" },
        });
        let text = |p: &Value| status_of_profile(|n| p.get(n)).map(|s| s.text);
        // The expired ones fall through to the live upstream one, not to the older copy
        assert_eq!(text(&profile).as_deref(), Some("upstream"));
        let older = json!({
            "chat.mudrix.status": { "text": "older" },
            "org.matrix.msc4426.status": { "text": "shared" },
            "org.wizardchat.status": { "text": "upstream" },
        });
        assert_eq!(text(&older).as_deref(), Some("older"));
        let shared = json!({
            "org.matrix.msc4426.status": { "text": "shared" },
            "org.wizardchat.status": { "text": "upstream" },
        });
        assert_eq!(text(&shared).as_deref(), Some("shared"));
    }

    #[test]
    fn an_own_status_with_only_an_emoji_counts() {
        let only = json!({ "emoji": "🍜" });
        assert_eq!(parse_status(Some(&only)).unwrap().text, "🍜");
        let both = json!({ "emoji": "🍜", "text": "Lunch" });
        assert_eq!(parse_status(Some(&both)).unwrap().text, "Lunch");
        let profile = json!({
            "io.github.kapsikkum.mudrix.status": { "emoji": "🍜" },
            "org.matrix.msc4426.status": { "text": "shared" },
        });
        assert_eq!(status_of_profile(|n| profile.get(n)).unwrap().text, "🍜");
        assert_eq!(
            parse_status(Some(&json!({ "emoji": "🍜", "expires": 1 }))),
            None
        );
        // Saving the emoji back as text must not leave it in both places
        let value = status_value(Some(&only), "🍜", None);
        assert_eq!(value, json!({ "text": "🍜" }));
    }

    #[test]
    fn shared_status_emoji_and_expiry() {
        let text = |value: Value| parse_shared_status(Some(&value)).map(|status| status.text);
        assert_eq!(
            text(json!({ "text": " Lunch ", "emoji": "🍜" })).unwrap(),
            "🍜 Lunch"
        );
        assert_eq!(text(json!({ "text": "Lunch" })).unwrap(), "Lunch");
        assert_eq!(text(json!({ "emoji": "🍜" })).unwrap(), "🍜");
        // A lone emoji is stored in both
        assert_eq!(text(json!({ "text": "🍜", "emoji": "🍜" })).unwrap(), "🍜");
        // The emoji only fills in for a status without one
        let filled_in = json!({ "text": "Lunch", "emoji": "💬", "org.wizardchat.no_emoji": true });
        assert_eq!(text(filled_in).unwrap(), "Lunch");
        let long = "x".repeat(MAX_STATUS_EMOJI_BYTES + 1);
        assert_eq!(
            text(json!({ "text": "Lunch", "emoji": long })).unwrap(),
            "Lunch"
        );
        assert_eq!(text(json!({ "text": " ", "emoji": "" })), None);
        assert_eq!(text(json!("Lunch")), None);

        let expired = json!({ "text": "Lunch", "org.wizardchat.expires_at": 1 });
        assert_eq!(text(expired), None);
        let future = now_ms() + 60_000;
        let status = json!({ "text": "Lunch", "org.wizardchat.expires_at": future });
        assert_eq!(
            parse_shared_status(Some(&status)).unwrap().expires_at,
            Some(future)
        );
    }

    #[test]
    fn status_parsing_drops_empty_and_expired() {
        assert_eq!(parse_status(Some(&json!({ "text": "  " }))), None);
        assert_eq!(
            parse_status(Some(&json!({ "text": "hi", "expires_at": 1 }))),
            None
        );
        assert_eq!(
            parse_status(Some(&json!({ "text": "hi", "expires": 1 }))),
            None
        );
        let future = now_ms() + 60_000;
        assert_eq!(
            parse_status(Some(&json!({ "text": " lunch ", "expires_at": future }))),
            Some(CustomStatus {
                text: "lunch".into(),
                expires_at: Some(future)
            })
        );
        let long = "x".repeat(400);
        assert_eq!(
            parse_status(Some(&json!({ "text": long })))
                .unwrap()
                .text
                .len(),
            MAX_STATUS_LENGTH
        );
    }

    #[test]
    fn both_status_expiry_keys_are_read() {
        let future = now_ms() + 60_000;
        // `expires` is what the web and Android clients write
        assert_eq!(
            parse_status(Some(&json!({ "text": "lunch", "expires": future }))),
            Some(CustomStatus {
                text: "lunch".into(),
                expires_at: Some(future)
            })
        );
        // `expires_at` is what earlier core versions wrote
        assert_eq!(
            parse_status(Some(&json!({ "text": "lunch", "expires_at": future }))),
            Some(CustomStatus {
                text: "lunch".into(),
                expires_at: Some(future)
            })
        );
        // already-expired statuses are dropped under either key
        assert_eq!(
            parse_status(Some(&json!({ "text": "lunch", "expires": 1 }))),
            None
        );
        assert_eq!(
            parse_status(Some(&json!({ "text": "lunch", "expires_at": 1 }))),
            None
        );
    }

    #[test]
    fn setting_the_text_keeps_the_other_clients_keys() {
        let existing = json!({
            "text": "old",
            "emoji": "🍜",
            "mode": "dnd",
            "expires": 1,
            "expires_at": 2,
        });
        let value = status_value(Some(&existing), "new", None);
        assert_eq!(value["text"], "new");
        assert_eq!(value["emoji"], "🍜");
        assert_eq!(value["mode"], "dnd");
        // no expiry means neither key is left behind
        assert!(value.get("expires").is_none());
        assert!(value.get("expires_at").is_none());
    }

    #[test]
    fn setting_the_text_writes_expires_in_milliseconds() {
        let at = now_ms() + 60_000;
        let value = status_value(None, "lunch", Some(at));
        assert_eq!(value["expires"], json!(at));
        assert!(value.get("expires_at").is_none());
        assert_eq!(
            parse_status(Some(&value)).unwrap(),
            CustomStatus {
                text: "lunch".into(),
                expires_at: Some(at)
            }
        );
        // an expiry stored under the old core key is rewritten, not duplicated
        let old = json!({ "text": "old", "expires_at": at + 1 });
        let value = status_value(Some(&old), "new", Some(at));
        assert_eq!(value["expires"], json!(at));
        assert!(value.get("expires_at").is_none());
    }

    #[test]
    fn clearing_keeps_a_presence_mode_but_drops_the_text() {
        let kept = cleared_status_value(Some(&json!({
            "text": "busy",
            "emoji": "🍜",
            "mode": "dnd",
            "expires": 1,
        })))
        .unwrap();
        assert_eq!(kept, json!({ "mode": "dnd" }));
        assert_eq!(
            cleared_status_value(Some(&json!({ "text": "busy", "mode": "idle" }))),
            Some(json!({ "mode": "idle" }))
        );
        // nothing worth keeping: the field gets deleted
        assert_eq!(cleared_status_value(Some(&json!({ "text": "busy" }))), None);
        assert_eq!(
            cleared_status_value(Some(&json!({ "text": "busy", "mode": "unknown" }))),
            None
        );
        assert_eq!(cleared_status_value(None), None);
    }
}
