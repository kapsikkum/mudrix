//! End-to-end check that rooms, spaces and friendships joined and left on another device of the account show up in and
//! vanish from the room list, with the app open and after a restart. Some servers, such as
//! Continuwuity, leave these changes out of the sync:
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example elsewhere

#![recursion_limit = "256"]

#[path = "common/mod.rs"]
mod common;

use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use mudrix_core::{Friend, FriendStatus, MudrixClient, RoomSummary, Session, SpaceSummary};
use serde_json::{json, Value};

use common::BoxError;

/// The account's other device: only makes requests, so the app has to learn of it from the server
fn elsewhere(session: &Session, path: &str, body: Value) -> Result<Value, BoxError> {
    let path = path.replace('!', "%21").replace(':', "%3A");
    let output = std::process::Command::new("curl")
        .args(["-sSf", "-X", "POST", "-H"])
        .arg(format!("Authorization: Bearer {}", session.access_token))
        .args(["-H", "Content-Type: application/json", "-d"])
        .arg(body.to_string())
        .arg(format!("{}/_matrix/client/v3/{path}", common::server()))
        .output()?;
    if !output.status.success() {
        return Err(format!("{path}: {}", String::from_utf8_lossy(&output.stderr)).into());
    }
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn create(session: &Session, name: &str) -> Result<String, BoxError> {
    let room = elsewhere(
        session,
        "createRoom",
        json!({ "name": name, "preset": "public_chat" }),
    )?;
    Ok(room["room_id"].as_str().unwrap().to_owned())
}

struct App {
    client: Arc<MudrixClient>,
    rooms: Arc<Mutex<Vec<RoomSummary>>>,
    spaces: Arc<Mutex<Vec<SpaceSummary>>>,
    friends: Arc<Mutex<Vec<Friend>>>,
    watches: Vec<tokio::task::JoinHandle<()>>,
}

impl App {
    async fn open(client: MudrixClient) -> Result<Self, BoxError> {
        let client = Arc::new(client);
        client.start_sync().await?;
        let rooms = Arc::new(Mutex::new(Vec::new()));
        let (watched, shown) = (client.clone(), rooms.clone());
        let watch_rooms = tokio::spawn(async move {
            let _ = watched
                .watch_rooms(500, futures_util::stream::pending(), |diffs| {
                    let mut rooms = shown.lock().unwrap();
                    for diff in diffs {
                        diff.apply(&mut rooms);
                    }
                })
                .await;
        });
        let spaces = Arc::new(Mutex::new(Vec::new()));
        let (watched, shown) = (client.clone(), spaces.clone());
        let watch_spaces = tokio::spawn(async move {
            watched
                .watch_spaces(|diffs| {
                    let mut spaces = shown.lock().unwrap();
                    for diff in diffs {
                        diff.apply(&mut spaces);
                    }
                })
                .await;
        });
        let friends = Arc::new(Mutex::new(Vec::new()));
        let (watched, shown) = (client.clone(), friends.clone());
        let watch_friends = tokio::spawn(async move {
            watched
                .watch_friends(|friends| *shown.lock().unwrap() = friends)
                .await;
        });
        Ok(Self {
            client,
            rooms,
            spaces,
            friends,
            watches: vec![watch_rooms, watch_spaces, watch_friends],
        })
    }

    async fn close(self) {
        self.client.stop_sync().await;
        for watch in self.watches {
            watch.abort();
            let _ = watch.await;
        }
    }

    async fn expect(
        &self,
        what: &str,
        failed: &mut Vec<String>,
        done: impl Fn(&[RoomSummary]) -> bool,
    ) {
        self.expect_app(what, failed, |app| done(&app.rooms.lock().unwrap()))
            .await;
    }

    async fn expect_app(&self, what: &str, failed: &mut Vec<String>, done: impl Fn(&Self) -> bool) {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(40) {
            if done(self) {
                println!("ok    {what} ({} ms)", started.elapsed().as_millis());
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        println!("FAIL  {what}");
        failed.push(what.to_owned());
    }

    fn has_space(&self, id: &str) -> bool {
        self.spaces.lock().unwrap().iter().any(|s| s.id == id)
    }

    /// Listed as a friend, with the friendship's room kept out of the room list
    fn is_friend(&self, room_id: &str) -> bool {
        gone(&self.rooms.lock().unwrap(), room_id)
            && self
                .friends
                .lock()
                .unwrap()
                .iter()
                .any(|f| f.room_id == room_id && f.status == FriendStatus::Friend)
    }
}

fn invited(rooms: &[RoomSummary], id: &str) -> bool {
    rooms.iter().any(|r| r.id == id && r.is_invite)
}

fn joined(rooms: &[RoomSummary], id: &str) -> bool {
    rooms
        .iter()
        .any(|r| r.id == id && !r.is_invite && r.name.is_some())
}

fn gone(rooms: &[RoomSummary], id: &str) -> bool {
    rooms.iter().all(|r| r.id != id)
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let (client, session, _) = common::register("elsewhere", "app").await?;
    let (friend_client, friend, _) = common::register("elsewhere", "friend").await?;
    let me = client.user_id().unwrap();
    let mut failed = Vec::new();
    let app = App::open(client).await?;

    let own = create(&session, "Own")?;
    app.expect("a new room shows", &mut failed, |r| joined(r, &own))
        .await;
    let theirs = create(&friend, "Theirs")?;
    elsewhere(&session, &format!("join/{theirs}"), json!({}))?;
    app.expect("a joined room shows", &mut failed, |r| joined(r, &theirs))
        .await;
    elsewhere(&session, &format!("rooms/{theirs}/leave"), json!({}))?;
    app.expect("a left room vanishes", &mut failed, |r| gone(r, &theirs))
        .await;
    elsewhere(&session, &format!("join/{theirs}"), json!({}))?;
    app.expect("a rejoined room shows", &mut failed, |r| joined(r, &theirs))
        .await;
    app.client.leave(&theirs).await?;
    app.expect("a room left here vanishes", &mut failed, |r| {
        gone(r, &theirs)
    })
    .await;
    elsewhere(&session, &format!("join/{theirs}"), json!({}))?;
    app.expect(
        "a room left here and rejoined elsewhere shows",
        &mut failed,
        |r| joined(r, &theirs),
    )
    .await;

    let space = elsewhere(
        &friend,
        "createRoom",
        json!({
            "name": "Space",
            "preset": "public_chat",
            "creation_content": { "type": "m.space" },
        }),
    )?["room_id"]
        .as_str()
        .unwrap()
        .to_owned();
    elsewhere(&session, &format!("join/{space}"), json!({}))?;
    app.expect_app("a joined space shows", &mut failed, |app| {
        app.has_space(&space)
    })
    .await;
    elsewhere(&session, &format!("rooms/{space}/leave"), json!({}))?;
    app.expect_app("a left space vanishes", &mut failed, |app| {
        !app.has_space(&space)
    })
    .await;

    let encrypted = elsewhere(
        &friend,
        "createRoom",
        json!({
            "name": "Encrypted",
            "preset": "public_chat",
            "initial_state": [{
                "type": "m.room.encryption",
                "state_key": "",
                "content": { "algorithm": "m.megolm.v1.aes-sha2" },
            }],
        }),
    )?["room_id"]
        .as_str()
        .unwrap()
        .to_owned();
    elsewhere(&session, &format!("join/{encrypted}"), json!({}))?;
    app.expect("an encrypted room shows as encrypted", &mut failed, |r| {
        r.iter().any(|r| r.id == encrypted && r.is_encrypted)
    })
    .await;

    let invites = [
        create(&friend, "Accepted")?,
        create(&friend, "Declined")?,
        create(&friend, "Open")?,
    ];
    for room in &invites {
        elsewhere(
            &friend,
            &format!("rooms/{room}/invite"),
            json!({ "user_id": me }),
        )?;
    }
    let [accepted, declined, open] = &invites;
    app.expect("invites show", &mut failed, |rooms| {
        invites.iter().all(|id| invited(rooms, id))
    })
    .await;
    elsewhere(&session, &format!("join/{accepted}"), json!({}))?;
    app.expect("an accepted invite is a joined room", &mut failed, |r| {
        joined(r, accepted)
    })
    .await;
    elsewhere(&session, &format!("rooms/{declined}/leave"), json!({}))?;
    app.expect("a declined invite vanishes", &mut failed, |r| {
        gone(r, declined)
    })
    .await;

    elsewhere(
        &friend,
        &format!("rooms/{accepted}/kick"),
        json!({ "user_id": me }),
    )?;
    app.expect(
        "a room the user was removed from vanishes",
        &mut failed,
        |r| gone(r, accepted),
    )
    .await;

    friend_client.start_sync().await?;
    let friendship = friend_client.send_friend_request(&me, false).await?;
    app.expect_app("a friend request arrives", &mut failed, |app| {
        app.friends
            .lock()
            .unwrap()
            .iter()
            .any(|f| f.room_id == friendship && f.status == FriendStatus::Incoming)
    })
    .await;
    elsewhere(&session, &format!("join/{friendship}"), json!({}))?;
    app.expect_app("an accepted friend shows", &mut failed, |app| {
        app.is_friend(&friendship)
    })
    .await;

    app.expect("an open invite stays", &mut failed, |r| invited(r, open))
        .await;
    app.close().await;
    elsewhere(&session, &format!("rooms/{own}/leave"), json!({}))?;
    elsewhere(&session, &format!("join/{accepted}"), json!({}))?;
    let later = create(&session, "Later")?;
    let client = MudrixClient::restore(session.clone(), common::store("elsewhere", "app")).await?;
    let app = App::open(client).await?;
    app.expect("a room left while closed vanishes", &mut failed, |r| {
        gone(r, &own) && joined(r, &later)
    })
    .await;
    app.expect("a room rejoined while closed shows", &mut failed, |r| {
        joined(r, accepted)
    })
    .await;
    app.expect_app("a friend stays after a restart", &mut failed, |app| {
        app.is_friend(&friendship)
    })
    .await;
    elsewhere(&session, &format!("rooms/{friendship}/leave"), json!({}))?;
    app.expect_app("a friend removed elsewhere vanishes", &mut failed, |app| {
        app.friends.lock().unwrap().is_empty()
    })
    .await;
    // Longer than a check takes, so a wrong change would show by now
    tokio::time::sleep(Duration::from_secs(5)).await;
    app.expect(
        "the open invite and joined rooms are still there",
        &mut failed,
        |r| {
            invited(r, open)
                && joined(r, accepted)
                && joined(r, &later)
                && joined(r, &encrypted)
                && gone(r, &friendship)
        },
    )
    .await;
    app.close().await;

    if failed.is_empty() {
        println!("all good");
        Ok(())
    } else {
        Err(format!("{} of the checks failed", failed.len()).into())
    }
}
