//! Upgrading a space to a newer room version. The homeserver's own upgrade closes the old space
//! right after copying a few settings, so this makes the new one itself: it gets everything
//! first, and only then does the tombstone in the old space send people there. Until the
//! tombstone nothing has changed for anyone, and a stopped upgrade can be continued or dropped.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    future::Future,
    sync::Mutex,
    time::Duration,
};

use futures_util::{stream, StreamExt};
use matrix_sdk::{
    config::RequestConfig,
    ruma::{
        api::{
            client::{
                alias::{create_alias, delete_alias},
                directory::{get_room_visibility, set_room_visibility},
                membership::{
                    ban_user,
                    invite_user::v3::{
                        InvitationRecipient, InviteUserId, Request as InviteRequest,
                    },
                    leave_room,
                },
                room::{aliases, create_room::v3 as create_room, Visibility},
                state::send_state_event,
            },
            error::{ErrorKind, RetryAfter},
        },
        room::JoinRuleSummary,
        serde::Raw,
        OwnedRoomId, OwnedUserId, RoomAliasId, RoomId, RoomVersionId, UserId,
    },
    sleep::sleep,
    HttpError, Room, RoomState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::{
    calls::random_uuid,
    rooms::{parse_room_id, room_display_name},
    spaces::{child_links, is_valid_space_order, now_ms},
    Error, MudrixClient, Result, SpaceLink,
};

/// In the old space: who is upgrading it right now (`attempt`) and the copy they made (`roomId`).
/// In the new one: the space it replaces (`from`), until everything is done.
pub(crate) const UPGRADE_EVENT: &str = "io.github.kapsikkum.mudrix.space_upgrade";

const SPACE_CHILD: &str = "m.space.child";
const SPACE_PARENT: &str = "m.space.parent";
const JOIN_RULES: &str = "m.room.join_rules";
const GUEST_ACCESS: &str = "m.room.guest_access";
const POWER_LEVELS: &str = "m.room.power_levels";
const CANONICAL_ALIAS: &str = "m.room.canonical_alias";
const TOMBSTONE: &str = "m.room.tombstone";
const MEMBER: &str = "m.room.member";
const CREATE: &str = "m.room.create";

/// State a space can't do without: it is there from the new space's first moment, and the old
/// one isn't closed while any of it is missing. Mudrix's own types come on top.
const ESSENTIAL_STATE: [&str; 15] = [
    "m.room.name",
    "m.room.topic",
    "m.room.avatar",
    JOIN_RULES,
    GUEST_ACCESS,
    "m.room.encryption",
    "m.room.history_visibility",
    "m.room.server_acl",
    SPACE_PARENT,
    SPACE_CHILD,
    "im.ponies.room_emotes",
    "m.room.image_pack",
    "moe.crafty.room_soundboard",
    crate::role_tags::ROLE_TAGS_EVENT,
    crate::widgets::WIDGET_EVENT,
];

/// State that belongs to the old room itself, or that is carried over in another way. Anything
/// else, other apps' state included, is copied.
const OWN_STATE: [&str; 15] = [
    CREATE,
    MEMBER,
    POWER_LEVELS,
    CANONICAL_ALIAS,
    TOMBSTONE,
    UPGRADE_EVENT,
    "m.room.aliases",
    "m.room.pinned_events",
    "m.room.third_party_invite",
    "m.bridge",
    "uk.half-shot.bridge",
    "m.call",
    "m.call.member",
    "org.matrix.msc3401.call",
    crate::calls::CALL_MEMBER_EVENT,
];

/// Account data that lists rooms as the keys of `rooms`
const ROOM_KEYED_EVENTS: [&str; 3] = [
    "im.ponies.emote_rooms",
    "m.image_pack.rooms",
    "moe.crafty.soundboard_rooms",
];
/// The nicknames people chose per space: the current name, then the one earlier versions wrote
const NICKNAME_EVENTS: [&str; 2] = [
    "io.github.kapsikkum.mudrix.space_nicknames",
    "chat.mudrix.space_nicknames",
];

/// Creating a space with hundreds of rooms takes the server a while
const CREATE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const SYNC_WAIT: Duration = Duration::from_secs(20);
const SYNC_POLL: Duration = Duration::from_millis(200);
const CONCURRENT: usize = 4;
const MAX_TRIES: u32 = 12;
const MAX_WAIT: Duration = Duration::from_secs(2 * 60);
const MAX_PASSES: usize = 5;
/// After this long without a sign of life, someone else may take an upgrade over
const CLAIM_MS: u64 = 5 * 60 * 1000;
const CLAIM_RENEW_MS: u64 = 60 * 1000;
/// How many rooms that sync hasn't brought yet are looked at for a copy
const MAX_UNSYNCED: usize = 20;
const ATTEMPT_STORE_KEY: &str = "mudrix.space_upgrade:";

/// What an upgrade means for a space in the space list
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SpaceUpgradeState {
    /// It was replaced, and the user still has to join the new space
    Moved,
    /// This app is upgrading it right now
    Running,
    /// The user's upgrade of it stopped before the switch: `upgradeSpace` continues it,
    /// `discardSpaceUpgrade` gives it up
    Unfinished,
    /// The new space, when the user's upgrade stopped after the switch: `upgradeSpace` moves the
    /// rest
    Finishing,
    /// The user's copy of a space someone else upgraded first: nobody is sent to it
    Unused,
}

/// A room version a space can be upgraded to
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceVersion {
    pub version: String,
    /// What the homeserver suggests, or else the newest one
    pub recommended: bool,
    /// Whoever upgrades becomes the owner for good: nobody can take their rights away
    pub permanent_owner: bool,
}

/// What a space's settings say about upgrading it
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceUpgradeInfo {
    pub version: String,
    /// Newer versions, oldest first; empty when there are none, it was upgraded already or the
    /// user isn't allowed to
    pub versions: Vec<SpaceVersion>,
    pub state: Option<SpaceUpgradeState>,
    /// Names of spaces that will keep listing the old space, and of rooms that will only let in
    /// its members, because the user can't change them
    pub out_of_reach: Vec<String>,
    /// How many other people are in the space
    pub members: u32,
    /// How many people of the space this one replaced could be invited here
    pub to_invite: u32,
}

/// A finished upgrade and what it couldn't bring along
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceUpgrade {
    pub room_id: String,
    /// Names of the spaces and rooms that still refer to the old space
    pub out_of_reach: Vec<String>,
    /// Addresses, bans and other apps' settings that couldn't be moved
    pub not_moved: Vec<String>,
    /// False when the connection failed after the switch: `upgradeSpace` does the rest
    pub finished: bool,
    /// How many people of the old space could be invited
    pub to_invite: u32,
}

/// Upgrades by this app since it started
#[derive(Default)]
pub(crate) struct Upgrades {
    /// Old spaces being upgraded right now
    running: HashSet<OwnedRoomId>,
    /// New spaces and what they are an unfinished copy of: sync can take a while to say so
    copies: HashMap<OwnedRoomId, Option<OwnedRoomId>>,
}

pub(crate) type SpaceUpgrades = Mutex<Upgrades>;

struct Running<'a> {
    client: &'a MudrixClient,
    space: OwnedRoomId,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.client
            .space_upgrades
            .lock()
            .unwrap()
            .running
            .remove(&self.space);
        // What the space list says about the space depends on it
        self.client.spaces_changed();
    }
}

/// A joined space as far as upgrades go
pub(crate) struct UpgradedSpace {
    pub id: OwnedRoomId,
    pub successor: Option<OwnedRoomId>,
    pub predecessor: Option<OwnedRoomId>,
    /// The space the user is still upgrading to this one
    pub copy_of: Option<OwnedRoomId>,
}

/// How the joined spaces replace one another
#[derive(Default)]
pub(crate) struct Replacements {
    /// Old spaces whose replacement is joined too, with the newest one
    pub replaced: HashMap<OwnedRoomId, OwnedRoomId>,
    /// Replacements that aren't joined yet, with the joined old space
    waiting: HashMap<OwnedRoomId, OwnedRoomId>,
    /// Copies nobody was sent to yet, which the lists leave out
    copies: HashSet<OwnedRoomId>,
    states: HashMap<OwnedRoomId, SpaceUpgradeState>,
}

fn replacements(spaces: &[UpgradedSpace], running: &HashSet<OwnedRoomId>) -> Replacements {
    let by_id: HashMap<&RoomId, &UpgradedSpace> = spaces.iter().map(|s| (&*s.id, s)).collect();
    // A tombstone can name any room, so it only counts when the new space names the old one too
    let next = |space: &UpgradedSpace| {
        by_id
            .get(space.successor.as_deref()?)
            .copied()
            .filter(|new| new.id != space.id && new.predecessor.as_ref() == Some(&space.id))
    };
    let mut result = Replacements::default();
    for space in spaces {
        let mut newest = space;
        let mut seen = HashSet::from([&*space.id]);
        let circular = loop {
            let Some(new) = next(newest) else {
                break false;
            };
            if !seen.insert(&new.id) {
                break true;
            }
            newest = new;
        };
        if circular {
            continue;
        }
        if newest.id != space.id {
            result.replaced.insert(space.id.clone(), newest.id.clone());
        } else if let Some(successor) = &space.successor {
            result
                .states
                .insert(space.id.clone(), SpaceUpgradeState::Moved);
            if !by_id.contains_key(&**successor) {
                result.waiting.insert(successor.clone(), space.id.clone());
            }
        }
    }
    for copy in spaces {
        let Some(old) = copy.copy_of.as_deref().and_then(|id| by_id.get(id)) else {
            continue;
        };
        if copy.predecessor.as_ref() != Some(&old.id) {
            continue;
        }
        let (shown, state) = match &old.successor {
            None => {
                result.copies.insert(copy.id.clone());
                (&old.id, SpaceUpgradeState::Unfinished)
            }
            Some(new) if *new == copy.id => (&copy.id, SpaceUpgradeState::Finishing),
            Some(_) => (&copy.id, SpaceUpgradeState::Unused),
        };
        result.states.insert(shown.clone(), state);
    }
    for old in running.iter().filter(|id| by_id.contains_key(&***id)) {
        let shown = result.replaced.get(old).unwrap_or(old).clone();
        result.states.insert(shown, SpaceUpgradeState::Running);
    }
    result
}

impl Replacements {
    /// Whether the space lists have this joined space
    pub(crate) fn lists(&self, id: &RoomId) -> bool {
        !self.replaced.contains_key(id) && !self.copies.contains(id)
    }

    pub(crate) fn state(&self, id: &RoomId) -> Option<SpaceUpgradeState> {
        self.states.get(id).copied()
    }

    /// The id a joined space goes by: links to an upgraded one lead to the space the user has
    pub(crate) fn shown(&self, id: &str) -> Option<&OwnedRoomId> {
        let id = <&RoomId>::try_from(id).ok()?;
        self.replaced.get(id).or_else(|| {
            let old = self.waiting.get(id)?;
            Some(self.replaced.get(old).unwrap_or(old))
        })
    }

