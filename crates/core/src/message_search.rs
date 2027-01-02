//! Message search over what this device has stored, encrypted rooms included, plus the server's
//! results for unencrypted rooms. Reads the SDK's message store and keeps no copy of any text.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::Duration,
};

use futures_util::{stream, StreamExt};
use matrix_sdk::{
    cross_process_lock::MappedCrossProcessLockState::{Clean, Dirty},
    linked_chunk::{ChunkContent, LinkedChunkId},
    ruma::{
        api::client::{
            filter::RoomEventFilter,
            search::search_events::v3::{Categories, Criteria, OrderBy, Request as SearchRequest},
        },
        time::Instant,
        OwnedRoomId, RoomId, UInt, UserId,
    },
    timeout::timeout,
    Room,
};
use serde::Serialize;
use serde_json::Value;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use crate::{
    rooms::{event_cache_of, parse_room_id},
    store_pause::StoreGate,
    Error, MudrixClient, PersonaView, Result, SearchHit,
};

const ROOMS_AT_ONCE: usize = 4;
const REPORT_EVERY: Duration = Duration::from_millis(300);
const SERVER_TIMEOUT: Duration = Duration::from_secs(10);
/// Servers return at most about this many results at once
const SERVER_PAGE: usize = 100;
const OLDER_PAGE: u16 = 100;

/// What a message search has found so far
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MessageSearch {
    /// Newest first, each message once
    pub hits: Vec<SearchHit>,
    /// There are more than `limit`: search again with a higher one
    pub more: bool,
    /// How far back the search went, once it is over
    pub reach: Option<SearchReach>,
}

/// What a finished search could not look at, so "nothing found" isn't taken for "doesn't exist"
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SearchReach {
    /// Rooms with older messages that aren't on this device, so they weren't searched
    pub partial_rooms: u32,
    /// Everything since this time was searched, in every room. Missing without partial rooms, or
    /// when one of them has no messages on this device at all
    pub since: Option<u64>,
    /// Messages this device has but can't decrypt
    pub undecryptable: u32,
    /// The server didn't answer, so unencrypted rooms were searched only on this device
    pub server_failed: bool,
}

/// Lowercase and without accents, the way the apps highlight matches
fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

/// A search term: a message matches when it has every word, in any order, also inside other words
struct Term(Vec<String>);

impl Term {
    fn new(term: &str) -> Self {
        Self(fold(term).split_whitespace().map(Into::into).collect())
    }

    fn matches(&self, body: &str) -> bool {
        let body = fold(body);
        self.0.iter().all(|word| body.contains(word))
    }
}

/// The message an edit replaces
fn edited(content: &Value) -> Option<&str> {
    let relation = content.get("m.relates_to")?;
    (relation.get("rel_type")?.as_str()? == "m.replace")
        .then(|| relation.get("event_id")?.as_str())
        .flatten()
}

fn thread_root(content: &Value) -> Option<String> {
    let relation = content.get("m.relates_to")?;
    (relation.get("rel_type")?.as_str()? == "m.thread")
        .then(|| relation.get("event_id")?.as_str().map(ToOwned::to_owned))
        .flatten()
}

/// The latest edit the server sent along with a message
fn bundled_edit(event: &Value) -> Option<(u64, &Value)> {
    let edit = event.pointer("/unsigned/m.relations/m.replace")?;
    if edit.get("sender")? != event.get("sender")? {
        return None;
    }
    let content = edit.pointer("/content/m.new_content")?;
    Some((edit.get("origin_server_ts")?.as_u64()?, content))
}

/// A message as a result, with the text of `edit` if it was edited
pub(crate) fn hit(room_id: &str, event: &Value, edit: Option<&Value>) -> Option<SearchHit> {
    let content = event.get("content")?;
    let persona = crate::persona::persona_in(Some(content));
    Some(SearchHit {
        room_id: room_id.to_owned(),
        room_name: None,
        event_id: event.get("event_id")?.as_str()?.to_owned(),
        thread_root: thread_root(content),
        sender: event.get("sender")?.as_str()?.to_owned(),
        sender_name: None,
        sender_avatar: None,
        body: crate::content::preview_body(
            edit.unwrap_or(content),
            persona.as_ref().and_then(PersonaView::fallback_name),
        )?,
        persona,
        timestamp: event.get("origin_server_ts")?.as_u64()?,
    })
}

