use std::time::Duration;

use matrix_sdk::{
    notification_settings::{IsEncrypted, IsOneToOne, NotificationSettings, RoomNotificationMode},
    ruma::{
        api::client::push::{
            delete_pushrule, get_pushrules_all, set_pushrule, set_pushrule_actions,
            set_pushrule_enabled,
        },
        events::{AnyGlobalAccountDataEvent, GlobalAccountDataEventType},
        push::{
            Action, EventMatchConditionData, EventPropertyContainsConditionData,
            EventPropertyIsConditionData, HighlightTweakValue, NewConditionalPushRule,
            NewPatternedPushRule, NewPushRule, PredefinedOverrideRuleId, PushCondition, RuleKind,
            Ruleset, ScalarJsonValue, Tweak,
        },
        serde::Raw,
    },
    sleep::sleep,
    StateChanges,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{rooms::parse_room_id, Error, MudrixClient, Result};

/// How much a room notifies
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum NotificationMode {
    All,
    Mentions,
    Mute,
}

impl From<RoomNotificationMode> for NotificationMode {
    fn from(mode: RoomNotificationMode) -> Self {
        match mode {
            RoomNotificationMode::AllMessages => NotificationMode::All,
            RoomNotificationMode::MentionsAndKeywordsOnly => NotificationMode::Mentions,
            RoomNotificationMode::Mute => NotificationMode::Mute,
        }
    }
}

impl From<NotificationMode> for RoomNotificationMode {
    fn from(mode: NotificationMode) -> Self {
        match mode {
            NotificationMode::All => RoomNotificationMode::AllMessages,
            NotificationMode::Mentions => RoomNotificationMode::MentionsAndKeywordsOnly,
            NotificationMode::Mute => RoomNotificationMode::Mute,
        }
    }
}

/// The account's notification settings (stored on the server as push rules)
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NotificationPrefs {
    pub direct_chats: NotificationMode,
    pub group_chats: NotificationMode,
    pub user_mentions: bool,
    pub room_mentions: bool,
    pub keywords: Vec<String>,
}

/// Our own push rule: the server must not push answers to a poll
const REFERENCE_PUSH_RULE: &str = "org.wizardchat.suppress_references";
/// Our own push rule: call rings and notifications are pushed, with the ring sound
const RING_PUSH_RULE: &str = "io.github.kapsikkum.mudrix.rtc_notification";

#[derive(Clone, Copy, Debug, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MentionRule {
    /// Someone mentions the user
    User,
    /// Someone mentions the whole room (@room)
    Room,
}

/// The account's own rules for mentions of the user
const USER_MENTION_RULES: [(&str, &str); 3] = [
    ("override", ".m.rule.is_user_mention"),
    ("override", ".m.rule.contains_display_name"),
    ("content", ".m.rule.contains_user_name"),
];
/// The account's own rules for mentions of the whole room (@room)
const ROOM_MENTION_RULES: [(&str, &str); 2] = [
    ("override", ".m.rule.is_room_mention"),
    ("override", ".m.rule.roomnotif"),
];

fn makes_sound(actions: &[Action]) -> bool {
    actions
        .iter()
        .any(|a| matches!(a, Action::SetTweak(Tweak::Sound(_))))
}

/// What our own keyword and mention rules do: notify and highlight, with or without a sound
fn mention_actions(sound: bool) -> Vec<Action> {
    let mut actions = vec![Action::Notify];
    if sound {
        actions.push(Action::SetTweak(Tweak::Sound("default".into())));
    }
    actions.push(Action::SetTweak(Tweak::Highlight(HighlightTweakValue::Yes)));
    actions
}

/// Whether one of our `<room>.mentions.<suffix>` rules should make a sound; `None` for other rules.
/// It is silent only where the account's own mentions notify silently: with those switched off, the
/// room asks for its mentions all the same, so they are loud.
fn room_mention_sound(ruleset: &Ruleset, rule_id: &str) -> Option<bool> {
    let (room, suffix) = rule_id.rsplit_once(".mentions.")?;
    if !room.starts_with('!') {
        return None;
    }
    let rules: &[(&str, &str)] = match suffix {
        "displayname" | "user_ids" => &USER_MENTION_RULES,
        "at_room" => &ROOM_MENTION_RULES,
        _ => return None,
    };
    let mut notifying = rules
        .iter()
        .filter_map(|(kind, id)| ruleset.get(RuleKind::from(*kind), id))
        .filter(|rule| rule.enabled() && rule.actions().iter().any(Action::should_notify))
        .peekable();
    Some(notifying.peek().is_none() || notifying.any(|rule| makes_sound(rule.actions())))
}