    pub(crate) fn shown_links(&self, links: Vec<SpaceLink>) -> Vec<SpaceLink> {
        let named: HashSet<String> = links.iter().map(|l| l.room_id.clone()).collect();
        let mut seen = HashSet::new();
        links
            .into_iter()
            .filter_map(|mut link| {
                if let Some(shown) = self.shown(&link.room_id) {
                    if named.contains(shown.as_str()) {
                        return None;
                    }
                    link.room_id = shown.to_string();
                }
                seen.insert(link.room_id.clone()).then_some(link)
            })
            .collect()
    }

    /// The old spaces a joined one replaced
    pub(crate) fn replaced_by(&self, id: &RoomId) -> Vec<OwnedRoomId> {
        let mut old: Vec<_> = self
            .replaced
            .iter()
            .filter(|(_, new)| *new == id)
            .map(|(old, _)| old.clone())
            .collect();
        old.sort();
        old
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// A power level; the first room versions also allowed them as text
fn level(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|n| n as i64))
        .or_else(|| value.as_str()?.trim().parse().ok())
}

fn is_empty(content: &Value) -> bool {
    content.as_object().is_none_or(Map::is_empty)
}

/// Whether nobody can take a creator's rights away in this room version (12 and later)
fn creators_rule(version: &str) -> bool {
    RoomVersionId::try_from(version)
        .ok()
        .and_then(|version| version.rules())
        .is_some_and(|rules| rules.authorization.explicitly_privilege_room_creators)
}

fn version_number(version: &str) -> Option<u32> {
    version.parse().ok()
}

fn newer_versions(
    current: &str,
    default: &str,
    available: &[(String, String)],
) -> Vec<SpaceVersion> {
    let Some(current) = version_number(current) else {
        // An experimental version can't be compared
        return Vec::new();
    };
    let mut numbers: Vec<u32> = available
        .iter()
        .filter(|(_, stability)| stability == "stable")
        .filter_map(|(version, _)| version_number(version))
        .filter(|version| *version > current)
        .collect();
    numbers.sort_unstable();
    let recommended = version_number(default)
        .filter(|default| numbers.contains(default))
        .or(numbers.last().copied());
    numbers
        .into_iter()
        .map(|number| {
            let version = number.to_string();
            SpaceVersion {
                recommended: Some(number) == recommended,
                permanent_owner: creators_rule(&version),
                version,
            }
        })
        .collect()
}

type StateKey = (String, String);

fn is_ours(kind: &str) -> bool {
    kind != UPGRADE_EVENT
        && crate::custom_state::mudrix_state_types()
            .iter()
            .any(|t| t == kind)
}

fn is_essential(kind: &str) -> bool {
    ESSENTIAL_STATE.contains(&kind) || is_ours(kind)
}

/// A room's state as the server has it
struct SpaceState(Vec<Value>);

impl SpaceState {
    fn event(&self, kind: &str, key: &str) -> Option<&Value> {
        self.0
            .iter()
            .find(|e| text(e, "type") == Some(kind) && text(e, "state_key") == Some(key))
    }

    fn content(&self, kind: &str, key: &str) -> Option<&Value> {
        self.event(kind, key)?
            .get("content")
            .filter(|c| !is_empty(c))
    }

    fn successor(&self) -> Option<OwnedRoomId> {
        let id = text(self.content(TOMBSTONE, "")?, "replacement_room")?;
        OwnedRoomId::try_from(id).ok()
    }

    fn version(&self) -> &str {
        self.content(CREATE, "")
            .and_then(|create| text(create, "room_version"))
            .unwrap_or("1")
    }

    fn creators(&self) -> Vec<String> {
        let sender = self
            .event(CREATE, "")
            .and_then(|create| text(create, "sender"))
            .map(ToOwned::to_owned);
        let more = self
            .content(CREATE, "")
            .and_then(|create| create.get("additional_creators")?.as_array())
            .filter(|_| creators_rule(self.version()))
            .into_iter()
            .flatten()
            .filter_map(|user| user.as_str().map(ToOwned::to_owned));
        sender.into_iter().chain(more).collect()
    }

    fn user_level(&self, user: &str) -> i64 {
        let creator = || self.creators().iter().any(|c| c == user);
        if creators_rule(self.version()) && creator() {
            return i64::MAX;
        }
        match self.content(POWER_LEVELS, "") {
            Some(levels) => levels
                .pointer("/users")
                .and_then(|users| users.get(user))
                .or_else(|| levels.get("users_default"))
                .and_then(level)
                .unwrap_or(0),
            None => i64::from(creator()) * 100,
        }
    }

    fn action_level(&self, action: &str, default: i64) -> i64 {
        self.content(POWER_LEVELS, "")
            .and_then(|levels| level(levels.get(action)?))
            .unwrap_or(default)
    }

    fn can_set(&self, user: &str, kind: &str) -> bool {
        let needed = self
            .content(POWER_LEVELS, "")
            .and_then(|levels| level(levels.get("events")?.get(kind)?))
            .unwrap_or_else(|| self.action_level("state_default", 50));
        self.user_level(user) >= needed
    }

    fn can_invite(&self, user: &str) -> bool {
        self.user_level(user) >= self.action_level("invite", 0)
    }

    fn can_be_upgraded_by(&self, user: &str) -> bool {
        self.can_set(user, TOMBSTONE) && self.can_set(user, UPGRADE_EVENT)
    }

    fn members(&self, membership: &[&str]) -> HashSet<OwnedUserId> {
        self.0
            .iter()
            .filter(|event| text(event, "type") == Some(MEMBER))
            .filter(|event| {
                event
                    .pointer("/content/membership")
                    .and_then(Value::as_str)
                    .is_some_and(|m| membership.contains(&m))
            })
            .filter_map(|event| OwnedUserId::try_from(text(event, "state_key")?).ok())
            .collect()
    }

    /// People of the old space who are neither here nor banned
    fn missing_members(&self, old: &SpaceState, own: &str) -> Vec<OwnedUserId> {
        let here = self.members(&["join", "invite", "ban"]);
        let mut people: Vec<_> = old
            .members(&["join", "invite"])
            .into_iter()
            .filter(|user| user != own && !here.contains(user))
            .collect();
        people.sort();
        people
    }

    /// The links to the rooms in the space, in its order
    fn links(&self) -> Vec<(&str, Option<&str>)> {
        let mut links: Vec<_> = self
            .0
            .iter()
            .filter(|event| text(event, "type") == Some(SPACE_CHILD))
            .filter_map(|event| {
                let content = event.get("content")?;
                content.get("via")?.as_array().filter(|v| !v.is_empty())?;
                let order = text(content, "order").filter(|order| is_valid_space_order(order));
                let added = event.get("origin_server_ts").and_then(Value::as_u64);
                Some((order, added.unwrap_or(0), text(event, "state_key")?))
            })
            .collect();
        links.sort_by_key(|(order, added, id)| (order.is_none(), *order, *added, *id));
        links
            .into_iter()
            .map(|(order, _, id)| (id, order))
            .collect()
    }

    /// Everything the new space has to have. It is always worked out the same way, so a stopped
    /// upgrade finds what is still missing.
    fn expected(&self) -> BTreeMap<StateKey, Value> {
        let links = self.links();
        let orders = kept_orders(&links);
        let linked: HashSet<&str> = links.iter().map(|(id, _)| *id).collect();
        let mut expected = BTreeMap::new();
        for event in &self.0 {
            let (Some(kind), Some(key), Some(content)) = (
                text(event, "type"),
                text(event, "state_key"),
                event.get("content"),
            ) else {
                continue;
            };
            // Nobody can set the state that belongs to someone else
            let personal = key.starts_with('@') || key.starts_with("_@");
            if is_empty(content) || personal || OWN_STATE.contains(&kind) {
                continue;
            }
            let mut content = content.clone();
            if kind == SPACE_CHILD {
                if !linked.contains(key) {
                    continue;
                }
                if let Some(order) = orders.get(key) {
                    content["order"] = json!(order);
                }
            }
            expected.insert((kind.to_owned(), key.to_owned()), content);
        }
        // The server lets guests in unless told otherwise
        expected
            .entry((GUEST_ACCESS.to_owned(), String::new()))
            .or_insert_with(|| json!({ "guest_access": "forbidden" }));
        expected
    }

    /// The state to send to this space so that it has what `expected` says
    fn missing(&self, expected: &BTreeMap<StateKey, Value>) -> Vec<(StateKey, Value)> {
        let mut missing: Vec<_> = expected
            .iter()
            .filter(|((kind, key), content)| self.content(kind, key) != Some(content))
            .map(|(key, content)| (key.clone(), content.clone()))
            .collect();
        // Taken out of the old space since an earlier attempt
        for event in &self.0 {
            let (Some(kind), Some(key)) = (text(event, "type"), text(event, "state_key")) else {
                continue;
            };
            let server_made = [
                JOIN_RULES,
                GUEST_ACCESS,
                "m.room.history_visibility",
                "m.room.encryption",
                "m.room.server_acl",
            ];
            let state_key = (kind.to_owned(), key.to_owned());
            if is_essential(kind)
                && !server_made.contains(&kind)
                && !expected.contains_key(&state_key)
                && event.get("content").is_some_and(|c| !is_empty(c))
            {
                missing.push((state_key, json!({})));
            }
        }
        missing
    }

    /// The extra keys of the new space's `m.room.create`
    fn creation_content(&self, id: &RoomId, creators: &[String], version: &str) -> Value {
        let mut content = self
            .content(CREATE, "")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        for key in [
            "creator",
            "room_version",
            "predecessor",
            "additional_creators",
        ] {
            content.remove(key);
        }
        let mut predecessor = json!({ "room_id": id });
        if creators_rule(version) {
            if creators.len() > 1 {
                content.insert("additional_creators".into(), json!(creators[1..]));
            }
        } else {
            let last = self
                .0
                .iter()
                .max_by_key(|e| e.get("origin_server_ts").and_then(Value::as_u64))
                .and_then(|event| text(event, "event_id"));
            if let Some(last) = last {
                predecessor["event_id"] = json!(last);
            }
        }
        content.insert("predecessor".into(), predecessor);
        Value::Object(content)
    }

    /// Who creates the new space (`own` first): people nobody could demote stay that way
    fn next_creators(&self, own: &str, version: &str) -> Vec<String> {
        let mut creators = vec![own.to_owned()];
        if creators_rule(version) && creators_rule(self.version()) {
            creators.extend(self.creators().into_iter().filter(|user| user != own));
        }
        creators
    }

    /// The power levels for a space of this version made by `creators`
    fn next_levels(&self, creators: &[String], version: &str) -> Value {
        let without_levels = || {
            let users: Map<String, Value> = self
                .creators()
                .into_iter()
                .map(|user| (user, json!(100)))
                .collect();
            json!({ "users": users, "state_default": 0 })
        };
        let mut levels = self
            .content(POWER_LEVELS, "")
            .cloned()
            .unwrap_or_else(without_levels);
        let map = levels.as_object_mut().expect("contents are objects");
        // Newer versions only accept numbers, and only real user ids
        map.retain(|_, value| {
            if let Some(entries) = value.as_object_mut() {
                entries
                    .retain(|_, value| level(value).map(|number| *value = json!(number)).is_some());
                return true;
            }
            level(value).map(|number| *value = json!(number)).is_some()
        });
        let users = map.entry("users").or_insert_with(|| json!({}));
        let Some(users) = users.as_object_mut() else {
            return levels;
        };
        users.retain(|user, _| <&UserId>::try_from(user.as_str()).is_ok());
        if creators_rule(version) {
            // Creators stand above the levels and may not be listed in them
            users.retain(|user, _| !creators.contains(user));
        } else if creators_rule(self.version()) {
            for user in self.creators() {
                users.insert(user, json!(100));
            }
        } else if let Some(own) = creators.first() {
            users.insert(own.clone(), json!(self.user_level(own)));
        }
        levels
    }
}