/// Sorts the newest first and keeps `limit` of them, each once; whether there were more
fn keep_newest(hits: &mut Vec<SearchHit>, limit: usize) -> bool {
    hits.sort_by(|a, b| {
        b.timestamp
            .cmp(&a.timestamp)
            .then_with(|| a.event_id.cmp(&b.event_id))
    });
    // Loading history can move a stored message to an older chunk while the room is being read
    hits.dedup_by(|a, b| a.event_id == b.event_id);
    let more = hits.len() > limit;
    hits.truncate(limit);
    more
}

/// One room's stored messages, read from the newest to the oldest
struct RoomScan<'a> {
    room_id: String,
    term: &'a Term,
    ignored: &'a HashSet<String>,
    hits: Vec<SearchHit>,
    /// The latest edit of each message by each sender
    edits: HashMap<(String, String), (u64, Value)>,
    /// Edits whose message was found in the store, so their old text can stay hidden from the server
    applied_edits: HashSet<(String, String)>,
    deleted: HashSet<String>,
    undecryptable: u32,
    /// The time of the oldest message before the first gap
    since: Option<u64>,
    /// Nothing is missing between the newest message and the start of the room
    complete: bool,
    /// More results than the newest ones kept
    more: bool,
}

impl<'a> RoomScan<'a> {
    fn new(room_id: &RoomId, term: &'a Term, ignored: &'a HashSet<String>) -> Self {
        Self {
            room_id: room_id.to_string(),
            term,
            ignored,
            hits: Vec::new(),
            edits: HashMap::new(),
            applied_edits: HashSet::new(),
            deleted: HashSet::new(),
            undecryptable: 0,
            since: None,
            complete: true,
            more: false,
        }
    }

    fn add(&mut self, event: &Value) {
        let text = |pointer: &str| event.pointer(pointer).and_then(Value::as_str);
        let timestamp = event.get("origin_server_ts").and_then(Value::as_u64);
        if self.complete {
            self.since = timestamp.or(self.since);
        }
        match text("/type") {
            Some("m.room.redaction") => {
                if let Some(id) = text("/content/redacts").or_else(|| text("/redacts")) {
                    self.hits.retain(|hit| hit.event_id != id);
                    self.deleted.insert(id.to_owned());
                }
                return;
            }
            Some("m.room.encrypted") => {
                if text("/content/algorithm").is_some() {
                    self.undecryptable += 1;
                }
                return;
            }
            Some("m.room.message") => {}
            _ => return,
        }
        let (Some(id), Some(sender), Some(timestamp), Some(content)) = (
            text("/event_id"),
            text("/sender"),
            timestamp,
            event.get("content"),
        ) else {
            return;
        };
        if self.ignored.contains(sender) || self.deleted.contains(id) {
            return;
        }
        if let Some(target) = edited(content) {
            if let Some(new) = content.get("m.new_content") {
                self.edit(target, sender, timestamp, new);
            }
            return;
        }
        let key = (id.to_owned(), sender.to_owned());
        let known = self.edits.get(&key);
        if known.is_some() {
            self.applied_edits.insert(key);
        }
        let latest = [known.map(|(at, new)| (*at, new)), bundled_edit(event)]
            .into_iter()
            .flatten()
            .max_by_key(|(at, _)| *at);
        let found = hit(&self.room_id, event, latest.map(|(_, new)| new));
        self.hits
            .extend(found.filter(|hit| self.term.matches(&hit.body)));
    }

