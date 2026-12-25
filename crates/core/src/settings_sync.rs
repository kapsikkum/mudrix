//! The app settings in Matrix account data: which event holds what, how writes merge, and the
//! switch that lets a device keep its own. The values are opaque here; each app checks the ones
//! it reads. See docs/ACCOUNT-DATA-SYNC.md.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use futures_channel::mpsc::UnboundedSender;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::{Error, MudrixClient, Result};

type Settings = Map<String, Value>;
type Contents = HashMap<&'static str, Option<Value>>;

const ACCOUNT_EVENT: &str = "io.github.kapsikkum.mudrix.settings";

/// Where earlier versions kept the settings. Every save also writes it, so a device that has not
/// updated yet keeps following. The two only differ when such a device changed something, so
/// this one is read first.
const PREVIOUS_EVENT: &str = "chat.mudrix.settings";

const WRITTEN_EVENTS: [&str; 2] = [ACCOUNT_EVENT, PREVIOUS_EVENT];

/// The account-wide events, best source first. The upstream base's are only a starting point for
/// an account without Mudrix settings and are never written.
const ACCOUNT_EVENTS: [&str; 4] = [
    PREVIOUS_EVENT,
    ACCOUNT_EVENT,
    "org.wizardchat.settings",
    "io.gitlab.wizardchat.settings",
];

#[cfg(any(target_os = "ios", target_os = "android"))]
const FORM_FACTOR_EVENT: &str = "io.github.kapsikkum.mudrix.settings.mobile";
#[cfg(any(target_os = "ios", target_os = "android"))]
const UPSTREAM_FORM_FACTOR_EVENT: &str = "org.wizardchat.settings.mobile";
#[cfg(not(any(target_os = "ios", target_os = "android")))]
const FORM_FACTOR_EVENT: &str = "io.github.kapsikkum.mudrix.settings.desktop";
#[cfg(not(any(target_os = "ios", target_os = "android")))]
const UPSTREAM_FORM_FACTOR_EVENT: &str = "org.wizardchat.settings.desktop";

/// Preferences that suit a screen more than a person, so a phone and a desktop keep their own.
/// `uiDensity` is the phones' setting, and what desktops had before `sidebarZoom`.
const FORM_FACTOR_PREFERENCES: [&str; 8] = [
    "groupImages",
    "chatDensity",
    "chatFontSize",
    "alignOwnRight",
    "sidebarZoom",
    "uiDensity",
    "showLastMessage",
    "themedAppIcon",
];

const PREFERENCES: &str = "preferences";

/// This device's own copy of the settings, stored while the sync is off
const LOCAL_KEY: &[u8] = b"io.github.kapsikkum.mudrix.local_settings";

fn read_events() -> impl Iterator<Item = &'static str> {
    ACCOUNT_EVENTS
        .into_iter()
        .chain([FORM_FACTOR_EVENT, UPSTREAM_FORM_FACTOR_EVENT])
}

/// The settings that apply to this device
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SyncedSettings {
    /// `{ theme, customThemes, messageLayout, language, preferences: { … }, keybinds }`, as
    /// stored: values another app or version wrote have to be checked
    pub settings: Value,
    /// Whether the account has Mudrix settings. Until it does, the first save has to send all.
    pub saved: bool,
}

#[derive(Default)]
pub(crate) struct SettingsSyncState {
    write: futures_util::lock::Mutex<()>,
    known: Mutex<Known>,
    listeners: Mutex<Vec<UnboundedSender<()>>>,
}

#[derive(Default)]
struct Known {
    contents: Contents,
    own_saves: OwnSaves,
}

impl SettingsSyncState {
    fn notify(&self) {
        self.listeners
            .lock()
            .expect("settings listeners")
            .retain(|listener| listener.unbounded_send(()).is_ok());
    }
}

/// What this device saved until the server sends it back. Without it, the answer to an earlier
/// save would undo a choice made since.
#[derive(Default)]
struct OwnSaves(HashMap<&'static str, Vec<Value>>);

impl OwnSaves {
    fn add(&mut self, event: &'static str, content: Value) {
        self.0.entry(event).or_default().push(content);
    }

    /// The save did not reach the server
    fn remove(&mut self, event: &str, content: &Value) {
        if let Some(saves) = self.0.get_mut(event) {
            saves.retain(|saved| saved != content);
        }
    }

    /// Whether `content`, just received, is one of our saves with a newer one still on its way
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

fn object<'a>(contents: &'a Contents, event: &str) -> Option<&'a Settings> {
    contents.get(event)?.as_ref()?.as_object()
}

