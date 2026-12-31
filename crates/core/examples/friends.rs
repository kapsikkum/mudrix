//! End-to-end check of mutual friends with two accounts on one homeserver: send and accept,
//! remove, decline, cancel, crossed requests resolving to one room, and the friend-requests
//! switch reaching the public profile.
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example friends
//!
//! Both accounts live on the same server here; the state machine and room operations are the
//! same across servers, but cross-server timing needs a second homeserver by hand.

#![recursion_limit = "256"]

#[path = "common/mod.rs"]
mod common;

use std::{cell::RefCell, sync::Arc, time::Duration};

use futures_channel::oneshot;
use mudrix_core::{Friend, FriendRequestsOpen, FriendStatus, MudrixClient};

use common::BoxError;

async fn eventually<T>(
    what: &str,
    mut check: impl AsyncFnMut() -> Option<T>,
) -> Result<T, BoxError> {
    for _ in 0..60 {
        if let Some(value) = check().await {
            return Ok(value);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(format!("timed out waiting for {what}").into())
}

/// Watches the friends list until `done` holds for it.
async fn friends_until(
    // `watch_friends` takes `&Arc<Self>` so the shared worker can hold a `Weak`
    // back to this client; other helpers keep taking `&MudrixClient`.
    client: &Arc<MudrixClient>,
    what: &str,
    done: impl Fn(&[Friend]) -> bool,
) -> Result<Vec<Friend>, BoxError> {
    let (tx, rx) = oneshot::channel();
    let tx = RefCell::new(Some(tx));
    let watch = client.watch_friends(|friends| {
        if done(&friends) {
            if let Some(tx) = tx.borrow_mut().take() {
                let _ = tx.send(friends.clone());
            }
        }
    });
    tokio::select! {
        friends = rx => Ok(friends?),
        _ = watch => Err(format!("friends watch ended before {what}").into()),
        _ = tokio::time::sleep(Duration::from_secs(30)) => {
            Err(format!("timed out waiting for {what}").into())
        }
    }
}

fn row<'a>(friends: &'a [Friend], user_id: &str) -> Option<&'a Friend> {
    friends.iter().find(|f| f.user_id == user_id)
}

