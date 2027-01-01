//! Live locations others share in a room (MSC3489): who is sharing now, until when, and the last
//! place they were.

use std::{collections::HashMap, time::Duration};

use eyeball_im::VectorDiff;
use futures_util::future::{select, Either};
use matrix_sdk::{
    deserialized_responses::{SyncOrStrippedState, TimelineEvent},
    event_cache::{RoomEventCache, RoomEventCacheUpdate},
    room::{IncludeRelations, RelationsOptions},
    ruma::{
        events::{
            beacon::OriginalSyncBeaconEvent,
            beacon_info::{BeaconInfoEventContent, OriginalSyncBeaconInfoEvent},
            relation::RelationType,
            room::member::MembershipState,
            SyncStateEvent,
        },
        uint, MilliSecondsSinceUnixEpoch, OwnedEventId,
    },
    Room,
};
use serde::Serialize;
use tokio::sync::{broadcast::error::RecvError, watch};

use crate::rooms::event_cache_of;

pub(crate) const BEACON_INFO_TYPES: [&str; 2] = ["org.matrix.msc3672.beacon_info", "m.beacon_info"];

/// How often to look whether a share is over, as timers stand still while a device sleeps
const RECHECK: Duration = Duration::from_secs(60);
const SERVER_TIMEOUT: Duration = Duration::from_secs(15);
/// The latest date JavaScript can show
const MAX_TIME_MS: u64 = 8_640_000_000_000_000;

/// Someone sharing where they are for a while (MSC3489)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LiveLocationView {
    /// The event that started it: its message in the timeline, if that is loaded
    pub event_id: String,
    pub user_id: String,
    pub user_name: Option<String>,
    pub is_own: bool,
    /// Milliseconds since the Unix epoch
    pub started_at: u64,
    /// When it ends unless stopped before, in milliseconds since the Unix epoch
    pub until: u64,
    /// Over: its time is up, it was stopped, or the same person started another one
    pub ended: bool,
    /// The last place sent, as long as the share runs
    pub place: Option<LivePlace>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LivePlace {
    pub latitude: f64,
    pub longitude: f64,
    /// When they were there, in milliseconds since the Unix epoch
    pub timestamp: u64,
}

fn millis(time: MilliSecondsSinceUnixEpoch) -> u64 {
    u64::from(time.0)
}

fn now_ms() -> u64 {
    millis(MilliSecondsSinceUnixEpoch::now())
}

/// `geo:lat,long` with optional altitude and parameters (RFC 5870); `None` when it isn't a place
/// on Earth
fn parse_geo_uri(uri: &str) -> Option<(f64, f64)> {
    let number = |text: &str| {
        let digits = text.strip_prefix('-').unwrap_or(text);
        let plain = digits.starts_with(|c: char| c.is_ascii_digit())
            && digits.chars().all(|c| c.is_ascii_digit() || c == '.');
        plain.then(|| text.parse::<f64>().ok()).flatten()
    };
    let scheme = uri.get(..4)?;
    if !scheme.eq_ignore_ascii_case("geo:") {
        return None;
    }
    let mut parameters = uri[4..].split(';');
    let mut coordinates = parameters.next()?.split(',');
    let latitude = number(coordinates.next()?)?;
    let longitude = number(coordinates.next()?)?;
    let other_planet = parameters.any(|parameter| {
        parameter.split_once('=').is_some_and(|(name, value)| {
            name.eq_ignore_ascii_case("crs") && !value.eq_ignore_ascii_case("wgs84")
        })
    });
    (!other_planet && latitude.abs() <= 90.0 && longitude.abs() <= 180.0)
        .then_some((latitude, longitude))
}

impl LiveLocationView {
    /// A share as its event alone tells it. Whether it still runs is up to the room's state.
    pub(crate) fn ended(
        event_id: Option<&str>,
        user_id: &str,
        is_own: bool,
        started_at: u64,
        timeout: Duration,
    ) -> Self {
        LiveLocationView {
            event_id: event_id.unwrap_or_default().to_owned(),
            user_id: user_id.to_owned(),
            user_name: None,
            is_own,
            started_at,
            until: end_of(started_at, timeout),
            ended: true,
            place: None,
        }
    }
}

/// The server's time of the start counts: the phone's own clock may be wrong
fn end_of(started_at: u64, timeout: Duration) -> u64 {
    let timeout = u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX);
    started_at.saturating_add(timeout).min(MAX_TIME_MS)
}

