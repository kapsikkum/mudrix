# Matrix support

Which parts of the Matrix spec and which proposals (MSCs) Mudrix supports, on which apps, and under which names it
reads and writes them.

Checked against the code of the `next` branch at 26.12.22, on 31 December 2026. When you add, change or drop a feature
that other Matrix apps can see, change its row here in the same pull request.

## How to read the tables

- **Spec:** the first spec release with the feature. "Base" is older than v1.1. "Accepted" means the proposal is
  accepted, but no release has its text yet. "Open" can still change. "Closed" was given up or replaced, though apps
  still use it.
- **Support:** the apps that have it. "Partly", "Read only" and "No" say so, and the notes
  say what is missing.
- **Names:** a proposal has a temporary name with a prefix until it is accepted. The notes list the names Mudrix uses
  where there is more than one, because that decides which other apps understand it.

The web and desktop apps share one interface, and every app shares the Rust core in
[`crates/core`](../crates/core/src), which builds on
[matrix-rust-sdk](https://github.com/matrix-org/matrix-rust-sdk). A row with no difference between apps usually lives in
the core.

## What the homeserver needs

| Feature                      | Proposal  | Spec     | Support  | Notes                                                                                                  |
| ---------------------------- | --------- | -------- | -------- | ------------------------------------------------------------------------------------------------------ |
| Simplified sliding sync      | [MSC4186] | Accepted | Required | Mudrix has no fallback to the older `/sync`. It also opens small connections of its own for room state |
| Authenticated media          | [MSC3916] | v1.11    | All apps |                                                                                                        |
| Server and feature discovery |           | Base     | All apps | `.well-known`, `/versions` and `/capabilities`                                                         |

## Signing in and account

| Feature                                           | Proposal             | Spec         | Support           | Notes                                                                                                                                     |
| ------------------------------------------------- | -------------------- | ------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Password sign-in                                  |                      | Base         | All apps          | With a username, email address or phone number                                                                                            |
| Browser sign-in (SSO)                             |                      | Base         | All apps          | `m.login.sso`                                                                                                                             |
| Sign-in through the server's account page (OAuth) | [MSC3861], [MSC2965] | v1.15        | All apps          | With [MSC2966] and [MSC2967]                                                                                                              |
| QR code sign-in                                   | [MSC4388], [MSC4108] | Accepted     | All apps          | Signs in a new device, or lets one in. Needs OAuth and either of the two: `io.element.msc4388` addresses or the `org.matrix.msc4108` flag |
| Refresh tokens and soft logout                    | [MSC2918]            | v1.3         | All apps          |                                                                                                                                           |
| Creating an account                               |                      | Base         | All apps          |                                                                                                                                           |
| Resetting a password by email                     |                      | Base         | Web, desktop, iOS | Android has no form for it                                                                                                                |
| Links to the server's account page                | [MSC4191]            | v1.18        | All apps          | The direct link to remove one device is on web and desktop only                                                                           |
| Suspended and locked accounts                     | [MSC3823], [MSC4323] | v1.13, v1.18 | No                | No screen of its own, and no moderator controls                                                                                           |

## Encryption

| Feature                                                 | Proposal             | Spec  | Support               | Notes                                                                                  |
| ------------------------------------------------------- | -------------------- | ----- | --------------------- | -------------------------------------------------------------------------------------- |
| Encrypted messages and files                            |                      | Base  | All apps              | Olm and Megolm                                                                         |
| Cross-signing and recovery key                          | [MSC1756]            | v1.1  | All apps              |                                                                                        |
| Key backup                                              | [MSC1219]            | v1.1  | All apps              | The account-wide choice from [MSC4287] (v1.19) is handled by the SDK, under both names |
| Verifying by comparing emoji                            | [MSC2241], [MSC2366] | v1.1  | All apps              | For your devices and other people. Shows numbers when the other app has no emoji       |
| Verifying by QR code                                    | [MSC1544]            | v1.1  | No                    |                                                                                        |
| Exporting and importing room keys                       |                      | Base  | Desktop, Android, iOS | A browser can't do it: the core reads and writes the file                              |
| Leaving out devices that aren't verified by their owner | [MSC4153]            | v1.18 | All apps              | A setting, off by default                                                              |
| Reasons for missing keys                                | [MSC2399]            | v1.1  | All apps              | Shown on messages that can't be read                                                   |
| Sharing earlier messages with people you invite         | [MSC4268]            | v1.19 | All apps              | Done by the SDK                                                                        |
| Devices that collect keys while you are offline         | [MSC3814]            | Open  | No                    | "Dehydrated devices"                                                                   |
| Encrypted room state                                    | [MSC4362]            | Open  | No                    |                                                                                        |

## Messages

| Feature                                      | Proposal             | Spec     | Support  | Notes                                                                                                                                                                                                                  |
| -------------------------------------------- | -------------------- | -------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edits, with their history                    | [MSC2676]            | v1.4     | All apps |                                                                                                                                                                                                                        |
| Replies                                      |                      | Base     | All apps |                                                                                                                                                                                                                        |
| Reactions                                    | [MSC2677]            | v1.7     | All apps |                                                                                                                                                                                                                        |
| Threads                                      | [MSC3440], [MSC3856] | v1.4     | All apps |                                                                                                                                                                                                                        |
| Following a thread                           | [MSC4306]            | Open     | No       |                                                                                                                                                                                                                        |
| Mentions                                     | [MSC3952]            | v1.7     | All apps | `m.mentions`                                                                                                                                                                                                           |
| Deleting messages                            |                      | Base     | All apps |                                                                                                                                                                                                                        |
| Pinned messages                              |                      | Base     | All apps |                                                                                                                                                                                                                        |
| Formatted text                               |                      | Base     | All apps | With spoilers ([MSC2010]) and the start number of a list ([MSC4313])                                                                                                                                                   |
| Maths                                        | [MSC2191]            | v1.11    | Web      | Web and desktop draw formulas but can't write them. Android and iOS show the text the sender included                                                                                                                  |
| Captions on files                            | [MSC2530]            | v1.10    | All apps |                                                                                                                                                                                                                        |
| Albums                                       | [MSC4274]            | Open     | All apps | Sends `dm.filament.gallery`, reads `m.gallery` too. Also reads Mudrix's own older albums, see [Names of our own](#names-of-our-own)                                                                                    |
| Hidden (spoiler) pictures and videos         | [MSC4193]            | Open     | All apps | Sends `m.spoiler` and `page.codeberg.everypizza.msc4193.spoiler`, each with its reason                                                                                                                                 |
| Voice messages                               | [MSC3245], [MSC1767] | Open     | All apps | Sends `org.matrix.msc3245.voice` and `org.matrix.msc1767.audio`, reads `m.voice` too                                                                                                                                   |
| Blurred placeholders for pictures            | [MSC2448]            | Open     | All apps | `xyz.amorgan.blurhash`                                                                                                                                                                                                 |
| Animated pictures                            | [MSC4230]            | v1.18    | All apps | Sends `is_animated`, reads the older name too                                                                                                                                                                          |
| Stickers                                     |                      | Base     | All apps |                                                                                                                                                                                                                        |
| Polls                                        | [MSC3381]            | Accepted | All apps | Reads, votes on, edits and ends both `org.matrix.msc3381.poll.*` and `m.poll.*`. Creates new polls as `org.matrix.msc3381.poll.start` for compatibility                                                                |
| A place on the map                           | [MSC3488]            | Open     | All apps | `m.location` with the `org.matrix.msc3488` fields                                                                                                                                                                      |
| Live location                                | [MSC3489], [MSC3672] | Open     | All apps | Shows live locations others share (`org.matrix.msc3672.beacon_info` and `.beacon`) and ends your own. Sharing one is not supported                                                                                     |
| Link previews from the server                | [MSC4452]            | v1.20    | All apps | Unencrypted rooms, or where the user allows it. Not asked for when `m.preview_url` (or `io.element.msc4452.preview_url`) says they are off                                                                             |
| Link previews sent with the message          | [MSC4095]            | Accepted | All apps | Sends `m.url_previews`, reads `com.beeper.linkpreviews` too                                                                                                                                                            |
| Send later                                   | [MSC4140]            | v1.20    | All apps | Not in encrypted rooms. Uses the Matrix v1.20 endpoints when `m.delayed_events` reports positive limits (falling back to `org.matrix.msc4140` on `M_UNRECOGNIZED` when also advertised), or `org.matrix.msc4140` alone |
| Jump to a date                               | [MSC3030]            | v1.6     | All apps |                                                                                                                                                                                                                        |
| A different name and picture for one message | [MSC4144]            | Open     | All apps | Sends `com.beeper.per_message_profile`, reads `m.per_message_profile` too. Saved ones use [MSC4461] (`fi.mau.msc4461.per_message_profiles.v3`)                                                                         |
| `matrix:` and matrix.to links                | [MSC2312]            | v1.2     | All apps |                                                                                                                                                                                                                        |
| Searching on the server                      |                      | Base     | All apps | Unencrypted rooms only, as the server can't read the others                                                                                                                                                            |

## Read state and presence

What the dots and badges mean is in [Unread indicators](UNREAD-INDICATORS.md).

| Feature                  | Proposal  | Spec  | Support  | Notes            |
| ------------------------ | --------- | ----- | -------- | ---------------- |
| Read receipts            |           | Base  | All apps |                  |
| Private read receipts    | [MSC2285] | v1.4  | All apps | `m.read.private` |
| Receipts per thread      | [MSC3771] | v1.4  | All apps |                  |
| Mark as unread           | [MSC2867] | v1.12 | All apps |                  |
| Typing and online status |           | Base  | All apps |                  |

## Rooms and spaces

| Feature                             | Proposal             | Spec         | Support  | Notes                                                                                                                                                           |
| ----------------------------------- | -------------------- | ------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Creating and upgrading rooms        |                      | Base         | All apps | Up to room version 12 ([MSC4289], [MSC4291]), with several creators                                                                                             |
| Asking to join                      | [MSC2403]            | v1.1         | All apps |                                                                                                                                                                 |
| Rooms open to members of a space    | [MSC3083], [MSC3787] | v1.2, v1.3   | All apps |                                                                                                                                                                 |
| Spaces                              | [MSC1772], [MSC2946] | v1.2         | All apps |                                                                                                                                                                 |
| Order of your spaces                | [MSC3230]            | Open         | All apps | `org.matrix.msc3230.space_order`                                                                                                                                |
| Looking at a room before joining    | [MSC3266]            | v1.15        | All apps |                                                                                                                                                                 |
| Public room directory               | [MSC3827]            | v1.4         | All apps | Also lists spaces only                                                                                                                                          |
| Formatted topics                    | [MSC3765]            | v1.15        | All apps |                                                                                                                                                                 |
| Favourite and low priority rooms    |                      | Base         | All apps | `m.favourite`, `m.lowpriority`                                                                                                                                  |
| Rooms in common with someone        | [MSC2666]            | v1.19        | All apps | Older servers are asked at the trial address. Where a server offers neither address, Android looks through up to 50 rooms it knows, and other apps show nothing |
| Call rooms                          | [MSC3417]            | Open         | All apps | Room type `org.matrix.msc3417.call`                                                                                                                             |
| Room sections from Element          |                      | None         | All apps | `im.vector.web.settings` and `element.io.section.*`                                                                                                             |
| Role names and colours from Cinny   |                      | None         | All apps | `in.cinny.room.power_level_tags`                                                                                                                                |
| Shared ban lists and policy servers | [MSC3784], [MSC4284] | v1.20, v1.18 | No       | Existing server rules still apply, as the homeserver enforces them                                                                                              |

## Safety

| Feature                              | Proposal             | Spec               | Support  | Notes                                                                                                                                                                                     |
| ------------------------------------ | -------------------- | ------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ignoring people                      |                      | Base               | All apps | `m.ignored_user_list`                                                                                                                                                                     |
| Blocking all invites                 | [MSC4380]            | v1.18              | All apps | Uses `m.invite_permission_config` if the server lists v1.18 or the stable feature flag, else `org.matrix.msc4380.invite_permission_config` if it lists the unstable one                   |
| Choosing who may invite you          | [MSC4155]            | Open               | No       |                                                                                                                                                                                           |
| Reporting messages, rooms and people | [MSC4151], [MSC4260] | Base, v1.13, v1.14 | All apps |                                                                                                                                                                                           |
| Showing media only when you ask      | [MSC4278]            | v1.20              | All apps | Reads and writes `m.media_preview_config` and `io.element.msc4278.media_preview_config` (per-room overrides on web). Unknown values hide media. Also hides invite pictures before joining |

## Profiles

| Feature              | Proposal  | Spec   | Support   | Notes                                                                                                                                            |
| -------------------- | --------- | ------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Extra profile fields | [MSC4133] | v1.16  | All apps  | Needed for everything below and for our own fields                                                                                               |
| Time zone            | [MSC4175] | v1.16  | All apps  | `m.tz`                                                                                                                                           |
| About me             | [MSC4440] | Open   | All apps  | Writes `m.biography` and `gay.fomx.biography`                                                                                                    |
| Pronouns             | [MSC4247] | Closed | All apps  | Writes `m.pronouns` and `io.fsky.nyx.pronouns`. [MSC4592] replaces it                                                                            |
| Banner               | [MSC4427] | Open   | All apps  | Writes `m.banner_url` and `chat.commet.profile_banner`                                                                                           |
| Status               | [MSC4426] | Open   | Read only | Shows `org.matrix.msc4426.status` when someone has no Mudrix status. Mudrix writes only its own field, see [Names of our own](#names-of-our-own) |

## Emoji and stickers

| Feature                                     | Proposal  | Spec  | Support  | Notes                                                                         |
| ------------------------------------------- | --------- | ----- | -------- | ----------------------------------------------------------------------------- |
| Custom emoji and sticker packs              | [MSC2545] | v1.19 | All apps | Reads and writes both `m.room.image_pack` and `im.ponies.room_emotes`         |
| Your own pack, and packs you use everywhere | [MSC2545] | v1.19 | All apps | `im.ponies.user_emotes`, `im.ponies.emote_rooms` and `m.image_pack.rooms`     |
| Recently used emoji                         | [MSC4356] | v1.18 | All apps | `m.recent_emoji`. Web, desktop and Android also use `io.element.recent_emoji` |

## Notifications

| Feature                                    | Proposal  | Spec | Support      | Notes                                                                                                                |
| ------------------------------------------ | --------- | ---- | ------------ | -------------------------------------------------------------------------------------------------------------------- |
| Push rules, keywords and settings per room |           | Base | All apps     |                                                                                                                      |
| Push to the device                         |           | Base | Android, iOS | Sends the event ID only; the app fetches the message itself                                                          |
| Push to a closed browser tab               | [MSC4174] | Open | Web          | Off by default, and only offered where the server has it. Sends the event ID only. Uses `org.matrix.msc4174.webpush` |

## Calls

Calls use MatrixRTC through LiveKit, in the form Element Call has used so far. Version 1.20 of the spec has a newer form
([MSC4143] with [MSC4354]), which Mudrix doesn't speak yet.

| Feature                           | Proposal             | Spec         | Support  | Notes                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | -------------------- | ------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Voice and video calls             | [MSC3401]            | Closed       | All apps | Room state `org.matrix.msc3401.call.member`                                                                                                                                                                                                                                                                                                     |
| Newer call form                   | [MSC4143], [MSC4354] | v1.20        | No       | `m.rtc.member` as a sticky event. People who join only that way aren't seen                                                                                                                                                                                                                                                                     |
| Finding the call server           | [MSC4143]            | v1.20        | Partly   | Asks the final and the older address, then `.well-known`. Understands transports of type `m.livekit` and `livekit`                                                                                                                                                                                                                              |
| LiveKit                           | [MSC4195]            | Accepted     | Partly   | Gets its token from the separate LiveKit service, or from the homeserver if that's all it lists (stable `/_matrix/client/v1/rtc/` routes when `org.matrix.msc4195.stable` is advertised, with `server_name` for another server and local delayed-leave delegation when supported). Joining still writes the older form, which names the service |
| Encrypted calls                   |                      | None         | All apps | Keys go out as `io.element.call.encryption_keys`, as in Element Call                                                                                                                                                                                                                                                                            |
| Leaving when the connection drops | [MSC4140]            | v1.20        | All apps | Where the server advertises positive `m.delayed_events` limits or `org.matrix.msc4140`                                                                                                                                                                                                                                                          |
| Ringing and declining             | [MSC4075], [MSC4310] | Open, Closed | All apps | Sends `org.matrix.msc4075.rtc.notification`, reads `m.rtc.notification` too. Declines with `org.matrix.msc4310.rtc.decline`                                                                                                                                                                                                                     |
| Raised hands and reactions        |                      | None         | All apps | As in Element Call, `io.element.call.reaction`                                                                                                                                                                                                                                                                                                  |
| Soundboards                       | [MSC4577]            | Open         | All apps | `moe.crafty.room_soundboard`, `moe.crafty.soundboard` and `moe.crafty.soundboard_rooms`                                                                                                                                                                                                                                                         |
| Older one-to-one calls            |                      | Base         | No       | The chat list shows that someone called, but the call can't be answered                                                                                                                                                                                                                                                                         |

## Widgets

| Feature                       | Proposal                        | Spec | Support      | Notes                                                                                                                                        |
| ----------------------------- | ------------------------------- | ---- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Adding and removing widgets   |                                 | None | All apps     | Writes `im.vector.modular.widgets`, reads `m.widget` too                                                                                     |
| Using a widget inside the app | [MSC2762], [MSC2873], [MSC4039] | Open | Web, desktop | A widget can read and send what you allow, in its own room only, and move files. Android opens it in the browser, and iOS shows it read-only |
| Sticker pickers               |                                 | None | Web, desktop |                                                                                                                                              |

## Names of our own

What Matrix has no shared name for, Mudrix keeps under `io.github.kapsikkum.mudrix.`. The tables leave that prefix out. Other apps
ignore these names. Mudrix also reads the names of its earlier versions (`chat.mudrix.*`) and of the app it is based on,
but never writes the latter. The names and the reasons are in [Decisions](DECISIONS.md).

### Profile fields

Anyone who can see your profile can read these.

| Name                                                                | What it is for                                              |
| ------------------------------------------------------------------- | ----------------------------------------------------------- |
| `status`                                                            | Custom status: text, emoji and when it ends                 |
| `accent`                                                            | Colour of your profile                                      |
| `avatar_decoration`, `profile_frame`, `nameplate`, `profile_effect` | Cosmetics, see the [cosmetics guide](help/cosmetics.md)     |
| `activity`                                                          | The game or music you share. Off until you turn it on       |
| `is_user`                                                           | Marks an account that uses Mudrix                           |
| `friend_requests_open`                                              | Whether you take friend requests, see [Friends](FRIENDS.md) |

### Account data

Only you and your homeserver's administrator can read these. What the settings events hold is in
[Account data sync](ACCOUNT-DATA-SYNC.md).

| Name                                              | What it is for                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------- |
| `settings`, `settings.desktop`, `settings.mobile` | Settings that follow your account                                |
| `room_list`, `home_order`                         | Order, sections and pins of your chats                           |
| `archived_rooms`                                  | Archived rooms. The room tag `u.archived` is set as well         |
| `saved_messages`, `reminders`                     | Saved messages and message reminders                             |
| `gif_favourites`                                  | Favourite GIFs                                                   |
| `user_notes`                                      | Your private notes about people                                  |
| `space_nicknames`, `room_nicknames`               | Your own names for spaces and rooms. Web and desktop only        |
| `friend_requests`                                 | The switch for taking friend requests, see [Friends](FRIENDS.md) |

### Rooms and spaces

Everyone in the room or space can read these, and changing them needs the right power level.

| Name                                      | What it is for                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| `space_list_style`, `space_banner`        | How a space looks in the list                                                             |
| `space_auto_join`                         | Rooms that people join together with the space                                            |
| `space_roles`, `space_member_roles`       | Roles of a space, and who has them                                                        |
| `voice_channel`                           | Marks a room as a voice channel                                                           |
| `soundboard`, `soundboard.settings`       | The older soundboard format, and who may use the soundboard                               |
| `friendship` (room type), `friendship.dm` | The hidden room behind a friendship and the chat it belongs to, see [Friends](FRIENDS.md) |

### Messages and calls

| Name                                       | What it is for                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `gallery`                                  | Groups pictures sent one by one into an album: its ID, the position and the count                 |
| `forwarded`                                | Marks a forwarded message                                                                         |
| `effect_intro`                             | The opening part of an animated profile effect, played once before the rest                       |
| `voice_move`                               | Asks someone in a voice channel to move to another one                                            |
| `watch`, `stream-watch`, `soundboard.play` | Data sent inside a call: watching together, who watches a shared screen, and the older soundboard |
| `theme`                                    | The type inside a theme file                                                                      |

[MSC1219]: https://github.com/matrix-org/matrix-spec-proposals/pull/1219
[MSC1544]: https://github.com/matrix-org/matrix-spec-proposals/pull/1544
[MSC1756]: https://github.com/matrix-org/matrix-spec-proposals/pull/1756
[MSC1767]: https://github.com/matrix-org/matrix-spec-proposals/pull/1767
[MSC1772]: https://github.com/matrix-org/matrix-spec-proposals/pull/1772
[MSC2010]: https://github.com/matrix-org/matrix-spec-proposals/pull/2010
[MSC2191]: https://github.com/matrix-org/matrix-spec-proposals/pull/2191
[MSC2241]: https://github.com/matrix-org/matrix-spec-proposals/pull/2241
[MSC2285]: https://github.com/matrix-org/matrix-spec-proposals/pull/2285
[MSC2312]: https://github.com/matrix-org/matrix-spec-proposals/pull/2312
[MSC2366]: https://github.com/matrix-org/matrix-spec-proposals/pull/2366
[MSC2399]: https://github.com/matrix-org/matrix-spec-proposals/pull/2399
[MSC2403]: https://github.com/matrix-org/matrix-spec-proposals/pull/2403
[MSC2448]: https://github.com/matrix-org/matrix-spec-proposals/pull/2448
[MSC2530]: https://github.com/matrix-org/matrix-spec-proposals/pull/2530
[MSC2545]: https://github.com/matrix-org/matrix-spec-proposals/pull/2545
[MSC2666]: https://github.com/matrix-org/matrix-spec-proposals/pull/2666
[MSC2676]: https://github.com/matrix-org/matrix-spec-proposals/pull/2676
[MSC2677]: https://github.com/matrix-org/matrix-spec-proposals/pull/2677
[MSC2762]: https://github.com/matrix-org/matrix-spec-proposals/pull/2762
[MSC2867]: https://github.com/matrix-org/matrix-spec-proposals/pull/2867
[MSC2873]: https://github.com/matrix-org/matrix-spec-proposals/pull/2873
[MSC2918]: https://github.com/matrix-org/matrix-spec-proposals/pull/2918
[MSC2946]: https://github.com/matrix-org/matrix-spec-proposals/pull/2946
[MSC2965]: https://github.com/matrix-org/matrix-spec-proposals/pull/2965
[MSC2966]: https://github.com/matrix-org/matrix-spec-proposals/pull/2966
[MSC2967]: https://github.com/matrix-org/matrix-spec-proposals/pull/2967
[MSC3030]: https://github.com/matrix-org/matrix-spec-proposals/pull/3030
[MSC3083]: https://github.com/matrix-org/matrix-spec-proposals/pull/3083
[MSC3230]: https://github.com/matrix-org/matrix-spec-proposals/pull/3230
[MSC3245]: https://github.com/matrix-org/matrix-spec-proposals/pull/3245
[MSC3266]: https://github.com/matrix-org/matrix-spec-proposals/pull/3266
[MSC3381]: https://github.com/matrix-org/matrix-spec-proposals/pull/3381
[MSC3401]: https://github.com/matrix-org/matrix-spec-proposals/pull/3401
[MSC3417]: https://github.com/matrix-org/matrix-spec-proposals/pull/3417
[MSC3440]: https://github.com/matrix-org/matrix-spec-proposals/pull/3440
[MSC3488]: https://github.com/matrix-org/matrix-spec-proposals/pull/3488
[MSC3489]: https://github.com/matrix-org/matrix-spec-proposals/pull/3489
[MSC3672]: https://github.com/matrix-org/matrix-spec-proposals/pull/3672
[MSC3765]: https://github.com/matrix-org/matrix-spec-proposals/pull/3765
[MSC3771]: https://github.com/matrix-org/matrix-spec-proposals/pull/3771
[MSC3784]: https://github.com/matrix-org/matrix-spec-proposals/pull/3784
[MSC3787]: https://github.com/matrix-org/matrix-spec-proposals/pull/3787
[MSC3814]: https://github.com/matrix-org/matrix-spec-proposals/pull/3814
[MSC3823]: https://github.com/matrix-org/matrix-spec-proposals/pull/3823
[MSC3827]: https://github.com/matrix-org/matrix-spec-proposals/pull/3827
[MSC3856]: https://github.com/matrix-org/matrix-spec-proposals/pull/3856
[MSC3861]: https://github.com/matrix-org/matrix-spec-proposals/pull/3861
[MSC3916]: https://github.com/matrix-org/matrix-spec-proposals/pull/3916
[MSC3952]: https://github.com/matrix-org/matrix-spec-proposals/pull/3952
[MSC4039]: https://github.com/matrix-org/matrix-spec-proposals/pull/4039
[MSC4075]: https://github.com/matrix-org/matrix-spec-proposals/pull/4075
[MSC4095]: https://github.com/matrix-org/matrix-spec-proposals/pull/4095
[MSC4108]: https://github.com/matrix-org/matrix-spec-proposals/pull/4108
[MSC4133]: https://github.com/matrix-org/matrix-spec-proposals/pull/4133
[MSC4140]: https://github.com/matrix-org/matrix-spec-proposals/pull/4140
[MSC4143]: https://github.com/matrix-org/matrix-spec-proposals/pull/4143
[MSC4144]: https://github.com/matrix-org/matrix-spec-proposals/pull/4144
[MSC4151]: https://github.com/matrix-org/matrix-spec-proposals/pull/4151
[MSC4153]: https://github.com/matrix-org/matrix-spec-proposals/pull/4153
[MSC4155]: https://github.com/matrix-org/matrix-spec-proposals/pull/4155
[MSC4174]: https://github.com/matrix-org/matrix-spec-proposals/pull/4174
[MSC4175]: https://github.com/matrix-org/matrix-spec-proposals/pull/4175
[MSC4186]: https://github.com/matrix-org/matrix-spec-proposals/pull/4186
[MSC4191]: https://github.com/matrix-org/matrix-spec-proposals/pull/4191
[MSC4193]: https://github.com/matrix-org/matrix-spec-proposals/pull/4193
[MSC4195]: https://github.com/matrix-org/matrix-spec-proposals/pull/4195
[MSC4230]: https://github.com/matrix-org/matrix-spec-proposals/pull/4230
[MSC4247]: https://github.com/matrix-org/matrix-spec-proposals/pull/4247
[MSC4260]: https://github.com/matrix-org/matrix-spec-proposals/pull/4260
[MSC4268]: https://github.com/matrix-org/matrix-spec-proposals/pull/4268
[MSC4274]: https://github.com/matrix-org/matrix-spec-proposals/pull/4274
[MSC4278]: https://github.com/matrix-org/matrix-spec-proposals/pull/4278
[MSC4284]: https://github.com/matrix-org/matrix-spec-proposals/pull/4284
[MSC4287]: https://github.com/matrix-org/matrix-spec-proposals/pull/4287
[MSC4289]: https://github.com/matrix-org/matrix-spec-proposals/pull/4289
[MSC4291]: https://github.com/matrix-org/matrix-spec-proposals/pull/4291
[MSC4306]: https://github.com/matrix-org/matrix-spec-proposals/pull/4306
[MSC4310]: https://github.com/matrix-org/matrix-spec-proposals/pull/4310
[MSC4313]: https://github.com/matrix-org/matrix-spec-proposals/pull/4313
[MSC4323]: https://github.com/matrix-org/matrix-spec-proposals/pull/4323
[MSC4354]: https://github.com/matrix-org/matrix-spec-proposals/pull/4354
[MSC4356]: https://github.com/matrix-org/matrix-spec-proposals/pull/4356
[MSC4362]: https://github.com/matrix-org/matrix-spec-proposals/pull/4362
[MSC4380]: https://github.com/matrix-org/matrix-spec-proposals/pull/4380
[MSC4388]: https://github.com/matrix-org/matrix-spec-proposals/pull/4388
[MSC4426]: https://github.com/matrix-org/matrix-spec-proposals/pull/4426
[MSC4427]: https://github.com/matrix-org/matrix-spec-proposals/pull/4427
[MSC4440]: https://github.com/matrix-org/matrix-spec-proposals/pull/4440
[MSC4452]: https://github.com/matrix-org/matrix-spec-proposals/pull/4452
[MSC4461]: https://github.com/matrix-org/matrix-spec-proposals/pull/4461
[MSC4577]: https://github.com/matrix-org/matrix-spec-proposals/pull/4577
[MSC4592]: https://github.com/matrix-org/matrix-spec-proposals/pull/4592
