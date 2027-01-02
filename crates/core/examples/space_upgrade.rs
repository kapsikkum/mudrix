//! End-to-end check of upgrading a space, from the side of the person upgrading (on two devices),
//! members (online and offline), a second admin, and someone banned: what is copied, upgrades
//! that stop at any point, and two that start at once.
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example space_upgrade

#![recursion_limit = "256"]

#[path = "common/mod.rs"]
mod common;

use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use common::BoxError;
use mudrix_core::{
    CreateRoomOptions, Error, ListDiff, MudrixClient, SpaceNode, SpaceSummary, SpaceUpgradeState,
};
use serde_json::{json, Value};

type Client = Arc<MudrixClient>;

const MUDRIX: &str = "io.github.kapsikkum.mudrix";

/// The space list as an app sees it
struct List(Arc<Mutex<Vec<SpaceSummary>>>);

impl List {
    fn watch(client: &Client) -> Self {
        let spaces = Arc::new(Mutex::new(Vec::new()));
        let (client, seen) = (client.clone(), spaces.clone());
        tokio::spawn(async move {
            client
                .watch_spaces(|diffs| {
                    for diff in diffs {
                        if let ListDiff::Reset { values } = diff {
                            *seen.lock().unwrap() = values;
                        }
                    }
                })
                .await;
        });
        Self(spaces)
    }

    fn get(&self, id: &str) -> Option<SpaceSummary> {
        self.0.lock().unwrap().iter().find(|s| s.id == id).cloned()
    }

    fn ids(&self) -> Vec<String> {
        let spaces = self.0.lock().unwrap();
        spaces.iter().map(|s| s.id.clone()).collect()
    }
}