fn preferences(settings: &Settings) -> Option<&Settings> {
    settings.get(PREFERENCES)?.as_object()
}

/// The upstream base keeps the preferences next to the theme instead of in an object of their own
fn preference<'a>(settings: &'a Settings, key: &str) -> Option<&'a Value> {
    preferences(settings)
        .and_then(|preferences| preferences.get(key))
        .or_else(|| settings.get(key))
}

fn has_mudrix_settings(contents: &Contents) -> bool {
    WRITTEN_EVENTS
        .iter()
        .any(|event| object(contents, event).is_some())
}

/// The account-wide settings with this form factor's on top. One not saved for this form factor
/// yet keeps following the account-wide copy, where earlier versions saved it.
fn combined(contents: &Contents) -> Settings {
    let mut settings = ACCOUNT_EVENTS
        .iter()
        .find_map(|event| object(contents, event))
        .cloned()
        .unwrap_or_default();
    let own = object(contents, FORM_FACTOR_EVENT).or_else(|| {
        object(contents, UPSTREAM_FORM_FACTOR_EVENT).filter(|_| !has_mudrix_settings(contents))
    });
    if let Some(own) = own {
        merge_preferences(&mut settings, form_factor_preferences(own));
    }
    settings
}

fn form_factor_preferences(settings: &Settings) -> Settings {
    FORM_FACTOR_PREFERENCES
        .iter()
        .filter_map(|key| Some(((*key).to_owned(), preference(settings, key)?.clone())))
        .collect()
}

fn merge_preferences(settings: &mut Settings, changes: Settings) {
    if changes.is_empty() {
        return;
    }
    let preferences = settings
        .entry(PREFERENCES)
        .or_insert_with(|| Value::Object(Map::new()));
    if !preferences.is_object() {
        *preferences = Value::Object(Map::new());
    }
    if let Some(preferences) = preferences.as_object_mut() {
        preferences.extend(changes);
    }
}

/// Puts `changes` into `settings` key by key; every other key stays, known here or not
fn merge(settings: &mut Settings, mut changes: Settings) {
    if let Some(Value::Object(preferences)) = changes.remove(PREFERENCES) {
        merge_preferences(settings, preferences);
    }
    settings.extend(changes);
}

/// The new content of each event that `changes` alters. The account-wide ones are written under
/// both names. The first save for this form factor also copies the settings it followed until now.
fn plan_writes(contents: &Contents, mut changes: Settings) -> Vec<(&'static str, Value)> {
    let own: Settings = match changes.get_mut(PREFERENCES).and_then(Value::as_object_mut) {
        Some(preferences) => FORM_FACTOR_PREFERENCES
            .iter()
            .filter_map(|key| preferences.remove_entry(*key))
            .collect(),
        None => Map::new(),
    };
    let account_changed = changes.iter().any(|(key, value)| {
        key != PREFERENCES || value.as_object().is_none_or(|prefs| !prefs.is_empty())
    });

    let mut writes = Vec::new();
    if account_changed || !has_mudrix_settings(contents) {
        for event in WRITTEN_EVENTS {
            // A name nothing was saved under yet starts from the other one, so it isn't left partial
            let mut content = [event]
                .iter()
                .chain(&WRITTEN_EVENTS)
                .find_map(|event| object(contents, event))
                .cloned()
                .unwrap_or_default();
            merge(&mut content, changes.clone());
            writes.push((event, content));
        }
    }
    let stored = object(contents, FORM_FACTOR_EVENT);
    if !own.is_empty() || stored.is_none() {
        let mut content = stored.cloned().unwrap_or_default();
        if stored.is_none() && has_mudrix_settings(contents) {
            merge_preferences(&mut content, form_factor_preferences(&combined(contents)));
        }
        merge_preferences(&mut content, own);
        if !content.is_empty() {
            writes.push((FORM_FACTOR_EVENT, content));
        }
    }
    writes
        .into_iter()
        .filter(|(event, content)| object(contents, event) != Some(content))
        .map(|(event, content)| (event, Value::Object(content)))
        .collect()
}

fn as_settings(value: Value) -> Result<Settings> {
    match value {
        Value::Object(settings) => Ok(settings),
        _ => Err(Error::Sdk("settings must be an object".into())),
    }
}