fn is_account_mention_rule(rule_id: &str) -> bool {
    USER_MENTION_RULES
        .iter()
        .chain(&ROOM_MENTION_RULES)
        .any(|(_, id)| *id == rule_id)
}

fn notification_error(error: impl std::fmt::Display) -> Error {
    Error::Sdk(error.to_string())
}

impl MudrixClient {
    /// One shared instance, so changes made here are visible before the next sync
    pub(crate) async fn notification_settings(&self) -> NotificationSettings {
        if let Some(settings) = self.notifications.lock().unwrap().clone() {
            return settings;
        }
        let settings = self.sdk().notification_settings().await;
        self.notifications
            .lock()
            .unwrap()
            .get_or_insert(settings)
            .clone()
    }

    /// Reloads the push rules from the server into the store and the shared settings, so
    /// changes count for notifications and settings right away instead of after the next sync.
    async fn refresh_push_rules(&self) -> Result<()> {
        let ruleset = self
            .sdk()
            .send(get_pushrules_all::v3::Request::new())
            .await?
            .global;
        let event = Raw::new(&json!({ "type": "m.push_rules", "content": { "global": ruleset } }))?
            .cast_unchecked::<AnyGlobalAccountDataEvent>();
        let mut changes = StateChanges::default();
        changes
            .account_data
            .insert(GlobalAccountDataEventType::PushRules, event);
        self.sdk()
            .state_store()
            .save_changes(&changes)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?;
        let settings = self.sdk().notification_settings().await;
        *self.notifications.lock().unwrap() = Some(settings);
        Ok(())
    }

    pub async fn notification_prefs(&self) -> NotificationPrefs {
        let settings = self.notification_settings().await;
        let direct_chats = settings
            .get_default_room_notification_mode(IsEncrypted::Yes, IsOneToOne::Yes)
            .await
            .into();
        let group_chats = settings
            .get_default_room_notification_mode(IsEncrypted::Yes, IsOneToOne::No)
            .await
            .into();
        let user_mentions = settings
            .is_push_rule_enabled(
                RuleKind::Override,
                PredefinedOverrideRuleId::IsUserMention.as_str(),
            )
            .await
            .unwrap_or(true);
        let room_mentions = settings
            .is_push_rule_enabled(
                RuleKind::Override,
                PredefinedOverrideRuleId::IsRoomMention.as_str(),
            )
            .await
            .unwrap_or(true);
        NotificationPrefs {
            direct_chats,
            group_chats,
            user_mentions,
            room_mentions,
            keywords: settings.enabled_keywords().await.into_iter().collect(),
        }
    }

    /// Sets the default for direct or group chats, encrypted or not.
    pub async fn set_default_notification_mode(
        &self,
        direct: bool,
        mode: NotificationMode,
    ) -> Result<()> {
        let settings = self.notification_settings().await;
        for encrypted in [true, false] {
            settings
                .set_default_room_notification_mode(
                    IsEncrypted::from(encrypted),
                    IsOneToOne::from(direct),
                    mode.into(),
                )
                .await
                .map_err(notification_error)?;
        }
        self.refresh_push_rules().await
    }

    pub async fn set_mention_rule(&self, rule: MentionRule, enabled: bool) -> Result<()> {
        let id = match rule {
            MentionRule::User => PredefinedOverrideRuleId::IsUserMention,
            MentionRule::Room => PredefinedOverrideRuleId::IsRoomMention,
        };
        self.notification_settings()
            .await
            .set_push_rule_enabled(RuleKind::Override, id.as_str(), enabled)
            .await
            .map_err(notification_error)?;
        self.update_room_mention_sounds().await;
        self.refresh_push_rules().await
    }

    /// Notifies and highlights messages containing the keyword (enables it if it exists).
    pub async fn add_notification_keyword(&self, keyword: &str) -> Result<()> {
        let keyword = keyword.trim();
        let ruleset = self.notification_settings().await.ruleset().await;
        if ruleset.get(RuleKind::Content, keyword).is_some() {
            self.sdk()
                .send(set_pushrule_enabled::v3::Request::new(
                    RuleKind::Content,
                    keyword.to_owned(),
                    true,
                ))
                .await?;
        } else {
            let rule = NewPatternedPushRule::new(
                keyword.to_owned(),
                keyword.to_owned(),
                mention_actions(true),
            );
            self.sdk()
                .send(set_pushrule::v3::Request::new(NewPushRule::Content(rule)))
                .await?;
        }
        self.refresh_push_rules().await
    }