    fn edit(&mut self, target: &str, sender: &str, timestamp: u64, new: &Value) {
        let key = (target.to_owned(), sender.to_owned());
        if self.edits.get(&key).is_some_and(|(at, _)| *at > timestamp) {
            return;
        }
        // An edit can be stored before the message it replaces, which was then already read
        let term = self.term;
        self.hits.retain_mut(|hit| {
            if hit.event_id != target || hit.sender != sender {
                return true;
            }
            let name = hit.persona.as_ref().and_then(PersonaView::fallback_name);
            if let Some(body) = crate::content::preview_body(new, name) {
                hit.body = body;
            }
            term.matches(&hit.body)
        });
        self.edits.insert(key, (timestamp, new.clone()));
    }

    fn gap(&mut self) {
        self.complete = false;
    }

    /// Messages whose stored text is newer than what the server's index may still have
    fn changed(&self) -> impl Iterator<Item = String> + '_ {
        // An edit of a message this device doesn't have must not hide the server's copy
        let edited = self
            .edits
            .iter()
            .filter_map(|(key, _)| self.applied_edits.contains(key).then(|| key.0.clone()));
        self.deleted.iter().cloned().chain(edited)
    }
}

/// Reads a room's stored messages a chunk at a time, so nothing else waits for the whole room
async fn scan_stored(
    room: &Room,
    stores: &StoreGate,
    scan: &mut RoomScan<'_>,
    limit: usize,
) -> Result<()> {
    let client = room.client();
    let linked = LinkedChunkId::Room(room.room_id());
    let mut before = None;
    loop {
        let chunk = {
            let _open = stores.open().await;
            let store = client.event_cache_store();
            let (Clean(store) | Dirty(store)) = store.lock().await.map_err(sdk_error)?;
            match before {
                None => store.load_last_chunk(linked).await.map_err(sdk_error)?.0,
                Some(id) => store
                    .load_previous_chunk(linked, id)
                    .await
                    .map_err(sdk_error)?,
            }
        };
        let Some(chunk) = chunk else {
            // Nothing is stored, or it was cleared meanwhile
            scan.gap();
            return Ok(());
        };
        match chunk.content {
            ChunkContent::Gap(_) => scan.gap(),
            ChunkContent::Items(events) => {
                for event in events.iter().rev() {
                    if let Ok(event) = event.raw().deserialize_as_unchecked::<Value>() {
                        scan.add(&event);
                    }
                }
                scan.more |= keep_newest(&mut scan.hits, limit);
            }
        }
        if chunk.previous.is_none() {
            // The SDK takes a room without any events as one it knows nothing of
            scan.complete &= scan.since.is_some();
            return Ok(());
        }
        before = Some(chunk.identifier);
    }
}

fn sdk_error(error: impl std::fmt::Display) -> Error {
    Error::Sdk(error.to_string())
}

/// What the rooms read so far add up to
#[derive(Default)]
struct Found {
    hits: Vec<SearchHit>,
    more: bool,
    changed: HashSet<String>,
    reach: SearchReach,
    /// A partial room has no messages on this device
    unknown: bool,
}

impl Found {
    fn add(&mut self, scan: RoomScan<'_>, on_server: bool, limit: usize) {
        self.changed.extend(scan.changed());
        self.reach.undecryptable += scan.undecryptable;
        if !scan.complete && !on_server {
            self.reach.partial_rooms += 1;
            self.unknown |= scan.since.is_none();
            self.reach.since = self.reach.since.max(scan.since);
        }
        self.hits.extend(scan.hits);
        self.more |= scan.more;
        self.more |= keep_newest(&mut self.hits, limit);
    }

    /// The server may still find a message by its old text, which this device knows better
    fn add_from_server(&mut self, hits: Vec<SearchHit>, limit: usize) {
        let mut seen: HashSet<String> = self.hits.iter().map(|hit| hit.event_id.clone()).collect();
        seen.extend(self.changed.iter().cloned());
        self.hits.extend(
            hits.into_iter()
                .filter(|hit| seen.insert(hit.event_id.clone())),
        );
        self.more |= keep_newest(&mut self.hits, limit);
    }
}

