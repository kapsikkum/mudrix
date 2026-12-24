use matrix_sdk::ruma::{
    api::client::{
        filter::{FilterDefinition, RoomEventFilter},
        push::{PusherIds, PusherInit, PusherKind},
        sync::sync_events,
    },
    events::{
        room::member::{MembershipState, StrippedRoomMemberEvent},
        AnySyncTimelineEvent,
    },
    presence::PresenceState,
    push::{HttpPusherData, PushFormat},
    serde::Raw,
    EventId, MilliSecondsSinceUnixEpoch, RoomId, UserId,
};
use matrix_sdk_ui::notification_client::{
    NotificationClient, NotificationItem, NotificationProcessSetup, NotificationStatus,
    RawNotificationEvent,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    features::{notification_for, NotificationKind},
    rooms::parse_room_id,
    timeline::parse_event_id,
    Error, MudrixClient, Notification, Result,
};

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PusherConfig {
    pub app_id: String,
    pub pushkey: String,
    pub gateway_url: String,
    pub app_name: String,
    pub device_name: String,
    pub lang: String,
    /// Extra fields for every notification, as the Matrix API's `default_payload`: gateways
    /// (Sygnal and the like) merge them into what they send, so the app can give iOS an
    /// `aps.alert` to show even though it only ever gets the event's ids.
    pub default_payload: Option<serde_json::Value>,
}

impl MudrixClient {
    pub async fn set_pusher(&self, config: PusherConfig) -> Result<()> {
        let user_id = self.user_id().ok_or(Error::NotSignedIn)?;
        let mut data = HttpPusherData::new(config.gateway_url);
        data.format = Some(PushFormat::EventIdOnly);
        data.data.insert(
            "default_payload".into(),
            pusher_default_payload(&user_id, config.default_payload),
        );
        let pusher = PusherInit {
            ids: PusherIds::new(config.pushkey, config.app_id),
            kind: PusherKind::Http(data),
            app_display_name: config.app_name,
            device_display_name: config.device_name,
            profile_tag: None,
            lang: config.lang,
        };
        self.sdk().pusher().set(pusher.into(), false).await?;
        if let Err(error) = self.add_reference_push_rule().await {
            tracing::warn!("couldn't add the push rule for poll answers: {error}");
        }
        if let Err(error) = self.add_ring_push_rule().await {
            tracing::warn!("couldn't add the push rule for calls: {error}");
        }
        Ok(())
    }

    pub async fn remove_pusher(&self, app_id: String, pushkey: String) -> Result<()> {
        self.sdk()
            .pusher()
            .delete(PusherIds::new(pushkey, app_id))
            .await?;
        Ok(())
    }

    /// A sticker the notification client filtered out: its push rules only match messages, so
    /// a sticker notifies when the same event as a message would.
    async fn filtered_sticker(
        &self,
        room_id: &RoomId,
        event_id: &EventId,
        own_user: &UserId,
    ) -> Option<Notification> {
        let room = self.sdk().get_room(room_id)?;
        let event = room.load_or_fetch_event(event_id, None).await.ok()?;
        let raw = event.raw();
        if raw.get_field::<String>("type").ok().flatten().as_deref() != Some("m.sticker") {
            return None;
        }
        notification_for(&room, raw, None, own_user, 0).await
    }

    /// Which of `room_ids` have nothing left to notify about (no unread notifications or
    /// highlights), so the app can clear notifications for rooms read on another device. One
    /// short `/sync` limited to those rooms; it doesn't touch the app's own sync.
    pub async fn read_rooms(&self, room_ids: Vec<String>) -> Result<Vec<String>> {
        let rooms = room_ids
            .iter()
            .filter_map(|id| parse_room_id(id).ok().map(ToOwned::to_owned))
            .collect::<Vec<_>>();
        if rooms.is_empty() {
            return Ok(Vec::new());
        }
        let mut filter = FilterDefinition::ignore_all();
        filter.room.rooms = Some(rooms);
        filter.room.timeline = RoomEventFilter::empty();
        filter.room.timeline.limit = Some(1u32.into());
        let mut request = sync_events::v3::Request::new();
        request.filter = Some(sync_events::v3::Filter::FilterDefinition(filter));
        request.set_presence = PresenceState::Offline;
        request.timeout = Some(std::time::Duration::ZERO);
        let response = self.sdk().send(request).await?;
        Ok(response
            .rooms
            .join
            .into_iter()
            .filter(|(_, room)| {
                let counts = &room.unread_notifications;
                counts.notification_count.is_none_or(|n| n == 0u32.into())
                    && counts.highlight_count.is_none_or(|n| n == 0u32.into())
            })
            .map(|(id, _)| id.to_string())
            .collect())
    }

