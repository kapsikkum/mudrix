//! End-to-end check of live locations (MSC3489), shared the way Element does it, in a plain and in
//! an encrypted room.
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example live_location

#![recursion_limit = "256"]

#[path = "common/mod.rs"]
mod common;

use std::{
    cell::RefCell,
    rc::Rc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use futures_util::StreamExt;
use mudrix_core::{
    CreateRoomOptions, EntryContent, LastMessageKind, LiveLocationView, MudrixClient, Notification,
    NotificationKind, RoomFilter, RoomSummary, TimelineEntry, TimelineKind,
};
use serde_json::json;
use tokio::task::{spawn_local, JoinHandle};

use common::BoxError;

const INFO: &str = "org.matrix.msc3672.beacon_info";
const BEACON: &str = "org.matrix.msc3672.beacon";
const MINUTE: u64 = 60_000;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

/// Starts a share on a phone whose clock is `skew` ms off; returns its event
async fn share(
    client: &MudrixClient,
    me: &str,
    room: &str,
    timeout: u64,
    skew: u64,
) -> Result<(), BoxError> {
    let content = json!({
        "live": true, "timeout": timeout, "description": null,
        "org.matrix.msc3488.ts": now() - skew,
        "org.matrix.msc3488.asset": { "type": "m.self" },
    });
    client.set_state_event(room, INFO, me, content).await?;
    Ok(())
}

async fn beacon(
    client: &MudrixClient,
    room: &str,
    share: &str,
    geo: &str,
    skew: u64,
) -> Result<String, BoxError> {
    let content = json!({
        "m.relates_to": { "rel_type": "m.reference", "event_id": share },
        "org.matrix.msc3488.location": { "uri": geo },
        "org.matrix.msc3488.ts": now() - skew,
    });
    Ok(client.send_event(room, BEACON, content).await?)
}

/// What one device shows of the room
#[derive(Clone, Default)]
struct Shown {
    entries: Rc<RefCell<Vec<TimelineEntry>>>,
    shares: Rc<RefCell<Vec<LiveLocationView>>>,
    tasks: Rc<RefCell<Vec<JoinHandle<()>>>>,
}

impl Shown {
    async fn open(client: &MudrixClient, room: &str) -> Result<Self, BoxError> {
        let timeline = Rc::new(client.timeline_of(room, TimelineKind::Main).await?);
        let shown = Shown::default();
        let (entries, watched) = (shown.entries.clone(), timeline.clone());
        let rows = spawn_local(async move {
            watched
                .watch(|diffs| {
                    for diff in diffs {
                        diff.apply(&mut entries.borrow_mut());
                    }
                })
                .await;
        });
        let shares = shown.shares.clone();
        let running = spawn_local(async move {
            timeline
                .watch_live_locations(|views| *shares.borrow_mut() = views)
                .await;
        });
        shown.tasks.borrow_mut().extend([rows, running]);
        Ok(shown)
    }

    fn close(&self) {
        self.tasks.borrow().iter().for_each(JoinHandle::abort);
    }

    fn row(&self, id: &str) -> Option<LiveLocationView> {
        self.entries.borrow().iter().find_map(|entry| match entry {
            TimelineEntry::Event {
                event_id: Some(event),
                content: EntryContent::LiveLocation { share },
                ..
            } if event == id => Some(share.clone()),
            _ => None,
        })
    }

    fn of(&self, user: &str) -> Option<LiveLocationView> {
        let shares = self.shares.borrow();
        shares.iter().find(|share| share.user_id == user).cloned()
    }

    fn rows(&self) -> usize {
        self.entries.borrow().len()
    }

    /// Where `user` is, when the row and the list of running shares agree
    fn place(&self, user: &str) -> Option<(f64, f64)> {
        let share = self.of(user)?;
        assert!(!share.ended);
        if let Some(row) = self.row(&share.event_id) {
            if row != share {
                return None;
            }
        }
        share.place.map(|place| (place.latitude, place.longitude))
    }
}

async fn until<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> Result<T, BoxError> {
    for _ in 0..300 {
        if let Some(found) = check() {
            println!("  ok: {what}");
            return Ok(found);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(format!("timed out: {what}").into())
}

async fn check(encrypted: bool) -> Result<(), BoxError> {
    let name = if encrypted { "live-encrypted" } else { "live" };
    println!("{name}");
    let (ash, ash_session, ash_account) = common::register(name, "ash").await?;
    let (bo, bo_session, bo_account) = common::register(name, "bo").await?;
    let (eve, eve_session, _) = common::register(name, "eve").await?;
    for client in [&ash, &bo, &eve] {
        client.start_sync().await?;
    }
    let (ash_id, eve_id) = (&*ash_session.user_id, &*eve_session.user_id);
    let bo = Rc::new(bo);
    let room = ash
        .create_room_with(CreateRoomOptions {
            name: "Live".into(),
            encrypted: Some(encrypted),
            invite: vec![bo_session.user_id.clone(), eve_session.user_id.clone()],
            power_levels: Some(json!({ "events": { INFO: 0 } })),
            ..Default::default()
        })
        .await?;
    bo.join(&room, &[]).await?;
    eve.join(&room, &[]).await?;
    tokio::time::sleep(Duration::from_secs(3)).await;

    let summaries: Rc<RefCell<Vec<RoomSummary>>> = Rc::default();
    let notifications: Rc<RefCell<Vec<Notification>>> = Rc::default();
    let (client, list) = (bo.clone(), summaries.clone());
    spawn_local(async move {
        let all = futures_util::stream::iter([RoomFilter::default()])
            .chain(futures_util::stream::pending());
        let _ = client
            .watch_rooms(50, Box::pin(all), |diffs| {
                for diff in diffs {
                    diff.apply(&mut list.borrow_mut());
                }
            })
            .await;
    });
    let (client, got) = (bo.clone(), notifications.clone());
    spawn_local(async move {
        client
            .watch_notifications(|notification| got.borrow_mut().push(notification))
            .await;
    });
    let seen = Shown::open(&bo, &room).await?;
    ash.send_event(
        &room,
        "m.room.message",
        json!({ "msgtype": "m.text", "body": "hi" }),
    )
    .await?;
    until("the room is open", || (seen.rows() > 3).then_some(())).await?;

    share(&ash, ash_id, &room, 15 * MINUTE, 0).await?;
    let first = until("a share starts", || seen.of(ash_id)).await?;
    assert_eq!(first.place, None);
    assert!(!first.is_own && first.until > now() + 14 * MINUTE);
    until("its message shows it", || {
        seen.row(&first.event_id).filter(|row| *row == first)
    })
    .await?;
    until("the room list names it", || {
        let summaries = summaries.borrow();
        let last = summaries
            .iter()
            .find(|r| r.id == room)?
            .last_message
            .clone()?;
        (last.kind == LastMessageKind::LiveLocation).then_some(())
    })
    .await?;
    until("it notifies", || {
        let notifications = notifications.borrow();
        let found = notifications
            .iter()
            .find(|n| n.event_id == first.event_id)?;
        assert_eq!(found.kind, NotificationKind::LiveLocation);
        Some(())
    })
    .await?;

    let rows = seen.rows();
    beacon(&ash, &room, &first.event_id, "geo:1,1;u=5", 0).await?;
    until("the first place", || {
        (seen.place(ash_id)? == (1.0, 1.0)).then_some(())
    })
    .await?;
    beacon(&eve, &room, &first.event_id, "geo:66,6", 0).await?;
    beacon(&ash, &room, &first.event_id, "javascript:alert(1)", 0).await?;
    let second = beacon(&ash, &room, &first.event_id, "geo:2,2", 0).await?;
    until("the next place", || {
        (seen.place(ash_id)? == (2.0, 2.0)).then_some(())
    })
    .await?;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(seen.place(ash_id), Some((2.0, 2.0)));
    assert_eq!(seen.rows(), rows, "no row for an update");

    ash.redact_events(&room, &[second], None).await?;
    until("a deleted place is gone", || {
        (seen.place(ash_id)? == (1.0, 1.0)).then_some(())
    })
    .await?;

    share(&eve, eve_id, &room, 5_000, 60 * MINUTE).await?;
    let eves = until("another share next to it", || seen.of(eve_id)).await?;
    beacon(&eve, &room, &eves.event_id, "geo:3,3", 60 * MINUTE).await?;
    until("its place, in spite of a wrong clock", || {
        let place = seen.of(eve_id)?.place?;
        (now().abs_diff(place.timestamp) < 10_000).then_some(())
    })
    .await?;
    until("it ends by time", || {
        let row = seen.row(&eves.event_id)?;
        (seen.of(eve_id).is_none() && row.ended && row.place.is_none()).then_some(())
    })
    .await?;

    // Bo's other device signs in now
    let (late, _) = common::sign_in(name, "late", &bo_account).await?;
    late.start_sync().await?;
    let late_shown = loop {
        match Shown::open(&late, &room).await {
            Ok(shown) => break shown,
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    };
    until("a device that signs in later sees the share", || {
        late_shown.of(ash_id)
    })
    .await?;
    if encrypted {
        // It has no keys for what was sent before it existed
        tokio::time::sleep(Duration::from_secs(3)).await;
        beacon(&ash, &room, &first.event_id, "geo:1,1", 0).await?;
    }
    until("and the place", || {
        (late_shown.place(ash_id)? == (1.0, 1.0)).then_some(())
    })
    .await?;

    late.stop_sync().await;
    beacon(&ash, &room, &first.event_id, "geo:4,4", 0).await?;
    for n in 0..40 {
        let text = json!({ "msgtype": "m.text", "body": format!("{n}") });
        ash.send_event(&room, "m.room.message", text).await?;
    }
    late.start_sync().await?;
    until("a place sent while it was offline", || {
        (late_shown.place(ash_id)? == (4.0, 4.0)).then_some(())
    })
    .await?;
    late_shown.close();

    share(&ash, ash_id, &room, 15 * MINUTE, 0).await?;
    let again = until("a new share replaces the first", || {
        let share = seen.of(ash_id)?;
        let over = seen.row(&first.event_id).is_none_or(|row| row.ended);
        (share.event_id != first.event_id && over).then_some(share)
    })
    .await?;
    beacon(&ash, &room, &first.event_id, "geo:5,5", 0).await?;
    beacon(&ash, &room, &again.event_id, "geo:6,6", 0).await?;
    until("only the new one moves", || {
        (seen.place(ash_id)? == (6.0, 6.0)).then_some(())
    })
    .await?;

    let (other, _) = common::sign_in(name, "other", &ash_account).await?;
    other.start_sync().await?;
    let other_shown = loop {
        match Shown::open(&other, &room).await {
            Ok(shown) => break shown,
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    };
    until("the sharer's other device sees it as its own", || {
        other_shown.of(ash_id).filter(|share| share.is_own)
    })
    .await?;
    other.timeline(&room).await?.stop_live_location().await?;
    until("stopped early", || {
        let row = seen.row(&again.event_id)?;
        (seen.of(ash_id).is_none() && row.ended && row.place.is_none()).then_some(())
    })
    .await?;
    other_shown.close();
    beacon(&ash, &room, &again.event_id, "geo:7,7", 0).await?;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(seen.of(ash_id).is_none());

    share(&eve, eve_id, &room, 15 * MINUTE, 0).await?;
    let eves = until("one more share", || seen.of(eve_id)).await?;
    until("its message", || seen.row(&eves.event_id)).await?;
    eve.redact_events(&room, std::slice::from_ref(&eves.event_id), None)
        .await?;
    until("deleted", || {
        (seen.of(eve_id).is_none() && seen.row(&eves.event_id).is_none()).then_some(())
    })
    .await?;
    seen.close();
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async {
            check(false).await?;
            check(true).await
        })
        .await?;
    println!("live locations work");
    std::process::exit(0)
}
