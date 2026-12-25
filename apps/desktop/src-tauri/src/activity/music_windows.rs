//! Windows: the track playing right now, from the System Media Transport Controls (the same
//! source as the volume flyout's media card). Spotify, most music players and many other apps
//! report to it.
//!
//! Only music is shared. Browsers are left out on purpose: a tab that plays something says what
//! the person is browsing, which is not what they agreed to share. So are video players (VLC, MPC,
//! mpv, Movies & TV, streaming apps): their "title" is the name of the film or file. A session has
//! to say it is music; one that says nothing about its type counts only for a known music app.

use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Media::MediaPlaybackType;

use super::{music_apps::counts_as_music, Track};

/// The track that is playing, if any. Prefers the system's current session.
pub fn playing() -> Option<Track> {
    let manager = Manager::RequestAsync().ok()?.join().ok()?;
    let mut sessions: Vec<Session> = Vec::new();
    if let Ok(current) = manager.GetCurrentSession() {
        sessions.push(current);
    }
    if let Ok(all) = manager.GetSessions() {
        sessions.extend(all);
    }
    sessions.into_iter().find_map(|session| track_of(&session))
}

fn track_of(session: &Session) -> Option<Track> {
    let status = session.GetPlaybackInfo().ok()?.PlaybackStatus().ok()?;
    if status != Status::Playing {
        return None;
    }
    let app = session.SourceAppUserModelId().ok()?.to_string();
    let props = session.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    let says_music = match props.PlaybackType().and_then(|k| k.Value()).ok() {
        Some(MediaPlaybackType::Music) => Some(true),
        Some(MediaPlaybackType::Video) | Some(MediaPlaybackType::Image) => Some(false),
        _ => None,
    };
    if !counts_as_music(&app, says_music) {
        return None;
    }
    let title = props.Title().ok()?.to_string();
    if title.trim().is_empty() {
        return None;
    }
    let artist = props.Artist().map(|a| a.to_string()).unwrap_or_default();
    Some(Track { title, artist })
}

/// Every media session the system knows, as "app id: status" (for the probe test).
#[cfg(test)]
pub fn describe_sessions() -> Result<Vec<String>, windows::core::Error> {
    let manager = Manager::RequestAsync()?.join()?;
    let mut lines = Vec::new();
    for session in manager.GetSessions()? {
        let status = session.GetPlaybackInfo()?.PlaybackStatus()?;
        lines.push(format!("{}: {:?}", session.SourceAppUserModelId()?, status));
    }
    Ok(lines)
}