    /// The notification for a push, in the process that runs the app's sync.
    ///
    /// `None` means the event isn't worth a notification (a reaction, an edit, a poll answer, a
    /// deleted message, one the push rules filter out): drop the push. An error means the event
    /// couldn't be found or read: show a generic notification instead.
    pub async fn pushed_notification(
        &self,
        room_id: &str,
        event_id: &str,
    ) -> Result<Option<Notification>> {
        let setup = NotificationProcessSetup::SingleProcess {
            sync_service: self.built_sync_service().await?,
        };
        self.notification_for_push(setup, room_id, event_id).await
    }

    /// The notification for a push, in a second process that restored the same account and store
    /// (the iOS `NotificationService` extension).
    ///
    /// Restore the client with [`crate::MudrixClient::restore`] over the app's store path and
    /// session first, with a [`crate::StoreConfig::process_name`] of its own, then call this. It
    /// never creates or starts the background sync: it makes one short sliding-sync request for
    /// the notified event (with a `/context` fallback), and, if the event is still encrypted,
    /// asks for its room key for a few seconds.
    ///
    /// It is safe to call while the app is running: the store writes both processes do are
    /// coordinated by the SDK's cross-process locks, which only work when each process has its
    /// own lock holder name (that is what `process_name` sets). No sync service is created: the
    /// notification client it builds lives only for the call.
    ///
    /// What it cannot do: decrypt an event whose room key this device hasn't received. When the
    /// app process holds the crypto store lock, the encryption sync for the notification doesn't
    /// run at all, and the event comes back undecrypted (`encrypted: true`, empty body), so the
    /// app has to show a placeholder. The room must also be in the restored store already.
    ///
    /// As with [`Self::pushed_notification`], `None` means the push can be dropped and an error
    /// that a generic notification should be shown.
    pub async fn pushed_notification_from_extension(
        &self,
        room_id: &str,
        event_id: &str,
    ) -> Result<Option<Notification>> {
        self.notification_for_push(
            NotificationProcessSetup::MultipleProcesses,
            room_id,
            event_id,
        )
        .await
    }

    async fn notification_for_push(
        &self,
        setup: NotificationProcessSetup,
        room_id: &str,
        event_id: &str,
    ) -> Result<Option<Notification>> {
        let started = std::time::Instant::now();
        let result = self
            .fetch_pushed_notification(setup, room_id, event_id)
            .await;
        let elapsed_ms = started.elapsed().as_millis() as u64;
        match &result {
            Ok(Some(notification)) => tracing::info!(
                elapsed_ms,
                undecrypted = notification.encrypted,
                "push ready as a message"
            ),
            Ok(None) => tracing::info!(elapsed_ms, "push needs no notification"),
            Err(error) => tracing::warn!(elapsed_ms, "push failed: {error}"),
        }
        result
    }

    async fn fetch_pushed_notification(
        &self,
        setup: NotificationProcessSetup,
        room_id: &str,
        event_id: &str,
    ) -> Result<Option<Notification>> {
        let room_id = parse_room_id(room_id)?;
        let event_id = parse_event_id(event_id)?;
        let own_user = self.sdk().user_id().ok_or(Error::NotSignedIn)?.to_owned();
        let client = NotificationClient::new(self.sdk().clone(), setup)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?;
        let item = match client
            .get_notification(room_id, &event_id)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?
        {
            NotificationStatus::Event(item) => item,
            NotificationStatus::EventFilteredOut => {
                return Ok(self.filtered_sticker(room_id, &event_id, &own_user).await);
            }
            NotificationStatus::EventRedacted => return Ok(None),
            NotificationStatus::EventNotFound => {
                return Err(Error::Sdk("the pushed event wasn't found".into()));
            }
        };
        let raw = match &item.raw_event {
            RawNotificationEvent::Timeline(raw) => raw,
            RawNotificationEvent::Invite(invite) => {
                return Ok(invite_notification(
                    &item,
                    invite,
                    &own_user,
                    room_id.as_str(),
                    event_id.as_str(),
                ));
            }
        };
        let Some(room) = self
            .sdk()
            .get_room(room_id)
            .or_else(|| client.get_room(room_id))
        else {
            return Err(Error::UnknownRoom(room_id.to_string()));
        };
        let undecrypted =
            raw.get_field::<String>("type").ok().flatten().as_deref() == Some("m.room.encrypted");
        let notification = if undecrypted {
            undecrypted_notification(room_id.as_str(), raw, &own_user)
        } else {
            notification_for(&room, raw, item.actions.clone(), &own_user, 0).await
        };
        let content: Option<Value> = raw.get_field("content").ok().flatten();
        Ok(notification.map(|n| {
            let mut notification = Notification {
                room_name: Some(item.room_computed_display_name.clone()),
                room_avatar_url: item.room_avatar_url.clone(),
                is_direct: item.is_direct_message_room,
                sender_name: item.sender_display_name.clone().or(n.sender_name),
                sender_avatar_url: item.sender_avatar_url.clone().or(n.sender_avatar_url),
                ..n
            };
            crate::persona::apply_to_notification(&mut notification, content.as_ref());
            notification
        }))
    }
}