/// A share the room's state says is running
struct Share {
    info: OriginalSyncBeaconInfoEvent,
    name: Option<String>,
}

impl Share {
    fn started_at(&self) -> u64 {
        millis(self.info.origin_server_ts)
    }

    fn until(&self) -> u64 {
        end_of(self.started_at(), self.info.content.timeout)
    }

    /// The place a beacon gives, if it is one of this share's: sent by the person sharing, about
    /// this share, and before its end
    fn place(&self, beacon: &OriginalSyncBeaconEvent) -> Option<LivePlace> {
        if beacon.sender != self.info.sender
            || beacon.content.relates_to.event_id != self.info.event_id
        {
            return None;
        }
        let (latitude, longitude) = parse_geo_uri(&beacon.content.location.uri)?;
        // A beacon may be sent late, so its own time counts, set right by how far that phone's
        // clock was off when the share started
        let sent = millis(beacon.origin_server_ts);
        let timestamp = millis(beacon.content.ts)
            .saturating_add(self.started_at())
            .saturating_sub(millis(self.info.content.ts))
            .min(sent);
        (timestamp <= self.until()).then_some(LivePlace {
            latitude,
            longitude,
            timestamp,
        })
    }

    fn view(&self, own: bool, place: Option<LivePlace>) -> LiveLocationView {
        LiveLocationView {
            event_id: self.info.event_id.to_string(),
            user_id: self.info.sender.to_string(),
            user_name: self.name.clone(),
            is_own: own,
            started_at: self.started_at(),
            until: self.until(),
            ended: false,
            place,
        }
    }
}

/// The shares running now, longest running first. State holds one per person, so starting another
/// one replaces the first.
async fn running(room: &Room) -> Vec<Share> {
    let Ok(infos) = room
        .get_state_events_static::<BeaconInfoEventContent>()
        .await
    else {
        return Vec::new();
    };
    let now = now_ms();
    let mut shares = Vec::new();
    for info in infos {
        let Ok(SyncOrStrippedState::Sync(SyncStateEvent::Original(info))) = info.deserialize()
        else {
            continue;
        };
        let mut share = Share { info, name: None };
        if !share.info.content.live
            || share.info.state_key != share.info.sender
            || share.until() <= now
            || room.client().is_user_ignored(&share.info.sender).await
        {
            continue;
        }
        if let Ok(Some(member)) = room.get_member_no_sync(&share.info.sender).await {
            if *member.membership() != MembershipState::Join {
                continue;
            }
            share.name = member.display_name().map(ToOwned::to_owned);
        }
        shares.push(share);
    }
    shares.sort_by(|a, b| {
        (a.started_at(), &a.info.event_id).cmp(&(b.started_at(), &b.info.event_id))
    });
    shares
}

fn beacon(event: &TimelineEvent) -> Option<OriginalSyncBeaconEvent> {
    let event_type = event.raw().get_field::<String>("type").ok()??;
    if !matches!(
        event_type.as_str(),
        "org.matrix.msc3672.beacon" | "m.beacon"
    ) {
        return None;
    }
    event.raw().deserialize_as_unchecked().ok()
}

/// The last place of each running share, with the beacon that gave it
#[derive(Default)]
struct Places(HashMap<OwnedEventId, (OwnedEventId, LivePlace)>);

impl Places {
    fn add(&mut self, shares: &[Share], event: &TimelineEvent) {
        let Some(beacon) = beacon(event) else {
            return;
        };
        let share = shares
            .iter()
            .find(|share| share.info.event_id == beacon.content.relates_to.event_id);
        let Some(place) = share.and_then(|share| share.place(&beacon)) else {
            return;
        };
        let id = beacon.content.relates_to.event_id;
        if self
            .0
            .get(&id)
            .is_none_or(|(_, last)| place.timestamp >= last.timestamp)
        {
            self.0.insert(id, (beacon.event_id, place));
        }
    }

    fn views(&self, shares: &[Share], room: &Room) -> Vec<LiveLocationView> {
        shares
            .iter()
            .map(|share| {
                let place = self.0.get(&share.info.event_id).map(|(_, place)| *place);
                share.view(share.info.sender == room.own_user_id(), place)
            })
            .collect()
    }
}