/// A result of the server's search. It finds the edits of a message rather than the message with
/// its new text, so those become the message they edit.
fn server_hit(event: &Value, term: &Term) -> Option<SearchHit> {
    let room_id = event.get("room_id")?.as_str()?;
    let content = event.get("content")?;
    if let Some(target) = edited(content) {
        let mut found = hit(room_id, event, content.get("m.new_content"))?;
        if !term.matches(&found.body) {
            return None;
        }
        found.event_id = target.to_owned();
        return Some(found);
    }
    let edit = bundled_edit(event).map(|(_, new)| new);
    hit(room_id, event, edit).filter(|found| edit.is_none() || term.matches(&found.body))
}

impl MudrixClient {
    /// Searches the messages of one room, or of every joined room, for the newest `limit` that
    /// have every word of `term`: those this device has stored, and for unencrypted rooms also
    /// those the server finds. Reports what it has while it goes on, and last with its reach.
    pub async fn watch_message_search(
        &self,
        term: &str,
        room_id: Option<&str>,
        limit: u32,
        mut on_change: impl FnMut(MessageSearch),
    ) -> Result<()> {
        let limit = limit.max(1) as usize;
        let words = Term::new(term);
        if words.0.is_empty() {
            on_change(MessageSearch {
                hits: Vec::new(),
                more: false,
                reach: Some(SearchReach::default()),
            });
            return Ok(());
        }
        let rooms = self.searched_rooms(room_id).await?;
        let ignored = self.ignored_user_set().await;
        // An encrypted room's search stays on this device
        let ask_server = rooms.iter().any(|room| !is_encrypted(room));
        let server = async {
            if !ask_server {
                return Ok((Vec::new(), false));
            }
            timeout(
                self.server_hits(term, &words, room_id, &ignored, limit),
                SERVER_TIMEOUT,
            )
            .await
            .map_err(|_| Error::Sdk("the server's message search timed out".into()))?
        };
        let senders = Senders::default();
        let (words, ignored, stores) = (&words, &ignored, &self.stores);
        let stored = async {
            let mut found = Found::default();
            let mut reported = Instant::now();
            let mut scans = stream::iter(rooms)
                .map(|room| async move {
                    let mut scan = RoomScan::new(room.room_id(), words, ignored);
                    if let Err(error) = scan_stored(&room, stores, &mut scan, limit).await {
                        tracing::warn!("couldn't read a room's stored messages: {error}");
                        scan.gap();
                    }
                    (scan, !is_encrypted(&room))
                })
                .buffer_unordered(ROOMS_AT_ONCE);
            while let Some((scan, on_server)) = scans.next().await {
                let is_new = !scan.hits.is_empty();
                found.add(scan, on_server, limit);
                if is_new && reported.elapsed() > REPORT_EVERY {
                    on_change(MessageSearch {
                        hits: self.named(found.hits.clone(), &senders).await,
                        more: found.more,
                        reach: None,
                    });
                    reported = Instant::now();
                }
            }
            if ask_server && !found.hits.is_empty() {
                on_change(MessageSearch {
                    hits: self.named(found.hits.clone(), &senders).await,
                    more: found.more,
                    reach: None,
                });
            }
            found
        };
        let (mut found, server) = futures_util::join!(stored, server);
        match server {
            Ok((hits, more)) => {
                found.add_from_server(hits, limit);
                found.more |= more;
            }
            Err(error) => {
                tracing::warn!("the server's message search failed: {error}");
                found.reach.server_failed = true;
            }
        }
        if found.unknown {
            found.reach.since = None;
        }
        on_change(MessageSearch {
            hits: self.named(found.hits, &senders).await,
            more: found.more,
            reach: Some(found.reach),
        });
        Ok(())
    }