/// Keep the worker subscribed through the leave echo, as the app does. The
/// row can disappear before the homeserver sends the final membership event.
async fn forgotten(client: &Arc<MudrixClient>, room_id: &str, what: &str) -> Result<(), BoxError> {
    tokio::select! {
        result = eventually(what, async || {
            client.room_details(room_id).await.is_err().then_some(())
        }) => result,
        _ = client.watch_friends(|_| {}) => Err(format!("watch ended before {what}").into()),
    }
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let (alice, _, _) = common::register("friends", "alice").await?;
    let (bob, _, _) = common::register("friends", "bob").await?;
    // `watch_friends` needs `Arc<Self>` (see `friends_until`); every other call
    // below derefs/coerces `&Arc<MudrixClient>` to `&MudrixClient` as before.
    let alice = Arc::new(alice);
    let bob = Arc::new(bob);
    alice.start_sync().await?;
    bob.start_sync().await?;
    let alice_id = alice.user_id().unwrap();
    let bob_id = bob.user_id().unwrap();
    println!("two accounts signed in");

    // Bob takes requests (the default), published to his profile so Alice can see it.
    bob.set_friend_requests_open(true).await?;
    eventually("bob's profile to say open", async || {
        (alice.friend_requests_open_for(&bob_id).await == FriendRequestsOpen::Yes).then_some(())
    })
    .await?;
    println!("bob's profile says friend_requests_open, alice can read it");

    // Send, then accept. One room, mutual on both sides.
    let room_id = alice.send_friend_request(&bob_id, false).await?;
    friends_until(&alice, "alice's outgoing request", |friends| {
        row(friends, &bob_id).is_some_and(|f| f.status == FriendStatus::Outgoing)
    })
    .await?;
    friends_until(&bob, "bob's incoming request", |friends| {
        row(friends, &alice_id).is_some_and(|f| f.status == FriendStatus::Incoming)
    })
    .await?;
    println!("request sent: outgoing for alice, incoming for bob");
    bob.accept_friend_request(&alice_id).await?;
    let alice_friends = friends_until(&alice, "alice mutual", |friends| {
        row(friends, &bob_id).is_some_and(|f| f.status == FriendStatus::Friend)
    })
    .await?;
    let bob_friends = friends_until(&bob, "bob mutual", |friends| {
        row(friends, &alice_id).is_some_and(|f| f.status == FriendStatus::Friend)
    })
    .await?;
    assert_eq!(row(&alice_friends, &bob_id).unwrap().room_id, room_id);
    assert_eq!(row(&bob_friends, &alice_id).unwrap().room_id, room_id);
    println!("accepted: one mutual friendship room on both sides");
    // The hidden friendship room can't be turned into the chat, by command or otherwise
    for result in [
        alice.convert_to_dm(&room_id, None).await,
        alice.convert_to_room(&room_id).await,
    ] {
        assert!(
            matches!(result, Err(mudrix_core::Error::Unsupported(_))),
            "{result:?}"
        );
    }

    // The first message opens a DM and links it back to the friendship room; a
    // second open returns the same room, never the friendship room itself.
    assert_eq!(alice.existing_dm(&bob_id).await?, None);
    let dm_room = alice.start_dm(&bob_id).await?;
    assert_ne!(dm_room, room_id);
    friends_until(&alice, "alice's dm linked", |friends| {
        row(friends, &bob_id).is_some_and(|f| f.dm_room_id.as_deref() == Some(dm_room.as_str()))
    })
    .await?;
    assert_eq!(
        alice.existing_dm(&bob_id).await?.as_deref(),
        Some(dm_room.as_str())
    );
    assert_eq!(alice.start_dm(&bob_id).await?, dm_room);
    println!("dm opened and linked from the friendship room");

    // Remove: alice leaves and forgets; bob sees her leave and cleans up his own copy.
    alice.remove_friend(&bob_id).await?;
    friends_until(&alice, "alice unfriended", |friends| {
        row(friends, &bob_id).is_none()
    })
    .await?;
    friends_until(&bob, "bob unfriended", |friends| {
        row(friends, &alice_id).is_none()
    })
    .await?;
    forgotten(&alice, &room_id, "alice's removed room forgotten").await?;
    forgotten(&bob, &room_id, "bob's removed room forgotten").await?;
    println!("removed: both sides cleaned up");

    // Decline: bob declines alice's new request; alice's pending row goes away once his
    // leave arrives (she is told nothing directly).
    let declined_room = alice.send_friend_request(&bob_id, false).await?;
    assert_ne!(declined_room, room_id, "re-friending makes a new room");
    friends_until(&bob, "bob's second incoming", |friends| {
        row(friends, &alice_id).is_some_and(|f| f.status == FriendStatus::Incoming)
    })
    .await?;
    bob.decline_friend_request(&alice_id).await?;
    friends_until(&alice, "alice's declined request gone", |friends| {
        row(friends, &bob_id).is_none()
    })
    .await?;
    forgotten(&bob, &declined_room, "bob's declined room forgotten").await?;
    forgotten(&alice, &declined_room, "alice's declined room forgotten").await?;
    println!("declined: new room, bob declined, alice's request cleared");

    // Cancel: alice withdraws the invite, so it disappears from bob's list too.
    let cancelled_room = alice.send_friend_request(&bob_id, false).await?;
    friends_until(&bob, "bob's third incoming", |friends| {
        row(friends, &alice_id).is_some_and(|f| f.status == FriendStatus::Incoming)
    })
    .await?;
    alice.cancel_friend_request(&bob_id).await?;
    friends_until(&bob, "bob's cancelled request gone", |friends| {
        row(friends, &alice_id).is_none()
    })
    .await?;
    forgotten(&alice, &cancelled_room, "alice's cancelled room forgotten").await?;
    forgotten(&bob, &cancelled_room, "bob's cancelled room forgotten").await?;
    println!("cancelled: the invite was withdrawn before leaving");

    // Crossed requests: both send at once. The smaller room ID wins on both sides and the
    // loser is dropped once the winner is mutual.
    let (alice_send, bob_send) = tokio::join!(
        alice.send_friend_request(&bob_id, false),
        bob.send_friend_request(&alice_id, false),
    );
    let alice_room = alice_send?;
    let bob_room = bob_send?;
    assert_ne!(alice_room, bob_room);
    let winner = alice_room.clone().min(bob_room.clone());
    // Both watches must run together: whichever side holds the smaller room, the other
    // side accepts it from inside its own watch loop.
    let (alice_friends, bob_friends) = tokio::join!(
        friends_until(&alice, "alice crossed mutual", |friends| {
            row(friends, &bob_id).is_some_and(|f| f.status == FriendStatus::Friend)
        }),
        friends_until(&bob, "bob crossed mutual", |friends| {
            row(friends, &alice_id).is_some_and(|f| f.status == FriendStatus::Friend)
        }),
    );
    let alice_friends = alice_friends?;
    let bob_friends = bob_friends?;
    assert_eq!(row(&alice_friends, &bob_id).unwrap().room_id, winner);
    assert_eq!(row(&bob_friends, &alice_id).unwrap().room_id, winner);
    let loser = alice_room.max(bob_room);
    tokio::try_join!(
        forgotten(&alice, &loser, "alice's losing room forgotten"),
        forgotten(&bob, &loser, "bob's losing room forgotten"),
    )?;
    println!("crossed requests resolved to the smaller room on both sides");

    // The switch: turning it off reaches bob's profile, and alice's next send is refused.
    bob.set_friend_requests_open(false).await?;
    eventually("bob's profile to say closed", async || {
        (alice.friend_requests_open_for(&bob_id).await == FriendRequestsOpen::No).then_some(())
    })
    .await?;
    alice.remove_friend(&bob_id).await?;
    assert!(alice.send_friend_request(&bob_id, false).await.is_err());
    println!("switch off: profile says no, and sending is refused");
    bob.set_friend_requests_open(true).await?;

    println!("All friend checks passed");
    std::process::exit(0);
}