fn invite_notification(
    item: &NotificationItem,
    invite: &Raw<StrippedRoomMemberEvent>,
    own_user: &UserId,
    room_id: &str,
    event_id: &str,
) -> Option<Notification> {
    let event = invite.deserialize().ok()?;
    if event.state_key != own_user || event.content.membership != MembershipState::Invite {
        return None;
    }
    Some(Notification {
        room_id: room_id.to_owned(),
        room_name: Some(item.room_computed_display_name.clone()),
        room_avatar_url: item.room_avatar_url.clone(),
        event_id: event_id.to_owned(),
        sender: event.sender.to_string(),
        sender_name: item.sender_display_name.clone(),
        sender_avatar_url: item.sender_avatar_url.clone(),
        persona_id: None,
        body: String::new(),
        spoiler: false,
        encrypted: false,
        highlight: true,
        sound: true,
        is_direct: item.is_direct_message_room || event.content.is_direct == Some(true),
        ts: u64::from(MilliSecondsSinceUnixEpoch::now().get()),
        kind: NotificationKind::Invite,
        thread_id: None,
    })
}

fn undecrypted_notification(
    room_id: &str,
    raw: &Raw<AnySyncTimelineEvent>,
    own_user: &UserId,
) -> Option<Notification> {
    let sender: String = raw.get_field("sender").ok().flatten()?;
    if sender == own_user.as_str() {
        return None;
    }
    // `m.relates_to` stays readable in encrypted events: reactions, edits, poll answers and call
    // reactions are never messages worth a notification
    let content: Option<Value> = raw.get_field("content").ok().flatten();
    if is_relation(content.as_ref()) {
        return None;
    }
    Some(Notification {
        room_id: room_id.to_owned(),
        room_name: None,
        room_avatar_url: None,
        event_id: raw.get_field("event_id").ok().flatten()?,
        sender,
        sender_name: None,
        sender_avatar_url: None,
        persona_id: None,
        body: String::new(),
        spoiler: false,
        encrypted: true,
        highlight: false,
        sound: true,
        is_direct: false,
        kind: NotificationKind::Message,
        thread_id: None,
        ts: raw
            .get_field("origin_server_ts")
            .ok()
            .flatten()
            .unwrap_or_default(),
    })
}

/// Whether an event is a relation that never deserves a notification: a reaction, an edit, a
/// reply that is only a reference, or a poll answer (`m.reference`).
fn is_relation(content: Option<&Value>) -> bool {
    matches!(
        content
            .and_then(|content| content.pointer("/m.relates_to/rel_type"))
            .and_then(Value::as_str),
        Some("m.annotation" | "m.replace" | "m.reference")
    )
}

/// What the gateway gets as `default_payload`: the pusher's extra fields (the app sends an
/// `aps.alert` there, since a push gateway knows nothing about the message) and, always last,
/// the account the notification is for.
fn pusher_default_payload(user_id: &str, extra: Option<serde_json::Value>) -> serde_json::Value {
    let mut payload = match extra {
        Some(serde_json::Value::Object(fields)) => fields,
        _ => serde_json::Map::new(),
    };
    payload.insert("user_id".into(), json!(user_id));
    serde_json::Value::Object(payload)
}

#[cfg(test)]
mod tests {
    use super::{is_relation, pusher_default_payload};

    #[test]
    fn encrypted_relations_are_not_messages() {
        for rel in ["m.annotation", "m.replace", "m.reference"] {
            assert!(
                is_relation(Some(
                    &serde_json::json!({ "m.relates_to": { "rel_type": rel } })
                )),
                "{rel}"
            );
        }
        assert!(!is_relation(Some(&serde_json::json!({ "body": "hi" }))));
        assert!(!is_relation(None));
    }

    #[test]
    fn the_alert_reaches_the_gateway() {
        let payload = pusher_default_payload(
            "@me:x",
            Some(serde_json::json!({
                "aps": { "alert": { "title": "Mudrix", "body": "New message" }, "mutable-content": 1 }
            })),
        );
        assert_eq!(payload["aps"]["alert"]["body"], "New message");
        assert_eq!(payload["aps"]["mutable-content"], 1);
        assert_eq!(payload["user_id"], "@me:x");
    }

    #[test]
    fn the_account_always_wins() {
        let payload = pusher_default_payload(
            "@me:x",
            Some(serde_json::json!({ "user_id": "@someone-else:x" })),
        );
        assert_eq!(payload["user_id"], "@me:x");
    }

    #[test]
    fn a_missing_or_odd_payload_still_carries_the_account() {
        assert_eq!(pusher_default_payload("@me:x", None)["user_id"], "@me:x");
        assert_eq!(
            pusher_default_payload("@me:x", Some(serde_json::json!("nonsense")))["user_id"],
            "@me:x"
        );
    }
}