    /// Loads a page of messages older than the stored ones, for a search that should reach further
    /// back; whether the room's start is reached.
    pub async fn load_older_messages(&self, room_id: &str) -> Result<bool> {
        let room = self
            .sdk()
            .get_room(parse_room_id(room_id)?)
            .ok_or_else(|| Error::UnknownRoom(room_id.to_owned()))?;
        let _open = self.stores.open().await;
        let (cache, _handles) = event_cache_of(&room).await?;
        loop {
            // Goes through what is stored first
            let page = cache.pagination().run_backwards_once(OLDER_PAGE).await;
            let page = page.map_err(sdk_error)?;
            if page.from_network || page.reached_start {
                return Ok(page.reached_start);
            }
        }
    }

    async fn searched_rooms(&self, room_id: Option<&str>) -> Result<Vec<Room>> {
        let mut rooms = self.sdk().joined_rooms();
        if let Some(room_id) = room_id {
            let room_id = parse_room_id(room_id)?;
            rooms.retain(|room| room.room_id() == room_id);
            return Ok(rooms);
        }
        let friendships = self.validated_friendship_room_ids().await;
        rooms.retain(|room| !room.is_space() && !friendships.contains(room.room_id().as_str()));
        rooms.sort_by_key(|room| std::cmp::Reverse(room.recency_stamp()));
        Ok(rooms)
    }

    /// Up to `limit` messages the server finds, newest first, and whether it has more
    async fn server_hits(
        &self,
        term: &str,
        words: &Term,
        room_id: Option<&str>,
        ignored: &HashSet<String>,
        limit: usize,
    ) -> Result<(Vec<SearchHit>, bool)> {
        let joined: HashSet<OwnedRoomId> = self
            .searched_rooms(room_id)
            .await?
            .into_iter()
            .map(|room| room.room_id().to_owned())
            .collect();
        let mut hits = Vec::new();
        let mut next = None;
        loop {
            let mut filter = RoomEventFilter::default();
            filter.rooms = room_id
                .map(|id| parse_room_id(id).map(|id| vec![id.to_owned()]))
                .transpose()?;
            filter.limit = Some(UInt::from(limit.min(SERVER_PAGE) as u32));
            let mut criteria = Criteria::new(term.to_owned());
            criteria.filter = filter;
            criteria.order_by = Some(OrderBy::Recent);
            let mut categories = Categories::new();
            categories.room_events = Some(criteria);
            let mut request = SearchRequest::new(categories);
            request.next_batch = next;
            let found = self.sdk().send(request).await?;
            let found = found.search_categories.room_events;
            let is_empty = found.results.is_empty();
            hits.extend(
                found
                    .results
                    .into_iter()
                    .filter_map(|result| {
                        let event: Value = result.result?.deserialize_as().ok()?;
                        server_hit(&event, words)
                    })
                    .filter(|hit| {
                        let room = <&RoomId>::try_from(hit.room_id.as_str());
                        room.is_ok_and(|room| joined.contains(room))
                            && !ignored.contains(&hit.sender)
                    }),
            );
            next = found.next_batch;
            if next.is_none() || is_empty || hits.len() >= limit {
                return Ok((hits, next.is_some() && !is_empty));
            }
        }
    }

    /// Fills in the names of rooms and senders
    async fn named(&self, mut hits: Vec<SearchHit>, senders: &Senders) -> Vec<SearchHit> {
        for hit in &mut hits {
            let Some(room) = <&RoomId>::try_from(hit.room_id.as_str())
                .ok()
                .and_then(|id| self.sdk().get_room(id))
            else {
                continue;
            };
            hit.room_name = room.cached_display_name().map(|name| name.to_string());
            (hit.sender_name, hit.sender_avatar) = senders.of(&room, &hit.sender).await;
        }
        hits
    }
}

/// An unknown state counts as encrypted, so the term isn't sent to the server by mistake
fn is_encrypted(room: &Room) -> bool {
    let state = room.encryption_state();
    state.is_encrypted() || state.is_unknown()
}

type Profile = (Option<String>, Option<String>);

/// The name and avatar of each sender in each room, looked up once per search
#[derive(Default)]
struct Senders(Mutex<HashMap<(OwnedRoomId, String), Profile>>);

