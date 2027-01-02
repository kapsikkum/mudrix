//! `MudrixClient`: QR grant, spaces, account data, tags, aliases, calls, notifications

use serde_json::Value;

use super::{Bytes, Handle, Listener, Obj, Subscription};
use crate::{
    CallMember, CallSession, DraftPersona, IncomingCall, IncomingCallEvent, MudrixClient,
    Notification, PersonaCatalog, PusherConfig, QrLoginControl, QrLoginStatus, ReactedEvent,
    RedactedEvent, ResolvedAlias, RoomPersona, RoomSection, RoomSoundPacks, RoomTag, SavedPersona,
    ServerFeatures, ServerNotification, SfuConfig, SoundCredit, SoundPack, SoundboardSound,
    SpaceNode, SpaceSections, StateChange, SyncedSettings, WebPusherConfig, WebPusherState,
};

rpc_methods! {
    MudrixClient(this: MudrixClient) {
        /// Lets a new device sign in to this account through this one (QR code).
        call fn grantLoginWithQr(
            scanned: Option<Bytes>,
            control: Obj<QrLoginControl>,
            listener: Listener<QrLoginStatus>,
        ) -> () {
            this.grant_login_with_qr(scanned.map(Into::into), (*control).clone(), |s| {
                listener.emit(&s)
            })
            .await
        }

        /// Every joined space with its children (local state; call again on changes).
        call fn spaceGraph() -> Vec<SpaceNode> {
            this.space_graph().await
        }

        /// Each space's room list split into one section per (sub)space, the space itself first.
        call fn spaceSections(space_ids: Vec<String>) -> Vec<SpaceSections> {
            this.space_sections(space_ids).await
        }

        /// Calls `listener` with an account data event's content now and on every change.
        watch fn watchAccountData(event_type: String, listener: Listener<Option<Value>>) -> Subscription {
            Ok(listener.clone().watch(async move {
                if let Err(error) = this.watch_account_data(&event_type, |c| listener.emit(&c)).await {
                    tracing::error!("account data stream failed: {error}");
                }
            }))
        }

        /// The app settings that apply to this device, as stored here by the last sync.
        call fn syncedSettings() -> SyncedSettings {
            this.synced_settings().await
        }

        /// Calls `listener` with the app settings once they are known and on every change.
        watch fn watchSyncedSettings(listener: Listener<SyncedSettings>) -> Subscription {
            Ok(listener.clone().watch(async move {
                if let Err(error) = this.watch_synced_settings(|s| listener.emit(&s)).await {
                    tracing::error!("synced settings stream failed: {error}");
                }
            }))
        }

        /// Saves the settings in `changes` (only the keys that changed) and keeps the others.
        call fn updateSyncedSettings(changes: Value) -> () {
            this.update_synced_settings(changes).await
        }

        /// Whether this device follows the account's settings (on unless turned off here).
        call fn settingsSyncEnabled() -> bool {
            this.settings_sync_enabled().await
        }

        /// Off: this device keeps its own settings and leaves the account's alone. On again: the
        /// account's settings replace this device's.
        call fn setSettingsSyncEnabled(enabled: bool) -> () {
            this.set_settings_sync_enabled(enabled).await
        }

        /// The account's saved personas (MSC4461 per-message profiles) and its default one.
        call fn personaCatalog() -> PersonaCatalog {
            this.persona_catalog().await
        }

        /// Calls `listener` with the saved personas now and on every change.
        watch fn watchPersonas(listener: Listener<PersonaCatalog>) -> Subscription {
            Ok(listener.clone().watch(async move {
                if let Err(error) = this.watch_personas(|c| listener.emit(&c)).await {
                    tracing::error!("persona stream failed: {error}");
                }
            }))
        }

        /// Adds a persona, or replaces the saved one with the same id.
        call fn savePersona(persona: SavedPersona) -> PersonaCatalog {
            this.save_persona(persona).await
        }

        call fn deletePersona(id: String) -> PersonaCatalog {
            this.delete_persona(&id).await
        }

        /// Moves a saved persona to `index` in the list.
        call fn movePersona(id: String, index: u32) -> PersonaCatalog {
            this.move_persona(&id, index).await
        }

        /// The persona messages are sent with when no room default or trigger picks one.
        call fn setDefaultPersona(id: Option<String>) -> PersonaCatalog {
            this.set_default_persona(id).await
        }

        /// The room's default persona and the one a message would be sent with now.
        call fn roomPersona(room_id: String) -> RoomPersona {
            this.room_persona(&room_id).await
        }

        /// Sets the room's default persona; an empty id sends as the account, `None` follows
        /// the account default.
        call fn setRoomPersona(room_id: String, id: Option<String>) -> RoomPersona {
            this.set_room_persona(&room_id, id).await
        }

        /// The persona a draft would be sent with (a trigger or the defaults), and its text
        /// without the trigger.
        call fn draftPersona(room_id: String, text: String) -> DraftPersona {
            this.draft_persona(&room_id, &text).await
        }

        /// Moves a top-level space to `index` in the space rail (saved as `space_order`).
        call fn moveSpace(space_id: String, index: u32) -> () {
            this.move_space(&space_id, index as usize).await
        }

        /// Saves the `space_order` values that put `ordered` (top-level spaces) in that order
        /// after `moved` changed place, and returns the `(spaceId, order)` pairs it wrote.
        call fn reorderSpaces(ordered: Vec<String>, moved: String) -> Vec<(String, String)> {
            this.reorder_spaces(&ordered, &moved).await
        }

        call fn roomTags(room_id: String) -> Vec<RoomTag> {
            this.room_tags(&room_id).await
        }

        /// Favourites the room at a position (0-1, lower first).
        call fn setFavouriteOrder(room_id: String, order: Option<f64>) -> () {
            this.set_favourite_order(&room_id, order).await
        }

        /// Calls `listener` with the room list sections in order, now and on every change.
        watch fn watchRoomSections(listener: Listener<Vec<RoomSection>>) -> Subscription {
            Ok(listener.clone().watch(async move {
                if let Err(error) = this.watch_room_sections(|s| listener.emit(&s)).await {
                    tracing::error!("room sections stream failed: {error}");
                }
            }))
        }

        /// Calls `listener` with the whole room list order (section tags, `chats` and
        /// `im.vector.fake.direct`), now and on every change.
        watch fn watchRoomSectionOrder(listener: Listener<Vec<String>>) -> Subscription {
            Ok(listener.clone().watch(async move {
                if let Err(error) = this.watch_room_section_order(|o| listener.emit(&o)).await {
                    tracing::error!("room section order stream failed: {error}");
                }
            }))
        }

        /// Adds a room list section (Element compatible); returns its tag.
        call fn createRoomSection(name: String, space_id: String) -> String {
            this.create_room_section(&name, &space_id).await
        }

        call fn renameRoomSection(tag: String, name: String) -> () {
            this.rename_room_section(&tag, &name).await
        }

        /// Reorders the given sections; `chats` stands for the rooms in no section.
        call fn setRoomSectionOrder(tags: Vec<String>) -> () {
            this.set_room_section_order(tags).await
        }

        /// Deletes a section and takes its tag off every room.
        call fn deleteRoomSection(tag: String) -> () {
            this.delete_room_section(&tag).await
        }

        /// Moves a room into a section, or out of its section with `null`.
        call fn setRoomSection(room_id: String, tag: Option<String>) -> () {
            this.set_room_section(&room_id, tag).await
        }

        call fn setRoomAccountData(room_id: String, event_type: String, content: Value) -> () {
            this.set_room_account_data(&room_id, &event_type, content).await
        }

        call fn resolveAlias(alias: String) -> ResolvedAlias {
            this.resolve_alias(&alias).await
        }

        /// Reports every state change arriving through sync (to refresh cached settings).
        watch fn watchStateChanges(listener: Listener<StateChange>) -> Subscription {
            Ok(listener.clone().watch(async move {
                this.watch_state_changes(|c| listener.emit(&c)).await
            }))
        }

        /// Calls `listener` with every message-like event (not state) of one of `types` that
        /// arrives in a joined room, your own included. `originServerTs` lets an app skip the
        /// recent history sync also delivers.
        watch fn watchRoomEvents(types: Vec<String>, listener: Listener<crate::RoomEvent>) -> Subscription {
            Ok(listener.clone().watch(async move {
                this.watch_room_events(types, |e| listener.emit(&e)).await
            }))
        }

        /// A page of a room's message-like events of one of `types`, newest first, decrypted in
        /// encrypted rooms (undecryptable events are left out). `limit` is capped at 100. Pass a
        /// page's `next` as `from` for the page before it; `next` is null at the start of the room.
        /// A page can hold fewer events than `limit`, even none, while `next` is set.
        call fn roomEvents(
            room_id: String,
            types: Vec<String>,
            limit: u32,
            from: Option<String>,
        ) -> crate::RoomEventsPage {
            this.room_events_page(&room_id, types, limit, from).await
        }

        call fn serverFeatures() -> ServerFeatures {
            this.server_features().await
        }

        /// The account data event to keep "Block all invites" in (`default_action` `"block"`), or
        /// null when the server has no such setting.
        call fn invitePermissionType() -> Option<String> {
            this.invite_permission_type().await
        }

        /// Whether the homeserver supports delayed events ("send later", Matrix v1.20 / MSC4140).
        call fn delayedEventsSupported() -> bool {
            this.delayed_events_supported().await
        }

        /// Encrypts and uploads a file; returns the `file` object for message content.
        call fn uploadEncryptedMedia(data: Bytes) -> Value {
            this.upload_encrypted_media(data.0).await
        }

        /// The HTML a message's Markdown turns into; `None` when it has no formatting. Apps add
        /// mentions and custom emoji to it, which plain Markdown sending can't.
        call fn markdownToHtml(body: String) -> Option<String> {
            Ok(crate::content::markdown_to_html(&body))
        }

        /// An edited message's text with `||text||` as spoilers again, if the original had some
        call fn keepSpoilers(body: String, html: Option<String>, original: String) -> crate::spoilers::EditedText {
            Ok(crate::spoilers::restore(&body, html.as_deref(), Some(&original)))
        }

        call fn topicPreview(markdown: String) -> Vec<crate::rich_text::RichBlock> {
            Ok(crate::rich_text::topic_preview(&markdown))
        }

        /// The LiveKit service the homeserver offers for calls, if any
        call fn rtcServiceUrl() -> Option<String> {
            Ok(this.rtc_service_url().await)
        }

        /// Whether calls can work on this server (lenient: unknown counts as yes)
        call fn rtcSupported() -> bool {
            Ok(this.rtc_supported().await)
        }

        /// Calls `listener` with the room's call members now and on every change.
        watch fn watchCallMembers(room_id: String, listener: Listener<Vec<CallMember>>) -> Subscription {
            Ok(listener.clone().watch(async move {
                if let Err(error) = this.watch_call_members(&room_id, |m| listener.emit(&m)).await {
                    tracing::error!("call members stream failed: {error}");
                }
            }))
        }

        call fn soundboardPacks(room_id: Option<String>) -> Vec<SoundPack> {
            this.soundboard_packs(room_id.as_deref()).await
        }

        call fn favoriteSoundPacks() -> Vec<SoundPack> {
            this.favorite_sound_packs().await
        }

        call fn allSoundPacks() -> Vec<SoundPack> {
            this.all_sound_packs().await
        }

        call fn recordSoundPlayed(url: String) -> () {
            this.record_sound_played(&url).await
        }

        call fn roomSoundPacks(room_id: String) -> RoomSoundPacks {
            this.room_sound_packs(&room_id).await
        }

        call fn mySounds() -> SoundPack {
            this.my_sounds().await
        }

        call fn uploadSound(data: Bytes, mimetype: String, duration_ms: u32) -> SoundboardSound {
            this.upload_sound(data.0, &mimetype, duration_ms).await
        }

        call fn saveSoundPack(room_id: Option<String>, state_key: String, name: String, attribution: Option<String>, sounds: Vec<SoundboardSound>) -> () {
            this.save_sound_pack(room_id.as_deref(), &state_key, &name, attribution.as_deref(), sounds).await
        }

        call fn createSoundPack(room_id: String, name: String) -> String {
            this.create_sound_pack(&room_id, &name).await
        }

        call fn deleteSoundPack(room_id: String, state_key: String) -> () {
            this.delete_sound_pack(&room_id, &state_key).await
        }

        call fn setSoundPackEverywhere(room_id: String, state_key: String, everywhere: bool) -> () {
            this.set_sound_pack_everywhere(&room_id, &state_key, everywhere).await
        }

        call fn soundboardCredits() -> Vec<SoundCredit> {
            Ok(crate::soundboard_credits())
        }

        call fn soundboardSound(url: String) -> Bytes {
            Ok(Bytes(this.soundboard_sound(&url).await?))
        }

        /// A token for a LiveKit service, for this device in the room's call.
        call fn sfuConfig(room_id: String, service_url: String) -> SfuConfig {
            this.sfu_config(&room_id, &service_url).await
        }

        /// Joins the room's call; `ring` notifies the others when nobody is in it yet.
        /// `serviceUrl` overrides the homeserver's call server.
        call fn joinCall(
            room_id: String,
            video: bool,
            ring: bool,
            service_url: Option<String>,
        ) -> Handle<CallSession> {
            let session = match service_url {
                Some(url) => this.join_call_via(&room_id, &url, video, ring).await?,
                None => this.join_call(&room_id, video, ring).await?,
            };
            Ok(Handle::new(session))
        }

        /// Rings as they start and end: answered or declined on one of the user's devices, the
        /// caller left, or it expired.
        watch fn watchIncomingCalls(listener: Listener<IncomingCallEvent>) -> Subscription {
            Ok(listener.clone().watch(async move {
                this.watch_incoming_calls(|e| listener.emit(&e)).await
            }))
        }

        call fn declineCall(room_id: String, event_id: String) -> () {
            this.decline_call(&room_id, &event_id).await
        }

        /// Calls `listener` for each new message that should notify (push rules, replies to
        /// the user, messages decrypted later).
        watch fn watchNotifications(listener: Listener<Notification>) -> Subscription {
            Ok(listener.clone().watch(async move {
                this.watch_notifications(|n| listener.emit(&n)).await
            }))
        }

        /// Every redaction the sync sees, so the apps can take down notifications for
        /// messages that were deleted.
        watch fn watchRedactions(listener: Listener<RedactedEvent>) -> Subscription {
            Ok(listener.clone().watch(async move {
                this.watch_redactions(|r| listener.emit(&r)).await
            }))
        }

        /// The message of every reaction the sync sees, for reactions shown outside a timeline.
        watch fn watchReactions(listener: Listener<ReactedEvent>) -> Subscription {
            Ok(listener.clone().watch(async move {
                this.watch_reactions(|r| listener.emit(&r)).await
            }))
        }

        call fn setPusher(config: PusherConfig) -> () {
            this.set_pusher(config).await
        }

        call fn removePusher(app_id: String, pushkey: String) -> () {
            this.remove_pusher(app_id, pushkey).await
        }

        /// The key a browser's push subscription has to be made with. `null` means the homeserver
        /// doesn't push to browsers.
        call fn webPushKey() -> Option<String> {
            this.web_push_key().await
        }

        /// Has the homeserver push to this browser. A new subscription first gets a push with an
        /// `ack_token` for `ackWebPusher`; nothing else is pushed before that.
        call fn setWebPusher(config: WebPusherConfig) -> () {
            this.set_web_pusher(config).await
        }

        call fn webPusherState(app_id: String, pushkey: String) -> WebPusherState {
            this.web_pusher_state(&app_id, &pushkey).await
        }

        /// Answers the token pushed to a new subscription. `false` when it isn't this account's or
        /// is too old; setting the pusher again sends another.
        call fn ackWebPusher(app_id: String, ack_token: String) -> bool {
            this.ack_web_pusher(&app_id, &ack_token).await
        }

        /// The notification for a push. `null` means the event isn't worth one (a reaction,
        /// an edit, a deleted message): drop the push. An error means the event couldn't be
        /// found or read: show a generic notification.
        call fn pushedNotification(room_id: String, event_id: String) -> Option<Notification> {
            this.pushed_notification(&room_id, &event_id).await
        }

        /// A pushed ring: `watchIncomingCalls` rings it right away instead of waiting for the
        /// sync. Returns the call, or nothing when the event isn't one for this device.
        call fn expectRing(room_id: String, event_id: String) -> Option<IncomingCall> {
            this.expect_ring(&room_id, &event_id).await
        }

        /// The server's notifications, newest first, read or not; `highlights` keeps only the
        /// mentions and keywords. Unlike the room counts, these don't need the messages loaded.
        call fn serverNotifications(highlights: bool, limit: u32) -> Vec<ServerNotification> {
            this.server_notifications(highlights, limit).await
        }

        /// Like `pushedNotification`, for the iOS notification service extension: a second
        /// process restored over the same store with its own `StoreConfig.processName`, safe
        /// while the app runs. It never starts the sync; an event whose keys this process
        /// doesn't have comes back with `encrypted: true` and an empty body.
        call fn pushedNotificationFromExtension(room_id: String, event_id: String) -> Option<Notification> {
            this.pushed_notification_from_extension(&room_id, &event_id).await
        }

        /// Which of these rooms have no unread notifications left (read on another device), so
        /// their notifications can be cleared. One short `/sync` for just those rooms.
        call fn readRooms(room_ids: Vec<String>) -> Vec<String> {
            this.read_rooms(room_ids).await
        }

        call fn logout() -> () {
            this.logout().await
        }
    }
}