impl MudrixClient {
    /// The settings as this device has them stored, without asking the server
    pub async fn synced_settings(&self) -> Result<SyncedSettings> {
        if let Some(local) = self.local_settings().await? {
            return Ok(SyncedSettings {
                settings: Value::Object(local),
                saved: true,
            });
        }
        let mut contents = Contents::new();
        for event in read_events() {
            contents.insert(event, self.cached_account_data(event).await?);
        }
        Ok(view(&contents))
    }

    async fn local_settings(&self) -> Result<Option<Settings>> {
        self.sdk()
            .state_store()
            .get_custom_value(LOCAL_KEY)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(|e| Error::Sdk(e.to_string())))
            .transpose()
    }

    async fn save_local_settings(&self, settings: &Settings) -> Result<()> {
        let bytes = serde_json::to_vec(settings).map_err(|e| Error::Sdk(e.to_string()))?;
        self.sdk()
            .state_store()
            .set_custom_value(LOCAL_KEY, bytes)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?;
        Ok(())
    }

    /// Whether this device follows the account's settings (on unless turned off here)
    pub async fn settings_sync_enabled(&self) -> Result<bool> {
        Ok(self.local_settings().await?.is_none())
    }

    /// Off: this device keeps its own copy of the settings and leaves the account's alone. On
    /// again: that copy is dropped, so the account's settings win.
    pub async fn set_settings_sync_enabled(&self, enabled: bool) -> Result<()> {
        let _write = self.settings_sync.write.lock().await;
        if enabled == self.settings_sync_enabled().await? {
            return Ok(());
        }
        if enabled {
            self.sdk()
                .state_store()
                .remove_custom_value(LOCAL_KEY)
                .await
                .map_err(|e| Error::Sdk(e.to_string()))?;
        } else {
            let contents = self.settings_contents().await?;
            self.save_local_settings(&combined(&contents)).await?;
        }
        self.settings_sync.notify();
        Ok(())
    }

    /// Every settings event; the server is asked for the ones not known yet, as taking an
    /// account's settings for missing would overwrite them
    async fn settings_contents(&self) -> Result<Contents> {
        let mut contents = self.known_settings();
        for event in read_events() {
            if !contents.contains_key(event) {
                let content = self.account_data(event).await?;
                contents.insert(event, content);
            }
        }
        Ok(contents)
    }

    fn known_settings(&self) -> Contents {
        let known = self.settings_sync.known.lock().expect("known settings");
        known.contents.clone()
    }

    /// Calls `on_change` with the settings once they are known and on every change since
    pub async fn watch_synced_settings(
        &self,
        mut on_change: impl FnMut(SyncedSettings),
    ) -> Result<()> {
        use futures_util::{future, StreamExt};
        let (sender, mut updates) = futures_channel::mpsc::unbounded();
        // The first update also covers a device that keeps its own settings and is offline
        let _ = sender.unbounded_send(());
        self.settings_sync
            .listeners
            .lock()
            .expect("settings listeners")
            .push(sender.clone());
        let received = |event: &'static str, content: Option<Value>| {
            {
                let mut known = self.settings_sync.known.lock().expect("known settings");
                if known.own_saves.is_outdated(event, content.as_ref()) {
                    return;
                }
                known.contents.insert(event, content);
            }
            let _ = sender.unbounded_send(());
        };
        let received = &received;
        let watched = future::try_join_all(
            read_events().map(|event| self.watch_account_data(event, move |c| received(event, c))),
        );
        let emit = async {
            let mut shown = None;
            while updates.next().await.is_some() {
                let next = match self.local_settings().await {
                    Ok(Some(local)) => SyncedSettings {
                        settings: Value::Object(local),
                        saved: true,
                    },
                    Ok(None) => {
                        let contents = self.known_settings();
                        let seen: HashSet<_> = contents.keys().copied().collect();
                        if !read_events().all(|event| seen.contains(event)) {
                            continue;
                        }
                        view(&contents)
                    }
                    Err(error) => {
                        tracing::warn!("couldn't read this device's settings: {error}");
                        continue;
                    }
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

    /// Saves the settings in `changes` (the same shape as [`SyncedSettings::settings`], only the
    /// keys that changed) and keeps the rest, including keys this version doesn't know. While the
    /// sync is off they only change on this device.
    pub async fn update_synced_settings(&self, changes: Value) -> Result<()> {
        let changes = as_settings(changes)?;
        let _write = self.settings_sync.write.lock().await;
        if let Some(mut local) = self.local_settings().await? {
            merge(&mut local, changes);
            return self.save_local_settings(&local).await;
        }
        let contents = self.settings_contents().await?;
        let writes = plan_writes(&contents, changes);
        {
            // Counts as stored right away: the copies come back one after the other, and the first
            // one alone would look like the account still had the old settings
            let mut known = self.settings_sync.known.lock().expect("known settings");
            for (event, content) in &writes {
                known.own_saves.add(event, content.clone());
                known.contents.insert(event, Some(content.clone()));
            }
        }
        let mut result = Ok(());
        for (event, content) in writes {
            if let Err(error) = self.set_account_data(event, content.clone()).await {
                let mut known = self.settings_sync.known.lock().expect("known settings");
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
        result
    }
}

fn view(contents: &Contents) -> SyncedSettings {
    SyncedSettings {
        settings: Value::Object(combined(contents)),
        saved: has_mudrix_settings(contents),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const UPSTREAM_EVENT: &str = ACCOUNT_EVENTS[2];

    fn contents<const N: usize>(events: [(&'static str, Value); N]) -> Contents {
        events
            .into_iter()
            .map(|(event, content)| (event, Some(content)))
            .collect()
    }

    fn changes(value: Value) -> Settings {
        as_settings(value).expect("settings")
    }

    #[test]
    fn the_earlier_event_is_read_first_then_the_fallbacks() {
        let (de, fr, en) = (
            json!({ "language": "de" }),
            json!({ "language": "fr" }),
            json!({ "language": "en" }),
        );
        let read = |events: Contents| combined(&events).get("language").cloned();
        assert_eq!(
            read(contents([
                (PREVIOUS_EVENT, de),
                (ACCOUNT_EVENT, fr.clone())
            ])),
            Some(json!("de"))
        );
        assert_eq!(
            read(contents([
                (ACCOUNT_EVENT, fr),
                (UPSTREAM_EVENT, en.clone())
            ])),
            Some(json!("fr"))
        );
        assert_eq!(read(contents([(UPSTREAM_EVENT, en)])), Some(json!("en")));
        assert_eq!(read(contents([(ACCOUNT_EVENT, json!("nope"))])), None);
    }

    #[test]
    fn only_mudrix_settings_count_as_saved() {
        assert!(!has_mudrix_settings(&contents([(
            UPSTREAM_EVENT,
            json!({})
        )])));
        assert!(has_mudrix_settings(&contents([(ACCOUNT_EVENT, json!({}))])));
        assert!(!has_mudrix_settings(
            &[(ACCOUNT_EVENT, None)].into_iter().collect()
        ));
    }

    #[test]
    fn form_factor_preferences_replace_the_account_wide_copies() {
        let account = json!({ "theme": "Nord", "preferences": {
            "chatDensity": "default", "groupImages": false, "markdown": true } });
        let own = json!({ "preferences": { "chatDensity": "compact", "markdown": false } });
        let settings = combined(&contents([
            (ACCOUNT_EVENT, account),
            (FORM_FACTOR_EVENT, own),
        ]));
        assert_eq!(
            settings[PREFERENCES],
            json!({ "chatDensity": "compact", "groupImages": false, "markdown": true })
        );
    }

    #[test]
    fn the_upstream_form_factor_event_counts_until_mudrix_has_settings() {
        let upstream = json!({ "chatDensity": "compact", "theme": "Carbon" });
        let density = |events: &Contents| {
            preference(&combined(events), "chatDensity")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        };
        let mut events = contents([(UPSTREAM_FORM_FACTOR_EVENT, upstream)]);
        assert_eq!(density(&events).as_deref(), Some("compact"));
        events.insert(ACCOUNT_EVENT, Some(json!({})));
        assert_eq!(density(&events), None);
        let own = json!({ "preferences": { "chatDensity": "spacious" } });
        events.insert(FORM_FACTOR_EVENT, Some(own));
        assert_eq!(density(&events).as_deref(), Some("spacious"));
    }

    #[test]
    fn a_save_keeps_every_key_it_does_not_change() {
        let stored = json!({ "theme": "Nord", "keybinds": { "toggleMute": "Ctrl+M" },
            "preferences": { "uiZoom": 110, "markdown": true, "sendReadReceipts": true } });
        let own = json!({ "preferences": { "chatDensity": "compact" }, "unknown": 1 });
        let events = contents([
            (ACCOUNT_EVENT, stored.clone()),
            (PREVIOUS_EVENT, stored),
            (FORM_FACTOR_EVENT, own),
        ]);
        let writes = plan_writes(
            &events,
            changes(json!({ "language": "ja", "preferences": { "markdown": false } })),
        );
        let expected = json!({ "theme": "Nord", "language": "ja",
            "keybinds": { "toggleMute": "Ctrl+M" },
            "preferences": { "uiZoom": 110, "markdown": false, "sendReadReceipts": true } });
        assert_eq!(
            writes,
            [
                (ACCOUNT_EVENT, expected.clone()),
                (PREVIOUS_EVENT, expected)
            ]
        );
    }

    #[test]
    fn a_form_factor_change_only_writes_its_event() {
        let account = json!({ "theme": "Nord", "preferences": { "chatDensity": "compact" } });
        let own =
            json!({ "preferences": { "chatDensity": "compact", "chatFontSize": 18 }, "x": 1 });
        let events = contents([
            (ACCOUNT_EVENT, account.clone()),
            (PREVIOUS_EVENT, account),
            (FORM_FACTOR_EVENT, own),
        ]);
        let change = json!({ "preferences": { "chatDensity": "spacious" } });
        assert_eq!(
            plan_writes(&events, changes(change)),
            [(
                FORM_FACTOR_EVENT,
                json!({ "preferences": { "chatDensity": "spacious", "chatFontSize": 18 }, "x": 1 })
            )]
        );
        // Nothing to write when the account has it already
        let same = json!({ "preferences": { "chatDensity": "compact" } });
        assert_eq!(plan_writes(&events, changes(same)), []);
    }

    #[test]
    fn the_first_save_for_a_form_factor_copies_what_it_followed() {
        let stored = json!({ "theme": "Nord", "preferences": { "chatDensity": "compact", "markdown": true } });
        let events = contents([(ACCOUNT_EVENT, stored.clone()), (PREVIOUS_EVENT, stored)]);
        let change = json!({ "preferences": { "chatFontSize": 16 } });
        assert_eq!(
            plan_writes(&events, changes(change)),
            [(
                FORM_FACTOR_EVENT,
                json!({ "preferences": { "chatDensity": "compact", "chatFontSize": 16 } })
            )]
        );
    }

    #[test]
    fn the_first_save_writes_everything_and_leaves_upstream_values_out() {
        let events = contents([(UPSTREAM_EVENT, json!({ "theme": "Rose", "own": 1 }))]);
        let everything = json!({ "theme": "Rose", "preferences": { "markdown": true, "chatDensity": "compact" } });
        let account = json!({ "theme": "Rose", "preferences": { "markdown": true } });
        assert_eq!(
            plan_writes(&events, changes(everything)),
            [
                (ACCOUNT_EVENT, account.clone()),
                (PREVIOUS_EVENT, account),
                (
                    FORM_FACTOR_EVENT,
                    json!({ "preferences": { "chatDensity": "compact" } })
                )
            ]
        );
    }

    #[test]
    fn a_name_nothing_is_saved_under_starts_from_the_other_one() {
        let events = contents([
            (PREVIOUS_EVENT, json!({ "theme": "Nord", "language": "de" })),
            (FORM_FACTOR_EVENT, json!({ "preferences": {} })),
        ]);
        let expected = json!({ "theme": "Ocean", "language": "de" });
        assert_eq!(
            plan_writes(&events, changes(json!({ "theme": "Ocean" }))),
            [
                (ACCOUNT_EVENT, expected.clone()),
                (PREVIOUS_EVENT, expected)
            ]
        );
    }

    #[test]
    fn an_earlier_save_coming_back_is_outdated() {
        let (first, second) = (json!({ "theme": "Nord" }), json!({ "theme": "Ocean" }));
        let mut saves = OwnSaves::default();
        saves.add(ACCOUNT_EVENT, first.clone());
        saves.add(ACCOUNT_EVENT, second.clone());
        assert!(!saves.is_outdated(PREVIOUS_EVENT, Some(&first)));
        assert!(!saves.is_outdated(ACCOUNT_EVENT, Some(&json!({ "theme": "Rose" }))));
        assert!(saves.is_outdated(ACCOUNT_EVENT, Some(&first)));
        assert!(!saves.is_outdated(ACCOUNT_EVENT, Some(&second)));
        assert!(!saves.is_outdated(ACCOUNT_EVENT, Some(&first)));
    }
}