/// What the store knows, without a request
async fn stored(room: &Room, cache: &RoomEventCache) -> (Vec<Share>, Places) {
    let shares = running(room).await;
    let mut places = Places::default();
    for share in &shares {
        let beacons = cache
            .find_event_relations(&share.info.event_id, Some(vec![RelationType::Reference]))
            .await
            .unwrap_or_default();
        for beacon in &beacons {
            places.add(&shares, beacon);
        }
    }
    (shares, places)
}

/// The shares whose beacons were read from the server, and when to ask again
#[derive(Default)]
struct Asked(HashMap<OwnedEventId, u64>);

impl Asked {
    fn is_due(&self, share: &Share, now: u64) -> bool {
        self.0
            .get(&share.info.event_id)
            .is_none_or(|again| *again <= now)
    }

    /// Without an answer, or while the newest beacon can't be read (its key may still come), it
    /// is worth asking again, but not for every message that arrives meanwhile
    fn answered(&mut self, share: &Share, beacons: Option<&[TimelineEvent]>, now: u64) {
        let complete = beacons.is_some_and(|b| b.first().is_none_or(|e| !e.kind.is_utd()));
        let again = if complete {
            u64::MAX
        } else {
            now.saturating_add(RECHECK.as_millis() as u64)
        };
        self.0.insert(share.info.event_id.clone(), again);
    }
}

/// The newest beacons of a share; `None` when the server didn't answer
async fn server_beacons(room: &Room, share: &Share) -> Option<Vec<TimelineEvent>> {
    let options = RelationsOptions {
        limit: Some(uint!(20)),
        include_relations: IncludeRelations::RelationsOfType(RelationType::Reference),
        ..Default::default()
    };
    let request = room.relations(share.info.event_id.clone(), options);
    let page = matrix_sdk::timeout::timeout(request, SERVER_TIMEOUT).await;
    Some(page.ok()?.ok()?.chunk)
}

/// What an update of the room's messages changes for its live locations
#[derive(Default)]
struct Changes {
    /// Someone started or stopped
    shares: bool,
    /// A beacon or a share was deleted
    deleted: bool,
    /// Messages may be missing, beacons among them
    gap: bool,
}

impl Changes {
    fn of(diffs: &[VectorDiff<TimelineEvent>], shares: &[Share], places: &Places) -> Self {
        let mut changes = Changes::default();
        for diff in diffs {
            changes.gap |= matches!(diff, VectorDiff::Clear | VectorDiff::Reset { .. });
            crate::timeline::diff_values(diff, |event| {
                changes.shares |= event
                    .raw()
                    .get_field::<String>("type")
                    .ok()
                    .flatten()
                    .is_some_and(|t| BEACON_INFO_TYPES.contains(&t.as_str()));
                changes.deleted |=
                    crate::server_threads::redacted_id(event).is_some_and(|redacted| {
                        shares.iter().any(|share| share.info.event_id == redacted)
                            || places.0.values().any(|(beacon, _)| *beacon == redacted)
                    });
            });
        }
        changes
    }
}

/// The running shares as the store knows them, to show before [`keep_up`] has asked the server
pub(crate) async fn load(room: &Room, views: &watch::Sender<Vec<LiveLocationView>>) {
    if let Ok((cache, _handles)) = event_cache_of(room).await {
        let (shares, places) = stored(room, &cache).await;
        publish(views, places.views(&shares, room));
    }
}

fn publish(views: &watch::Sender<Vec<LiveLocationView>>, new: Vec<LiveLocationView>) {
    views.send_if_modified(|current| {
        let changed = *current != new;
        *current = new;
        changed
    });
}