/// The same levels with `own` allowed to do everything, for filling the new space
fn with_full_rights(levels: &Value, own: &str) -> Value {
    let mut levels = levels.clone();
    let needed = levels
        .as_object()
        .into_iter()
        .flatten()
        .flat_map(|(key, value)| match value.as_object() {
            Some(events) if key == "events" => events.values().filter_map(level).collect(),
            Some(_) => Vec::new(),
            None => level(value).into_iter().collect::<Vec<_>>(),
        })
        .max()
        .unwrap_or(0)
        .max(100);
    let has = levels.pointer("/users").and_then(|u| level(u.get(own)?));
    if has.is_none_or(|has| has < needed) {
        levels["users"][own] = json!(needed);
    }
    levels
}

/// The `order`s that keep rooms in place. Rooms without one are sorted by when they were added,
/// which a new space can't know, so they get one after the rooms that have theirs.
fn kept_orders(links: &[(&str, Option<&str>)]) -> HashMap<String, String> {
    let given: Vec<&str> = links.iter().filter_map(|(_, order)| *order).collect();
    let distinct = given.windows(2).all(|pair| pair[0] != pair[1]);
    if distinct && links.len() - given.len() < 2 {
        return HashMap::new();
    }
    let width = (links.len() * 10).to_string().len().max(4);
    let last = given.last().copied().unwrap_or_default();
    let keeps_given = distinct && is_valid_space_order(&format!("{last}{:0width$}", 0));
    let (prefix, renumbered) = if keeps_given {
        (last, &links[given.len()..])
    } else {
        ("", links)
    };
    renumbered
        .iter()
        .enumerate()
        .map(|(i, (id, _))| {
            (
                (*id).to_owned(),
                format!("{prefix}{:0width$}", (i + 1) * 10),
            )
        })
        .collect()
}

/// The join rule with the new space's members let in as well
fn widened_join_rule(rule: &Value, old: &str, new: &str) -> Option<Value> {
    let mut rule = rule.clone();
    let allow = rule.get_mut("allow")?.as_array_mut()?;
    let names = |entry: &Value, id: &str| text(entry, "room_id") == Some(id);
    if allow.iter().any(|entry| names(entry, new)) {
        return None;
    }
    let mut entry = allow.iter().find(|entry| names(entry, old))?.clone();
    entry["room_id"] = json!(new);
    allow.push(entry);
    Some(rule)
}

/// A space link for a room that only exists on `server` so far
fn link_through(link: &Value, server: &str) -> Value {
    let mut link = link.clone();
    let mut via = vec![json!(server)];
    via.extend(
        link.get("via")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|v| v.as_str() != Some(server))
            .cloned(),
    );
    link["via"] = json!(via);
    link
}

/// Gives the new space what `content` keeps under the old one's id
fn moved_key(content: &mut Map<String, Value>, old: &str, new: &str) -> bool {
    let Some(moved) = content.remove(old) else {
        return false;
    };
    match (content.get_mut(new).and_then(Value::as_object_mut), moved) {
        (Some(existing), Value::Object(moved)) => {
            for (key, value) in moved {
                existing.entry(key).or_insert(value);
            }
        }
        (_, moved) => {
            content.entry(new.to_owned()).or_insert(moved);
        }
    }
    true
}

/// Whether trying again can't help
fn is_refusal(error: &Error) -> bool {
    matches!(error, Error::Matrix { errcode, .. } if [
        "M_FORBIDDEN", "M_NOT_FOUND", "M_BAD_JSON", "M_BAD_STATE", "M_BAD_ALIAS", "M_INVALID_PARAM",
        "M_TOO_LARGE", "M_ROOM_IN_USE", "M_EXCLUSIVE",
    ].contains(&errcode.as_str()))
}

fn forbidden(message: &str) -> Error {
    Error::Matrix {
        errcode: "M_FORBIDDEN".into(),
        message: message.into(),
    }
}

fn once(timeout: Duration) -> RequestConfig {
    RequestConfig::new().disable_retry().timeout(timeout)
}

/// How long to wait before sending a request again, if that can help: while the server asks to
/// slow down, which the SDK doesn't do on the web, and with `repeat` also after a lost connection
fn retry_delay(error: &HttpError, repeat: bool, tries: u32) -> Option<Duration> {
    let wait = match error.client_api_error_kind() {
        Some(ErrorKind::LimitExceeded(limit)) => match limit.retry_after {
            Some(RetryAfter::Delay(delay)) => delay,
            _ => Duration::from_secs(5),
        },
        None if repeat && matches!(error, HttpError::Reqwest(_)) && tries < 4 => {
            Duration::from_secs(2)
        }
        _ => return None,
    };
    (tries < MAX_TRIES).then(|| wait.clamp(Duration::from_millis(100), MAX_WAIT))
}

/// Sends a request until it gets through. `repeat` is only for what may happen twice.
async fn patiently<T, F>(repeat: bool, send: impl Fn() -> F) -> Result<T>
where
    F: Future<Output = std::result::Result<T, HttpError>>,
{
    let mut tries = 1;
    loop {
        let error = match send().await {
            Ok(value) => return Ok(value),
            Err(error) => error,
        };
        let Some(wait) = retry_delay(&error, repeat, tries) else {
            return Err(error.into());
        };
        tries += 1;
        sleep(wait).await;
    }
}

fn raw_json<T>(content: &Value) -> Result<Raw<T>> {
    Ok(Raw::new(content)
        .map_err(|e| Error::Sdk(e.to_string()))?
        .cast_unchecked())
}

async fn name_of(room: &Room) -> String {
    room_display_name(room)
        .await
        .unwrap_or_else(|| room.room_id().to_string())
}

/// An upgrade this device is carrying out, as the old space's state says to everyone else
struct Claim<'a> {
    old: &'a RoomId,
    attempt: String,
    copy: Option<OwnedRoomId>,
    /// This attempt made the copy, rather than finding an earlier one's
    made_copy: bool,
    renewed: u64,
}

impl Claim<'_> {
    fn content(&self, running: bool) -> Value {
        let mut content = json!({});
        if running {
            content["attempt"] = json!(self.attempt);
        }
        if let Some(copy) = &self.copy {
            content["roomId"] = json!(copy);
        }
        content
    }
}

/// The upgrade attempts this device wrote to the store. A call stopped between remembering its
/// attempt and sending it to the server leaves the previous attempt in the space's state and the
/// new one pending, so both still belong to this device.
#[derive(Debug, Default, Deserialize, Serialize)]
struct AttemptRecord {
    /// The attempt that was in the space's state when the last claim started
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confirmed: Option<String>,
    /// The attempt being sent; it may or may not have reached the space yet
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<String>,
}

impl AttemptRecord {
    fn parse(bytes: &[u8]) -> Self {
        let Ok(text) = std::str::from_utf8(bytes) else {
            return Self::default();
        };
        if text.is_empty() {
            return Self::default();
        }
        serde_json::from_str(text).unwrap_or_else(|_| Self {
            confirmed: Some(text.to_owned()),
            pending: None,
        })
    }

    fn owns(&self, attempt: &str) -> bool {
        self.confirmed.as_deref() == Some(attempt) || self.pending.as_deref() == Some(attempt)
    }

    fn for_claim(&self, server: Option<&str>, pending: String) -> Self {
        Self {
            confirmed: server
                .filter(|attempt| self.owns(attempt))
                .map(ToOwned::to_owned),
            pending: Some(pending),
        }
    }
}

/// Whether another admin or device is upgrading the space, judging by `record` of this device's
/// attempts.
fn runs_elsewhere_at(state: &SpaceState, record: &AttemptRecord, now: u64) -> bool {
    let existing = state.event(UPGRADE_EVENT, "");
    let attempt = existing.and_then(|event| text(event.get("content")?, "attempt"));
    let Some(attempt) = attempt else { return false };
    if record.owns(attempt) {
        return false;
    }
    let started = existing
        .and_then(|event| event.get("origin_server_ts")?.as_u64())
        .unwrap_or(0);
    now.abs_diff(started) < CLAIM_MS
}

impl MudrixClient {
    fn note_copy(&self, copy: &RoomId, old: Option<&RoomId>) {
        let mut upgrades = self.space_upgrades.lock().unwrap();
        upgrades
            .copies
            .insert(copy.to_owned(), old.map(ToOwned::to_owned));
    }

    /// Makes the space lists look again
    fn spaces_changed(&self) {
        self.joined_here.changes.send_modify(|n| *n += 1);
    }

    pub(crate) async fn space_replacements(&self) -> Replacements {
        let own = self.user_id();
        let mut spaces = Vec::new();
        for room in self.sdk().joined_space_rooms() {
            let copy_of = crate::spaces::state_events_json(&room, UPGRADE_EVENT.into())
                .await
                .iter()
                .filter(|event| text(event, "sender") == own.as_deref())
                .find_map(|event| OwnedRoomId::try_from(text(event.get("content")?, "from")?).ok());
            let known = self
                .space_upgrades
                .lock()
                .unwrap()
                .copies
                .get(room.room_id())
                .cloned();
            let copy_of = known.unwrap_or(copy_of);
            spaces.push(UpgradedSpace {
                id: room.room_id().to_owned(),
                successor: room.successor_room().map(|r| r.room_id),
                predecessor: room.predecessor_room().map(|r| r.room_id),
                copy_of,
            });
        }
        let running = self.space_upgrades.lock().unwrap().running.clone();
        replacements(&spaces, &running)
    }

    /// The joined spaces, without upgraded ones whose replacement is joined
    pub(crate) async fn current_spaces(&self) -> (Vec<Room>, Replacements) {
        let replacements = self.space_replacements().await;
        let mut spaces = self.sdk().joined_space_rooms();
        spaces.retain(|room| replacements.lists(room.room_id()));
        (spaces, replacements)
    }

    async fn space_state(&self, id: &RoomId) -> Result<SpaceState> {
        Ok(SpaceState(self.room_state(id.as_str()).await?))
    }

    fn own_id(&self) -> Result<String> {
        self.user_id().ok_or(Error::NotSignedIn)
    }

    async fn put_state(&self, room: &RoomId, kind: &str, key: &str, content: &Value) -> Result<()> {
        let request = send_state_event::v3::Request::new_raw(
            room.to_owned(),
            kind.into(),
            key.to_owned(),
            raw_json(content)?,
        );
        patiently(true, || async {
            self.sdk()
                .send(request.clone())
                .with_request_config(once(REQUEST_TIMEOUT))
                .await
        })
        .await?;
        Ok(())
    }

