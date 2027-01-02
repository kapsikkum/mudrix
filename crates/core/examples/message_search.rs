//! End-to-end check of message search: encrypted rooms on this device, unencrypted ones with the
//! server's help, what must not be found, and how far back the search says it went.
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example message_search
//!
//! With a number as the argument, it instead measures a search of an encrypted room with that many
//! messages.

#![recursion_limit = "256"]

#[path = "common/mod.rs"]
mod common;

use std::time::{Duration, Instant};

use common::BoxError;
use mudrix_core::{CreateRoomOptions, MessageSearch, MudrixClient, TimelineKind};
use serde_json::{json, Value};

const EXAMPLE: &str = "search";
const MESSAGE: &str = "m.room.message";

fn text(body: &str) -> Value {
    json!({ "msgtype": "m.text", "body": body })
}

async fn search(
    client: &MudrixClient,
    term: &str,
    room: Option<&str>,
    limit: u32,
) -> Result<MessageSearch, BoxError> {
    let mut last = None;
    client
        .watch_message_search(term, room, limit, |found| last = Some(found))
        .await?;
    let last: MessageSearch = last.ok_or("no results reported")?;
    if last.reach.is_none() {
        return Err("the search never finished".into());
    }
    Ok(last)
}

/// Searches until exactly the messages `bodies` are found, in this order
async fn expect(
    what: &str,
    client: &MudrixClient,
    term: &str,
    room: Option<&str>,
    bodies: &[&str],
) -> Result<MessageSearch, BoxError> {
    let started = Instant::now();
    loop {
        let found = search(client, term, room, 50).await?;
        let found_bodies: Vec<_> = found.hits.iter().map(|hit| hit.body.as_str()).collect();
        if found_bodies == bodies {
            println!("ok: {what}");
            return Ok(found);
        }
        if started.elapsed() > Duration::from_secs(20) {
            return Err(format!("{what}: {found_bodies:?} for {term:?}, not {bodies:?}").into());
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

async fn make_room(
    owner: &MudrixClient,
    guests: &[(&MudrixClient, &str)],
    encrypted: bool,
) -> Result<String, BoxError> {
    let room = owner
        .create_room_with(CreateRoomOptions {
            name: if encrypted { "Secret" } else { "Open" }.into(),
            encrypted: Some(encrypted),
            invite: guests.iter().map(|(_, id)| (*id).to_owned()).collect(),
            ..Default::default()
        })
        .await?;
    for (guest, _) in guests {
        guest.join(&room, &[]).await?;
    }
    // Everyone has to know the others' devices before the first encrypted message
    tokio::time::sleep(Duration::from_secs(3)).await;
    Ok(room)
}

async fn edit(client: &MudrixClient, room: &str, of: &str, body: &str) -> Result<String, BoxError> {
    let mut content = text(&format!("* {body}"));
    content["m.new_content"] = text(body);
    content["m.relates_to"] = json!({ "rel_type": "m.replace", "event_id": of });
    Ok(client.send_event(room, MESSAGE, content).await?)
}

async fn check_room(
    alice: &MudrixClient,
    bob: &MudrixClient,
    troll: &MudrixClient,
    room: &str,
    here: &str,
) -> Result<(), BoxError> {
    println!("In the {here} room");
    let say = |client, body: String| async move {
        let client: &MudrixClient = client;
        client.send_event(room, MESSAGE, text(&body)).await
    };
    let scope = Some(room);
    let first = say(alice, format!("{here} train to Köln")).await?;
    let secret = say(alice, format!("{here} parcel to delete")).await?;
    say(troll, format!("{here} noise")).await?;
    let mut reply = text(&format!("{here} platform nine"));
    reply["m.relates_to"] = json!({ "rel_type": "m.thread", "event_id": first });
    alice.send_event(room, MESSAGE, reply).await?;
    let train = format!("{here} train to Köln");
    expect(
        "finds all words in any order",
        bob,
        "koln rain",
        scope,
        &[&train],
    )
    .await?;
    expect("needs every word", bob, "koln platform", scope, &[]).await?;
    let nine = format!("{here} platform nine");
    let found = expect("finds a thread's reply", bob, "platform", scope, &[&nine]).await?;
    let hit = &found.hits[0];
    if hit.thread_root.as_ref() != Some(&first) || hit.room_name.is_none() {
        return Err(format!("the reply lacks its thread or room: {hit:?}").into());
    }
    let noise = format!("{here} noise");
    expect("doesn't find an ignored user", bob, "noise", scope, &[]).await?;
    expect("but others do", alice, "noise", scope, &[&noise]).await?;

    let parcel = format!("{here} parcel to delete");
    expect(
        "finds what will be deleted",
        bob,
        "parcel",
        scope,
        &[&parcel],
    )
    .await?;
    alice.redact_events(room, &[secret], None).await?;
    expect("a deleted message is gone", bob, "parcel", scope, &[]).await?;

    let edited = format!("{here} bus to Bonn");
    edit(alice, room, &first, &format!("{here} plane")).await?;
    edit(alice, room, &first, &edited).await?;
    let found = expect("finds the newest text", bob, "bonn", scope, &[&edited]).await?;
    if found.hits[0].event_id != first {
        return Err("an edited message should be found as itself".into());
    }
    expect("not the one before", bob, "plane", scope, &[]).await?;
    expect("nor the first one", bob, "train", scope, &[]).await?;
    Ok(())
}

fn memory(what: &str) -> Result<u64, BoxError> {
    let status = std::fs::read_to_string("/proc/self/status")?;
    let line = status.lines().find(|line| line.starts_with(what));
    let size = line.and_then(|line| line.split_whitespace().nth(1));
    Ok(size.ok_or("no memory size")?.parse::<u64>()? / 1024)
}

async fn measure(count: usize) -> Result<(), BoxError> {
    let (alice, _, _) = common::register(EXAMPLE, "a").await?;
    let (bob, bob_session, _) = common::register(EXAMPLE, "b").await?;
    alice.start_sync().await?;
    bob.start_sync().await?;
    let room = make_room(&alice, &[(&bob, &bob_session.user_id)], true).await?;
    // One after another: the SDK can't switch to a new key while it encrypts other messages
    for n in 0..count {
        let body = match n % 1000 {
            0 => format!("needle {n}"),
            _ => format!("message {n} with a handful of words, as people write them"),
        };
        alice.send_event(&room, MESSAGE, text(&body)).await?;
    }
    println!("sent {count} messages");
    tokio::time::sleep(Duration::from_secs(3)).await;
    let before = search(&bob, "needle", Some(&room), 50).await?;
    println!("before loading the rest: {:?}", before.reach);
    let started = Instant::now();
    while !bob.load_older_messages(&room).await? {}
    println!("loaded the rest in {:?}", started.elapsed());
    let resident = memory("VmRSS")?;
    for term in ["needle", "message", "nothing like this"] {
        let started = Instant::now();
        let found = search(&bob, term, Some(&room), 50).await?;
        println!(
            "{term:?}: {} hits, more: {}, {:?}, {:?}",
            found.hits.len(),
            found.more,
            started.elapsed(),
            found.reach
        );
    }
    println!(
        "memory: {resident} MB before, {} MB after, {} MB at most",
        memory("VmRSS")?,
        memory("VmHWM")?
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    if std::env::var("RUST_LOG").is_ok() {
        tracing_subscriber::fmt()
            .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
            .init();
    }
    if let Some(count) = std::env::args().nth(1) {
        return measure(count.parse()?).await;
    }
    let (alice, _, _) = common::register(EXAMPLE, "a").await?;
    let (bob, bob_session, bob_account) = common::register(EXAMPLE, "b").await?;
    let (troll, troll_session, _) = common::register(EXAMPLE, "t").await?;
    bob.ignore_user(&troll_session.user_id).await?;
    for client in [&alice, &bob, &troll] {
        client.start_sync().await?;
    }
    let guests = [
        (&bob, bob_session.user_id.as_str()),
        (&troll, troll_session.user_id.as_str()),
    ];
    let secret = make_room(&alice, &guests, true).await?;
    let open = make_room(&alice, &guests, false).await?;
    check_room(&alice, &bob, &troll, &secret, "secret").await?;
    check_room(&alice, &bob, &troll, &open, "open").await?;

    println!("In every room");
    let both = ["open bus to Bonn", "secret bus to Bonn"];
    let found = expect("finds both, the newest first", &bob, "bonn", None, &both).await?;
    println!("  {:?}", found.reach);
    let found = search(&bob, "bonn", None, 1).await?;
    if found.hits.len() != 1 || !found.more {
        return Err(format!("one of two should say there are more: {found:?}").into());
    }
    println!("ok: says when there are more");

    println!("On a new device without the keys");
    for n in 0..60 {
        alice
            .send_event(&open, MESSAGE, text(&format!("filler {n}")))
            .await?;
    }
    let (device, _) = common::sign_in(EXAMPLE, "new", &bob_account).await?;
    device.start_sync().await?;
    let both = ["open bus to Bonn"];
    expect(
        "the server finds what isn't stored",
        &device,
        "bonn",
        None,
        &both,
    )
    .await?;
    let started = Instant::now();
    while !device.load_older_messages(&secret).await? {}
    let reach = search(&device, "bonn", Some(&secret), 50)
        .await?
        .reach
        .unwrap();
    println!("  {reach:?} after {:?}", started.elapsed());
    if reach.undecryptable == 0 || reach.partial_rooms != 0 {
        return Err("it should say what can't be decrypted, and that it has it all".into());
    }
    println!("ok: says what can't be decrypted");

    println!("A message from long ago");
    let old = search(&device, "bonn", Some(&open), 50).await?.hits;
    let old = &old.first().ok_or("the old message is not found")?.event_id;
    let timeline = device.timeline_of(&open, TimelineKind::Unread).await?;
    if !timeline.show_event(old).await? {
        return Err("the chat doesn't open at an old message".into());
    }
    println!("ok: the chat opens at it");

    bob.leave(&secret).await?;
    expect(
        "a room that was left isn't searched",
        &bob,
        "bonn",
        None,
        &both,
    )
    .await?;
    bob.stop_sync().await;
    Ok(())
}