impl Senders {
    async fn of(&self, room: &Room, sender: &str) -> Profile {
        let key = (room.room_id().to_owned(), sender.to_owned());
        if let Some(known) = self.0.lock().unwrap().get(&key) {
            return known.clone();
        }
        let member = match <&UserId>::try_from(sender) {
            Ok(user) => room.get_member_no_sync(user).await.ok().flatten(),
            Err(_) => None,
        };
        let profile = member.map_or((None, None), |member| {
            (
                Some(member.name().to_owned()),
                member.avatar_url().map(ToString::to_string),
            )
        });
        self.0.lock().unwrap().insert(key, profile.clone());
        profile
    }
}

#[cfg(test)]
mod tests {
    use matrix_sdk::ruma::room_id;
    use serde_json::json;

    use super::*;

    fn event(kind: &str, id: &str, sender: &str, at: u64, content: Value) -> Value {
        json!({
            "type": kind, "event_id": id, "sender": sender, "origin_server_ts": at,
            "room_id": "!room:x", "content": content,
        })
    }

    fn message(id: &str, sender: &str, at: u64, body: &str) -> Value {
        let content = json!({ "msgtype": "m.text", "body": body });
        event("m.room.message", id, sender, at, content)
    }

    fn edit(id: &str, sender: &str, at: u64, of: &str, body: &str) -> Value {
        let content = json!({
            "msgtype": "m.text", "body": format!("* {body}"),
            "m.new_content": { "msgtype": "m.text", "body": body },
            "m.relates_to": { "rel_type": "m.replace", "event_id": of },
        });
        event("m.room.message", id, sender, at, content)
    }

    /// What a scan of `events`, newest first, finds
    fn scan(term: &str, ignored: &[&str], events: &[Value]) -> Vec<(String, String)> {
        let (term, ignored) = (
            Term::new(term),
            ignored.iter().map(|id| id.to_string()).collect(),
        );
        let mut scan = RoomScan::new(room_id!("!room:x"), &term, &ignored);
        events.iter().for_each(|event| scan.add(event));
        let hits = scan.hits.into_iter();
        hits.map(|hit| (hit.event_id, hit.body)).collect()
    }

    fn found(id: &str, body: &str) -> Vec<(String, String)> {
        vec![(id.to_owned(), body.to_owned())]
    }

    #[test]
    fn every_word_counts_in_any_order_without_case_and_accents() {
        let matches = |term: &str, body: &str| Term::new(term).matches(body);
        assert!(matches("bahn STAU", "Stau auf der Autobahn"));
        assert!(!matches("bahn zug", "Stau auf der Autobahn"));
        assert!(matches("koln", "Zug nach Köln"));
        assert!(matches("KÖLN", "zug nach koln"));
        assert!(matches("你好", "大家你好"));
        assert!(Term::new("  ").0.is_empty());
    }

    #[test]
    fn an_edited_message_is_found_by_its_newest_text_only() {
        let events = [
            edit("$4", "@b:x", 40, "$1", "forged"),
            edit("$3", "@a:x", 30, "$1", "newest"),
            edit("$2", "@a:x", 20, "$1", "newer"),
            message("$1", "@a:x", 10, "first"),
        ];
        assert_eq!(scan("newest", &[], &events), found("$1", "newest"));
        for old in ["first", "newer", "forged"] {
            assert_eq!(scan(old, &[], &events), []);
        }
        // Stored in the other order
        let events: Vec<_> = events.into_iter().rev().collect();
        assert_eq!(scan("first", &[], &events), []);
    }

    #[test]
    fn an_edit_that_is_not_stored_is_taken_from_the_message() {
        let mut original = message("$1", "@a:x", 10, "first");
        original["unsigned"] =
            json!({ "m.relations": { "m.replace": edit("$2", "@a:x", 20, "$1", "newest") } });
        assert_eq!(
            scan("newest", &[], &[original.clone()]),
            found("$1", "newest")
        );
        assert_eq!(scan("first", &[], &[original.clone()]), []);
        original["unsigned"]["m.relations"]["m.replace"]["sender"] = json!("@b:x");
        assert_eq!(scan("first", &[], &[original]), found("$1", "first"));
    }