    /// What a space's settings say about upgrading it, read from the server.
    pub async fn space_upgrade_info(&self, space_id: &str) -> Result<SpaceUpgradeInfo> {
        let own = self.own_id()?;
        let room = self.room(space_id)?;
        let id = room.room_id();
        let state = self.space_state(id).await?;
        let shown = self.space_replacements().await.state(id);
        let mut versions = Vec::new();
        let mut out_of_reach = Vec::new();
        if room.is_space() && state.successor().is_none() && state.can_be_upgraded_by(&own) {
            let server = self.server_capabilities().await?;
            versions = newer_versions(
                state.version(),
                &server.default_room_version,
                &server.room_versions,
            );
            if !versions.is_empty() {
                out_of_reach = self.out_of_reach(id).await;
            }
        }
        let mut to_invite = 0;
        if let Some(old) = self.upgraded_from(&room) {
            if state.can_invite(&own) {
                if let Ok(old) = self.space_state(&old).await {
                    to_invite = state.missing_members(&old, &own).len() as u32;
                }
            }
        }
        let others = state.members(&["join"]);
        Ok(SpaceUpgradeInfo {
            version: state.version().to_owned(),
            versions,
            state: shown,
            out_of_reach,
            members: others.iter().filter(|user| **user != own).count() as u32,
            to_invite,
        })
    }

    /// The joined space this one is the replacement of
    fn upgraded_from(&self, new: &Room) -> Option<OwnedRoomId> {
        let old = self.sdk().get_room(&new.predecessor_room()?.room_id)?;
        let successor = old.successor_room()?.room_id;
        (old.state() == RoomState::Joined && successor == new.room_id())
            .then(|| old.room_id().to_owned())
    }

    /// Spaces that list this one
    async fn parents_of(&self, id: &RoomId) -> Vec<Room> {
        let mut parents = Vec::new();
        for space in self.sdk().joined_space_rooms() {
            if space.room_id() != id
                && !space.is_tombstoned()
                && child_links(&space).await.iter().any(|l| l.room_id == *id)
            {
                parents.push(space);
            }
        }
        parents
    }

    /// The rooms only members of this space can join: the joined ones, and the names of others
    async fn rooms_for_members(&self, id: &RoomId) -> (Vec<Room>, Vec<String>) {
        let allows = |rule: &JoinRuleSummary| match rule {
            JoinRuleSummary::Restricted(r) | JoinRuleSummary::KnockRestricted(r) => {
                r.allowed_room_ids.iter().any(|allowed| allowed == id)
            }
            _ => false,
        };
        let mut rooms: Vec<Room> = self
            .sdk()
            .joined_rooms()
            .into_iter()
            .filter(|room| room.room_id() != id && !room.is_tombstoned())
            .filter(|room| room.join_rule().is_some_and(|rule| allows(&rule.into())))
            .collect();
        let mut others = Vec::new();
        // The server also knows the rooms the user isn't in
        let chunks = self.hierarchy_chunks(id, 2).await.unwrap_or_default();
        for summary in chunks.into_iter().map(|chunk| chunk.summary) {
            if !allows(&summary.join_rule) || summary.room_id == id {
                continue;
            }
            let room = self.sdk().get_room(&summary.room_id);
            match room.filter(|room| room.state() == RoomState::Joined) {
                Some(room) => {
                    if !rooms.iter().any(|known| known.room_id() == room.room_id()) {
                        rooms.push(room);
                    }
                }
                None => others.push(summary.name.unwrap_or_else(|| summary.room_id.to_string())),
            }
        }
        (rooms, others)
    }

    async fn out_of_reach(&self, id: &RoomId) -> Vec<String> {
        let (rooms, mut names) = self.rooms_for_members(id).await;
        let parents = self.parents_of(id).await;
        let changes = rooms.iter().map(|room| (room, JOIN_RULES));
        for (room, kind) in changes.chain(parents.iter().map(|room| (room, SPACE_CHILD))) {
            let allowed = self.can_send_state(room.room_id().as_str(), kind).await;
            if !allowed.unwrap_or(false) {
                names.push(name_of(room).await);
            }
        }
        names.sort();
        names.dedup();
        names
    }

    /// Replaces a space with one of a newer room version (the recommended one by default) and
    /// moves everything over; its members have to join it themselves. Called again after it
    /// stopped half-way, with either space, it continues.
    pub async fn upgrade_space(
        &self,
        space_id: &str,
        version: Option<&str>,
    ) -> Result<SpaceUpgrade> {
        let own = self.own_id()?;
        let room = self.room(space_id)?;
        if !room.is_space() || room.state() != RoomState::Joined {
            return Err(Error::UnknownRoom(space_id.to_owned()));
        }
        let mut old = room.room_id().to_owned();
        let mut state = self.space_state(&old).await?;
        if let Some(from) = copied_from(&state, &own) {
            state = self.space_state(&from).await?;
            old = from;
        }

        if !self
            .space_upgrades
            .lock()
            .unwrap()
            .running
            .insert(old.clone())
        {
            return Err(Error::SpaceUpgradeRunning);
        }
        let _running = Running {
            client: self,
            space: old.clone(),
        };
        self.spaces_changed();

        if let Some(new) = state.successor() {
            // Only whoever made the switch has something left to do
            let from = match self.space_state(&new).await {
                Ok(copied) => copied_from(&copied, &own),
                Err(error) if is_refusal(&error) => None,
                Err(error) => return Err(error),
            };
            if from.as_ref() != Some(&old) {
                return Err(Error::SpaceAlreadyUpgraded);
            }
            return Ok(self.finish_upgrade(&old, &new, Vec::new()).await);
        }
        if !state.can_be_upgraded_by(&own) {
            return Err(forbidden("you can't upgrade this space"));
        }

        let mut claim = self.claim_upgrade(&old, &state).await?;
        let mut not_moved = Vec::new();
        let switched = self
            .switch_space(&mut claim, state, version, &own, &mut not_moved)
            .await;
        let new = match switched {
            Ok(new) => new,
            Err(error) => {
                self.drop_claim(&claim, &error, &own).await;
                return Err(error);
            }
        };
        Ok(self.finish_upgrade(&old, &new, not_moved).await)
    }

    async fn attempt_record(&self, old: &RoomId) -> AttemptRecord {
        let store_key = format!("{ATTEMPT_STORE_KEY}{old}");
        let stored = self
            .sdk()
            .state_store()
            .get_custom_value(store_key.as_bytes())
            .await;
        stored
            .ok()
            .flatten()
            .map_or_else(AttemptRecord::default, |bytes| AttemptRecord::parse(&bytes))
    }

    /// Whether another admin or device is upgrading the space. An upgrade of this device that the
    /// app was closed on can go on right away.
    async fn runs_elsewhere(&self, old: &RoomId, state: &SpaceState) -> bool {
        let record = self.attempt_record(old).await;
        runs_elsewhere_at(state, &record, now_ms())
    }

