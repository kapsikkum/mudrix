//! Linux: the track playing right now, from the media players on the session bus (MPRIS, the
//! source of the desktop's own media controls).
//!
//! MPRIS doesn't say whether something is music, so a player counts when it is a known music app
//! or when the track has an artist and an album, which files and streams of video don't.

use std::collections::HashMap;

use gtk::{
    gio::{self, prelude::*},
    glib::{self, Variant},
};

use super::{music_apps::counts_as_music, Track};

const NAME_START: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
/// A player that hangs must not hold up the scan.
const TIMEOUT_MS: i32 = 1000;

type Properties = HashMap<String, Variant>;

fn call(
    bus: &gio::DBusConnection,
    name: &str,
    path: &str,
    interface: &str,
    method: &str,
    args: Option<&Variant>,
) -> Option<Variant> {
    bus.call_sync(
        Some(name),
        path,
        interface,
        method,
        args,
        None,
        // Looking must not start a player
        gio::DBusCallFlags::NO_AUTO_START,
        TIMEOUT_MS,
        gio::Cancellable::NONE,
    )
    .ok()
}

fn properties(bus: &gio::DBusConnection, name: &str, interface: &str) -> Option<Properties> {
    let args = (interface,).to_variant();
    let reply = call(
        bus,
        name,
        PATH,
        "org.freedesktop.DBus.Properties",
        "GetAll",
        Some(&args),
    )?;
    reply.child_value(0).get()
}

/// The track that is playing, if any.
pub fn playing() -> Option<Track> {
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
    let names = call(
        &bus,
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "ListNames",
        None,
    )?;
    let names: Vec<String> = names.child_value(0).get()?;
    names.iter().find_map(|name| {
        let player = name.strip_prefix(NAME_START)?;
        let state = properties(&bus, name, PLAYER)?;
        let entry = properties(&bus, name, "org.mpris.MediaPlayer2")
            .and_then(|app| text(app.get("DesktopEntry")?))
            .unwrap_or_default();
        track(player, &entry, &state)
    })
}

fn text(value: &Variant) -> Option<String> {
    value.get::<String>()
}

/// `player` is the player's part of its bus name and `entry` its desktop entry.
fn track(player: &str, entry: &str, state: &Properties) -> Option<Track> {
    if text(state.get("PlaybackStatus")?)? != "Playing" {
        return None;
    }
    let metadata: glib::VariantDict = glib::VariantDict::new(state.get("Metadata"));
    let field = |key: &str| {
        let value = metadata.lookup_value(key, None)?;
        let value = value
            .get::<Vec<String>>()
            .map(|list| list.join(", "))
            .or_else(|| text(&value))?;
        let value = value.trim();
        (!value.is_empty()).then(|| value.to_owned())
    };
    let title = field("xesam:title")?;
    let artist = field("xesam:artist");
    let tagged = artist.is_some() && field("xesam:album").is_some();
    counts_as_music(&format!("{player} {entry}"), tagged.then_some(true)).then(|| Track {
        title,
        artist: artist.unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(status: &str, fields: &[(&str, Variant)]) -> Properties {
        let metadata = glib::VariantDict::new(None);
        for (key, value) in fields {
            metadata.insert_value(key, value);
        }
        HashMap::from([
            ("PlaybackStatus".to_owned(), status.to_variant()),
            ("Metadata".to_owned(), metadata.end()),
        ])
    }

    fn song(status: &str) -> Properties {
        state(
            status,
            &[
                ("xesam:title", "Run Away With Me".to_variant()),
                (
                    "xesam:artist",
                    vec!["Carly Rae Jepsen".to_owned()].to_variant(),
                ),
                ("xesam:album", "Emotion".to_variant()),
            ],
        )
    }

    #[test]
    fn a_playing_song_is_read_with_its_artist() {
        let track = track("spotify", "spotify", &song("Playing")).unwrap();
        assert_eq!(track.title, "Run Away With Me");
        assert_eq!(track.artist, "Carly Rae Jepsen");
    }

    #[test]
    fn paused_songs_browsers_and_video_players_do_not_count() {
        assert_eq!(track("spotify", "spotify", &song("Paused")), None);
        for player in [
            "firefox.instance_1_57",
            "chromium.instance4711",
            "plasma-browser-integration",
            "vlc",
            "mpv",
            "io.github.celluloid_player.Celluloid",
            "chat.mudrix.desktop.Sandboxed.instance-2804623",
        ] {
            assert_eq!(track(player, "", &song("Playing")), None, "{player}");
        }
    }

    #[test]
    fn an_unknown_player_needs_an_artist_and_an_album() {
        assert!(track("SomeNewPlayer", "", &song("Playing")).is_some());
        let film = state("Playing", &[("xesam:title", "film.mkv".to_variant())]);
        assert_eq!(track("SomeNewPlayer", "", &film), None);
        assert!(track("strawberry", "", &film).is_some());
    }
}
