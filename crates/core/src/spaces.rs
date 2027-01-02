use std::{
    collections::{HashMap, HashSet},
    pin::pin,
    sync::Arc,
};

use futures_util::{
    future::{select, Either},
    stream::FuturesUnordered,
    StreamExt,
};
use matrix_sdk::{
    ruma::{
        api::{
            client::space::{get_hierarchy, SpaceHierarchyRoomsChunk},
            error::{DeserializationError, IntoHttpError},
            path_builder::PathBuilder,
            IncomingResponse, Metadata, OutgoingRequest,
        },
        events::StateEventType,
        exports::http,
        room::RoomType,
        OwnedRoomId, RoomId, UInt,
    },
    Room, RoomState,
};
use matrix_sdk_ui::spaces::SpaceService;
use serde::Serialize;
use tokio::sync::broadcast::error::RecvError;

use crate::rooms::room_display_name;
use crate::space_upgrade::{Replacements, SpaceUpgradeState};
use crate::{Error, ListDiff, MudrixClient, Result};

/// A space the user has joined, for the space rail
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceSummary {
    pub id: String,
    pub name: String,
    pub avatar_url: Option<String>,
    pub children_count: u64,
    pub member_count: u64,
    pub topic: Option<String>,
    /// What an upgrade to a newer version left the user to do
    pub upgrade: Option<SpaceUpgradeState>,
    /// Upgraded spaces this one took the place of
    pub replaces: Vec<String>,
}

/// A room or subspace inside a space, joined or not
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceChild {
    pub id: String,
    pub name: String,
    pub topic: Option<String>,
    pub avatar_url: Option<String>,
    pub canonical_alias: Option<String>,
    pub member_count: u64,
    pub is_space: bool,
    pub joined: bool,
    pub invited: bool,
    /// Asked to join and waiting for an answer
    pub knocked: bool,
    /// Servers to join through
    pub via: Vec<String>,
    pub suggested: bool,
    /// `public`, `invite`, `knock`, `restricted`, ...
    pub join_rule: Option<String>,
    pub world_readable: bool,
    pub children_count: u64,
}

/// A space's rooms from the server, as far as they could be loaded
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceHierarchy {
    /// The space itself, as the server describes it
    pub space: Option<SpaceChild>,
    /// Its direct children (rooms and subspaces)
    pub children: Vec<SpaceChild>,
    /// False when a page failed and the list is partial
    pub complete: bool,
}

const HIERARCHY_PAGE_LIMIT: u32 = 100;
const HIERARCHY_MAX_PAGES: usize = 50;
/// How long a fetched hierarchy is reused before the server is asked again
const HIERARCHY_CACHE_MS: u64 = 5 * 60 * 1000;

// SDK workaround: Synapse omits `num_joined_members` for just-created rooms, which fails ruma's whole response
#[derive(Clone, Debug)]
struct HierarchyRequest(get_hierarchy::v1::Request);

#[derive(Debug)]
struct HierarchyResponse(get_hierarchy::v1::Response);

impl Metadata for HierarchyRequest {
    const METHOD: http::Method = get_hierarchy::v1::Request::METHOD;
    const RATE_LIMITED: bool = get_hierarchy::v1::Request::RATE_LIMITED;
    type Authentication = <get_hierarchy::v1::Request as Metadata>::Authentication;
    type PathBuilder = <get_hierarchy::v1::Request as Metadata>::PathBuilder;
    const PATH_BUILDER: Self::PathBuilder = get_hierarchy::v1::Request::PATH_BUILDER;
}

impl OutgoingRequest for HierarchyRequest {
    type Body = <get_hierarchy::v1::Request as OutgoingRequest>::Body;
    type EndpointError = <get_hierarchy::v1::Request as OutgoingRequest>::EndpointError;
    type IncomingResponse = HierarchyResponse;

    fn try_into_http_request_inner(
        self,
        base_url: &str,
        path_builder_input: <Self::PathBuilder as PathBuilder>::Input<'_>,
    ) -> Result<http::Request<Self::Body>, IntoHttpError> {
        self.0
            .try_into_http_request_inner(base_url, path_builder_input)
    }
}

impl IncomingResponse for HierarchyResponse {
    type EndpointError = <get_hierarchy::v1::Request as OutgoingRequest>::EndpointError;

    fn try_from_http_response_inner(
        response: http::Response<&[u8]>,
    ) -> Result<Self, DeserializationError> {
        let (parts, body) = response.into_parts();
        let mut body: serde_json::Value = serde_json::from_slice(body)?;
        let rooms = body.get_mut("rooms").and_then(|r| r.as_array_mut());
        for room in rooms.into_iter().flatten() {
            if let Some(room) = room.as_object_mut() {
                room.entry("num_joined_members").or_insert(0.into());
            }
        }
        let body = serde_json::to_vec(&body)?;
        get_hierarchy::v1::Response::try_from_http_response_inner(http::Response::from_parts(
            parts, &body,
        ))
        .map(Self)
    }
}

/// A space hierarchy fetched this session, with the local links it was built from
pub(crate) struct CachedHierarchy {
    /// The space's own `m.space.child` links when it was fetched; any change invalidates it
    links: String,
    at: u64,
    hierarchy: SpaceHierarchy,
}

