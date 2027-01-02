# Account data sync

Which Mudrix settings follow the account through Matrix account data, which ones follow only the devices of one form
factor, and which stay on the device.

Account data is private to the account (no other user can read it), but it is not end-to-end encrypted: the
homeserver admin can read it. Only non-secret appearance and behaviour choices go in the settings events.

## Settings events

| Event                                         | Shared by                                  |
| --------------------------------------------- | ------------------------------------------ |
| `io.github.kapsikkum.mudrix.settings`         | Every device                               |
| `io.github.kapsikkum.mudrix.settings.desktop` | Web and desktop                            |
| `io.github.kapsikkum.mudrix.settings.mobile`  | Android and iOS (phones and tablets alike) |

All three have the same shape: `{ theme, customThemes, messageLayout, messageLayoutMobile, language, preferences: {
... }, keybinds }`, each key optional. The form factor events only carry `preferences`.

Every save also writes the account-wide settings to `chat.mudrix.settings`, the name earlier Mudrix versions used, so
a device that has not updated yet keeps following the account. That copy is read first, because it only differs when
one of those older devices changed something.

The core ([`settings_sync.rs`](../crates/core/src/settings_sync.rs)) picks the events, merges every write and holds the
switch below. The apps use `watchSyncedSettings` and `updateSyncedSettings`, send only the keys that changed, and check
the values they read, as another app or version may have written them:

- Web and desktop: [`client/settingsSync.ts`](../apps/web/src/client/settingsSync.ts) and
  [`hooks/useSettingsSync.ts`](../apps/web/src/app/hooks/useSettingsSync.ts)
- Android: `SettingsSync.kt` and `Preferences.kt` in `apps/android/.../matrix`
- iOS: `SettingsSync.swift` and `Preferences.swift` in `apps/ios/Mudrix/Matrix`

## What goes where

**Per form factor:** `groupImages`, `chatDensity`, `chatFontSize`, `alignOwnRight`, `sidebarZoom` (web and desktop) or `uiDensity` (phones), `showLastMessage`,
`themedAppIcon`. How dense and how big things are suits a screen more than a person, so a phone and a desktop each keep
their own.

**Message layout:** already kept apart by form factor in the account-wide event: `messageLayout` is the desktop layout,
`messageLayoutMobile` the phone layout (a phone follows `messageLayout` until a phone layout is picked). The mobile
apps' `navigationStyle` sits next to them.

**Every device:** everything else in the settings events: theme and custom themes, language, keybinds and the other
preferences (privacy, media, embeds, formatting, sounds and so on).

**Device only:** the page zoom, streamer mode, whether GIFs play by themselves, notification banners, spellcheck,
soundboard listening choices, applied reduced motion, push-to-talk, developer mode, keep-alive, opening the last chat on startup (phones), blocking screen capture (Windows, Android) and the other choices
that describe the device more than the person, and whether the settings sync is on. Not every app has every setting; an app keeps the keys it doesn't know
untouched.

**Turned off:** "Sync settings across devices" in the privacy settings (`setSettingsSyncEnabled`) is per account and
device, and stored only in the device's store. While it is off, the core keeps this device's own copy of the settings:
`updateSyncedSettings` changes only that copy, and changes from other devices are ignored. The settings events stay as
they are. Turning it on again drops the copy, so every setting the account has replaces the device's. The other account
data below is not affected.

## Older events

- Before the form factor events, the form factor settings were in the account-wide event. Until a form factor has its
  own event, its devices read them from there; the first save copies them into the form factor event, and from then
  on the account-wide copies are left alone.
- An account that has never saved Mudrix settings reads the upstream base's settings event (and its `.desktop` and
  `.mobile` form factor events) once, as a starting point. They are never written, so an account signed in to both
  apps keeps the two apart.

## Other account data

- Recent emoji: `m.recent_emoji`, shared with other Matrix clients (the web also keeps `io.element.recent_emoji` in
  step).
- Media visibility and invite pictures (MSC4278): `m.media_preview_config` and `io.element.msc4278.media_preview_config`,
  read with fallback from stable to unstable (and room account data over global for `media_previews`), written under both
  while preserving unknown keys. Unknown values fail closed to hidden.
- GIF favourites have their own event and never go in the settings events: an encrypted favourite carries its
  decryption key.

## Upgraded spaces

When a space is upgraded to a newer version and you are in both, each of your devices moves what your account keeps
under the old space's ID to the new one (`carry_over_space` in
[`space_upgrade.rs`](../crates/core/src/space_upgrade.rs)): its place in the space list
(`org.matrix.msc3230.space_order`), its room list sections (`im.vector.web.settings`), the emoji and sound packs used
everywhere (`im.ponies.emote_rooms`, `m.image_pack.rooms`, `moe.crafty.soundboard_rooms`), your nickname in it
(`io.github.kapsikkum.mudrix.space_nicknames`) and its notification mode. New account data keyed by a space's ID belongs
in that list too.

## Writes

- Settings are saved 500 ms after the last change, and only the keys that changed are replaced: keys another device
  or a newer version wrote, and values nothing here changed, are kept.
- Each device remembers what it saved until the server sends it back, so the echo of an earlier save never undoes a
  change made since.
- Between devices the last write wins, per key.

`cargo run -p mudrix-core --example synced_settings` checks saving, the form factor event and turning the sync off and
on between two devices against a local homeserver.