    #[test]
    fn leaves_out_deleted_messages_and_ignored_users() {
        let redaction = event(
            "m.room.redaction",
            "$9",
            "@a:x",
            90,
            json!({ "redacts": "$1" }),
        );
        let events = [
            redaction.clone(),
            message("$3", "@b:x", 30, "hello b"),
            event("m.room.message", "$2", "@a:x", 20, json!({})),
            message("$1", "@a:x", 10, "hello a"),
        ];
        assert_eq!(scan("hello", &[], &events), found("$3", "hello b"));
        assert_eq!(scan("hello", &["@b:x"], &events), []);
        assert_eq!(
            scan(
                "hello",
                &[],
                &[message("$1", "@a:x", 10, "hello"), redaction]
            ),
            []
        );
        // Without its edit, a message has its old text again
        let events = [
            event(
                "m.room.redaction",
                "$9",
                "@a:x",
                90,
                json!({ "redacts": "$2" }),
            ),
            edit("$2", "@a:x", 20, "$1", "new"),
            message("$1", "@a:x", 10, "old"),
        ];
        assert_eq!(scan("old", &[], &events), found("$1", "old"));
    }

    #[test]
    fn a_spoiler_is_not_found_by_what_it_hides() {
        let content = json!({
            "msgtype": "m.text", "body": "the butler", "format": "org.matrix.custom.html",
            "formatted_body": "the <span data-mx-spoiler>butler</span>",
        });
        let events = [event("m.room.message", "$1", "@a:x", 1, content)];
        assert_eq!(scan("butler", &[], &events), []);
        assert_eq!(scan("the", &[], &events).len(), 1);
    }

    #[test]
    fn says_how_far_back_it_went() {
        let (term, ignored) = (Term::new("hi"), HashSet::new());
        let new_scan = || RoomScan::new(room_id!("!room:x"), &term, &ignored);
        let cipher = json!({ "algorithm": "m.megolm.v1.aes-sha2" });

        let mut partial = new_scan();
        partial.add(&message("$3", "@a:x", 30, "hi"));
        partial.add(&event("m.room.encrypted", "$2", "@a:x", 20, cipher));
        partial.gap();
        partial.add(&message("$1", "@a:x", 10, "hi"));
        assert_eq!(partial.hits.len(), 2);

        let mut reach = Found::default();
        reach.add(partial, false, 10);
        let mut newer = new_scan();
        newer.add(&message("$4", "@a:x", 40, "hi"));
        newer.gap();
        reach.add(newer, false, 10);
        let mut whole = new_scan();
        whole.add(&message("$5", "@a:x", 50, "hi"));
        reach.add(whole, false, 10);
        assert_eq!(
            reach.reach,
            SearchReach {
                partial_rooms: 2,
                since: Some(40),
                undecryptable: 1,
                server_failed: false,
            }
        );
        assert!(!reach.unknown);

        let mut empty = new_scan();
        empty.gap();
        reach.add(empty, false, 10);
        assert!(reach.unknown);
        // The server has what this device is missing
        let mut on_server = new_scan();
        on_server.gap();
        reach.add(on_server, true, 10);
        assert_eq!(reach.reach.partial_rooms, 3);
    }

    #[test]
    fn an_edit_of_a_missing_message_does_not_hide_the_servers_copy() {
        let (term, ignored) = (Term::new("new"), HashSet::new());
        let mut scan = RoomScan::new(room_id!("!room:x"), &term, &ignored);
        scan.add(&edit("$2", "@a:x", 20, "$1", "new"));
        assert!(scan.changed().next().is_none());
        let mut found = Found::default();
        found.add(scan, false, 10);
        let server = server_hit(&edit("$2", "@a:x", 20, "$1", "new"), &term).unwrap();
        found.add_from_server(vec![server], 10);
        let ids: Vec<_> = found.hits.iter().map(|hit| hit.event_id.as_str()).collect();
        assert_eq!(ids, ["$1"]);
        assert_eq!(found.hits[0].body, "new");
    }