    /// Tells other admins, and this user's other devices, that the upgrade is being done
    async fn claim_upgrade<'a>(&self, old: &'a RoomId, state: &SpaceState) -> Result<Claim<'a>> {
        let previous = self.attempt_record(old).await;
        let now = now_ms();
        if runs_elsewhere_at(state, &previous, now) {
            return Err(Error::SpaceUpgradeRunning);
        }
        let content = state.content(UPGRADE_EVENT, "");
        let attempt = random_uuid()?;
        let record = previous.for_claim(
            content.and_then(|content| text(content, "attempt")),
            attempt.clone(),
        );
        let claim = Claim {
            old,
            attempt,
            copy: content
                .and_then(|content| text(content, "roomId"))
                .and_then(|id| OwnedRoomId::try_from(id).ok()),
            made_copy: false,
            renewed: now,
        };
        let store = self.sdk().state_store();
        let store_key = format!("{ATTEMPT_STORE_KEY}{old}");
        let remembered =
            serde_json::to_vec(&record).map_err(|error| Error::Sdk(error.to_string()))?;
        if let Err(error) = store
            .set_custom_value_no_read(store_key.as_bytes(), remembered)
            .await
        {
            tracing::warn!("couldn't remember a space upgrade: {error}");
        }
        self.put_state(old, UPGRADE_EVENT, "", &claim.content(true))
            .await?;
        Ok(claim)
    }

    /// Fails when someone else took the upgrade over in the meantime
    async fn keep_claim(&self, claim: &mut Claim<'_>, renew: bool) -> Result<()> {
        let current = self
            .state_event(claim.old.as_str(), UPGRADE_EVENT, "")
            .await?;
        if current.as_ref().and_then(|c| text(c, "attempt")) != Some(claim.attempt.as_str()) {
            return Err(Error::SpaceUpgradeRunning);
        }
        if renew || now_ms().saturating_sub(claim.renewed) > CLAIM_RENEW_MS {
            self.put_state(claim.old, UPGRADE_EVENT, "", &claim.content(true))
                .await?;
            claim.renewed = now_ms();
        }
        Ok(())
    }

    /// After a failure before the switch: lets anyone try again, and leaves the copy when
    /// someone else's upgrade won, so that there is only ever one
    async fn drop_claim(&self, claim: &Claim<'_>, error: &Error, own: &str) {
        let Ok(state) = self.space_state(claim.old).await else {
            return;
        };
        let holder = state.event(UPGRADE_EVENT, "");
        let attempt = holder.and_then(|event| text(event.get("content")?, "attempt"));
        if attempt == Some(claim.attempt.as_str()) && state.successor().is_none() {
            let _ = self
                .put_state(claim.old, UPGRADE_EVENT, "", &claim.content(false))
                .await;
            return;
        }
        // Another device of the same user may have taken over a copy found here
        let by_other = holder.and_then(|event| text(event, "sender")) != Some(own);
        let lost = matches!(
            error,
            Error::SpaceAlreadyUpgraded | Error::SpaceUpgradeRunning
        ) && (by_other || claim.made_copy);
        let used = holder.and_then(|event| text(event.get("content")?, "roomId"));
        if let Some(copy) = claim.copy.as_ref().filter(|_| lost) {
            if state.successor().as_ref() != Some(copy) && used != Some(copy.as_str()) {
                if let Err(error) = self.leave_copy(copy).await {
                    tracing::warn!("couldn't leave the unused copy of a space: {error}");
                }
            }
        }
    }

    /// Leaves a copy, which sync may not have brought yet
    async fn leave_copy(&self, copy: &RoomId) -> Result<()> {
        let request = leave_room::v3::Request::new(copy.to_owned());
        patiently(true, || async { self.sdk().send(request.clone()).await }).await?;
        self.note_copy(copy, None);
        Ok(())
    }

    /// The unfinished copies of a space this user made, `known` first
    async fn copies_of(&self, old: &RoomId, known: Option<&RoomId>, own: &str) -> Vec<OwnedRoomId> {
        let mut candidates: Vec<OwnedRoomId> = known.map(ToOwned::to_owned).into_iter().collect();
        let synced = self.sdk().joined_space_rooms();
        candidates.extend(
            synced
                .iter()
                .filter(|room| room.predecessor_room().is_some_and(|r| r.room_id == old))
                .map(|room| room.room_id().to_owned()),
        );
        // Made a moment ago, so sync hasn't brought it yet
        let joined = self.joined_on_server().await.unwrap_or_default();
        candidates.extend(
            joined
                .into_iter()
                .filter(|id| {
                    let room = self.sdk().get_room(id);
                    room.is_none_or(|room| room.create_content().is_none())
                })
                .take(MAX_UNSYNCED),
        );
        let mut copies = Vec::new();
        for id in candidates {
            if copies.contains(&id) {
                continue;
            }
            let Ok(state) = self.space_state(&id).await else {
                continue;
            };
            let created = state.event(CREATE, "").and_then(|e| text(e, "sender")) == Some(own);
            let joined = state.members(&["join"]).iter().any(|user| *user == *own);
            if created
                && joined
                && state.successor().is_none()
                && copied_from(&state, own).as_deref() == Some(old)
            {
                copies.push(id);
            }
        }
        copies
    }

    async fn find_copy(&self, claim: &Claim<'_>, own: &str) -> Option<OwnedRoomId> {
        let copies = self.copies_of(claim.old, claim.copy.as_deref(), own).await;
        copies.into_iter().next()
    }

    async fn create_copy(
        &self,
        old: &RoomId,
        state: &SpaceState,
        version: Option<&str>,
        own: &str,
    ) -> Result<OwnedRoomId> {
        let server = self.server_capabilities().await?;
        let versions = newer_versions(
            state.version(),
            &server.default_room_version,
            &server.room_versions,
        );
        let target = versions
            .iter()
            .find(|v| match version {
                Some(version) => v.version == version,
                None => v.recommended,
            })
            .ok_or_else(|| Error::UnsupportedByServer("a newer version of this space".into()))?;
        let creators = state.next_creators(own, &target.version);
        let levels = state.next_levels(&creators, &target.version);
        let levels = if target.permanent_owner {
            levels
        } else {
            with_full_rights(&levels, own)
        };
        let mut initial_state = vec![raw_json(&json!({
            "type": UPGRADE_EVENT, "state_key": "", "content": { "from": old },
        }))?];
        for ((kind, key), content) in state.expected() {
            if is_essential(&kind) {
                initial_state.push(raw_json(
                    &json!({ "type": kind, "state_key": key, "content": content }),
                )?);
            }
        }
        let mut request = create_room::Request::new();
        request.preset = Some(create_room::RoomPreset::PrivateChat);
        request.room_version = Some(
            RoomVersionId::try_from(target.version.as_str())
                .map_err(|e| Error::InvalidId(e.to_string()))?,
        );
        request.creation_content = Some(raw_json(&state.creation_content(
            old,
            &creators,
            &target.version,
        ))?);
        request.power_level_content_override = Some(raw_json(&levels)?);
        request.initial_state = initial_state;
        let created = patiently(false, || async {
            self.sdk()
                .send(request.clone())
                .with_request_config(once(CREATE_TIMEOUT))
                .await
        })
        .await?;
        Ok(created.room_id)
    }

    /// Makes the new space, fills it, and sends people there; returns its id. Until the last
    /// step, the tombstone, the old space stays as it is.
    async fn switch_space(
        &self,
        claim: &mut Claim<'_>,
        state: SpaceState,
        version: Option<&str>,
        own: &str,
        not_moved: &mut Vec<String>,
    ) -> Result<OwnedRoomId> {
        let old = claim.old;
        let new = match self.find_copy(claim, own).await {
            Some(copy) => copy,
            None => {
                claim.copy = None;
                claim.made_copy = true;
                match self.create_copy(old, &state, version, own).await {
                    Ok(id) => id,
                    Err(error) if is_refusal(&error) => return Err(error),
                    // The answer got lost, but the space may be there
                    Err(error) => self.wait_for_copy(claim, own).await.ok_or(error)?,
                }
            }
        };
        claim.copy = Some(new.clone());
        self.note_copy(&new, Some(old));
        self.remember_join(&new, Default::default()).await;
        self.keep_claim(claim, true).await?;

        self.fill_copy(claim, &new, not_moved).await?;
        self.copy_bans(old, &new, not_moved).await?;
        self.let_members_in(old, &new).await?;

        let old_state = self.fill_copy(claim, &new, not_moved).await?;
        let new_state = self.space_state(&new).await?;
        let creators = old_state.next_creators(own, new_state.version());
        let levels = old_state.next_levels(&creators, new_state.version());
        if new_state.content(POWER_LEVELS, "") != Some(&levels) {
            self.put_state(&new, POWER_LEVELS, "", &levels).await?;
        }

        let sent = self.close_space(claim, &new).await;
        let now = self.space_state(old).await;
        match (sent, now) {
            (Ok(()), Err(_)) => {}
            (Err(error), Err(_)) => return Err(error),
            (sent, Ok(now)) => match now.successor() {
                Some(successor) if successor == new => {
                    self.copy_last_changes(&old_state, &now, &new).await;
                }
                Some(_) => return Err(Error::SpaceAlreadyUpgraded),
                None => {
                    sent?;
                    return Err(Error::Sdk("the old space wasn't closed".into()));
                }
            },
        }
        Ok(new)
    }

    /// Sends people from the old space to the new one
    async fn close_space(&self, claim: &mut Claim<'_>, new: &RoomId) -> Result<()> {
        let request = send_state_event::v3::Request::new_raw(
            claim.old.to_owned(),
            TOMBSTONE.into(),
            String::new(),
            raw_json(&json!({
                "body": "This space has been replaced",
                "replacement_room": new,
            }))?,
        );
        let mut tries = 1;
        loop {
            // While the server asked to wait, someone else can have taken over or given this up
            self.keep_claim(claim, false).await?;
            let tombstone = self.state_event(claim.old.as_str(), TOMBSTONE, "").await?;
            match tombstone.as_ref().and_then(|t| text(t, "replacement_room")) {
                Some(id) if id == new.as_str() => return Ok(()),
                Some(_) => return Err(Error::SpaceAlreadyUpgraded),
                None => {}
            }
            let sent = self.sdk().send(request.clone());
            let Err(error) = sent.with_request_config(once(REQUEST_TIMEOUT)).await else {
                return Ok(());
            };
            let Some(wait) = retry_delay(&error, true, tries) else {
                return Err(error.into());
            };
            tries += 1;
            sleep(wait).await;
        }
    }

    async fn wait_for_copy(&self, claim: &Claim<'_>, own: &str) -> Option<OwnedRoomId> {
        let found = async {
            loop {
                if let Some(copy) = self.find_copy(claim, own).await {
                    break copy;
                }
                sleep(Duration::from_secs(1)).await;
            }
        };
        matrix_sdk::timeout::timeout(found, SYNC_WAIT).await.ok()
    }

    /// Makes the copy the same as the old space; returns the old space's state it matches.
    async fn fill_copy(
        &self,
        claim: &mut Claim<'_>,
        new: &RoomId,
        not_moved: &mut Vec<String>,
    ) -> Result<SpaceState> {
        let mut sent: HashMap<StateKey, Value> = HashMap::new();
        for _ in 0..MAX_PASSES {
            self.keep_claim(claim, false).await?;
            let old_state = self.space_state(claim.old).await?;
            match old_state.successor() {
                Some(successor) if successor != *new => return Err(Error::SpaceAlreadyUpgraded),
                _ => {}
            }
            let mut missing = self.space_state(new).await?.missing(&old_state.expected());
            missing.retain(|(key, content)| {
                sent.get(key) != Some(content) && !not_moved.contains(&key.0)
            });
            if missing.is_empty() {
                return Ok(old_state);
            }
            let mut puts = stream::iter(missing)
                .map(|(key, content)| async move {
                    let result = self.put_state(new, &key.0, &key.1, &content).await;
                    (key, content, result)
                })
                .buffer_unordered(CONCURRENT);
            while let Some((key, content, result)) = puts.next().await {
                match result {
                    Ok(()) => {
                        sent.insert(key, content);
                    }
                    Err(error) if is_refusal(&error) && !is_essential(&key.0) => {
                        tracing::warn!("couldn't copy {} to the new space: {error}", key.0);
                        if !not_moved.contains(&key.0) {
                            not_moved.push(key.0);
                        }
                    }
                    Err(error) => return Err(error),
                }
            }
        }
        Err(Error::Sdk("the space keeps changing".into()))
    }

    /// What changed in the old space between the last look and the tombstone
    async fn copy_last_changes(&self, seen: &SpaceState, now: &SpaceState, new: &RoomId) {
        let (seen, now) = (seen.expected(), now.expected());
        let removed = seen
            .keys()
            .filter(|key| !now.contains_key(*key))
            .map(|key| (key, json!({})));
        let changed = now
            .iter()
            .filter(|(key, content)| seen.get(*key) != Some(content))
            .map(|(key, content)| (key, content.clone()));
        for ((kind, key), content) in removed.chain(changed) {
            if let Err(error) = self.put_state(new, kind, key, &content).await {
                tracing::warn!("couldn't copy a late change of {kind}: {error}");
            }
        }
    }

    async fn copy_bans(
        &self,
        old: &RoomId,
        new: &RoomId,
        not_moved: &mut Vec<String>,
    ) -> Result<()> {
        let old_state = self.space_state(old).await?;
        let banned = self.space_state(new).await?.members(&["ban"]);
        let missing: Vec<_> = old_state
            .members(&["ban"])
            .into_iter()
            .filter(|user| !banned.contains(user))
            .collect();
        let mut bans = stream::iter(missing)
            .map(|user| {
                let mut request = ban_user::v3::Request::new(new.to_owned(), user.clone());
                request.reason = old_state
                    .content(MEMBER, user.as_str())
                    .and_then(|member| text(member, "reason"))
                    .map(ToOwned::to_owned);
                async move {
                    let result = patiently(true, || async {
                        self.sdk()
                            .send(request.clone())
                            .with_request_config(once(REQUEST_TIMEOUT))
                            .await
                    })
                    .await;
                    (user, result)
                }
            })
            .buffer_unordered(CONCURRENT);
        while let Some((user, result)) = bans.next().await {
            match result {
                Ok(_) => {}
                Err(error) if is_refusal(&error) => not_moved.push(user.to_string()),
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    /// Lets the new space's members into the rooms that are for the old one's. Returns the names
    /// of those this user can't change.
    async fn let_members_in(&self, old: &RoomId, new: &RoomId) -> Result<Vec<String>> {
        let (rooms, mut unchanged) = self.rooms_for_members(old).await;
        let mut widened = stream::iter(rooms.into_iter().filter(|room| room.room_id() != new))
            .map(|room| async move {
                let id = room.room_id();
                let result = async {
                    let rule = self.state_event(id.as_str(), JOIN_RULES, "").await?;
                    let rule = rule.and_then(|r| widened_join_rule(&r, old.as_str(), new.as_str()));
                    match rule {
                        Some(rule) => self.put_state(id, JOIN_RULES, "", &rule).await,
                        None => Ok(()),
                    }
                }
                .await;
                match result {
                    Ok(()) => Ok(None),
                    Err(error) if is_refusal(&error) => Ok(Some(name_of(&room).await)),
                    Err(error) => Err(error),
                }
            })
            .buffer_unordered(CONCURRENT);
        while let Some(result) = widened.next().await {
            unchanged.extend(result?);
        }
        Ok(unchanged)
    }

    /// Everything after the switch. The new space keeps its mark while the connection fails.
    async fn finish_upgrade(
        &self,
        old: &RoomId,
        new: &RoomId,
        mut not_moved: Vec<String>,
    ) -> SpaceUpgrade {
        let mut finished = true;
        let mut out_of_reach = Vec::new();
        let steps = [
            self.let_members_in(old, new).await,
            self.move_in_parents(old, new).await,
            self.move_in_children(old, new).await,
        ];
        for step in steps {
            match step {
                Ok(names) => out_of_reach.extend(names),
                Err(error) => {
                    tracing::warn!("couldn't finish upgrading a space: {error}");
                    finished = false;
                }
            }
        }
        match self.move_addresses(old, new).await {
            Ok(addresses) => not_moved.extend(addresses),
            Err(error) => {
                tracing::warn!("couldn't move a space's addresses: {error}");
                finished = false;
            }
        }
        if finished {
            match self.put_state(new, UPGRADE_EVENT, "", &json!({})).await {
                Ok(()) => self.note_copy(new, None),
                Err(_) => finished = false,
            }
        }
        out_of_reach.sort();
        out_of_reach.dedup();
        self.wait_for_space(new).await;
        let own = self.user_id().unwrap_or_default();
        // An attempt whose answer never came can have left another copy
        for copy in self.copies_of(old, None, &own).await {
            if copy != new {
                if let Err(error) = self.leave_copy(&copy).await {
                    tracing::warn!("couldn't leave a spare copy of a space: {error}");
                }
            }
        }
        let to_invite = match (self.space_state(old).await, self.space_state(new).await) {
            (Ok(old), Ok(new)) if new.can_invite(&own) => new.missing_members(&old, &own).len(),
            _ => 0,
        };
        SpaceUpgrade {
            room_id: new.to_string(),
            out_of_reach,
            not_moved,
            finished,
            to_invite: to_invite as u32,
        }
    }

    fn own_server(&self) -> String {
        self.sdk()
            .user_id()
            .map(|user| user.server_name().to_string())
            .unwrap_or_default()
    }

    /// Puts the new space in the old one's place in the spaces around it
    async fn move_in_parents(&self, old: &RoomId, new: &RoomId) -> Result<Vec<String>> {
        let server = self.own_server();
        let mut unchanged = Vec::new();
        for parent in self.parents_of(old).await {
            let id = parent.room_id();
            let moved = async {
                let link = self
                    .state_event(id.as_str(), SPACE_CHILD, old.as_str())
                    .await?;
                let Some(link) = link else { return Ok(()) };
                let there = self
                    .state_event(id.as_str(), SPACE_CHILD, new.as_str())
                    .await?;
                if there.is_none_or(|link| link.get("via").is_none()) {
                    let link = link_through(&link, &server);
                    self.put_state(id, SPACE_CHILD, new.as_str(), &link).await?;
                }
                self.put_state(id, SPACE_CHILD, old.as_str(), &json!({}))
                    .await
            }
            .await;
            match moved {
                Ok(()) => {}
                Err(error) if is_refusal(&error) => unchanged.push(name_of(&parent).await),
                Err(error) => return Err(error),
            }
        }
        Ok(unchanged)
    }

    /// Makes the new space the parent its rooms name. The space's own list is what counts, so a
    /// room that can't be changed still shows in the new space.
    async fn move_in_children(&self, old: &RoomId, new: &RoomId) -> Result<Vec<String>> {
        let server = &self.own_server();
        let rooms = self.sdk().joined_rooms();
        let mut moved = stream::iter(rooms.into_iter().filter(|r| r.room_id() != new))
            .map(|room| async move {
                let id = room.room_id();
                let parents = crate::spaces::state_events_json(&room, SPACE_PARENT.into()).await;
                let Some(link) = parents
                    .iter()
                    .find(|event| text(event, "state_key") == Some(old.as_str()))
                    .and_then(|event| event.get("content").filter(|c| !is_empty(c)))
                else {
                    return Ok(());
                };
                let link = link_through(link, server);
                self.put_state(id, SPACE_PARENT, new.as_str(), &link)
                    .await?;
                self.put_state(id, SPACE_PARENT, old.as_str(), &json!({}))
                    .await
            })
            .buffer_unordered(CONCURRENT);
        while let Some(result) = moved.next().await {
            match result {
                Err(error) if !is_refusal(&error) => return Err(error),
                _ => {}
            }
        }
        Ok(Vec::new())
    }

    async fn alias_target(&self, address: &str) -> Result<Option<String>> {
        match self.resolve_alias(address).await {
            Ok(resolved) => Ok(Some(resolved.room_id)),
            Err(error) if is_refusal(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Points the old space's addresses at the new one and lists it in the directory instead.
    /// Returns the addresses that couldn't be moved.
    async fn move_addresses(&self, old: &RoomId, new: &RoomId) -> Result<Vec<String>> {
        let server = self.own_server();
        let published = self
            .state_event(old.as_str(), CANONICAL_ALIAS, "")
            .await?
            .unwrap_or_default();
        let named = text(&published, "alias").into_iter().chain(
            published
                .get("alt_aliases")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        );
        let listed = patiently(true, || async {
            let request = aliases::v3::Request::new(old.to_owned());
            self.sdk().send(request).await
        })
        .await;
        let mut addresses: Vec<String> = match listed {
            Ok(listed) => listed.aliases.iter().map(ToString::to_string).collect(),
            Err(Error::Matrix { .. }) => Vec::new(),
            Err(error) => return Err(error),
        };
        for alias in named {
            if !addresses.iter().any(|a| a == alias) {
                addresses.push(alias.to_owned());
            }
        }
        let mut stuck = Vec::new();
        let mut here = HashSet::new();
        for address in addresses {
            let Ok(alias) = RoomAliasId::parse(&address) else {
                continue;
            };
            let points_at = self.alias_target(&address).await?;
            if points_at.as_deref() == Some(new.as_str()) {
                here.insert(address);
                continue;
            }
            let taken = points_at.as_deref().is_some_and(|id| id != old);
            if taken || alias.server_name().as_str() != server {
                stuck.push(address);
                continue;
            }
            if points_at.is_some() {
                let deleted = patiently(true, || async {
                    self.sdk()
                        .send(delete_alias::v3::Request::new(alias.clone()))
                        .await
                })
                .await;
                match deleted {
                    Ok(_) => {}
                    Err(error) if !is_refusal(&error) => return Err(error),
                    // Deleting it again after a lost answer is refused too
                    Err(_) if self.alias_target(&address).await?.is_none() => {}
                    Err(_) => {
                        stuck.push(address);
                        continue;
                    }
                }
            }
            let point_at = |id: &RoomId| {
                let request = create_alias::v3::Request::new(alias.clone(), id.to_owned());
                async move { patiently(true, || async { self.sdk().send(request.clone()).await }).await }
            };
            if let Err(error) = point_at(new).await {
                match self.alias_target(&address).await? {
                    Some(id) if id == new.as_str() => {}
                    Some(_) => {
                        stuck.push(address);
                        continue;
                    }
                    None => {
                        point_at(old).await.map_err(|_| error)?;
                        stuck.push(address);
                        continue;
                    }
                }
            }
            here.insert(address);
        }

        let main = text(&published, "alias").filter(|alias| here.contains(*alias));
        let others: Vec<&str> = published
            .get("alt_aliases")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|alias| here.contains(*alias))
            .collect();
        if main.is_some() || !others.is_empty() {
            let mut content = json!({ "alt_aliases": others });
            if let Some(main) = main {
                content["alias"] = json!(main);
            }
            match self.put_state(new, CANONICAL_ALIAS, "", &content).await {
                Err(error) if !is_refusal(&error) => return Err(error),
                // The addresses work, and trying again can't make them the published ones
                Err(error) => tracing::warn!("couldn't publish a space's addresses: {error}"),
                Ok(()) => {}
            }
        }
        let was_published = !is_empty(&published);
        if was_published {
            let _ = self.put_state(old, CANONICAL_ALIAS, "", &json!({})).await;
        }

        let listed = self
            .sdk()
            .send(get_room_visibility::v3::Request::new(old.to_owned()))
            .await
            .is_ok_and(|answer| answer.visibility == Visibility::Public);
        if listed {
            for (id, visibility) in [(new, Visibility::Public), (old, Visibility::Private)] {
                let request = set_room_visibility::v3::Request::new(id.to_owned(), visibility);
                if let Err(error) = self.sdk().send(request).await {
                    tracing::warn!("couldn't change the directory for an upgraded space: {error}");
                }
            }
        }
        Ok(stuck)
    }

    async fn wait_for_space(&self, id: &RoomId) {
        let arrived = async {
            while !self
                .sdk()
                .get_room(id)
                .is_some_and(|room| room.state() == RoomState::Joined && room.is_space())
            {
                sleep(SYNC_POLL).await;
            }
        };
        let _ = matrix_sdk::timeout::timeout(arrived, SYNC_WAIT).await;
    }

    /// Invites everyone from the space this one replaced who isn't here yet. Returns how many
    /// couldn't be invited.
    pub async fn invite_from_upgraded_space(&self, space_id: &str) -> Result<u32> {
        let own = self.own_id()?;
        let room = self.room(space_id)?;
        let old = self
            .upgraded_from(&room)
            .ok_or_else(|| Error::InvalidId("this space didn't replace another one".into()))?;
        let (old, new) = (
            self.space_state(&old).await?,
            self.space_state(room.room_id()).await?,
        );
        if !new.can_invite(&own) {
            return Err(forbidden("you can't invite people to this space"));
        }
        let mut invites = stream::iter(new.missing_members(&old, &own))
            .map(|user| {
                let recipient = InvitationRecipient::UserId(InviteUserId::new(user));
                let request = InviteRequest::new(room.room_id().to_owned(), recipient);
                async move {
                    patiently(true, || async {
                        self.sdk()
                            .send(request.clone())
                            .with_request_config(once(REQUEST_TIMEOUT))
                            .await
                    })
                    .await
                }
            })
            .buffer_unordered(CONCURRENT);
        let mut failed = 0;
        while let Some(result) = invites.next().await {
            if let Err(error) = result {
                tracing::warn!("couldn't invite someone to the upgraded space: {error}");
                failed += 1;
            }
        }
        Ok(failed)
    }

    /// Gives up an upgrade that stopped before anyone was sent to the new space, or leaves a copy
    /// that lost to someone else's. Takes either space.
    pub async fn discard_space_upgrade(&self, space_id: &str) -> Result<()> {
        let own = self.own_id()?;
        let id = parse_room_id(space_id)?;
        let state = self.space_state(id).await?;
        let old = copied_from(&state, &own).unwrap_or_else(|| id.to_owned());
        if self.space_upgrades.lock().unwrap().running.contains(&old) {
            return Err(Error::SpaceUpgradeRunning);
        }
        let mut old_state = self.space_state(&old).await?;
        let claimed = old_state
            .event(UPGRADE_EVENT, "")
            .is_some_and(|event| text(event, "sender") == Some(own.as_str()));
        let made = old_state
            .content(UPGRADE_EVENT, "")
            .and_then(|content| text(content, "roomId"))
            .and_then(|id| OwnedRoomId::try_from(id).ok());
        if claimed && old_state.successor().is_none() {
            if self.runs_elsewhere(&old, &old_state).await {
                return Err(Error::SpaceUpgradeRunning);
            }
            // Stops an attempt that is still going on somewhere before its copy is left
            let stopped = made
                .as_ref()
                .map_or(json!({}), |id| json!({ "roomId": id }));
            self.put_state(&old, UPGRADE_EVENT, "", &stopped).await?;
            old_state = self.space_state(&old).await?;
        }
        for copy in self.copies_of(&old, made.as_deref(), &own).await {
            if old_state.successor().as_ref() == Some(&copy) {
                return Err(Error::SpaceAlreadyUpgraded);
            }
            self.leave_copy(&copy).await?;
        }
        if claimed && old_state.successor().is_none() {
            self.put_state(&old, UPGRADE_EVENT, "", &json!({})).await?;
        }
        self.spaces_changed();
        Ok(())
    }

    /// Moves what the user's account has for an upgraded space to the new one: its place in the
    /// space list, its room list sections, its favourite packs, their nickname and how it
    /// notifies.
    pub(crate) async fn carry_over_space(&self, old: OwnedRoomId, new: OwnedRoomId) {
        let (old, new) = (old.as_str(), new.as_str());
        let moved = async {
            self.move_space_order(old, new).await?;
            self.move_sections(old, new).await?;
            for kind in ROOM_KEYED_EVENTS {
                self.move_account_key(kind, kind, "/rooms", old, new)
                    .await?;
            }
            let nicknames = self.account_data(NICKNAME_EVENTS[0]).await?;
            let stored = usize::from(nicknames.is_none_or(|content| is_empty(&content)));
            self.move_account_key(NICKNAME_EVENTS[stored], NICKNAME_EVENTS[0], "", old, new)
                .await?;
            if let Some(mode) = self.room_notification_mode(old).await? {
                self.set_room_notification_mode(new, Some(mode)).await?;
                self.set_room_notification_mode(old, None).await?;
            }
            Ok::<_, Error>(())
        }
        .await;
        if let Err(error) = moved {
            tracing::warn!("couldn't move account data to the upgraded space: {error}");
        }
    }

    /// Moves the old space's entry in `from` (an object, at `pointer`) and saves it as `to`
    async fn move_account_key(
        &self,
        from: &str,
        to: &str,
        pointer: &str,
        old: &str,
        new: &str,
    ) -> Result<()> {
        let Some(mut content) = self.account_data(from).await? else {
            return Ok(());
        };
        let moved = content
            .pointer_mut(pointer)
            .and_then(Value::as_object_mut)
            .is_some_and(|entries| moved_key(entries, old, new));
        if moved {
            self.set_account_data(to, content).await?;
        }
        Ok(())
    }
}

/// The space this one is this user's unfinished copy of
fn copied_from(state: &SpaceState, own: &str) -> Option<OwnedRoomId> {
    let event = state.event(UPGRADE_EVENT, "")?;
    let from = text(event.get("content")?, "from")?;
    (text(event, "sender") == Some(own))
        .then(|| OwnedRoomId::try_from(from).ok())
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(name: &str) -> OwnedRoomId {
        OwnedRoomId::try_from(format!("!{name}:hs")).unwrap()
    }

    fn space(name: &str, successor: Option<&str>, predecessor: Option<&str>) -> UpgradedSpace {
        UpgradedSpace {
            id: id(name),
            successor: successor.map(id),
            predecessor: predecessor.map(id),
            copy_of: None,
        }
    }

    fn copy(name: &str, old: &str) -> UpgradedSpace {
        UpgradedSpace {
            copy_of: Some(id(old)),
            ..space(name, None, Some(old))
        }
    }

    fn resolve(spaces: &[UpgradedSpace]) -> Replacements {
        replacements(spaces, &HashSet::new())
    }

    fn link(name: &str) -> SpaceLink {
        SpaceLink {
            room_id: id(name).to_string(),
            order: None,
            suggested: false,
            timestamp: 0,
            via: vec!["hs".into()],
        }
    }

    fn names(links: &[SpaceLink]) -> Vec<&str> {
        links
            .iter()
            .map(|l| &l.room_id[1..l.room_id.len() - 3])
            .collect()
    }

    #[test]
    fn an_upgraded_space_is_replaced_once_the_new_one_is_joined() {
        let before = resolve(&[space("old", Some("new"), None)]);
        assert!(before.lists(&id("old")));
        assert_eq!(before.state(&id("old")), Some(SpaceUpgradeState::Moved));
        assert_eq!(before.shown("!new:hs"), Some(&id("old")));

        let joined = resolve(&[
            space("old", Some("new"), None),
            space("new", None, Some("old")),
        ]);
        assert!(!joined.lists(&id("old")));
        assert!(joined.states.is_empty());
        assert_eq!(joined.replaced_by(&id("new")), [id("old")]);
    }

    #[test]
    fn repeated_upgrades_lead_to_the_newest_joined_space() {
        let result = resolve(&[
            space("a", Some("b"), None),
            space("b", Some("c"), Some("a")),
            space("c", Some("d"), Some("b")),
        ]);
        assert_eq!(result.replaced[&id("a")], id("c"));
        assert_eq!(result.replaced[&id("b")], id("c"));
        assert!(result.lists(&id("c")));
        assert_eq!(names(&result.shown_links(vec![link("d")])), ["c"]);
        assert_eq!(names(&result.shown_links(vec![link("a")])), ["c"]);
    }

    #[test]
    fn a_tombstone_naming_an_unrelated_space_hides_nothing() {
        for spaces in [
            vec![
                space("old", Some("other"), None),
                space("other", None, None),
            ],
            vec![
                space("old", Some("other"), Some("other")),
                space("other", Some("old"), Some("old")),
            ],
            vec![space("old", Some("old"), Some("old"))],
        ] {
            let result = resolve(&spaces);
            assert!(result.replaced.is_empty() && result.waiting.is_empty());
        }
    }

    #[test]
    fn a_nested_space_keeps_its_place_whichever_id_the_link_has() {
        let waiting = resolve(&[space("old", Some("new"), None)]);
        let links = vec![link("room"), link("new"), link("last")];
        assert_eq!(names(&waiting.shown_links(links)), ["room", "old", "last"]);

        let joined = resolve(&[
            space("old", Some("new"), None),
            space("new", None, Some("old")),
        ]);
        assert_eq!(
            names(&joined.shown_links(vec![link("old"), link("room")])),
            ["new", "room"]
        );
        assert_eq!(
            names(&joined.shown_links(vec![link("old"), link("room"), link("new")])),
            ["room", "new"]
        );
    }

    #[test]
    fn an_unfinished_copy_is_never_a_silent_second_space() {
        let spaces = [space("old", None, None), copy("new", "old")];
        let stopped = resolve(&spaces);
        assert!(stopped.lists(&id("old")) && !stopped.lists(&id("new")));
        assert_eq!(
            stopped.state(&id("old")),
            Some(SpaceUpgradeState::Unfinished)
        );
        let running = replacements(&spaces, &HashSet::from([id("old")]));
        assert!(!running.lists(&id("new")));
        assert_eq!(running.state(&id("old")), Some(SpaceUpgradeState::Running));

        let switched = resolve(&[space("old", Some("new"), None), copy("new", "old")]);
        assert!(!switched.lists(&id("old")));
        assert_eq!(
            switched.state(&id("new")),
            Some(SpaceUpgradeState::Finishing)
        );

        let lost = resolve(&[space("old", Some("theirs"), None), copy("new", "old")]);
        assert!(lost.lists(&id("old")) && lost.lists(&id("new")));
        assert_eq!(lost.state(&id("old")), Some(SpaceUpgradeState::Moved));
        assert_eq!(lost.state(&id("new")), Some(SpaceUpgradeState::Unused));

        // Without the old space there is nothing to continue
        let alone = resolve(&[copy("new", "old")]);
        assert!(alone.lists(&id("new")) && alone.states.is_empty());
    }

    fn event(kind: &str, key: &str, content: Value) -> Value {
        json!({
            "type": kind, "state_key": key, "content": content, "sender": "@own:hs",
            "origin_server_ts": 1, "event_id": "$e",
        })
    }

    fn child(name: &str, order: Option<&str>, added: u64) -> Value {
        let mut content = json!({ "via": ["hs"] });
        if let Some(order) = order {
            content["order"] = json!(order);
        }
        let mut event = event(SPACE_CHILD, name, content);
        event["origin_server_ts"] = json!(added);
        event
    }

    /// The same space as a copy whose rooms were all added at once
    fn copied(old: &SpaceState) -> SpaceState {
        SpaceState(
            old.expected()
                .into_iter()
                .map(|((kind, key), content)| event(&kind, &key, content))
                .collect(),
        )
    }

    fn order_of(state: &SpaceState) -> Vec<&str> {
        state.links().into_iter().map(|(id, _)| id).collect()
    }

    #[test]
    fn rooms_stay_in_their_order() {
        let longest = "x".repeat(50);
        for (first, second) in [(None, None), (Some("m"), Some("n")), (Some("m"), Some("m"))]
            .into_iter()
            .chain([(Some(longest.as_str()), None), (Some("~"), None)])
        {
            let mut events: Vec<_> = (0..700u64)
                .map(|i| child(&format!("!r{}:hs", i * 7919 % 700), None, i))
                .collect();
            events.push(child("!first:hs", first, 800));
            events.push(child("!second:hs", second, 801));
            let old = SpaceState(events);
            let new = copied(&old);
            assert_eq!(order_of(&new), order_of(&old));
            assert!(new
                .links()
                .iter()
                .all(|(_, order)| order.is_some_and(is_valid_space_order)));
            assert!(new.missing(&old.expected()).is_empty());
        }
        // Orders that are enough already aren't touched
        let old = SpaceState(vec![
            child("!b:hs", Some("1"), 1),
            child("!a:hs", Some("2"), 1),
            child("!c:hs", None, 0),
        ]);
        assert!(old.expected()[&(SPACE_CHILD.into(), "!c:hs".into())]
            .get("order")
            .is_none());
    }

    #[test]
    fn everything_but_the_old_rooms_own_state_is_copied() {
        let copied = [
            ("m.room.name", ""),
            ("im.ponies.room_emotes", "herbs"),
            ("io.github.kapsikkum.mudrix.space_banner", ""),
            ("io.github.kapsikkum.mudrix.space_member_roles", "ash:hs"),
            ("chat.mudrix.space_roles", ""),
            ("in.cinny.room.power_level_tags", ""),
            ("org.example.other_app", "x"),
        ];
        let left = [
            (CREATE, ""),
            (MEMBER, "@ash:hs"),
            (POWER_LEVELS, ""),
            (CANONICAL_ALIAS, ""),
            (UPGRADE_EVENT, ""),
            ("org.matrix.msc3401.call.member", "_@ash:hs_DEVICE"),
            ("org.example.personal", "@ash:hs"),
        ];
        let mut events: Vec<_> = copied
            .iter()
            .chain(&left)
            .map(|(kind, key)| event(kind, key, json!({ "a": 1 })))
            .collect();
        events.push(event("im.ponies.room_emotes", "gone", json!({})));
        events.push(event(SPACE_CHILD, "!removed:hs", json!({ "order": "a" })));
        let mut expected = SpaceState(events).expected();
        assert_eq!(
            expected.remove(&(GUEST_ACCESS.into(), String::new())),
            Some(json!({ "guest_access": "forbidden" }))
        );
        let mut wanted = copied.map(|(kind, key)| (kind.to_owned(), key.to_owned()));
        wanted.sort();
        assert!(expected.into_keys().eq(wanted));
    }

    #[test]
    fn a_continued_upgrade_follows_what_changed_since() {
        let old = SpaceState(vec![
            event("m.room.name", "", json!({ "name": "New" })),
            child("!kept:hs", None, 1),
        ]);
        let new = SpaceState(vec![
            event("m.room.name", "", json!({ "name": "Old" })),
            event("m.room.topic", "", json!({ "topic": "Removed" })),
            event("m.room.encryption", "", json!({ "algorithm": "a" })),
            event(GUEST_ACCESS, "", json!({ "guest_access": "forbidden" })),
            event(UPGRADE_EVENT, "", json!({ "from": "!old:hs" })),
            child("!kept:hs", None, 9),
            child("!removed:hs", None, 9),
        ]);
        let missing = new.missing(&old.expected());
        let of = |kind: &str, key: &str| {
            missing
                .iter()
                .find(|((k, s), _)| k == kind && s == key)
                .map(|(_, content)| content.clone())
        };
        assert_eq!(missing.len(), 3);
        assert_eq!(of("m.room.name", ""), Some(json!({ "name": "New" })));
        assert_eq!(of("m.room.topic", ""), Some(json!({})));
        assert_eq!(of(SPACE_CHILD, "!removed:hs"), Some(json!({})));
    }

    fn with_levels(version: &str, creator: &str, levels: Value) -> SpaceState {
        let mut create = event(
            CREATE,
            "",
            json!({ "room_version": version, "type": "m.space" }),
        );
        create["sender"] = json!(creator);
        SpaceState(vec![create, event(POWER_LEVELS, "", levels)])
    }

    #[test]
    fn creators_are_never_listed_in_version_12() {
        let old = with_levels(
            "9",
            "@founder:hs",
            json!({
                "users": { "@own:hs": 100, "@founder:hs": "100", "@mod:hs": 50, "nobody": 50 },
                "state_default": "50",
                "events": { "m.room.tombstone": 100 },
            }),
        );
        let creators = old.next_creators("@own:hs", "12");
        assert_eq!(creators, ["@own:hs"]);
        assert_eq!(
            old.next_levels(&creators, "12"),
            json!({
                "users": { "@founder:hs": 100, "@mod:hs": 50 },
                "state_default": 50,
                "events": { "m.room.tombstone": 100 },
            })
        );
        let levels = old.next_levels(&creators, "11");
        assert_eq!(levels["users"]["@own:hs"], 100);
        let content = old.creation_content(&id("old"), &creators, "12");
        assert_eq!(
            content,
            json!({ "type": "m.space", "predecessor": { "room_id": "!old:hs" } })
        );
        let content = old.creation_content(&id("old"), &creators, "11");
        assert_eq!(content["predecessor"]["event_id"], "$e");
    }

    #[test]
    fn a_later_upgrade_keeps_the_other_creators() {
        let mut old = with_levels("12", "@founder:hs", json!({ "users": { "@own:hs": 100 } }));
        old.0[0]["content"]["additional_creators"] = json!(["@second:hs"]);
        assert!(old.can_be_upgraded_by("@second:hs") && old.can_be_upgraded_by("@own:hs"));
        let creators = old.next_creators("@own:hs", "12");
        assert_eq!(creators, ["@own:hs", "@founder:hs", "@second:hs"]);
        let content = old.creation_content(&id("old"), &creators, "12");
        assert_eq!(
            content["additional_creators"],
            json!(["@founder:hs", "@second:hs"])
        );
        assert_eq!(old.next_levels(&creators, "12"), json!({ "users": {} }));
    }

    #[test]
    fn a_moderator_gets_full_rights_only_while_copying() {
        let old = with_levels(
            "10",
            "@founder:hs",
            json!({
                "users": { "@own:hs": 50, "@founder:hs": 100 },
                "events": { "m.room.tombstone": 50, "m.room.server_acl": 150 },
            }),
        );
        assert!(old.can_be_upgraded_by("@own:hs"));
        assert!(!old.can_be_upgraded_by("@other:hs"));
        let levels = old.next_levels(&old.next_creators("@own:hs", "11"), "11");
        assert_eq!(levels["users"]["@own:hs"], 50);
        assert_eq!(
            with_full_rights(&levels, "@own:hs")["users"]["@own:hs"],
            150
        );
    }

    #[test]
    fn only_newer_stable_versions_are_offered() {
        let available: Vec<_> = [
            ("9", "stable"),
            ("10", "stable"),
            ("11", "stable"),
            ("12", "stable"),
            ("13", "unstable"),
            ("org.example", "stable"),
        ]
        .map(|(v, s)| (v.to_owned(), s.to_owned()))
        .into();
        let offered = |current: &str, default: &str| {
            newer_versions(current, default, &available)
                .into_iter()
                .map(|v| format!("{}{}", v.version, if v.recommended { "*" } else { "" }))
                .collect::<Vec<_>>()
        };
        assert_eq!(offered("9", "11"), ["10", "11*", "12"]);
        assert_eq!(offered("11", "11"), ["12*"]);
        assert!(offered("12", "11").is_empty());
        assert!(offered("org.example", "11").is_empty());
        let newest = newer_versions("11", "11", &available);
        assert!(newest[0].permanent_owner);
        assert!(!newer_versions("9", "11", &available)[0].permanent_owner);
    }

    #[test]
    fn join_rules_let_both_spaces_in() {
        let rule = json!({
            "join_rule": "knock_restricted",
            "extra": 1,
            "allow": [
                { "type": "m.room_membership", "room_id": "!other:hs" },
                { "type": "m.room_membership", "room_id": "!old:hs" },
            ],
        });
        let widened = widened_join_rule(&rule, "!old:hs", "!new:hs").unwrap();
        assert_eq!(widened["extra"], 1);
        assert_eq!(widened["allow"][1]["room_id"], "!old:hs");
        assert_eq!(
            widened["allow"][2],
            json!({ "type": "m.room_membership", "room_id": "!new:hs" })
        );
        assert!(widened_join_rule(&widened, "!old:hs", "!new:hs").is_none());
        assert!(widened_join_rule(&json!({ "join_rule": "public" }), "!old:hs", "!n:hs").is_none());
    }

    #[test]
    fn a_moved_link_leads_through_the_new_spaces_server() {
        let link = json!({ "via": ["far", "hs"], "order": "k", "suggested": true });
        assert_eq!(
            link_through(&link, "hs"),
            json!({ "via": ["hs", "far"], "order": "k", "suggested": true })
        );
    }

    #[test]
    fn favourite_packs_follow_the_space() {
        let mut rooms = json!({ "!old:hs": { "a": {} }, "!x:hs": { "b": {} } });
        let rooms = rooms.as_object_mut().unwrap();
        assert!(moved_key(rooms, "!old:hs", "!new:hs"));
        assert!(!moved_key(rooms, "!old:hs", "!new:hs"));
        assert_eq!(rooms["!new:hs"], json!({ "a": {} }));
        rooms.insert("!old:hs".into(), json!({ "a": { "old": 1 }, "c": {} }));
        assert!(moved_key(rooms, "!old:hs", "!new:hs"));
        assert_eq!(rooms["!new:hs"], json!({ "a": {}, "c": {} }));
        assert_eq!(rooms.len(), 2);
    }

    fn attempt_state(attempt: &str, started: u64) -> SpaceState {
        SpaceState(vec![json!({
            "type": UPGRADE_EVENT,
            "state_key": "",
            "content": { "attempt": attempt },
            "sender": "@own:hs",
            "origin_server_ts": started,
            "event_id": "$e",
        })])
    }

    #[test]
    fn a_cancelled_claim_keeps_both_attempts_ours() {
        let now = CLAIM_MS + 10_000;
        let first = AttemptRecord::default().for_claim(None, "a".into());
        assert!(first.owns("a"));
        assert!(!runs_elsewhere_at(&attempt_state("a", now), &first, now));
        assert!(runs_elsewhere_at(&attempt_state("other", now), &first, now));

        // Making a new claim after the first one reached the server keeps both: the server may
        // still have the old one if the call stopped before it sent the new one...
        let second = first.for_claim(Some("a"), "b".into());
        assert!(!runs_elsewhere_at(&attempt_state("a", now), &second, now));
        // ...or the new one if the answer to that call was lost.
        assert!(!runs_elsewhere_at(&attempt_state("b", now), &second, now));
        assert!(runs_elsewhere_at(
            &attempt_state("other", now),
            &second,
            now
        ));
        // A stale attempt can be taken over; a fresh one from someone else cannot.
        assert!(!runs_elsewhere_at(
            &attempt_state("other", now - CLAIM_MS),
            &second,
            now
        ));
        assert!(!runs_elsewhere_at(&SpaceState(Vec::new()), &second, now));

        // After cancelling between attempts, the server's old attempt is still ours.
        let third = second.for_claim(Some("a"), "c".into());
        assert!(third.owns("a") && third.owns("c") && !third.owns("b"));
        let after_b = second.for_claim(Some("b"), "c".into());
        assert!(after_b.owns("b") && after_b.owns("c"));

        // An attempt only becomes ours when it was already in the record.
        let taken = second.for_claim(Some("other"), "c".into());
        assert!(!taken.owns("other") && taken.owns("c"));
        assert!(!taken.owns("a") && !taken.owns("b"));
    }

    #[test]
    fn a_single_attempt_record_from_older_state_still_counts() {
        let now = 10_000;
        let legacy = AttemptRecord::parse(b"a9a1ee50-d2a6-4946-b8f6-cfbf06137aff");
        let state = attempt_state("a9a1ee50-d2a6-4946-b8f6-cfbf06137aff", now);
        assert!(!runs_elsewhere_at(&state, &legacy, now));
        assert!(runs_elsewhere_at(
            &attempt_state("other", now),
            &legacy,
            now
        ));
        assert!(runs_elsewhere_at(
            &attempt_state("other", now),
            &AttemptRecord::parse(b""),
            now
        ));
        assert!(!runs_elsewhere_at(
            &SpaceState(Vec::new()),
            &AttemptRecord::parse(b"junk"),
            now
        ));
        let roundtrip = AttemptRecord {
            confirmed: Some("a".into()),
            pending: Some("b".into()),
        };
        let bytes = serde_json::to_vec(&roundtrip).unwrap();
        let parsed = AttemptRecord::parse(&bytes);
        assert!(parsed.owns("a") && parsed.owns("b") && !parsed.owns("c"));
    }
}
