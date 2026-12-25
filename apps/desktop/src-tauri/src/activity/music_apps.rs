//! Which media players count as music, by the id the system knows them under.

/// Parts of the source app's id that mean "a web browser".
const BROWSERS: &[&str] = &[
    "chrome",
    "msedge",
    "edge",
    "chromium",
    "epiphany",
    "falkon",
    "firefox",
    "floorp",
    "konqueror",
    "brave",
    "opera",
    "vivaldi",
    "iexplore",
    "librewolf",
    "waterfox",
    "zen",
    "arc",
    // An embedded web view (what an app like this one is built on) is a browser too.
    "msedgewebview2",
    "webview2",
    // KDE's add-on that passes on what a tab plays
    "browser",
    // Firefox reports its install id instead of a name.
    "308046b0af4a39cb",
];

fn id_has_word(app_id: &str, words: &[&str]) -> bool {
    let id = app_id.to_lowercase();
    words.iter().any(|w| {
        id.split(|c: char| !c.is_ascii_alphanumeric())
            .any(|part| part == *w)
    })
}

fn is_browser(app_id: &str) -> bool {
    id_has_word(app_id, BROWSERS)
}

/// Whether the session is this app's own window. Watch together plays YouTube inside Mudrix, and
/// Windows files that under the app, where it would pass for a music player.
fn is_self(app_id: &str) -> bool {
    let id = app_id.to_lowercase();
    // The app's name, and the name of the running program (a dev build is not called Mudrix).
    let exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_lowercase()));
    id.contains("mudrix") || exe.is_some_and(|name| name.len() >= 4 && id.contains(&name))
}

/// Players and apps whose "track" is a film, episode or file name: never shared.
const VIDEO_APPS: &[&str] = &[
    "vlc",
    "mpc",
    "mpchc",
    "mpchc64",
    "mpv",
    "potplayer",
    "potplayermini",
    "kmplayer",
    "gom",
    "smplayer",
    "mplayer",
    "wmplayer",
    "zunevideo",
    "movies",
    "netflix",
    "plex",
    "disney",
    "primevideo",
    "hulu",
    "crunchyroll",
    "twitch",
    "obs",
    "kodi",
    "jellyfin",
    "emby",
    "stremio",
    "youtube",
    "videos",
    "video",
    "celluloid",
    "clapper",
    "dragonplayer",
    "haruna",
    "showtime",
    "totem",
];

/// Music apps trusted even when their session does not say what type it is.
const MUSIC_APPS: &[&str] = &[
    "spotify",
    "applemusic",
    "itunes",
    "zunemusic",
    "music",
    "foobar2000",
    "musicbee",
    "aimp",
    "winamp",
    "tidal",
    "deezer",
    "amazonmusic",
    "plexamp",
    "ytmdesktop",
    "youtubemusic",
    "pulsar",
    "strawberry",
    "qobuz",
    "groove",
    "mediamonkey",
    "amarok",
    "amberol",
    "audacious",
    "cantata",
    "cider",
    "clementine",
    "cmus",
    "deadbeef",
    "elisa",
    "feishin",
    "g4music",
    "gapless",
    "lollypop",
    "mpd",
    "ncspot",
    "quodlibet",
    "rhythmbox",
    "supersonic",
    "tauon",
];

fn is_video_app(app_id: &str) -> bool {
    id_has_word(app_id, VIDEO_APPS)
}

fn is_music_app(app_id: &str) -> bool {
    // App ids look like `Spotify.exe` or `Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic`.
    let id = app_id.to_lowercase();
    MUSIC_APPS.iter().any(|m| id.contains(m))
}

/// Whether a player's track counts as music: it says so, or it is a known music app and says nothing.
pub fn counts_as_music(app_id: &str, says_music: Option<bool>) -> bool {
    if is_browser(app_id) || is_video_app(app_id) || is_self(app_id) {
        return false;
    }
    says_music.unwrap_or_else(|| is_music_app(app_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browsers_are_recognised_by_app_id() {
        assert!(is_browser("Chrome"));
        assert!(is_browser("MSEdge"));
        assert!(is_browser("308046B0AF4A39CB"));
        assert!(!is_browser("Spotify.exe"));
        assert!(!is_browser(
            "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"
        ));
    }

    #[test]
    fn this_app_and_its_web_view_never_count() {
        for app in ["Mudrix.exe", "mudrix-desktop.exe", "MSEdgeWebView2"] {
            assert!(!counts_as_music(app, Some(true)), "{app}");
            assert!(!counts_as_music(app, None), "{app}");
        }
        assert!(is_self("Mudrix.exe"));
        assert!(!is_self("Spotify.exe"));
    }

    #[test]
    fn video_players_never_count() {
        for app in [
            "vlc.exe",
            "VLC",
            "org.videolan.vlc",
            "MPC-HC64.exe",
            "mpv.exe",
            "Microsoft.ZuneVideo_8wekyb3d8bbwe!Microsoft.ZuneVideo",
        ] {
            assert!(is_video_app(app), "{app}");
            assert!(!counts_as_music(app, Some(true)), "{app}");
            assert!(!counts_as_music(app, None), "{app}");
        }
    }

    #[test]
    fn music_needs_a_music_type_or_a_known_music_app() {
        assert!(counts_as_music("Spotify.exe", Some(true)));
        assert!(counts_as_music("Spotify.exe", None));
        assert!(counts_as_music("SomeNewPlayer.exe", Some(true)));
        assert!(!counts_as_music("SomeNewPlayer.exe", None));
        assert!(!counts_as_music("Spotify.exe", Some(false)));
        assert!(counts_as_music(
            "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic",
            None
        ));
    }
}