    #[test]
    fn a_stored_edit_keeps_the_servers_old_text_out() {
        let (term, ignored) = (Term::new("old"), HashSet::new());
        let mut scan = RoomScan::new(room_id!("!room:x"), &term, &ignored);
        scan.add(&edit("$2", "@a:x", 20, "$1", "new"));
        scan.add(&message("$1", "@a:x", 10, "old"));
        assert!(scan.changed().any(|id| id == "$1"));
        let mut found = Found::default();
        found.add(scan, false, 10);
        let server = server_hit(&message("$1", "@a:x", 10, "old"), &term).unwrap();
        found.add_from_server(vec![server], 10);
        assert!(found.hits.is_empty());
    }

    #[test]
    fn the_server_does_not_find_a_message_by_text_its_edit_removed() {
        let server = edit("$2", "@a:x", 20, "$1", "new");
        assert!(server_hit(&server, &Term::new("old")).is_none());
        assert!(server_hit(&server, &Term::new("new")).is_some());
    }

    #[test]
    fn a_message_read_twice_is_found_once() {
        let ids = ["$1", "$2", "$1"];
        let read = |id| hit("!room:x", &message(id, "@a:x", 10, "hi"), None).unwrap();
        let mut hits: Vec<_> = ids.into_iter().map(read).collect();
        assert!(!keep_newest(&mut hits, 2));
        let ids: Vec<_> = hits.iter().map(|hit| hit.event_id.as_str()).collect();
        assert_eq!(ids, ["$1", "$2"]);
    }

    #[test]
    fn puts_the_servers_results_in_between() {
        let term = Term::new("hi");
        let from = |event: Value| server_hit(&event, &term);
        let mut found = Found {
            hits: vec![
                from(message("$3", "@a:x", 30, "hi local")).unwrap(),
                from(message("$1", "@a:x", 10, "hi")).unwrap(),
            ],
            changed: HashSet::from(["$5".to_owned()]),
            ..Default::default()
        };
        let server = [
            // Deleted or edited since, as this device knows
            message("$5", "@a:x", 50, "hi old"),
            edit("$6", "@a:x", 45, "$4", "hi edited"),
            message("$4", "@a:x", 40, "hi"),
            message("$3", "@a:x", 30, "hi server"),
            message("$2", "@a:x", 20, "hi"),
        ];
        let server: Vec<_> = server.into_iter().filter_map(from).collect();
        found.add_from_server(server.clone(), 10);
        let ids = |found: &Found| -> Vec<String> {
            found.hits.iter().map(|hit| hit.event_id.clone()).collect()
        };
        assert_eq!(ids(&found), ["$4", "$3", "$2", "$1"]);
        assert_eq!(found.hits[0].body, "hi edited");
        assert_eq!(found.hits[1].body, "hi local");
        assert!(!found.more);
        found.add_from_server(server, 3);
        assert_eq!(ids(&found), ["$4", "$3", "$2"]);
        assert!(found.more);
    }

    #[test]
    fn the_server_finds_an_edited_message_by_its_old_text() {
        let term = Term::new("first");
        let mut original = message("$1", "@a:x", 10, "first");
        assert!(server_hit(&original, &term).is_some());
        original["unsigned"] =
            json!({ "m.relations": { "m.replace": edit("$2", "@a:x", 20, "$1", "newest") } });
        assert!(server_hit(&original, &term).is_none());
    }

    #[test]
    fn knows_the_thread() {
        let relation = json!({ "rel_type": "m.thread", "event_id": "$root" });
        let content = json!({ "msgtype": "m.text", "body": "hi", "m.relates_to": relation });
        let reply = event("m.room.message", "$1", "@a:x", 1, content);
        let hit = hit("!room:x", &reply, None).unwrap();
        assert_eq!(hit.thread_root.as_deref(), Some("$root"));
    }
}