/// Keeps `views` current until dropped
pub(crate) async fn keep_up(room: &Room, views: &watch::Sender<Vec<LiveLocationView>>) {
    let Ok((cache, _handles)) = event_cache_of(room).await else {
        return;
    };
    let Ok((_, mut updates)) = cache.subscribe().await else {
        return;
    };
    let (mut shares, mut places) = stored(room, &cache).await;
    // Beacons sent while this device was offline, or before it joined, are only on the server
    let mut asked = Asked::default();
    loop {
        publish(views, places.views(&shares, room));
        for share in &shares {
            if asked.is_due(share, now_ms()) {
                let beacons = server_beacons(room, share).await;
                asked.answered(share, beacons.as_deref(), now_ms());
                for beacon in beacons.iter().flatten() {
                    places.add(&shares, beacon);
                }
            }
        }
        publish(views, places.views(&shares, room));

        let now = now_ms();
        let next_end = shares.iter().map(|share| share.until()).min();
        let recheck = async {
            let Some(end) = next_end else {
                return std::future::pending().await;
            };
            let left = Duration::from_millis(end.saturating_sub(now).saturating_add(1));
            matrix_sdk::sleep::sleep(left.min(RECHECK)).await;
        };
        let update = {
            let received = std::pin::pin!(updates.recv());
            match select(received, std::pin::pin!(recheck)).await {
                Either::Left((received, _)) => Some(received),
                Either::Right(_) => None,
            }
        };
        match update {
            Some(Ok(RoomEventCacheUpdate::UpdateTimelineEvents(update))) => {
                let changes = Changes::of(&update.diffs, &shares, &places);
                if changes.gap || changes.deleted {
                    asked.0.clear();
                }
                if changes.deleted {
                    (shares, places) = stored(room, &cache).await;
                } else if changes.gap || changes.shares {
                    shares = running(room).await;
                }
                for diff in &update.diffs {
                    crate::timeline::diff_values(diff, |event| places.add(&shares, event));
                }
            }
            Some(Ok(_)) => {}
            Some(Err(RecvError::Closed)) => return,
            Some(Err(RecvError::Lagged(_))) => {
                asked.0.clear();
                (shares, places) = stored(room, &cache).await;
            }
            None => shares = running(room).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use matrix_sdk::{
        deserialized_responses::{UnableToDecryptInfo, UnableToDecryptReason},
        ruma::serde::Raw,
    };
    use serde_json::{json, Value};

    const MINUTE: u64 = 60_000;
    const START: u64 = 1_800_000_000_000;

    fn raw(event: Value) -> TimelineEvent {
        TimelineEvent::from_plaintext(Raw::new(&event).unwrap().cast_unchecked())
    }

    /// A 15 minute share by @ash whose phone is `skew` ms off
    fn share(skew: i64) -> Share {
        let info = json!({
            "type": "org.matrix.msc3672.beacon_info",
            "event_id": "$share", "sender": "@ash:x", "state_key": "@ash:x",
            "origin_server_ts": START,
            "content": {
                "live": true, "timeout": 15 * MINUTE,
                "org.matrix.msc3488.ts": START.saturating_add_signed(skew),
                "org.matrix.msc3488.asset": { "type": "m.self" },
            },
        });
        Share {
            info: serde_json::from_value(info).unwrap(),
            name: None,
        }
    }

    fn sent(id: &str, sender: &str, about: &str, geo: &str, at: u64, clock: u64) -> TimelineEvent {
        raw(json!({
            "type": "org.matrix.msc3672.beacon",
            "event_id": id, "sender": sender, "origin_server_ts": at,
            "content": {
                "m.relates_to": { "rel_type": "m.reference", "event_id": about },
                "org.matrix.msc3488.location": { "uri": geo },
                "org.matrix.msc3488.ts": clock,
            },
        }))
    }

    fn last(shares: &[Share], events: &[TimelineEvent]) -> Option<LivePlace> {
        let mut places = Places::default();
        for event in events {
            places.add(shares, event);
        }
        places.0.values().next().map(|(_, place)| *place)
    }

    #[test]
    fn only_places_on_earth_are_read() {
        assert_eq!(parse_geo_uri("geo:52.5,13.4"), Some((52.5, 13.4)));
        assert_eq!(
            parse_geo_uri("GEO:-33.8,151.2,12;u=35"),
            Some((-33.8, 151.2))
        );
        assert_eq!(parse_geo_uri("geo:1,2;crs=WGS84;u=5"), Some((1.0, 2.0)));
        for bad in [
            "",
            "geo:",
            "geo:1",
            "geo:91,0",
            "geo:0,181",
            "geo:nan,inf",
            "geo:1e1,2",
            "geo:1.2.3,4",
            "geo: 1,2",
            "geo:1,2;crs=moon",
            "geo:1,2\u{0}",
            "javascript:alert(1)",
            "https://evil.example/?geo:1,2",
            "\u{1F4CD}\u{1F4CD}:1,2",
        ] {
            assert_eq!(parse_geo_uri(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_the_person_sharing_moves_their_place() {
        let shares = [share(0)];
        let at = START + MINUTE;
        let own = sent("$1", "@ash:x", "$share", "geo:1,2", at, at);
        let strangers = [
            sent("$2", "@eve:x", "$share", "geo:5,5", at + 9, at + 9),
            sent("$3", "@ash:x", "$older", "geo:6,6", at + 9, at + 9),
            sent("$4", "@ash:x", "$share", "https://evil", at + 9, at + 9),
        ];
        let place = last(&shares, &[vec![own], strangers.to_vec()].concat()).unwrap();
        assert_eq!((place.latitude, place.longitude), (1.0, 2.0));
        assert_eq!(last(&shares, &strangers), None);
    }

    #[test]
    fn the_newest_place_counts_whatever_the_order() {
        let shares = [share(0)];
        let beacon = |id, lat: u8, minute| {
            let at = START + minute * MINUTE;
            sent(id, "@ash:x", "$share", &format!("geo:{lat},0"), at, at)
        };
        let events = [beacon("$2", 2, 2), beacon("$3", 3, 3), beacon("$1", 1, 1)];
        assert_eq!(last(&shares, &events).unwrap().latitude, 3.0);
    }

    #[test]
    fn a_wrong_clock_is_set_right() {
        for skew in [-2 * 60 * MINUTE as i64, 2 * 60 * MINUTE as i64] {
            let share = share(skew);
            assert_eq!(share.until(), START + 15 * MINUTE);
            let clock = |minute: u64| (START + minute * MINUTE).saturating_add_signed(skew);
            // Taken after one minute, and sent after three
            let late = sent(
                "$1",
                "@ash:x",
                "$share",
                "geo:1,2",
                START + 3 * MINUTE,
                clock(1),
            );
            let place = last(&[share], &[late]).unwrap();
            assert_eq!(place.timestamp, START + MINUTE);
        }
    }

    #[test]
    fn places_after_the_end_are_ignored() {
        let at = START + 16 * MINUTE;
        let late = sent("$1", "@ash:x", "$share", "geo:1,2", at, at);
        assert_eq!(last(&[share(0)], &[late]), None);
    }

    #[test]
    fn an_endless_share_stays_a_date() {
        assert_eq!(end_of(START, Duration::MAX), MAX_TIME_MS);
    }

    #[test]
    fn the_server_is_asked_again_only_while_something_is_missing() {
        let (share, now) = (share(0), START);
        let later = now + RECHECK.as_millis() as u64;
        let readable = sent("$1", "@ash:x", "$share", "geo:1,2", now, now);
        let utd = TimelineEvent::from_utd(
            Raw::new(&json!({ "type": "m.room.encrypted" }))
                .unwrap()
                .cast_unchecked(),
            UnableToDecryptInfo {
                session_id: None,
                reason: UnableToDecryptReason::Unknown,
            },
        );
        let mut asked = Asked::default();
        assert!(asked.is_due(&share, now));
        for missing in [None, Some(&[utd.clone(), readable.clone()][..])] {
            asked.answered(&share, missing, now);
            assert!(!asked.is_due(&share, now + 1));
            assert!(asked.is_due(&share, later));
        }
        for complete in [&[][..], &[readable, utd]] {
            asked.answered(&share, Some(complete), now);
            assert!(!asked.is_due(&share, later));
        }
    }

    #[test]
    fn updates_tell_what_to_read_again() {
        let shares = [share(0)];
        let mut places = Places::default();
        let at = START + MINUTE;
        places.add(&shares, &sent("$1", "@ash:x", "$share", "geo:1,2", at, at));
        let changes =
            |event| Changes::of(&[VectorDiff::PushBack { value: event }], &shares, &places);
        let redaction = |id: &str| {
            raw(
                json!({ "type": "m.room.redaction", "event_id": "$r", "sender": "@ash:x",
                "origin_server_ts": at, "redacts": id, "content": { "redacts": id } }),
            )
        };
        assert!(changes(redaction("$1")).deleted);
        assert!(changes(redaction("$share")).deleted);
        assert!(!changes(redaction("$other")).deleted);
        assert!(!changes(sent("$2", "@ash:x", "$share", "geo:1,2", at, at)).shares);
        assert!(changes(raw(json!({ "type": "org.matrix.msc3672.beacon_info" }))).shares);
        assert!(Changes::of(&[VectorDiff::Clear], &shares, &places).gap);
    }
}
