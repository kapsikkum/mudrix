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
    rooms::{parse_room_id, parse_user_id},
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
        self.update_room_mention_sounds().await;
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
        notification_for(self, &room, raw, None, own_user, 0).await
    }

    /// Whether a friend-request push from `sender` must be dropped: the sender is ignored,
    /// or requests are closed here and this is not a crossed request (we have an outgoing
    /// request to them, from local state only). Reads only this device's stored account
    /// data and rooms, never the network: the push opening has a few seconds at most.
    async fn friend_request_push_is_suppressed(&self, sender: &str) -> bool {
        let Ok(user) = parse_user_id(sender) else {
            return false;
        };
        let user = user.to_owned();
        let ignored = self.sdk().is_user_ignored(&user).await;
        let requests_open = !ignored && self.friend_requests_open_cached().await;
        let crossed = !ignored
            && !requests_open
            && self.has_outgoing_friendship_to_local(user.as_str()).await;
        friend_request_push_suppressed(requests_open, ignored, crossed)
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
                // `NotificationItem` carries no room type, so look the room up: an invite
                // whose stripped create claims the friendship type is a friend request.
                // Unknown room (not in this store) falls back to a plain invite.
                // Positive evidence from *either* room: the SDK's room and the notification
                // client's room can disagree mid-sync (one has the stripped create, the
                // other does not yet). Checking only the first room found would miss the
                // friendship type, tag the push as a plain invite, and bypass the closed
                // suppression below, which only applies to friend requests.
                let sdk_is_friendship = self
                    .sdk()
                    .get_room(room_id)
                    .is_some_and(|room| self.friendship_invite_hint(&room));
                let client_is_friendship = client
                    .get_room(room_id)
                    .is_some_and(|room| self.friendship_invite_hint(&room));
                let is_friendship =
                    positive_friendship_evidence(sdk_is_friendship, client_is_friendship);
                let notification = invite_notification(
                    &item,
                    invite,
                    &own_user,
                    room_id.as_str(),
                    event_id.as_str(),
                    is_friendship,
                );
                // A friend request that arrives while requests are closed is declined
                // unseen by the app, so it must not notify either (the homeserver will
                // still have pushed it before any client could decline it). The crossed
                // exception — we already asked this sender — is preserved, using only
                // local state: this path runs inside the push time budget.
                let notification = match notification {
                    Some(notification) if notification.kind == NotificationKind::FriendRequest => {
                        if self
                            .friend_request_push_is_suppressed(&notification.sender)
                            .await
                        {
                            None
                        } else {
                            Some(notification)
                        }
                    }
                    other => other,
                };
                return Ok(notification);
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
        // Timeline events are dropped for validated friendship rooms inside
        // `notification_for`; undecrypted ones bypass it, so they are dropped here
        // with the same local check (no network, claiming rooms only).
        let notification = if undecrypted {
            if self.is_locally_validated_friendship_room(&room).await {
                None
            } else {
                undecrypted_notification(room_id.as_str(), raw, &own_user)
            }
        } else {
            notification_for(self, &room, raw, item.actions.clone(), &own_user, 0).await
        };
        let content: Option<Value> = raw.get_field("content").ok().flatten();
        let room_avatar_url = crate::rooms::explicit_avatar_url(&room).await;
        let can_post = crate::room_details::can_post(&room).await;
        Ok(notification.map(|n| {
            let mut notification = Notification {
                room_name: Some(item.room_computed_display_name.clone()),
                room_avatar_url,
                is_direct: item.is_direct_message_room,
                sender_name: item.sender_display_name.clone().or(n.sender_name),
                sender_avatar_url: item.sender_avatar_url.clone().or(n.sender_avatar_url),
                can_post,
                ..n
            };
            crate::persona::apply_to_notification(&mut notification, content.as_ref());
            notification
        }))
    }
}

/// Whether a friend-request push is dropped instead of shown: while requests are closed
/// (switch off or "Block all invites" on) the request is declined unseen, so notifying
/// would announce something the app is about to throw away. A crossed request (we already
/// asked this sender; theirs is their yes) is kept, and an ignored sender never notifies.
fn friend_request_push_suppressed(requests_open: bool, ignored: bool, crossed: bool) -> bool {
    ignored || (!requests_open && !crossed)
}

/// Whether an invite push is a friend request, from the friendship hint on the SDK's room
/// and on the notification client's room for the same room id. Either one claiming the
/// friendship type is positive evidence: the two rooms are snapshots of one room taken at
/// different moments, so a missing hint in one (its stripped create has not arrived) must
/// not outvote a present hint in the other — that would mis-tag the push as a plain invite
/// and let it slip past the closed-request suppression above.
fn positive_friendship_evidence(sdk_hint: bool, notification_client_hint: bool) -> bool {
    sdk_hint || notification_client_hint
}

fn invite_notification(
    item: &NotificationItem,
    invite: &Raw<StrippedRoomMemberEvent>,
    own_user: &UserId,
    room_id: &str,
    event_id: &str,
    is_friendship: bool,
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
        kind: if is_friendship {
            NotificationKind::FriendRequest
        } else {
            NotificationKind::Invite
        },
        thread_id: None,
        can_post: true,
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
        can_post: true,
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
pub(crate) fn pusher_default_payload(
    user_id: &str,
    extra: Option<serde_json::Value>,
) -> serde_json::Value {
    let mut payload = match extra {
        Some(serde_json::Value::Object(fields)) => fields,
        _ => serde_json::Map::new(),
    };
    payload.insert("user_id".into(), json!(user_id));
    serde_json::Value::Object(payload)
}

#[cfg(test)]
mod tests {
    use super::{
        friend_request_push_suppressed, is_relation, positive_friendship_evidence,
        pusher_default_payload,
    };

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
    fn closed_requests_suppress_their_push_but_crossed_and_open_do_not() {
        // open: the request shows and notifies as a friend request
        assert!(!friend_request_push_suppressed(true, false, false));
        assert!(!friend_request_push_suppressed(true, false, true));
        // closed: declined unseen, so the push is dropped too...
        assert!(friend_request_push_suppressed(false, false, false));
        // ...except a crossed request, whose sender is answering ours and which the app
        // accepts automatically instead of declining
        assert!(!friend_request_push_suppressed(false, false, true));
        // an ignored sender never notifies, crossed or not
        assert!(friend_request_push_suppressed(true, true, false));
        assert!(friend_request_push_suppressed(false, true, true));
    }

    #[test]
    fn friendship_evidence_from_either_room_makes_it_a_friend_request() {
        // The SDK room and the notification client's room each hold a snapshot of the same
        // room; either one claiming the friendship type is enough.
        assert!(positive_friendship_evidence(true, true));
        assert!(positive_friendship_evidence(true, false));
        assert!(positive_friendship_evidence(false, true));
        assert!(!positive_friendship_evidence(false, false));
        // The bypass this prevents: requests closed, only the notification client's room
        // carries the hint. Treated as a plain invite the push would notify; tagged as a
        // friend request (evidence from either room) it is suppressed like any other
        // closed request, crossed exception aside.
        let is_friendship = positive_friendship_evidence(false, true);
        assert!(is_friendship && friend_request_push_suppressed(false, false, false));
        assert!(is_friendship && !friend_request_push_suppressed(false, false, true));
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