    pub async fn remove_notification_keyword(&self, keyword: &str) -> Result<()> {
        let settings = self.notification_settings().await;
        if settings
            .ruleset()
            .await
            .get(RuleKind::Content, keyword)
            .is_some()
        {
            self.sdk()
                .send(delete_pushrule::v3::Request::new(
                    RuleKind::Content,
                    keyword.to_owned(),
                ))
                .await?;
        } else {
            settings
                .remove_keyword(keyword)
                .await
                .map_err(notification_error)?;
        }
        self.refresh_push_rules().await
    }

    /// Keeps the server from pushing poll answers (references to a poll), which would otherwise
    /// notify everyone watching the poll on each vote.
    pub(crate) async fn add_reference_push_rule(&self) -> Result<()> {
        let rule = NewConditionalPushRule::new(
            REFERENCE_PUSH_RULE.to_owned(),
            vec![PushCondition::EventMatch(EventMatchConditionData::new(
                r"content.m\.relates_to.rel_type".to_owned(),
                "m.reference".to_owned(),
            ))],
            vec![],
        );
        self.sdk()
            .send(set_pushrule::v3::Request::new(NewPushRule::Override(rule)))
            .await?;
        Ok(())
    }

    /// Has the server push call rings and notifications (`*rtc.notification`), so a ring
    /// reaches a closed app. An underride: muted rooms stay muted.
    pub(crate) async fn add_ring_push_rule(&self) -> Result<()> {
        let rule = NewConditionalPushRule::new(
            RING_PUSH_RULE.to_owned(),
            vec![PushCondition::EventMatch(EventMatchConditionData::new(
                "type".to_owned(),
                "*rtc.notification".to_owned(),
            ))],
            vec![
                Action::Notify,
                Action::SetTweak(Tweak::Sound("ring".into())),
            ],
        );
        self.sdk()
            .send(set_pushrule::v3::Request::new(NewPushRule::Underride(rule)))
            .await?;
        Ok(())
    }

    /// The room's own mode, or `None` when it follows the default.
    pub async fn room_notification_mode(&self, room_id: &str) -> Result<Option<NotificationMode>> {
        let room_id = parse_room_id(room_id)?;
        let settings = self.notification_settings().await;
        Ok(settings
            .get_user_defined_room_notification_mode(room_id)
            .await
            .map(Into::into))
    }

    /// Sets the room's own mode; `None` goes back to the default. "Mentions" also adds rules
    /// for this room that notify on mentions, so it works even with the account's mention
    /// rules switched off.
    pub async fn set_room_notification_mode(
        &self,
        room_id: &str,
        mode: Option<NotificationMode>,
    ) -> Result<()> {
        let room_id = parse_room_id(room_id)?;
        let settings = self.notification_settings().await;
        match mode {
            Some(mode) => {
                settings
                    .set_room_notification_mode(room_id, mode.into())
                    .await
            }
            None => settings.delete_user_defined_room_rules(room_id).await,
        }
        .map_err(notification_error)?;
        if mode == Some(NotificationMode::Mentions) {
            let own_user = self.sdk().user_id().ok_or(Error::NotSignedIn)?.to_string();
            let ruleset = settings.ruleset().await;
            let in_room = || {
                PushCondition::EventMatch(EventMatchConditionData::new(
                    "room_id".into(),
                    room_id.to_string(),
                ))
            };
            #[allow(deprecated)] // for clients that don't send m.mentions
            let rules = [
                ("displayname", PushCondition::ContainsDisplayName),
                (
                    "user_ids",
                    PushCondition::EventPropertyContains(EventPropertyContainsConditionData::new(
                        r"content.m\.mentions.user_ids".into(),
                        ScalarJsonValue::String(own_user),
                    )),
                ),
                (
                    "at_room",
                    PushCondition::EventPropertyIs(EventPropertyIsConditionData::new(
                        r"content.m\.mentions.room".into(),
                        ScalarJsonValue::Bool(true),
                    )),
                ),
            ];
            for (suffix, condition) in rules {
                let rule_id = format!("{room_id}.mentions.{suffix}");
                let sound = room_mention_sound(&ruleset, &rule_id).unwrap_or(true);
                let rule = NewConditionalPushRule::new(
                    rule_id,
                    vec![in_room(), condition],
                    mention_actions(sound),
                );
                self.sdk()
                    .send(set_pushrule::v3::Request::new(NewPushRule::Override(rule)))
                    .await?;
            }
        }
        self.refresh_push_rules().await
    }