async fn eventually<T>(
    what: &str,
    mut check: impl AsyncFnMut() -> Option<T>,
) -> Result<T, BoxError> {
    for _ in 0..150 {
        if let Some(value) = check().await {
            return Ok(value);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Err(format!("timed out waiting for {what}").into())
}

async fn node(client: &Client, id: &str) -> Option<SpaceNode> {
    let graph = client.space_graph().await.ok()?;
    graph.into_iter().find(|n| n.space_id == id)
}

async fn children(client: &Client, id: &str) -> Vec<String> {
    node(client, id)
        .await
        .map(|n| n.children.into_iter().map(|c| c.room_id).collect())
        .unwrap_or_default()
}

async fn is_member(client: &Client, room: &str, user: &str, state: &str) -> bool {
    client.room_state(room).await.is_ok_and(|events| {
        events.iter().any(|e| {
            e["type"] == "m.room.member"
                && e["state_key"] == user
                && e["content"]["membership"] == state
        })
    })
}

async fn account(name: &str) -> Result<(Client, common::Account, String), BoxError> {
    let (client, _, account) = common::register("upgrade", name).await?;
    client.start_sync().await?;
    let user_id = client.user_id().unwrap();
    Ok((Arc::new(client), account, user_id))
}

fn space(name: &str, version: &str) -> CreateRoomOptions {
    CreateRoomOptions {
        name: name.into(),
        is_space: true,
        room_version: Some(version.into()),
        ..Default::default()
    }
}

fn room(name: &str, access: Option<&str>, parent: Option<&str>) -> CreateRoomOptions {
    CreateRoomOptions {
        name: name.into(),
        encrypted: Some(false),
        access: access.map(Into::into),
        parent_space_id: parent.map(Into::into),
        ..Default::default()
    }
}

/// Everything a space says about itself, without what belongs to one room only
async fn contents(client: &Client, id: &str) -> Result<Vec<(String, String, Value)>, BoxError> {
    let own = [
        "m.room.create",
        "m.room.member",
        "m.room.power_levels",
        "m.room.canonical_alias",
        "m.room.tombstone",
        "io.github.kapsikkum.mudrix.space_upgrade",
    ];
    let mut state: Vec<_> = client
        .room_state(id)
        .await?
        .into_iter()
        .filter(|e| !own.contains(&e["type"].as_str().unwrap()))
        .filter(|e| e["content"].as_object().is_some_and(|c| !c.is_empty()))
        .map(|mut e| {
            let text = |key: &str| e[key].as_str().unwrap().to_owned();
            let (kind, key) = (text("type"), text("state_key"));
            if kind == "m.space.child" {
                e["content"].as_object_mut().unwrap().remove("order");
            }
            (kind, key, e["content"].take())
        })
        .collect();
    state.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    Ok(state)
}

async fn successor(client: &Client, id: &str) -> Result<Option<String>, BoxError> {
    let tombstone = client.state_event(id, "m.room.tombstone", "").await?;
    Ok(tombstone.and_then(|t| Some(t["replacement_room"].as_str()?.to_owned())))
}

/// The spaces a client is in that say they replace `old`
async fn copies(client: &Client, old: &str) -> Result<Vec<String>, BoxError> {
    let session = client.session()?;
    let output = std::process::Command::new("curl")
        .args(["-sSf", "-H"])
        .arg(format!("Authorization: Bearer {}", session.access_token))
        .arg(format!(
            "{}/_matrix/client/v3/joined_rooms",
            common::server()
        ))
        .output()?;
    let joined: Value = serde_json::from_slice(&output.stdout)?;
    let mut found = Vec::new();
    for id in joined["joined_rooms"].as_array().into_iter().flatten() {
        let id = id.as_str().unwrap();
        let create = client.state_event(id, "m.room.create", "").await?;
        if create.is_some_and(|c| c["predecessor"]["room_id"] == old) {
            found.push(id.to_owned());
        }
    }
    Ok(found)
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let started = std::time::Instant::now();
    let step = |what: &str| println!("[{:>3}s] {what}", started.elapsed().as_secs());
    let (owner, owner_account, owner_id) = account("owner").await?;
    let (admin, _, admin_id) = account("admin").await?;
    let (member, _, member_id) = account("member").await?;
    let (away, _, away_id) = account("away").await?;
    let (banned, _, banned_id) = account("banned").await?;
    let (newcomer, _, newcomer_id) = account("newcomer").await?;
    let (tablet, _) = common::sign_in("upgrade", "tablet", &owner_account).await?;
    tablet.start_sync().await?;
    let tablet: Client = Arc::new(tablet);
    let server = owner_id.split_once(':').unwrap().1.to_owned();
    let people = [
        (&admin, &admin_id),
        (&member, &member_id),
        (&away, &away_id),
    ];

    // Top holds the space that gets upgraded, which holds rooms and a space of its own
    let top = owner.create_room_with(space("Top", "11")).await?;
    let foreign_top = member
        .create_room_with(CreateRoomOptions {
            invite: vec![owner_id.clone()],
            ..space("Foreign top", "11")
        })
        .await?;
    let old = owner.create_room_with(space("Cooking", "9")).await?;
    let nested = owner.create_room_with(space("Baking", "11")).await?;
    let open = owner
        .create_room_with(CreateRoomOptions {
            is_public: true,
            ..room("Open", None, None)
        })
        .await?;
    let locked = owner
        .create_room_with(room("Members only", Some("restricted"), Some(&old)))
        .await?;
    for (client, user) in people {
        owner.invite(&top, user).await?;
        owner.invite(&old, user).await?;
        for id in [&top, &old] {
            eventually("an invite", async || client.join(id, &[]).await.ok()).await?;
        }
    }
    owner.ban(&old, &banned_id, Some("spam")).await?;

    // Rooms the owner can't change: one they are in, one they aren't
    let foreign = member
        .create_room_with(CreateRoomOptions {
            invite: vec![owner_id.clone()],
            ..room("Foreign", None, None)
        })
        .await?;
    let hidden = member.create_room_with(room("Hidden", None, None)).await?;
    for id in [&foreign, &hidden] {
        member
            .set_join_rule(id, "restricted", std::slice::from_ref(&old))
            .await?;
    }
    for id in [&foreign, &foreign_top] {
        eventually("an invite", async || owner.join(id, &[]).await.ok()).await?;
    }

    // Added with fake rooms in between, so nothing but the time sorts them
    for i in 0..6 {
        let fake = format!("!zz{i}{}:{server}", std::process::id());
        owner.add_to_space(&old, &fake, false).await?;
    }
    for child in [&nested, &open, &foreign, &hidden] {
        owner.add_to_space(&old, child, false).await?;
    }
    owner
        .update_space_child(&old, &open, Some(true), Some(Some("a".into())))
        .await?;
    owner.add_to_space(&top, &old, true).await?;
    owner
        .update_space_child(&top, &old, None, Some(Some("k".into())))
        .await?;
    member.add_to_space(&foreign_top, &old, false).await?;

    let state = [
        (
            "im.ponies.room_emotes",
            "herbs",
            json!({ "images": { "basil": { "url": "mxc://hs/basil" } } }),
        ),
        (
            "moe.crafty.room_soundboard",
            "bells",
            json!({ "sounds": {}, "name": "Bells" }),
        ),
        (
            "in.cinny.room.power_level_tags",
            "",
            json!({ "50": { "name": "Chef" } }),
        ),
        (
            "io.github.kapsikkum.mudrix.space_banner",
            "",
            json!({ "url": "mxc://hs/banner", "color": "teal" }),
        ),
        (
            "io.github.kapsikkum.mudrix.space_list_style",
            "",
            json!({ "style": "modern" }),
        ),
        (
            "chat.mudrix.space_auto_join",
            "",
            json!({ "enabled": false }),
        ),
        (
            "io.github.kapsikkum.mudrix.space_roles",
            "",
            json!({ "roles": [{ "id": "chef", "name": "Chef" }] }),
        ),
        (
            "io.github.kapsikkum.mudrix.space_member_roles",
            &member_id[1..],
            json!({ "roles": ["chef"] }),
        ),
        ("org.example.calendar", "x", json!({ "days": 7 })),
    ];
    for (kind, key, content) in &state {
        owner
            .set_state_event(&old, kind, key, content.clone())
            .await?;
    }
    let mut levels = owner.room_settings(&old).await?.power_levels;
    levels["users"][&member_id] = json!(50);
    levels["users"][&admin_id] = json!(100);
    owner.set_power_levels(&old, levels).await?;
    owner.set_room_topic(&old, "All about food").await?;
    let alias = format!("#{}:{server}", owner_account.username);
    owner.add_room_alias(&old, &alias).await?;
    owner.set_canonical_alias(&old, Some(&alias), &[]).await?;

    // What each account keeps about the space
    let nicknames = format!("{MUDRIX}.space_nicknames");
    for client in [&owner, &member, &away] {
        let packs = json!({ "rooms": { &old: { "herbs": {} } } });
        client
            .set_account_data("im.ponies.emote_rooms", packs)
            .await?;
        client
            .set_account_data(&nicknames, json!({ &old: "Souschef" }))
            .await?;
        let order = json!({ "order": "m" });
        client
            .set_room_account_data(&old, "org.matrix.msc3230.space_order", order)
            .await?;
        client.create_room_section("Favourites", &old).await?;
    }
    step("spaces, rooms, settings and members set up");

    let before = eventually("the space to sync", async || {
        let links = children(&owner, &old).await;
        (links.len() == 11).then_some(links)
    })
    .await?;
    assert_eq!(before[0], open);
    let lists = (
        List::watch(&owner),
        List::watch(&member),
        List::watch(&tablet),
    );
    eventually("the member's spaces", async || {
        (lists.1.ids().len() == 2
            && children(&member, &top).await == std::slice::from_ref(&old)
            && children(&member, &old).await == before)
            .then_some(())
    })
    .await?;
    eventually("the second device", async || lists.2.get(&top)).await?;
    away.stop_sync().await;

    // People without permission aren't offered it, and trying changes nothing
    assert!(member.space_upgrade_info(&old).await?.versions.is_empty());
    assert!(member.upgrade_space(&old, None).await.is_err());
    assert_eq!(successor(&owner, &old).await?, None);
    assert!(copies(&member, &old).await?.is_empty());
    let info = owner.space_upgrade_info(&old).await?;
    assert_eq!(info.version, "9");
    assert_eq!(info.members, 3);
    assert_eq!(info.out_of_reach, ["Foreign", "Foreign top", "Hidden"]);
    let newest = info.versions.last().unwrap();
    assert_eq!(
        (newest.version.as_str(), newest.permanent_owner),
        ("12", true)
    );
    assert!(owner.upgrade_space(&old, Some("8")).await.is_err());
    assert!(copies(&owner, &old).await?.is_empty());
    step("only people who may are offered the upgrade, and hear what stays behind");

    let was = contents(&owner, &old).await?;
    let result = owner.upgrade_space(&old, Some("12")).await?;
    let new = result.room_id.clone();
    step(&format!("upgraded: {result:?}"));
    assert_eq!(result.out_of_reach, ["Foreign", "Foreign top", "Hidden"]);
    assert!(result.not_moved.is_empty() && result.finished);
    assert_eq!(result.to_invite, 3);

    // The new space
    let settings = owner.room_settings(&new).await?;
    assert_eq!(settings.room_version, "12");
    assert!(settings.is_space);
    assert_eq!(settings.name.as_deref(), Some("Cooking"));
    assert_eq!(settings.topic.as_deref(), Some("All about food"));
    assert_eq!(settings.join_rule, "invite");
    assert_eq!(settings.canonical_alias.as_deref(), Some(alias.as_str()));
    assert_eq!(owner.resolve_alias(&alias).await?.room_id, new);
    assert_eq!(settings.predecessor.as_deref(), Some(old.as_str()));
    assert_eq!(settings.creators, std::slice::from_ref(&owner_id));
    assert_eq!(
        settings.power_levels["users"],
        json!({ &member_id: 50, &admin_id: 100 })
    );
    let now = contents(&owner, &new).await?;
    let missing: Vec<_> = was.iter().filter(|event| !now.contains(event)).collect();
    assert!(missing.is_empty(), "not copied: {missing:?}");
    for (kind, key, content) in &state {
        let copied = owner.state_event(&new, kind, key).await?;
        assert_eq!(copied.as_ref(), Some(content), "{kind}");
    }
    assert!(is_member(&owner, &new, &banned_id, "ban").await);
    for (_, user) in people {
        assert!(!is_member(&owner, &new, user, "invite").await);
    }
    step("settings, banner, packs, roles and the ban are in the new space; nobody was invited");

    // The owner, on both devices
    for (client, list) in [(&owner, &lists.0), (&tablet, &lists.2)] {
        eventually("the owner's spaces", async || {
            (list.ids().len() == 2
                && node(client, &old).await.is_none()
                && children(client, &new).await == before
                && children(client, &top).await == [new.clone()])
            .then_some(())
        })
        .await?;
    }
    let link = owner.state_event(&top, "m.space.child", &new).await?;
    let link = link.unwrap();
    assert_eq!(link["via"], json!([server]));
    assert_eq!(
        (&link["order"], &link["suggested"]),
        (&json!("k"), &json!(true))
    );
    let gone = owner.state_event(&top, "m.space.child", &old).await?;
    assert!(gone.is_none());
    let link = owner.state_event(&new, "m.space.child", &open).await?;
    let link = link.unwrap();
    assert_eq!(
        (&link["order"], &link["suggested"]),
        (&json!("a"), &json!(true))
    );
    for child in [&nested, &locked] {
        let parent = owner.state_event(child, "m.space.parent", &new).await?;
        assert!(parent.is_some());
    }
    assert_eq!(
        owner.room_settings(&locked).await?.join_allowed_spaces,
        [old.clone(), new.clone()]
    );
    step("the new space is in the same place, its rooms in the same order");

    // A member who hasn't joined yet still has everything, with a notice
    eventually("the member to hear of it", async || {
        let moved = member.space_upgrade_info(&old).await.ok()?.state;
        (moved == Some(SpaceUpgradeState::Moved)
            && children(&member, &top).await == [old.clone()]
            && children(&member, &old).await == before)
            .then_some(())
    })
    .await?;
    assert!(member.join_upgraded_room(&old).await.is_err());
    assert_eq!(owner.space_upgrade_info(&new).await?.to_invite, 3);
    assert_eq!(owner.invite_from_upgraded_space(&new).await?, 0);
    assert_eq!(owner.space_upgrade_info(&new).await?.to_invite, 0);
    for (_, user) in people {
        assert!(is_member(&owner, &new, user, "invite").await);
    }
    eventually("the member to move over", async || {
        (member.join_upgraded_room(&old).await.ok()? == new).then_some(())
    })
    .await?;
    eventually("the member's new space", async || {
        (node(&member, &old).await.is_none()
            && children(&member, &new).await == before
            && children(&member, &top).await == [new.clone()])
        .then_some(())
    })
    .await?;
    step("a member keeps the old space where it was until they join the new one");

    async fn kept(client: &Client, old: &str, new: &str) -> Result<(), BoxError> {
        let nicknames = format!("{MUDRIX}.space_nicknames");
        eventually("the account data to move", async || {
            let packs = client.account_data("im.ponies.emote_rooms").await.ok()??;
            let sections = client.account_data("im.vector.web.settings").await.ok()??;
            let sections = sections["RoomList.CustomSectionData"].as_object()?.clone();
            let names = client.account_data(&nicknames).await.ok()??;
            let moved = packs["rooms"].get(new).is_some()
                && packs["rooms"].get(old).is_none()
                && sections.values().all(|s: &Value| s["spaceId"] == new)
                && names == json!({ new: "Souschef" });
            moved.then_some(())
        })
        .await
    }
    tokio::try_join!(kept(&owner, &old, &new), kept(&member, &old, &new))?;
    step("sections, favourite packs and nicknames came along");

    // Someone who was offline the whole time, and says no at first
    away.start_sync().await?;
    let away_list = List::watch(&away);
    let invites = Arc::new(Mutex::new(Vec::new()));
    let (watched, shown) = (away.clone(), invites.clone());
    tokio::spawn(async move {
        let _ = watched
            .watch_rooms(500, futures_util::stream::pending(), |diffs| {
                let mut rooms = shown.lock().unwrap();
                for diff in diffs {
                    diff.apply(&mut rooms);
                }
            })
            .await;
    });
    let invited = || invites.lock().unwrap().iter().any(|r| r.id == new);
    eventually("the offline member's invite", async || {
        invited().then_some(())
    })
    .await?;
    away.leave(&new).await?;
    eventually("the declined invite to be gone", async || {
        (!invited()).then_some(())
    })
    .await?;
    assert!(node(&away, &old).await.is_some());
    assert!(is_member(&owner, &old, &away_id, "join").await);
    owner.invite(&new, &away_id).await?;
    eventually("the offline member to join", async || {
        away.accept_invite(&new).await.ok()
    })
    .await?;
    eventually("the offline member's spaces", async || {
        (node(&away, &old).await.is_none()
            && away_list.ids() == [top.clone()]
            && children(&away, &top).await == [new.clone()])
        .then_some(())
    })
    .await?;
    kept(&away, &old, &new).await?;
    step("a member who was offline can catch up through the normal invite");

    assert!(banned.join(&new, &[]).await.is_err());
    owner.invite(&new, &newcomer_id).await?;
    eventually("the newcomer's invite", async || {
        newcomer.accept_invite(&new).await.ok()
    })
    .await?;
    newcomer.join(&locked, &[]).await?;
    assert!(newcomer.join(&foreign, &[]).await.is_err());
    step("new people get into the rooms for members, banned ones don't get in");

    // It can't be done twice, and there's nothing left to upgrade
    for client in [&owner, &admin] {
        assert!(matches!(
            client.upgrade_space(&old, None).await,
            Err(Error::SpaceAlreadyUpgraded)
        ));
    }
    for id in [&old, &new] {
        assert!(owner.space_upgrade_info(id).await?.versions.is_empty());
    }
    assert!(owner.discard_space_upgrade(&old).await.is_ok());
    assert_eq!(copies(&owner, &old).await?, std::slice::from_ref(&new));
    step("a second try is refused and changes nothing");

    // Editing the place of the space in its parent, and leaving
    owner.remove_from_space(&top, &new).await?;
    // This one still lists the old space, and shows the new one in its place
    assert_eq!(
        children(&member, &foreign_top).await,
        std::slice::from_ref(&new)
    );
    member.remove_from_space(&foreign_top, &new).await?;
    eventually("the member's top level", async || {
        (lists.1.get(&new)?.replaces == [old.clone()]).then_some(())
    })
    .await?;
    member.leave(&new).await?;
    eventually("both spaces to be gone", async || {
        (lists.1.ids().len() == 2
            && lists.1.get(&new).is_none()
            && node(&member, &old).await.is_none())
        .then_some(())
    })
    .await?;
    step("leaving the new space doesn't bring the old one back");

    // Every version on the way, each from the one before, ending where nobody is listed twice
    let mut current = owner.create_room_with(space("Ladder", "8")).await?;
    owner.add_to_space(&current, &open, false).await?;
    for version in ["9", "10", "11", "12"] {
        eventually("the space", async || {
            owner
                .can_send_state(&current, "m.room.tombstone")
                .await
                .ok()?
                .then_some(())
        })
        .await?;
        let next = owner.upgrade_space(&current, Some(version)).await?;
        let settings = owner.room_settings(&next.room_id).await?;
        assert_eq!(settings.room_version, version);
        let own = settings.power_levels["users"].get(&owner_id).cloned();
        assert_eq!(own, (version != "12").then(|| json!(100)));
        let link = owner
            .state_event(&next.room_id, "m.space.child", &open)
            .await?;
        assert!(link.is_some());
        current = next.room_id;
    }
    step("upgraded from 8 through every version to 12");

    // Stopped after any amount of time, continued later
    let mut stopped = 0;
    let mut states = HashSet::new();
    for round in 0..5u64 {
        let id = owner
            .create_room_with(space(&format!("Stopped {round}"), "10"))
            .await?;
        let mut wanted = Vec::new();
        for i in 0..8 {
            let fake = format!("!y{i}{}:{server}", std::process::id());
            owner.add_to_space(&id, &fake, false).await?;
            wanted.push(fake);
        }
        let member_rooms = owner
            .create_room_with(room("Restricted", Some("restricted"), Some(&id)))
            .await?;
        owner.ban(&id, &banned_id, None).await?;
        owner.add_to_space(&top, &id, false).await?;
        eventually("the links", async || {
            (children(&owner, &id).await.len() == 9 && children(&owner, &top).await.contains(&id))
                .then_some(())
        })
        .await?;
        wanted.push(member_rooms.clone());
        let was = contents(&owner, &id).await?;
        let mut wait = Duration::from_millis(10 + round * 7);
        let done = loop {
            let attempt = owner.upgrade_space(&id, None);
            match tokio::time::timeout(wait, attempt).await {
                Ok(Ok(result)) => {
                    assert!(result.finished);
                    break result.room_id;
                }
                // It was stopped when only the answer was missing
                Ok(Err(Error::SpaceAlreadyUpgraded)) => {
                    break successor(&owner, &id).await?.unwrap();
                }
                Ok(Err(error)) => return Err(error.into()),
                Err(_) => {}
            }
            stopped += 1;
            wait = wait.mul_f32(1.5);
            let after = successor(&owner, &id).await?;
            states.insert(after.is_some());
            if let Some(after) = after {
                // Nobody is sent to a space that isn't complete
                let now = contents(&owner, &after).await?;
                let missing: Vec<_> = was.iter().filter(|event| !now.contains(event)).collect();
                let renamed = missing.iter().all(|event| event.0 == "m.room.name");
                assert!(missing.is_empty() || round == 1 && renamed, "{missing:?}");
                assert!(is_member(&owner, &after, &banned_id, "ban").await);
            } else {
                assert!(children(&owner, &top).await.contains(&id));
            }
            if round == 1 {
                // What changes in between comes along too
                let name = format!("Renamed {stopped}");
                if successor(&owner, &id).await?.is_none() {
                    owner.set_room_name(&id, &name).await?;
                }
            }
        };
        // A copy the server was still making for a stopped attempt can appear late. It stays
        // marked as unused, and can be left like the user would.
        eventually("one copy only", async || {
            let all = copies(&owner, &id).await.ok()?;
            assert!(all.contains(&done));
            if all.len() > 1 {
                println!("       round {round}: a late copy");
                owner.discard_space_upgrade(&id).await.ok()?;
                return None;
            }
            Some(())
        })
        .await?;
        eventually("the finished upgrade", async || {
            (children(&owner, &done).await == wanted
                && children(&owner, &top).await.contains(&done)
                && !children(&owner, &top).await.contains(&id))
            .then_some(())
        })
        .await?;
        let allowed = owner.room_settings(&member_rooms).await?;
        assert!(allowed.join_allowed_spaces.contains(&done));
        let mark = owner
            .state_event(&done, &format!("{MUDRIX}.space_upgrade"), "")
            .await?;
        assert!(mark.is_none());
        if round == 1 {
            let (was, now) = (
                owner.room_settings(&id).await?.name,
                owner.room_settings(&done).await?.name,
            );
            assert_eq!(was, now);
        }
    }
    assert!(states.contains(&false), "no upgrade was stopped early");
    step(&format!(
        "upgrades stopped {stopped} times (after the switch: {}) ended with one complete space",
        states.contains(&true)
    ));

    // Given up after the copy was made
    let id = owner.create_room_with(space("Given up", "10")).await?;
    eventually("the space", async || lists.0.get(&id)).await?;
    let mut wait = 20;
    while copies(&owner, &id).await?.is_empty() {
        let attempt = owner.upgrade_space(&id, None);
        let _ = tokio::time::timeout(Duration::from_millis(wait), attempt).await;
        wait += 5;
    }
    if successor(&owner, &id).await?.is_none() {
        eventually("the unfinished upgrade", async || {
            let shown = lists.0.get(&id)?.upgrade == Some(SpaceUpgradeState::Unfinished);
            let copy = copies(&owner, &id).await.ok()?.pop()?;
            (shown && lists.0.get(&copy).is_none()).then_some(())
        })
        .await?;
        assert!(matches!(
            tablet.upgrade_space(&id, None).await,
            Err(Error::SpaceUpgradeRunning)
        ));
        // Nor can it be given up from there while it may still be going on
        assert!(matches!(
            tablet.discard_space_upgrade(&id).await,
            Err(Error::SpaceUpgradeRunning)
        ));
        owner.discard_space_upgrade(&id).await?;
        assert!(copies(&owner, &id).await?.is_empty());
        eventually("the space as it was", async || {
            lists.0.get(&id)?.upgrade.is_none().then_some(())
        })
        .await?;
        step("an unfinished upgrade shows, and can be given up");
    } else {
        step("SKIPPED giving up: the server was too fast");
    }

    // Twice at once: the same app, another device, another admin
    for round in 0..4 {
        let id = owner
            .create_room_with(CreateRoomOptions {
                invite: vec![admin_id.clone()],
                ..space("Contested", "10")
            })
            .await?;
        eventually("the admin's rights", async || {
            owner.set_power_level(&id, &admin_id, 100).await.ok()
        })
        .await?;
        eventually("the admin", async || admin.join(&id, &[]).await.ok()).await?;
        for client in [&owner, &tablet, &admin] {
            eventually("the space", async || node(client, &id).await).await?;
        }
        let later = Duration::from_millis(round * 15);
        let (a, b, c, d) = tokio::join!(
            owner.upgrade_space(&id, None),
            owner.upgrade_space(&id, None),
            async {
                tokio::time::sleep(later).await;
                tablet.upgrade_space(&id, None).await
            },
            async {
                tokio::time::sleep(later * 2).await;
                admin.upgrade_space(&id, None).await
            },
        );
        let results = [a, b, c, d];
        let won: Vec<_> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
        // The same user's other device may help to finish, but there's one new space
        let spaces: HashSet<_> = won.iter().map(|r| &r.room_id).collect();
        assert!(spaces.len() <= 1, "{results:?}");
        let end = successor(&owner, &id).await?;
        assert_eq!(end.as_ref(), won.first().map(|r| &r.room_id));
        for error in results.iter().filter_map(|r| r.as_ref().err()) {
            assert!(
                matches!(
                    error,
                    Error::SpaceUpgradeRunning | Error::SpaceAlreadyUpgraded
                ),
                "{error:?}"
            );
        }
        println!("       round {round}: {} won", won.len());
        if won.is_empty() {
            // Everyone stepped back: the next try works
            owner.upgrade_space(&id, None).await?;
        }
        let end = successor(&owner, &id).await?;
        let mut all = copies(&owner, &id).await?;
        all.extend(copies(&admin, &id).await?);
        assert_eq!(all, [end.unwrap()], "one copy only");
    }
    step("upgrades started at once leave one new space");

    // A public space: everybody can move over
    let public = newcomer
        .create_room_with(CreateRoomOptions {
            is_public: true,
            ..space("Market", "10")
        })
        .await?;
    eventually("the public space", async || {
        member.join(&public, &[]).await.ok()?;
        node(&newcomer, &public).await
    })
    .await?;
    let result = newcomer.upgrade_space(&public, None).await?;
    let settings = newcomer.room_settings(&result.room_id).await?;
    assert!(settings.published);
    assert!(!newcomer.room_settings(&public).await?.published);
    eventually("the member to move over", async || {
        (member.join_upgraded_room(&public).await.ok()? == result.room_id).then_some(())
    })
    .await?;
    eventually("the member's new public space", async || {
        lists.1.get(&result.room_id)
    })
    .await?;
    assert!(lists.1.get(&public).is_none());
    step("members of a public space move over without an invite");

    println!("all good, took {}s", started.elapsed().as_secs());
    std::process::exit(0);
}