/// What this device knows about a space's children from the space's own state, without asking
/// the server: names, pictures and member counts of the rooms that are joined (or invited).
async fn known_child(
    room: &Room,
    link: &SpaceLink,
    name: Option<String>,
    children: u64,
) -> SpaceChild {
    let state = room.state();
    SpaceChild {
        id: room.room_id().to_string(),
        name: name.unwrap_or_default(),
        topic: room.topic(),
        avatar_url: crate::rooms::explicit_avatar_url(room).await,
        canonical_alias: room.canonical_alias().map(|a| a.to_string()),
        member_count: room.joined_members_count(),
        is_space: room.is_space(),
        joined: state == RoomState::Joined,
        invited: state == RoomState::Invited,
        knocked: state == RoomState::Knocked,
        via: link.via.clone(),
        suggested: link.suggested,
        join_rule: room.join_rule().map(|rule| rule.as_str().to_owned()),
        world_readable: room.history_visibility()
            == Some(
                matrix_sdk::ruma::events::room::history_visibility::HistoryVisibility::WorldReadable,
            ),
        children_count: children,
    }
}

/// A space's own description from local state (the server's copy fills in what's missing)
async fn own_child(room: &Room, children: u64) -> SpaceChild {
    known_child(
        room,
        &SpaceLink {
            room_id: room.room_id().to_string(),
            order: None,
            suggested: false,
            timestamp: 0,
            via: Vec::new(),
        },
        None,
        children,
    )
    .await
}