    /// Makes the mention rules of rooms set to "Mentions" as loud as the account's own. The ones
    /// made before they had a sound get it this way too.
    pub(crate) async fn update_room_mention_sounds(&self) {
        if let Err(error) = self.match_room_mention_sounds().await {
            tracing::warn!("couldn't update the sounds of room mentions: {error}");
        }
    }

    async fn match_room_mention_sounds(&self) -> Result<()> {
        let ruleset = self
            .sdk()
            .send(get_pushrules_all::v3::Request::new())
            .await?
            .global;
        for rule in &ruleset.override_ {
            let Some(sound) = room_mention_sound(&ruleset, &rule.rule_id) else {
                continue;
            };
            // One that someone switched off stays off
            if makes_sound(&rule.actions) == sound
                || !rule.actions.iter().any(Action::should_notify)
            {
                continue;
            }
            self.sdk()
                .send(set_pushrule_actions::v3::Request::new(
                    RuleKind::Override,
                    rule.rule_id.clone(),
                    mention_actions(sound),
                ))
                .await?;
        }
        Ok(())
    }

    /// Reads one of the account's settings documents (synced across devices).
    pub async fn account_data(&self, event_type: &str) -> Result<Option<Value>> {
        let raw = self
            .sdk()
            .account()
            .fetch_account_data(GlobalAccountDataEventType::from(event_type))
            .await?;
        raw.map(|raw| {
            raw.deserialize_as::<Value>()
                .map_err(|e| Error::Sdk(e.to_string()))
        })
        .transpose()
    }

    pub async fn set_account_data(&self, event_type: &str, content: Value) -> Result<()> {
        let raw = Raw::new(&content)
            .map_err(|e| Error::Sdk(e.to_string()))?
            .cast_unchecked();
        self.sdk()
            .account()
            .set_account_data_raw(GlobalAccountDataEventType::from(event_type), raw)
            .await?;
        Ok(())
    }
}

impl MudrixClient {
    /// The whole push rule set as JSON (`override`, `content`, `room`, `sender`, `underride`).
    pub async fn push_rules(&self) -> Result<Value> {
        let ruleset = self.notification_settings().await.ruleset().await;
        serde_json::to_value(ruleset).map_err(|e| Error::Sdk(e.to_string()))
    }

    /// Sets how a push rule notifies: `off` (no actions), `silent`, `loud` (with sound),
    /// `highlight` (with sound) or `highlightSilent`. The rule's other tweaks (a custom sound,
    /// its highlight) are kept, and rules that highlight by default highlight again when
    /// switched back on.
    pub async fn set_push_rule_level(&self, kind: &str, rule_id: &str, level: &str) -> Result<()> {
        let kind = RuleKind::from(kind);
        let ruleset = self.notification_settings().await.ruleset().await;
        let rule = ruleset.get(kind.clone(), rule_id);
        if !rule.is_none_or(|r| r.enabled()) {
            self.sdk()
                .send(set_pushrule_enabled::v3::Request::new(
                    kind.clone(),
                    rule_id.to_owned(),
                    true,
                ))
                .await?;
        }
        let actions = if level == "off" {
            Vec::new()
        } else {
            let is_sound = |a: &Action| matches!(a, Action::SetTweak(Tweak::Sound(_)));
            let is_highlight = |a: &Action| {
                matches!(
                    a,
                    Action::SetTweak(Tweak::Highlight(HighlightTweakValue::Yes))
                )
            };
            let mut tweaks: Vec<Action> = rule
                .map(|r| r.actions().to_vec())
                .unwrap_or_default()
                .into_iter()
                .filter(|a| matches!(a, Action::SetTweak(_)))
                .collect();
            let sound = matches!(level, "loud" | "highlight");
            if !sound {
                tweaks.retain(|a| !is_sound(a));
            } else if !tweaks.iter().any(is_sound) {
                tweaks.push(Action::SetTweak(Tweak::Sound("default".into())));
            }
            let highlights_by_default = self.sdk().user_id().is_some_and(|user| {
                Ruleset::server_default(user)
                    .get(kind.clone(), rule_id)
                    .is_some_and(|r| r.actions().iter().any(is_highlight))
            });
            let highlight = level.starts_with("highlight") || highlights_by_default;
            if highlight && !tweaks.iter().any(is_highlight) {
                tweaks.retain(|a| !matches!(a, Action::SetTweak(Tweak::Highlight(_))));
                tweaks.push(Action::SetTweak(Tweak::Highlight(HighlightTweakValue::Yes)));
            }
            std::iter::once(Action::Notify).chain(tweaks).collect()
        };
        self.sdk()
            .send(set_pushrule_actions::v3::Request::new(
                kind,
                rule_id.to_owned(),
                actions,
            ))
            .await?;
        if is_account_mention_rule(rule_id) {
            self.update_room_mention_sounds().await;
        }
        self.refresh_push_rules().await
    }
}

