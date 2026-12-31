//! End-to-end check of the room list, spaces and inbox data with two accounts: unread counts and
//! mentions, DM and space invites, knocking, top-level spaces, the space hierarchy, power levels
//! of new rooms, rooms the user can't post in, room account data and removing a user's recent messages.
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example rooms

#![recursion_limit = "256"]

#[path = "common/mod.rs"]
mod common;

use std::cell::{Cell, RefCell};
use std::time::Duration;

use futures_channel::oneshot;
use mudrix_core::{CreateRoomOptions, MudrixClient, RoomSummary, SpaceSummary};
use serde_json::{json, Value};

use common::BoxError;

async fn eventually<T>(
    what: &str,
    mut check: impl AsyncFnMut() -> Option<T>,
) -> Result<T, BoxError> {
    for _ in 0..40 {
        if let Some(value) = check().await {
            return Ok(value);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(format!("timed out waiting for {what}").into())
}

/// Watches the room list until `done` holds for it. A timeout reports the counts last seen for
/// `watched` (a room id), so a failure says what the list held instead of only that it timed out.
async fn room_list_until(
    client: &MudrixClient,
    what: &str,
    watched: Option<&str>,
    done: impl Fn(&[RoomSummary]) -> bool,
) -> Result<Vec<RoomSummary>, BoxError> {
    let (tx, rx) = oneshot::channel();
    let mut tx = Some(tx);
    let rooms: RefCell<Vec<RoomSummary>> = RefCell::new(Vec::new());
    let watch = client.watch_rooms(500, futures_util::stream::pending(), |diffs| {
        let mut rooms = rooms.borrow_mut();
        for diff in diffs {
            diff.apply(&mut rooms);
        }
        if done(&rooms) {
            if let Some(tx) = tx.take() {
                let _ = tx.send(rooms.clone());
            }
        }
    });
    tokio::select! {
        rooms = rx => Ok(rooms?),
        _ = watch => Err(format!("room list ended before {what}").into()),
        _ = tokio::time::sleep(Duration::from_secs(20)) => {
            let rooms = rooms.borrow();
            let seen = match watched.map(|id| find(&rooms, id)) {
                None => String::new(),
                Some(None) => ": the room was not in the list".to_owned(),
                Some(Some(r)) => format!(
                    ": saw {} notifications, {} mentions, {} unread messages, {} unread threads",
                    r.unread_notifications, r.unread_mentions, r.unread_messages, r.unread_threads
                ),
            };
            Err(format!("timed out waiting for {what}{seen}").into())
        }
    }
}

async fn spaces_until(
    client: &MudrixClient,
    what: &str,
    done: impl Fn(&[SpaceSummary]) -> bool,
) -> Result<Vec<SpaceSummary>, BoxError> {
    let (tx, rx) = oneshot::channel();
    let mut tx = Some(tx);
    let mut spaces: Vec<SpaceSummary> = Vec::new();
    let watch = client.watch_spaces(|diffs| {
        for diff in diffs {
            diff.apply(&mut spaces);
        }
        if done(&spaces) {
            if let Some(tx) = tx.take() {
                let _ = tx.send(spaces.clone());
            }
        }
    });
    tokio::select! {
        spaces = rx => Ok(spaces?),
        _ = watch => Err(format!("space list ended before {what}").into()),
        _ = tokio::time::sleep(Duration::from_secs(20)) => Err(format!("timed out waiting for {what}").into()),
    }
}

fn find<'a>(rooms: &'a [RoomSummary], id: &str) -> Option<&'a RoomSummary> {
    rooms.iter().find(|r| r.id == id)
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let started = std::time::Instant::now();
    let (me, _, me_account) = common::register("rooms", "me").await?;
    let other = common::register("rooms", "other").await?.0;
    me.start_sync().await?;
    other.start_sync().await?;
    let me_id = me.user_id().unwrap();
    let other_id = other.user_id().unwrap();
    println!("two accounts signed in");

    let plain = me
        .create_room_with(CreateRoomOptions {
            name: "Plain".into(),
            encrypted: Some(false),
            ..Default::default()
        })
        .await?;
    let levels = me
        .state_event(&plain, "m.room.power_levels", "")
        .await?
        .unwrap();
    assert_eq!(levels["events"]["m.room.power_levels"], json!(100));
    assert_eq!(levels["events"]["m.room.encryption"], json!(100));
    assert!(levels["events"]
        .get("org.matrix.msc3401.call.member")
        .is_none());
    let voice = me
        .create_room_with(CreateRoomOptions {
            name: "Voice".into(),
            is_voice: true,
            ..Default::default()
        })
        .await?;
    let levels = me
        .state_event(&voice, "m.room.power_levels", "")
        .await?
        .unwrap();
    for (event, level) in [
        ("m.room.power_levels", 100),
        ("m.room.history_visibility", 100),
        ("m.room.encryption", 100),
        ("m.room.server_acl", 100),
        ("m.room.tombstone", 100),
        ("m.room.name", 50),
        ("org.matrix.msc3401.call.member", 0),
    ] {
        assert_eq!(levels["events"][event], json!(level), "{event} in {levels}");
    }
    println!("power levels: defaults for rooms, the full call map for voice rooms");

    // Servers no longer ship `.m.rule.contains_user_name` (MSC4210), so the username only
    // highlights as an explicit keyword. Push actions are evaluated as events arrive, so the rule
    // has to be here before the messages are.
    me.add_notification_keyword(&me_account.username).await?;
    eventually("the keyword rule", async || {
        me.notification_prefs()
            .await
            .keywords
            .contains(&me_account.username)
            .then_some(())
    })
    .await?;

    let room = me
        .create_room_with(CreateRoomOptions {
            name: "Unread".into(),
            encrypted: Some(false),
            invite: vec![other_id.clone()],
            ..Default::default()
        })
        .await?;
    eventually("the invite", async || other.accept_invite(&room).await.ok()).await?;
    let mine = me
        .send_event(
            &room,
            "m.room.message",
            json!({ "msgtype": "m.text", "body": "my message" }),
        )
        .await?;
    eventually("my message on the other side", async || {
        other.event_source(&room, &mine).await.ok()
    })
    .await?;
    let plain_msg = other
        .send_event(
            &room,
            "m.room.message",
            json!({ "msgtype": "m.text", "body": "hello" }),
        )
        .await?;
    let reply = other
        .send_event(
            &room,
            "m.room.message",
            json!({
                "msgtype": "m.text",
                "body": "a reply without mentions",
                "m.relates_to": { "m.in_reply_to": { "event_id": mine } },
            }),
        )
        .await?;
    let keyword = other
        .send_event(
            &room,
            "m.room.message",
            json!({ "msgtype": "m.text", "body": format!("hey {}", me_account.username) }),
        )
        .await?;
    other
        .send_event(
            &room,
            "m.room.message",
            json!({
                "msgtype": "m.text",
                "body": "in a thread",
                "m.relates_to": { "rel_type": "m.thread", "event_id": plain_msg },
            }),
        )
        .await?;
    let rooms = room_list_until(&me, "unread counts", Some(&room), |rooms| {
        find(rooms, &room).is_some_and(|r| r.unread_notifications == 3 && r.unread_mentions == 2)
    })
    .await?;
    let summary = find(&rooms, &room).unwrap();
    println!(
        "unread: {} notifying, {} mentions (thread reply left out, reply and keyword count)",
        summary.unread_notifications, summary.unread_mentions
    );
    let mentions = me.unread_mentions(&room, 15).await?;
    let ids: Vec<&str> = mentions.iter().map(|m| m.event_id.as_str()).collect();
    assert_eq!(ids, vec![keyword.as_str(), reply.as_str()], "{mentions:?}");
    assert!(mentions.iter().all(|m| m.sender == other_id));
    println!("inbox mentions: the keyword highlight and the reply, newest first");

    let edited = me
        .create_room_with(CreateRoomOptions {
            name: "Edited thread".into(),
            encrypted: Some(false),
            invite: vec![other_id.clone()],
            ..Default::default()
        })
        .await?;
    eventually("the thread room invite", async || {
        other.accept_invite(&edited).await.ok()
    })
    .await?;
    let root = me
        .send_event(
            &edited,
            "m.room.message",
            json!({ "msgtype": "m.text", "body": "thread root" }),
        )
        .await?;
    let thread_reply = other
        .send_event(
            &edited,
            "m.room.message",
            json!({
                "msgtype": "m.text",
                "body": "thread reply",
                "m.relates_to": { "rel_type": "m.thread", "event_id": root },
            }),
        )
        .await?;
    let edit = other
        .send_event(
            &edited,
            "m.room.message",
            json!({
                "msgtype": "m.text",
                "body": "* thread reply, edited",
                "m.new_content": { "msgtype": "m.text", "body": "thread reply, edited" },
                "m.relates_to": { "rel_type": "m.replace", "event_id": thread_reply },
            }),
        )
        .await?;
    eventually("the edit on my side", async || {
        me.event_source(&edited, &edit).await.ok()
    })
    .await?;
    tokio::time::sleep(Duration::from_secs(2)).await;
    let rooms = room_list_until(&me, "the thread room", Some(&edited), |rooms| {
        find(rooms, &edited).is_some()
    })
    .await?;
    let unread = find(&rooms, &edited).unwrap().unread_messages;
    let marked = me.mark_room_as_read(&edited, false).await;
    assert!(marked.is_ok(), "marking read failed: {marked:?}");
    assert_eq!(unread, 0, "the edit counted as an unread message");
    println!("unread: an edit of a thread reply leaves the room read, and marking it read works");

    let secret = me
        .create_room_with(CreateRoomOptions {
            name: "Encrypted unread".into(),
            encrypted: Some(true),
            invite: vec![other_id.clone()],
            ..Default::default()
        })
        .await?;
    eventually("the encrypted invite", async || {
        other.accept_invite(&secret).await.ok()
    })
    .await?;
    for body in ["one", "two"] {
        other
            .send_event(
                &secret,
                "m.room.message",
                json!({ "msgtype": "m.text", "body": body }),
            )
            .await?;
    }
    room_list_until(&me, "encrypted unread counts", Some(&secret), |rooms| {
        find(rooms, &secret).is_some_and(|r| r.unread_notifications == 2)
    })
    .await?;
    println!("unread: encrypted messages count though the server can't read them");

    let chat = me
        .create_room_with(CreateRoomOptions {
            name: "Converted".into(),
            invite: vec![other_id.clone()],
            encrypted: Some(false),
            ..Default::default()
        })
        .await?;
    eventually("the invite to convert", async || {
        other.accept_invite(&chat).await.ok()
    })
    .await?;
    let listed_as = async |dm_user: Option<&str>| {
        room_list_until(&me, "the converted room", Some(&chat), |rooms| {
            find(rooms, &chat).is_some_and(|r| {
                r.is_direct == dm_user.is_some() && r.dm_user_id.as_deref() == dm_user
            })
        })
        .await
    };
    listed_as(None).await?;
    let kept = json!({ "@someone:example.org": ["!kept:example.org"] });
    me.set_account_data("m.direct", kept.clone()).await?;
    me.convert_to_dm(&chat, None).await?;
    // At once, before the changed list has synced
    assert_eq!(me.start_dm(&other_id).await?, chat);
    me.convert_to_dm(&chat, None).await?;
    listed_as(Some(&other_id)).await?;
    assert_eq!(me.start_dm(&other_id).await?, chat);
    let third_id = other_id.replacen(':', "-third:", 1);
    me.invite(&chat, &third_id).await?;
    for person in [None, Some(me_id.as_str()), Some("@nobody:example.org")] {
        let result = me.convert_to_dm(&chat, person).await;
        assert!(
            matches!(result, Err(mudrix_core::Error::DmPersonNeeded)),
            "{person:?}: {result:?}"
        );
    }
    me.convert_to_dm(&chat, Some(&third_id)).await?;
    listed_as(Some(&third_id)).await?;
    // Two changes at once: neither is lost
    let plain_room = me
        .create_room_with(CreateRoomOptions {
            name: "Also converted".into(),
            invite: vec![third_id.clone()],
            ..Default::default()
        })
        .await?;
    tokio::try_join!(
        me.convert_to_dm(&chat, Some(&other_id)),
        me.convert_to_dm(&plain_room, None),
    )?;
    let list = me.account_data("m.direct").await?.unwrap();
    assert_eq!(list[&other_id], json!([chat]));
    assert_eq!(list[&third_id], json!([plain_room]));
    me.convert_to_room(&chat).await?;
    me.convert_to_room(&plain_room).await?;
    assert_eq!(me.account_data("m.direct").await?.unwrap(), kept);
    listed_as(None).await?;
    println!("a room became a DM and a room again, and the rest of the list stayed");

    let recent = me.recent_user_messages(&room, &other_id).await?;
    assert!(recent.len() >= 3, "{recent:?}");
    me.redact_events(&room, &recent, None).await?;
    eventually("the redactions", async || {
        me.recent_user_messages(&room, &other_id)
            .await
            .ok()
            .filter(Vec::is_empty)
    })
    .await?;
    println!("removed {} recent messages of the other user", recent.len());

    assert_eq!(other.existing_dm(&me_id).await?, None);
    let dm = other.start_dm(&me_id).await?;
    assert_eq!(
        other.existing_dm(&me_id).await?.as_deref(),
        Some(dm.as_str())
    );
    let rooms = room_list_until(&me, "the DM invite", Some(&dm), |rooms| {
        find(rooms, &dm).is_some_and(|r| r.is_invite && r.is_direct)
    })
    .await?;
    let invite = find(&rooms, &dm).unwrap();
    assert_eq!(invite.dm_user_id.as_deref(), Some(other_id.as_str()));
    let info = me.invite_info(&dm).await?;
    println!(
        "DM invite is a DM from {:?} ({:?}), invited at {:?}",
        invite.dm_user_id, invite.dm_user_name, info.timestamp
    );

    // Starting a chat makes a new room while the invite waits, so there is no chat to open yet
    assert_eq!(me.existing_dm(&other_id).await?, None);
    me.accept_invite(&dm).await?;
    eventually("the accepted DM as the chat to open", async || {
        (me.existing_dm(&other_id).await.ok()?.as_deref() == Some(dm.as_str())).then_some(())
    })
    .await?;
    assert_eq!(me.start_dm(&other_id).await?, dm);
    let third = other_id.replacen(':', "-third:", 1);
    other.invite(&dm, &third).await?;
    eventually("the DM that became a group", async || {
        let mine = me.existing_dm(&other_id).await.ok()?;
        let theirs = other.existing_dm(&me_id).await.ok()?;
        (mine.is_none() && theirs.is_none()).then_some(())
    })
    .await?;
    other.kick(&dm, &third, None).await?;
    eventually("the DM with two people again", async || {
        (me.existing_dm(&other_id).await.ok()?.as_deref() == Some(dm.as_str())).then_some(())
    })
    .await?;
    me.leave(&dm).await?;
    eventually("no chat after leaving", async || {
        me.existing_dm(&other_id)
            .await
            .ok()?
            .is_none()
            .then_some(())
    })
    .await?;
    println!("the chat to open follows invites, groups and leaving");

    let space = other
        .create_room_with(CreateRoomOptions {
            name: "Invited space".into(),
            is_space: true,
            invite: vec![me_id.clone()],
            ..Default::default()
        })
        .await?;
    room_list_until(&me, "the space invite", Some(&space), |rooms| {
        find(rooms, &space).is_some_and(|r| r.is_invite && r.is_space)
    })
    .await?;
    println!("space invite in the room list");

    let knock_room = other
        .create_room_with(CreateRoomOptions {
            name: "Knock".into(),
            access: Some("knock".into()),
            encrypted: Some(false),
            ..Default::default()
        })
        .await?;
    let server = other_id.split_once(':').unwrap().1.to_owned();
    me.knock(&knock_room, None, &[server]).await?;
    room_list_until(&me, "the knocked room", Some(&knock_room), |rooms| {
        find(rooms, &knock_room).is_some_and(|r| r.is_knocked && !r.is_invite)
    })
    .await?;
    println!("knocked room flagged as knocked");

    let top = me
        .create_room_with(CreateRoomOptions {
            name: "Top".into(),
            is_space: true,
            ..Default::default()
        })
        .await?;
    let sub = me
        .create_room_with(CreateRoomOptions {
            name: "Sub".into(),
            is_space: true,
            parent_space_id: Some(top.clone()),
            ..Default::default()
        })
        .await?;
    let nested = me
        .create_room_with(CreateRoomOptions {
            name: "Nested room".into(),
            parent_space_id: Some(sub.clone()),
            ..Default::default()
        })
        .await?;
    let claims_parent = me
        .create_room_with(CreateRoomOptions {
            name: "Claims a parent".into(),
            is_space: true,
            ..Default::default()
        })
        .await?;
    me.set_state_event(
        &claims_parent,
        "m.space.parent",
        &top,
        json!({ "via": ["localhost"], "canonical": true }),
    )
    .await?;
    let spaces = spaces_until(&me, "top-level spaces", |spaces| {
        spaces.iter().any(|s| s.id == top)
            && spaces.iter().any(|s| s.id == claims_parent)
            && !spaces.iter().any(|s| s.id == sub)
    })
    .await?;
    println!(
        "top-level spaces follow m.space.child only ({} listed)",
        spaces.len()
    );
    let graph = me.space_graph().await?;
    let sub_node = graph.iter().find(|n| n.space_id == sub).unwrap();
    assert_eq!(sub_node.canonical_parent.as_deref(), Some(top.as_str()));
    assert!(sub_node
        .children
        .iter()
        .any(|c| c.room_id == nested && !c.via.is_empty()));
    let hierarchy = me.space_hierarchy(&top).await?;
    assert_eq!(
        hierarchy.space.as_ref().map(|s| s.name.as_str()),
        Some("Top")
    );
    assert!(hierarchy.complete);
    assert!(hierarchy
        .children
        .iter()
        .any(|c| c.id == sub && c.is_space && !c.via.is_empty()));
    println!("space graph has via and canonical parents; hierarchy includes the space itself");

    let (tx, rx) = oneshot::channel();
    let mut tx = Some(tx);
    let target = plain.clone();
    let watch = me.watch_room_account_data("m.tag", |pairs: Vec<(String, Value)>| {
        let order = pairs
            .iter()
            .find(|(id, _)| *id == target)
            .and_then(|(_, c)| c.pointer("/tags/m.favourite/order").cloned());
        if order == Some(json!(0.25)) {
            if let Some(tx) = tx.take() {
                let _ = tx.send(());
            }
        }
    });
    let set = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        me.set_favourite_order(&plain, Some(0.25)).await
    };
    tokio::select! {
        _ = rx => {},
        _ = watch => return Err("account data watch ended".into()),
        _ = tokio::time::sleep(Duration::from_secs(20)) => return Err("timed out waiting for m.tag".into()),
        result = async { set.await?; std::future::pending::<Result<(), mudrix_core::Error>>().await } => { result?; }
    }
    println!("favourite order arrives through the room account data watch");

    let local = me.local_room_settings(&plain).await?;
    assert!(local.power_levels.get("users").is_some());
    println!(
        "local settings: join rule {}, profile status writable: {}",
        local.join_rule,
        me.can_set_profile_field("io.github.kapsikkum.mudrix.status")
            .await?
    );

    for encrypted in [false, true] {
        let room = me
            .create_room_with(CreateRoomOptions {
                name: "Announcements".into(),
                encrypted: Some(encrypted),
                invite: vec![other_id.clone()],
                ..Default::default()
            })
            .await?;
        eventually("the invite", async || other.accept_invite(&room).await.ok()).await?;
        let mut levels = me
            .state_event(&room, "m.room.power_levels", "")
            .await?
            .unwrap();
        let sent_as = if encrypted {
            "m.room.encrypted"
        } else {
            "m.room.message"
        };
        for (level, may_post) in [(50, false), (0, true)] {
            levels["events"][sent_as] = json!(level);
            // Changed only once the open list has shown the old level, so the row has to follow
            let saw_old = Cell::new(false);
            let followed = room_list_until(&other, "the new level", None, |rooms| {
                let Some(row) = find(rooms, &room).filter(|r| r.is_encrypted == encrypted) else {
                    return false;
                };
                if row.can_post != may_post {
                    saw_old.set(true);
                }
                saw_old.get() && row.can_post == may_post
            });
            let change = async {
                while !saw_old.get() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                me.set_power_levels(&room, levels.clone()).await
            };
            let (followed, changed) = tokio::join!(followed, change);
            changed?;
            followed?;
        }
        room_list_until(&me, "the admin's row", None, |rooms| {
            find(rooms, &room).is_some_and(|r| r.can_post)
        })
        .await?;
    }
    println!("rooms the user can't post in say so, and follow the power levels");

    println!("All room checks passed in {:.1?}", started.elapsed());
    Ok(())
}