fn link_fingerprint(links: &[SpaceLink]) -> String {
    links
        .iter()
        .map(|link| {
            format!(
                "{}|{}|{}|{}|{}",
                link.room_id,
                link.order.as_deref().unwrap_or_default(),
                link.timestamp,
                link.suggested,
                link.via.join(",")
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub(crate) fn now_ms() -> u64 {
    u64::from(matrix_sdk::ruma::MilliSecondsSinceUnixEpoch::now().0)
}

/// Fills what the local room didn't know (and the server does) without losing the space's own
/// link data, which is what says where the child is.
fn merge_child(local: &mut SpaceChild, server: &SpaceChild) {
    if local.name.is_empty() {
        local.name = server.name.clone();
    }
    if local.topic.is_none() {
        local.topic = server.topic.clone();
    }
    if local.avatar_url.is_none() {
        local.avatar_url = server.avatar_url.clone();
    }
    if local.canonical_alias.is_none() {
        local.canonical_alias = server.canonical_alias.clone();
    }
    if local.member_count == 0 {
        local.member_count = server.member_count;
    }
    if local.join_rule.is_none() {
        local.join_rule = server.join_rule.clone();
    }
    if local.via.is_empty() {
        local.via = server.via.clone();
    }
    if local.children_count == 0 {
        local.children_count = server.children_count;
    }
    local.world_readable |= server.world_readable;
    local.is_space |= server.is_space;
}

/// Brings `joined`, `invited` and `knocked` up to date in a hierarchy taken from the cache: a join
/// or leave doesn't change the space's links, so the cached answer would keep the old membership.
fn refresh_membership(
    hierarchy: &mut SpaceHierarchy,
    state_of: impl Fn(&str) -> Option<RoomState>,
) {
    for child in hierarchy.space.iter_mut().chain(&mut hierarchy.children) {
        let state = state_of(&child.id);
        child.joined = state == Some(RoomState::Joined);
        child.invited = state == Some(RoomState::Invited);
        child.knocked = state == Some(RoomState::Knocked);
    }
}

/// Adds the server's view to the local one: known children keep the space's own link data and get
/// what they were missing filled in, children this device isn't in are appended after them.
fn merge_server(hierarchy: &mut SpaceHierarchy, own: Option<SpaceChild>, server: Vec<SpaceChild>) {
    let order: Vec<String> = server.iter().map(|child| child.id.clone()).collect();
    let mut server: HashMap<String, SpaceChild> = server
        .into_iter()
        .map(|child| (child.id.clone(), child))
        .collect();
    for child in &mut hierarchy.children {
        if let Some(server_child) = server.remove(&child.id) {
            merge_child(child, &server_child);
        }
    }
    match &mut hierarchy.space {
        Some(local) => {
            if let Some(own) = own {
                merge_child(local, &own);
            }
        }
        None => hierarchy.space = own,
    }
    for id in order {
        if let Some(child) = server.remove(&id) {
            hierarchy.children.push(child);
        }
    }
}

impl MudrixClient {
    pub(crate) async fn space_service(&self) -> Arc<SpaceService> {
        if let Some(service) = self.spaces.lock().unwrap().clone() {
            return service;
        }
        let service = Arc::new(SpaceService::new(self.sdk().clone()).await);
        self.spaces.lock().unwrap().get_or_insert(service).clone()
    }

    /// Room IDs that belong to a joined space, at any depth
    pub(crate) async fn space_descendants(&self, space_id: &str) -> Vec<OwnedRoomId> {
        self.space_service()
            .await
            .space_filters()
            .await
            .into_iter()
            .find(|filter| filter.space_room.room_id == space_id)
            .map(|filter| filter.descendants)
            .unwrap_or_default()
    }

    /// Every joined space with the rooms it lists as children (`m.space.child` with servers), in
    /// the order people drag them into. Upgraded spaces are left out once their replacement is
    /// joined.
    async fn joined_spaces(&self) -> (Vec<(Room, Vec<String>)>, Replacements) {
        let (joined, replacements) = self.current_spaces().await;
        // The SDK hands them out in a different order on every start
        let mut ordered = Vec::new();
        for room in joined {
            let order = space_order(&room).await;
            ordered.push((order, room));
        }
        ordered.sort_by(|(a, x), (b, y)| {
            compare_space_order(
                (a.as_deref(), x.room_id().as_str()),
                (b.as_deref(), y.room_id().as_str()),
            )
        });
        let mut spaces = Vec::with_capacity(ordered.len());
        for (_, room) in ordered {
            let children = replacements
                .shown_links(child_links(&room).await)
                .into_iter()
                .map(|link| link.room_id)
                .collect();
            spaces.push((room, children));
        }
        (spaces, replacements)
    }

    /// Joined spaces as the space rail shows them; with `top_level_only`, those that no other
    /// joined space lists as a child.
    async fn space_summaries(&self, top_level_only: bool) -> Vec<SpaceSummary> {
        let (spaces, replacements) = self.joined_spaces().await;
        let joined: HashSet<String> = spaces
            .iter()
            .map(|(r, _)| r.room_id().to_string())
            .collect();
        let nested: HashSet<String> = spaces
            .iter()
            .flat_map(|(_, children)| children.iter())
            .filter(|id| joined.contains(*id))
            .cloned()
            .collect();
        let mut summaries = Vec::with_capacity(spaces.len());
        for (room, children) in spaces {
            if top_level_only && nested.contains(&room.room_id().to_string()) {
                continue;
            }
            summaries.push(SpaceSummary {
                id: room.room_id().to_string(),
                name: room_display_name(&room)
                    .await
                    .unwrap_or_else(|| room.room_id().to_string()),
                avatar_url: crate::rooms::explicit_avatar_url(&room).await,
                children_count: children.len() as u64,
                member_count: room.joined_members_count(),
                topic: room.topic(),
                upgrade: replacements.state(room.room_id()),
                replaces: replacements
                    .replaced_by(room.room_id())
                    .into_iter()
                    .map(|id| id.to_string())
                    .collect(),
            });
        }
        summaries
    }

    async fn watch_space_summaries(
        &self,
        top_level_only: bool,
        mut on_update: impl FnMut(Vec<ListDiff<SpaceSummary>>),
    ) {
        let mut updates = self.sdk().subscribe_to_all_room_updates();
        let mut joins = pin!(self.joined_here_changes());
        let mut current = self.space_summaries(top_level_only).await;
        on_update(vec![ListDiff::Reset {
            values: current.clone(),
        }]);
        // Every upgraded space's settings move over once, when its replacement is joined
        let mut carried = HashSet::new();
        let mut carrying = FuturesUnordered::new();
        loop {
            if top_level_only {
                for (old, new) in self.space_replacements().await.replaced {
                    if carried.insert(old.clone()) {
                        carrying.push(self.carry_over_space(old, new));
                    }
                }
            }
            let carry = async {
                while carrying.next().await.is_some() {}
                std::future::pending::<()>().await;
            };
            let changed = pin!(async {
                select(joins.next(), pin!(carry)).await;
            });
            let update = match select(pin!(updates.recv()), changed).await {
                Either::Left((update, _)) => Some(update),
                Either::Right(_) => None,
            };
            match update {
                None => {}
                Some(Ok(update)) => {
                    let touches_space = update
                        .iter_all_room_ids()
                        .any(|id| self.sdk().get_room(id).is_none_or(|room| room.is_space()));
                    if !touches_space {
                        continue;
                    }
                }
                Some(Err(RecvError::Lagged(_))) => {}
                Some(Err(RecvError::Closed)) => break,
            }
            let next = self.space_summaries(top_level_only).await;
            if next != current {
                current = next;
                on_update(vec![ListDiff::Reset {
                    values: current.clone(),
                }]);
            }
        }
    }

    /// Moves a top-level space to `index` in the space rail and saves the new order as
    /// `space_order` room account data, the same way dragging it on the web does.
    pub async fn move_space(&self, space_id: &str, index: usize) -> Result<()> {
        let mut ids: Vec<String> = self
            .space_summaries(true)
            .await
            .into_iter()
            .map(|space| space.id)
            .collect();
        let Some(from) = ids.iter().position(|id| id == space_id) else {
            return Err(Error::UnknownRoom(space_id.to_owned()));
        };
        let moved = ids.remove(from);
        ids.insert(index.min(ids.len()), moved);
        self.reorder_spaces(&ids, space_id).await.map(|_| ())
    }

    /// Saves the `space_order` values that put `ordered` (top-level spaces, in their new order)
    /// in that order after `moved` changed place; returns the `(space, order)` pairs it wrote.
    pub async fn reorder_spaces(
        &self,
        ordered: &[String],
        moved: &str,
    ) -> Result<Vec<(String, String)>> {
        let mut current = HashMap::new();
        for id in ordered {
            current.insert(id.clone(), space_order(&self.room(id)?).await);
        }
        let updates = plan_space_reorder(ordered, &current, moved);
        for (id, order) in &updates {
            self.set_room_account_data(
                id,
                SPACE_ORDER_EVENT,
                serde_json::json!({ "order": order }),
            )
            .await?;
        }
        Ok(updates)
    }

    /// Streams the top-level joined spaces (those no other joined space lists as a child) as
    /// diffs, starting with the current list.
    pub async fn watch_spaces(&self, on_update: impl FnMut(Vec<ListDiff<SpaceSummary>>)) {
        self.watch_space_summaries(true, on_update).await;
    }

    /// Streams every joined space, subspaces included, as diffs.
    pub async fn watch_all_spaces(&self, on_update: impl FnMut(Vec<ListDiff<SpaceSummary>>)) {
        self.watch_space_summaries(false, on_update).await;
    }

    /// The rooms and subspaces in a space (from the server's hierarchy), joined or not.
    pub async fn space_children(&self, space_id: &str) -> Result<Vec<SpaceChild>> {
        Ok(self.space_hierarchy(space_id).await?.children)
    }

    /// One level of a space's hierarchy: what this device knows about the space's children (so
    /// names are there at once) plus what the server adds, page by page. The answer is reused for
    /// the session until the space's own `m.space.child` state changes.
    pub async fn space_hierarchy(&self, space_id: &str) -> Result<SpaceHierarchy> {
        let space = self.room(space_id)?;
        let replacements = self.space_replacements().await;
        let links = replacements.shown_links(child_links(&space).await);
        let fingerprint = link_fingerprint(&links);
        if let Some(mut hierarchy) = self.cached_hierarchy(space_id, &fingerprint) {
            refresh_membership(&mut hierarchy, |id| {
                RoomId::parse(id)
                    .ok()
                    .and_then(|id| self.sdk().get_room(&id))
                    .map(|room| room.state())
            });
            return Ok(hierarchy);
        }
        // Everything the space links to that this device has, in the space's order
        let mut children = Vec::with_capacity(links.len());
        for link in &links {
            let Ok(id) = RoomId::parse(&link.room_id) else {
                continue;
            };
            let Some(child) = self.sdk().get_room(&id) else {
                continue;
            };
            let count = if child.is_space() {
                child_links(&child).await.len() as u64
            } else {
                0
            };
            let name = room_display_name(&child).await;
            children.push(known_child(&child, link, name, count).await);
        }
        let own_children = children.len() as u64;
        let mut hierarchy = SpaceHierarchy {
            space: Some(own_child(&space, own_children).await),
            children,
            complete: true,
        };
        // The server also knows the children this device isn't in; a failure only means the
        // local answer stays as it is (a server without /hierarchy is one tuwunel reason for it)
        match self.server_hierarchy(&space).await {
            Ok((server_space, server_children)) => {
                merge_server(&mut hierarchy, server_space, server_children);
            }
            Err(error) => {
                tracing::debug!(space = %space_id, %error, "space hierarchy is local only");
            }
        }
        self.remember_hierarchy(space_id, fingerprint, &hierarchy);
        Ok(hierarchy)
    }

    /// A space's hierarchy from the server, `max_depth` levels deep
    pub(crate) async fn hierarchy_chunks(
        &self,
        space_id: &RoomId,
        max_depth: u32,
    ) -> Result<Vec<SpaceHierarchyRoomsChunk>> {
        let mut chunks = Vec::new();
        let mut from = None;
        for _ in 0..HIERARCHY_MAX_PAGES {
            let mut request = get_hierarchy::v1::Request::new(space_id.to_owned());
            request.limit = Some(UInt::from(HIERARCHY_PAGE_LIMIT));
            request.max_depth = Some(UInt::from(max_depth));
            request.from = from.take();
            match self.sdk().send(HierarchyRequest(request)).await {
                Ok(HierarchyResponse(response)) => {
                    chunks.extend(response.rooms);
                    match response.next_batch {
                        Some(next) => from = Some(next),
                        None => break,
                    }
                }
                Err(error) if chunks.is_empty() => return Err(error.into()),
                Err(error) => {
                    tracing::warn!("space hierarchy truncated: {error}");
                    break;
                }
            }
        }
        Ok(chunks)
    }

    /// The server's hierarchy for a space, one level deep
    async fn server_hierarchy(
        &self,
        space: &Room,
    ) -> Result<(Option<SpaceChild>, Vec<SpaceChild>)> {
        let space_id = space.room_id();
        let chunks = self.hierarchy_chunks(space_id, 1).await?;
        let replacements = self.space_replacements().await;
        let mut links: HashMap<String, (Vec<String>, bool)> = HashMap::new();
        for chunk in &chunks {
            for raw in &chunk.children_state {
                let Ok(event) = raw.deserialize_as_unchecked::<serde_json::Value>() else {
                    continue;
                };
                let Some(child) = event.get("state_key").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let via: Vec<String> = event
                    .pointer("/content/via")
                    .and_then(serde_json::Value::as_array)
                    .map(|v| {
                        v.iter()
                            .filter_map(|s| s.as_str().map(ToOwned::to_owned))
                            .collect()
                    })
                    .unwrap_or_default();
                let suggested = event
                    .pointer("/content/suggested")
                    .and_then(serde_json::Value::as_bool)
                    == Some(true);
                let entry = links.entry(child.to_owned()).or_default();
                if !via.is_empty() {
                    entry.0 = via;
                }
                entry.1 |= suggested;
            }
        }
        let mut own = None;
        let mut children = Vec::new();
        let mut seen = HashSet::new();
        for chunk in chunks {
            let summary = chunk.summary;
            let id = replacements
                .shown(summary.room_id.as_str())
                .filter(|_| summary.room_id != *space_id)
                .unwrap_or(&summary.room_id);
            if !seen.insert(id.clone()) {
                continue;
            }
            let local = self.sdk().get_room(id);
            let state = local.as_ref().map(|r| r.state());
            let (via, suggested) = links
                .get(summary.room_id.as_str())
                .cloned()
                .unwrap_or_default();
            let child = SpaceChild {
                id: id.to_string(),
                name: summary
                    .name
                    .clone()
                    .filter(|n| !n.is_empty())
                    .unwrap_or_default(),
                topic: summary.topic.clone(),
                avatar_url: summary.avatar_url.as_ref().map(ToString::to_string),
                canonical_alias: summary.canonical_alias.as_ref().map(ToString::to_string),
                member_count: match summary.num_joined_members.into() {
                    0 => local.as_ref().map_or(0, |r| r.joined_members_count()),
                    count => count,
                },
                is_space: summary.room_type == Some(RoomType::Space),
                joined: state == Some(RoomState::Joined),
                invited: state == Some(RoomState::Invited),
                knocked: state == Some(RoomState::Knocked),
                via,
                suggested,
                join_rule: Some(summary.join_rule.as_str().to_owned()),
                world_readable: summary.world_readable,
                children_count: chunk.children_state.len() as u64,
            };
            if summary.room_id == *space_id {
                own = Some(child);
            } else {
                children.push(child);
            }
        }
        Ok((own, children))
    }

    fn cached_hierarchy(&self, space_id: &str, links: &str) -> Option<SpaceHierarchy> {
        let hierarchies = self.hierarchies.lock().unwrap();
        let cached = hierarchies.get(space_id)?;
        (cached.links == links && now_ms().saturating_sub(cached.at) < HIERARCHY_CACHE_MS)
            .then(|| cached.hierarchy.clone())
    }

    fn remember_hierarchy(&self, space_id: &str, links: String, hierarchy: &SpaceHierarchy) {
        let mut hierarchies = self.hierarchies.lock().unwrap();
        // Spaces come and go; keep the session's cache small
        if hierarchies.len() > 200 {
            hierarchies.clear();
        }
        hierarchies.insert(
            space_id.to_owned(),
            CachedHierarchy {
                links,
                at: now_ms(),
                hierarchy: hierarchy.clone(),
            },
        );
    }
}

impl MudrixClient {
    /// Adds a room or sub-space to a space (and links it back as its parent when allowed).
    pub async fn add_to_space(
        &self,
        space_id: &str,
        child_id: &str,
        suggested: bool,
    ) -> Result<()> {
        let server = self
            .sdk()
            .user_id()
            .map(|u| u.server_name().to_string())
            .unwrap_or_default();
        let mut content = serde_json::json!({ "via": [server.clone()] });
        if suggested {
            content["suggested"] = serde_json::json!(true);
        }
        self.set_state_event(space_id, "m.space.child", child_id, content)
            .await?;
        // Linking back needs permission in the child; the space link alone is enough to show it
        let _ = self
            .set_state_event(
                child_id,
                "m.space.parent",
                space_id,
                serde_json::json!({ "via": [server], "canonical": true }),
            )
            .await;
        Ok(())
    }

    /// The id a space's link has for a child: the lists show an upgraded child under the id the
    /// user has joined, while the link can still, or already, name the other one
    async fn linked_id(&self, space_id: &str, child_id: &str) -> String {
        let Ok(space) = self.room(space_id) else {
            return child_id.to_owned();
        };
        let links = child_links(&space).await;
        if links.iter().any(|link| link.room_id == child_id) {
            return child_id.to_owned();
        }
        let replacements = self.space_replacements().await;
        links
            .into_iter()
            .map(|link| link.room_id)
            .find(|id| {
                replacements
                    .shown(id)
                    .is_some_and(|shown| shown == child_id)
            })
            .unwrap_or_else(|| child_id.to_owned())
    }

    pub async fn remove_from_space(&self, space_id: &str, child_id: &str) -> Result<()> {
        let child_id = &self.linked_id(space_id, child_id).await;
        self.set_state_event(space_id, "m.space.child", child_id, serde_json::json!({}))
            .await?;
        let _ = self
            .set_state_event(child_id, "m.space.parent", space_id, serde_json::json!({}))
            .await;
        Ok(())
    }

    /// Changes a child's `suggested` flag or `order` (a short string sorted lexically), keeping
    /// the rest of its link.
    pub async fn update_space_child(
        &self,
        space_id: &str,
        child_id: &str,
        suggested: Option<bool>,
        order: Option<Option<String>>,
    ) -> Result<()> {
        let child_id = &self.linked_id(space_id, child_id).await;
        let mut content = self
            .state_event(space_id, "m.space.child", child_id)
            .await?
            .ok_or_else(|| Error::InvalidId("not a child of this space".into()))?;
        if let Some(suggested) = suggested {
            content["suggested"] = serde_json::json!(suggested);
        }
        match order {
            Some(Some(order)) => content["order"] = serde_json::json!(order),
            Some(None) => {
                if let Some(obj) = content.as_object_mut() {
                    obj.remove("order");
                }
            }
            None => {}
        }
        self.set_state_event(space_id, "m.space.child", child_id, content)
            .await
    }

    /// Saves the `order` fields that put `ordered` (some of the space's children, in their new
    /// order) in that order after `moved` changed place. Fresh orders are the zero-padded
    /// numbers the Android channel list writes, so both keep sorting the same.
    pub async fn reorder_space_children(
        &self,
        space_id: &str,
        ordered: &[String],
        moved: &str,
    ) -> Result<()> {
        let mut linked = Vec::with_capacity(ordered.len());
        for id in ordered {
            linked.push(self.linked_id(space_id, id).await);
        }
        let ordered = &linked;
        let moved = &self.linked_id(space_id, moved).await;
        let mut current = HashMap::new();
        for id in ordered {
            let order = self
                .state_event(space_id, "m.space.child", id)
                .await?
                .and_then(|content| content.get("order")?.as_str().map(str::to_owned))
                .filter(|order| is_valid_space_order(order));
            current.insert(id.clone(), order);
        }
        for (id, order) in plan_child_reorder(ordered, &current, moved) {
            self.update_space_child(space_id, &id, None, Some(Some(order)))
                .await?;
        }
        Ok(())
    }
}

/// A joined space and the rooms and spaces it links to (from local state)
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceNode {
    pub space_id: String,
    pub children: Vec<SpaceLink>,
    /// The first parent this space names as canonical (`m.space.parent`)
    pub canonical_parent: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpaceLink {
    pub room_id: String,
    pub order: Option<String>,
    pub suggested: bool,
    /// When the link was made, to keep equal `order`s stable
    pub timestamp: u64,
    /// Servers to join through
    pub via: Vec<String>,
}

pub(crate) async fn state_events_json(
    room: &Room,
    event_type: StateEventType,
) -> Vec<serde_json::Value> {
    use matrix_sdk::deserialized_responses::RawAnySyncOrStrippedState;
    room.get_state_events(event_type)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| match raw {
            RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked().ok(),
            RawAnySyncOrStrippedState::Stripped(_) => None,
        })
        .collect()
}

/// Where the user dragged a space to in the rail (MSC3230)
async fn space_order(room: &Room) -> Option<String> {
    let raw = room.account_data(SPACE_ORDER_EVENT.into()).await.ok()??;
    let event: serde_json::Value = raw.deserialize_as_unchecked().ok()?;
    let order = event.get("content")?.get("order")?.as_str()?;
    is_valid_space_order(order).then(|| order.to_owned())
}

/// 1 to 50 printable ASCII characters, as the specification asks
pub(crate) fn is_valid_space_order(order: &str) -> bool {
    (1..=50).contains(&order.len()) && order.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

/// Spaces with an order come first, the rest follow by room ID (`(order, room ID)` pairs)
fn compare_space_order(a: (Option<&str>, &str), b: (Option<&str>, &str)) -> std::cmp::Ordering {
    a.0.is_none()
        .cmp(&b.0.is_none())
        .then_with(|| a.0.cmp(&b.0))
        .then_with(|| a.1.cmp(b.1))
}

/// A space's `m.space.child` links that name servers (an empty one removes the child), in the
/// space's order
pub(crate) async fn child_links(room: &Room) -> Vec<SpaceLink> {
    let mut children: Vec<SpaceLink> = state_events_json(room, StateEventType::SpaceChild)
        .await
        .into_iter()
        .filter_map(|event| {
            let content = event.get("content")?;
            let via: Vec<String> = content
                .get("via")?
                .as_array()
                .filter(|v| !v.is_empty())?
                .iter()
                .filter_map(|s| s.as_str().map(ToOwned::to_owned))
                .collect();
            Some(SpaceLink {
                room_id: event.get("state_key")?.as_str()?.to_owned(),
                order: content
                    .get("order")
                    .and_then(serde_json::Value::as_str)
                    .map(ToOwned::to_owned),
                timestamp: event
                    .get("origin_server_ts")
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or_default(),
                suggested: content
                    .get("suggested")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
                via,
            })
        })
        .collect();
    children.sort_by(|a, b| match (&a.order, &b.order) {
        (Some(x), Some(y)) => x.cmp(y).then(a.timestamp.cmp(&b.timestamp)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        _ => a
            .timestamp
            .cmp(&b.timestamp)
            .then(a.room_id.cmp(&b.room_id)),
    });
    children
}

/// The room ids a space links to as children
pub(crate) async fn child_room_ids(space: &Room) -> Vec<String> {
    child_links(space)
        .await
        .into_iter()
        .map(|l| l.room_id)
        .collect()
}

impl MudrixClient {
    /// Every joined space with its children, read from local state (cheap; call on changes).
    pub async fn space_graph(&self) -> Result<Vec<SpaceNode>> {
        let mut nodes = Vec::new();
        let (spaces, replacements) = self.current_spaces().await;
        for room in spaces {
            let canonical_parent = state_events_json(&room, StateEventType::SpaceParent)
                .await
                .into_iter()
                .find(|event| {
                    event
                        .pointer("/content/canonical")
                        .and_then(serde_json::Value::as_bool)
                        == Some(true)
                })
                .and_then(|event| event.get("state_key")?.as_str().map(ToOwned::to_owned))
                .map(|id| replacements.shown(&id).map_or(id, ToString::to_string));
            nodes.push(SpaceNode {
                space_id: room.room_id().to_string(),
                children: replacements.shown_links(child_links(&room).await),
                canonical_parent,
            });
        }
        Ok(nodes)
    }
}

impl MudrixClient {
    /// Gives a space the place in the space list another one had, unless it has one already
    pub(crate) async fn move_space_order(&self, old: &str, new: &str) -> Result<()> {
        if space_order(&self.room(new)?).await.is_some() {
            return Ok(());
        }
        let Some(order) = space_order(&self.room(old)?).await else {
            return Ok(());
        };
        self.set_room_account_data(
            new,
            SPACE_ORDER_EVENT,
            serde_json::json!({ "order": order }),
        )
        .await
    }
}

const SPACE_ORDER_EVENT: &str = "org.matrix.msc3230.space_order";

const ORDER_MIN: u8 = 0x20;
const ORDER_BASE: u32 = 0x7e - 0x20 + 1;
const ORDER_MAX_LENGTH: usize = 50;

/// An order string sorting between `a` and `b` (either end open), if one fits in 50 characters
fn order_between(a: Option<&str>, b: Option<&str>) -> Option<String> {
    let digits = |s: &str| {
        s.bytes()
            .map(|c| u32::from(c - ORDER_MIN))
            .collect::<Vec<_>>()
    };
    let low = a.map(digits).unwrap_or_default();
    let mut high = b.map(digits);
    let mut result = Vec::new();
    for i in 0..ORDER_MAX_LENGTH {
        let lo = low.get(i).copied().unwrap_or(0);
        let hi = match &high {
            Some(high) => high.get(i).copied().unwrap_or(0),
            None => ORDER_BASE,
        };
        if hi > lo + 1 {
            result.push((lo + hi) / 2);
            return Some(
                result
                    .iter()
                    .map(|d| char::from(*d as u8 + ORDER_MIN))
                    .collect(),
            );
        }
        result.push(lo);
        if hi > lo {
            high = None;
        }
    }
    None
}

/// The order writes that put `ordered` in that order after `moved` changed place: one key
/// between its neighbours when they have orders, otherwise `fresh(index, previous key)` for
/// every item whose order isn't already that.
fn plan_reorder(
    ordered: &[String],
    current: &HashMap<String, Option<String>>,
    moved: &str,
    fresh: impl Fn(usize, Option<&str>) -> String,
) -> Vec<(String, String)> {
    let order_of = |i: usize| current.get(&ordered[i]).cloned().flatten();
    let Some(index) = ordered.iter().position(|id| id == moved) else {
        return Vec::new();
    };
    let prev = (index > 0).then(|| order_of(index - 1));
    let next = (index + 1 < ordered.len()).then(|| order_of(index + 1));
    if !matches!(prev, Some(None)) && !matches!(next, Some(None)) {
        if let Some(between) = order_between(prev.flatten().as_deref(), next.flatten().as_deref()) {
            return vec![(moved.to_owned(), between)];
        }
    }
    let mut previous: Option<String> = None;
    let mut updates = Vec::new();
    for (i, id) in ordered.iter().enumerate() {
        let key = fresh(i, previous.as_deref());
        if order_of(i).as_deref() != Some(key.as_str()) {
            updates.push((id.clone(), key.clone()));
        }
        previous = Some(key);
    }
    updates
}

/// The `space_order` writes that put the top-level spaces `ordered` in that order after `moved`
/// changed place, the way the web's space rail does it.
fn plan_space_reorder(
    ordered: &[String],
    current: &HashMap<String, Option<String>>,
    moved: &str,
) -> Vec<(String, String)> {
    plan_reorder(ordered, current, moved, |_, previous| {
        order_between(previous, None)
            .unwrap_or_else(|| format!("{}~", previous.unwrap_or_default()))
    })
}

/// The `m.space.child` `order` writes that put a space's children `ordered` in that order after
/// `moved` changed place. Fresh orders are `0010`, `0020`, ... (as wide as the list needs), the
/// same keys the Android channel list saves.
fn plan_child_reorder(
    ordered: &[String],
    current: &HashMap<String, Option<String>>,
    moved: &str,
) -> Vec<(String, String)> {
    let width = (ordered.len() * 10).to_string().len().max(4);
    plan_reorder(ordered, current, moved, |i, _| {
        format!("{:0width$}", (i + 1) * 10)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn child(id: &str, name: &str, via: &[&str], suggested: bool) -> SpaceChild {
        SpaceChild {
            id: id.into(),
            name: name.into(),
            topic: None,
            avatar_url: None,
            canonical_alias: None,
            member_count: 0,
            is_space: false,
            joined: true,
            invited: false,
            knocked: false,
            via: via.iter().map(|s| (*s).to_owned()).collect(),
            suggested,
            join_rule: None,
            world_readable: false,
            children_count: 0,
        }
    }

    #[test]
    fn spaces_follow_the_order_they_were_dragged_into() {
        let mut spaces = [
            (None, "!b"),
            (Some("m"), "!d"),
            (None, "!a"),
            (Some("c"), "!e"),
            (Some("c"), "!c"),
        ];
        spaces.sort_by(|a, b| compare_space_order(*a, *b));
        assert_eq!(spaces.map(|(_, id)| id), ["!c", "!e", "!d", "!a", "!b"]);
        assert!(is_valid_space_order("a~ 0"));
        assert!(!is_valid_space_order(""));
        assert!(!is_valid_space_order("é"));
        assert!(!is_valid_space_order(&"a".repeat(51)));
    }

    fn link(id: &str, order: Option<&str>, ts: u64) -> SpaceLink {
        SpaceLink {
            room_id: id.into(),
            order: order.map(ToOwned::to_owned),
            suggested: false,
            timestamp: ts,
            via: vec!["mudrix.test".into()],
        }
    }

    #[test]
    fn the_local_answer_keeps_its_own_order_and_link_data() {
        let mut local = child("!a:x", "", &["a.test"], false);
        local.member_count = 2;
        let server = child("!a:x", "Named", &["server.test"], true);
        merge_child(&mut local, &server);
        assert_eq!(local.name, "Named");
        assert_eq!(
            local.via,
            vec!["a.test"],
            "the space's own link says where the room is"
        );
        assert_eq!(local.member_count, 2, "the local room knows its members");
    }

    #[test]
    fn children_only_the_server_knows_are_appended_in_its_order() {
        let mut hierarchy = SpaceHierarchy {
            space: Some(child("!space:x", "Space", &[], false)),
            children: vec![child("!a:x", "A", &[], false)],
            complete: true,
        };
        merge_server(
            &mut hierarchy,
            Some(child("!space:x", "Server Space", &[], false)),
            vec![
                child("!c:x", "C", &["x.test"], false),
                child("!a:x", "Shared", &[], false),
                child("!b:x", "B", &["x.test"], false),
            ],
        );
        let ids: Vec<&str> = hierarchy.children.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["!a:x", "!c:x", "!b:x"]);
        // The room's own state wins; the server's name only fills an empty one
        assert_eq!(hierarchy.children[0].name, "A");
        assert_eq!(hierarchy.children[1].name, "C");
    }

    #[test]
    fn a_changed_space_child_link_changes_the_fingerprint() {
        let before = vec![link("!a:x", Some("01"), 10)];
        let same = vec![link("!a:x", Some("01"), 10)];
        assert_eq!(
            link_fingerprint(&before),
            link_fingerprint(&same),
            "an unchanged space keeps its cached hierarchy"
        );
        for changed in [
            vec![link("!a:x", Some("02"), 10)],
            vec![link("!a:x", Some("01"), 11)],
            vec![link("!a:x", Some("01"), 10), link("!b:x", None, 10)],
        ] {
            assert_ne!(link_fingerprint(&before), link_fingerprint(&changed));
        }
    }

    #[test]
    fn a_reused_hierarchy_shows_who_is_in_each_room_now() {
        let mut waiting = child("!joined:x", "Joined since", &[], false);
        waiting.joined = false;
        let mut hierarchy = SpaceHierarchy {
            space: Some(child("!space:x", "Space", &[], false)),
            children: vec![
                child("!left:x", "Left since", &[], false),
                child("!gone:x", "Forgotten since", &[], false),
                waiting,
                child("!invited:x", "Invited", &[], false),
                child("!knocked:x", "Knocked", &[], false),
            ],
            complete: true,
        };
        refresh_membership(&mut hierarchy, |id| match id {
            "!space:x" | "!left:x" => Some(RoomState::Left),
            "!joined:x" => Some(RoomState::Joined),
            "!invited:x" => Some(RoomState::Invited),
            "!knocked:x" => Some(RoomState::Knocked),
            _ => None,
        });
        let flags = |c: &SpaceChild| (c.joined, c.invited, c.knocked);
        let children: Vec<_> = hierarchy.children.iter().map(flags).collect();
        assert_eq!(
            children,
            vec![
                (false, false, false),
                (false, false, false),
                (true, false, false),
                (false, true, false),
                (false, false, true),
            ]
        );
        assert_eq!(
            hierarchy.space.as_ref().map(flags),
            Some((false, false, false)),
            "the space itself is brought up to date too"
        );
        assert_eq!(hierarchy.children[0].name, "Left since", "the rest stays");
    }
}

#[cfg(test)]
mod order_tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn order_between_sorts_between_neighbours() {
        let mid = order_between(Some("a"), Some("c")).unwrap();
        assert!("a" < mid.as_str() && mid.as_str() < "c");
        let first = order_between(None, Some("a")).unwrap();
        assert!(first.as_str() < "a");
        let last = order_between(Some("~"), None).unwrap();
        assert!(last.as_str() > "~");
        assert!(
            is_valid_space_order(&mid)
                && is_valid_space_order(&first)
                && is_valid_space_order(&last)
        );
    }

    #[test]
    fn moving_between_ordered_spaces_writes_one_key() {
        let ordered = ids(&["a", "c", "b"]);
        let current = HashMap::from([
            ("a".into(), Some("A".into())),
            ("b".into(), Some("C".into())),
            ("c".into(), Some("E".into())),
        ]);
        let updates = plan_space_reorder(&ordered, &current, "c");
        assert_eq!(updates.len(), 1);
        assert!(updates[0].1.as_str() > "A" && updates[0].1.as_str() < "C");
    }

    #[test]
    fn unordered_neighbours_get_fresh_keys_in_order() {
        let ordered = ids(&["b", "a", "c"]);
        let current = HashMap::from([("a".into(), None), ("b".into(), None), ("c".into(), None)]);
        let updates = plan_space_reorder(&ordered, &current, "b");
        let keys: Vec<_> = updates.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(keys, ["b", "a", "c"]);
        assert!(updates.windows(2).all(|w| w[0].1 < w[1].1));
    }

    #[test]
    fn child_reorder_writes_padded_numbers_like_android() {
        let ordered = ids(&["b", "a", "c"]);
        let current = HashMap::from([
            ("a".into(), None),
            ("b".into(), Some("0020".into())),
            ("c".into(), Some("0030".into())),
        ]);
        let updates = plan_child_reorder(&ordered, &current, "b");
        assert_eq!(
            updates,
            vec![("b".into(), "0010".into()), ("a".into(), "0020".into())]
        );
    }

    #[test]
    fn child_reorder_between_ordered_neighbours_writes_one_key() {
        let ordered = ids(&["a", "c", "b"]);
        let current = HashMap::from([
            ("a".into(), Some("0010".into())),
            ("b".into(), Some("0020".into())),
            ("c".into(), Some("0030".into())),
        ]);
        let updates = plan_child_reorder(&ordered, &current, "c");
        assert_eq!(updates.len(), 1);
        assert!("0010" < updates[0].1.as_str() && updates[0].1.as_str() < "0020");
    }
}

#[cfg(test)]
mod hierarchy_tests {
    use super::*;

    #[test]
    fn a_just_created_room_without_a_member_count_still_loads() {
        let body = serde_json::json!({
            "rooms": [{
                "room_id": "!new:hs",
                "guest_can_join": false,
                "world_readable": false,
                "join_rule": "invite",
                "children_state": [],
            }],
        })
        .to_string();
        let reply = || http::Response::new(body.as_bytes());
        assert!(get_hierarchy::v1::Response::try_from_http_response_inner(reply()).is_err());
        let HierarchyResponse(page) =
            HierarchyResponse::try_from_http_response_inner(reply()).unwrap();
        assert_eq!(page.rooms.len(), 1);
        assert_eq!(page.rooms[0].summary.room_id, "!new:hs");
        assert_eq!(page.rooms[0].summary.num_joined_members, UInt::from(0u32));
    }
}