impl MudrixClient {
    /// Calls `on_change` with an account data event's content now and whenever it changes.
    pub async fn watch_account_data(
        &self,
        event_type: &str,
        mut on_change: impl FnMut(Option<Value>),
    ) -> Result<()> {
        use futures_util::{FutureExt, StreamExt};
        let (sender, mut receiver) = futures_channel::mpsc::unbounded::<Option<Value>>();
        let wanted = event_type.to_owned();
        let handle = self
            .sdk()
            .add_event_handler(move |raw: Raw<AnyGlobalAccountDataEvent>| {
                let sender = sender.clone();
                let wanted = wanted.clone();
                async move {
                    let Ok(event) = raw.deserialize_as_unchecked::<Value>() else {
                        return;
                    };
                    if event.get("type").and_then(Value::as_str) == Some(wanted.as_str()) {
                        let _ = sender.unbounded_send(event.get("content").cloned());
                    }
                }
            });
        let _guard = self.sdk().event_handler_drop_guard(handle);
        let initial = async {
            if let Ok(Some(content)) = self.cached_account_data(event_type).await {
                return Some(content);
            }
            let mut delay = 1;
            loop {
                match self.account_data(event_type).await {
                    Ok(content) => return content,
                    Err(error) => {
                        tracing::warn!("couldn't read account data {event_type}: {error}");
                        sleep(Duration::from_secs(delay)).await;
                        delay = (delay * 2).min(60);
                    }
                }
            }
        }
        .fuse();
        let mut initial = std::pin::pin!(initial);
        // A change from sync is newer than a fetch still in flight
        let mut known = false;
        loop {
            futures_util::select! {
                content = initial => if !known {
                    known = true;
                    on_change(content);
                },
                content = receiver.next() => match content {
                    Some(content) => {
                        known = true;
                        on_change(content);
                    }
                    None => break,
                },
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use matrix_sdk::ruma::{
        push::{Action, HighlightTweakValue, RuleKind, Ruleset, Tweak},
        user_id,
    };

    use super::{
        makes_sound, mention_actions, room_mention_sound, ROOM_MENTION_RULES, USER_MENTION_RULES,
    };

    const USER: &str = "!room:example.org.mentions.user_ids";
    const NAME: &str = "!room:example.org.mentions.displayname";
    const AT_ROOM: &str = "!room:example.org.mentions.at_room";

    fn server_default() -> Ruleset {
        Ruleset::server_default(user_id!("@someone:example.org"))
    }

    #[test]
    fn keywords_and_mentions_notify_highlight_and_sound() {
        let loud = mention_actions(true);
        assert!(makes_sound(&loud));
        assert!(!makes_sound(&mention_actions(false)));
        for actions in [loud, mention_actions(false)] {
            assert!(actions.iter().any(Action::should_notify));
            assert!(actions.iter().any(|a| matches!(
                a,
                Action::SetTweak(Tweak::Highlight(HighlightTweakValue::Yes))
            )));
        }
    }

    #[test]
    fn room_mentions_are_as_loud_as_the_accounts_own() {
        let mut ruleset = server_default();
        assert_eq!(room_mention_sound(&ruleset, USER), Some(true));
        assert_eq!(room_mention_sound(&ruleset, NAME), Some(true));
        // The default for @room is a highlight without a sound
        assert_eq!(room_mention_sound(&ruleset, AT_ROOM), Some(false));

        for (kind, id) in USER_MENTION_RULES {
            let _ = ruleset.set_actions(RuleKind::from(kind), id, mention_actions(false));
        }
        assert_eq!(room_mention_sound(&ruleset, USER), Some(false));
    }

    #[test]
    fn room_mentions_are_loud_with_the_accounts_own_switched_off() {
        let mut ruleset = server_default();
        for (kind, id) in USER_MENTION_RULES.into_iter().chain(ROOM_MENTION_RULES) {
            let _ = ruleset.set_enabled(RuleKind::from(kind), id, false);
        }
        assert_eq!(room_mention_sound(&ruleset, USER), Some(true));
        assert_eq!(room_mention_sound(&ruleset, AT_ROOM), Some(true));
    }

    #[test]
    fn other_rules_are_left_alone() {
        let ruleset = server_default();
        for id in [
            "!room:example.org",
            "other.mentions.user_ids",
            "!room:example.org.mentions.something",
            ".m.rule.is_user_mention",
        ] {
            assert_eq!(room_mention_sound(&ruleset, id), None);
        }
    }
}
