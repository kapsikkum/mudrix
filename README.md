<img src="apps/web/public/assets/images/logo.svg" alt="Mudrix logo" width="128" />

# Mudrix - Simple, Secure, Muddy

![license](https://img.shields.io/badge/License-AGPL%203.0-blue.svg)
[![release](https://img.shields.io/github/v/release/kapsikkum/mudrix?sort=semver&logo=github&include_prereleases)](https://github.com/kapsikkum/mudrix/releases)

Mudrix is a Matrix client. End-to-end encrypted, open source, and available in your browser, on Windows, macOS and
Linux, and on Android and iOS. Have a look at <https://kapsikkum.github.io/mudrix/>.

<img src="docs/screenshots/devices.webp" alt="The same conversation in Mudrix on a laptop and an iPhone, and the chat list on an Android phone" />

## Try it

| Where                     | How                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Web**                   | Open <https://kapsikkum.github.io/mudrix/app/>. Nothing to install.                                                                                                                                                                                                                                                      |
| **Windows, macOS, Linux** | Download the installer from the [latest release](https://github.com/kapsikkum/mudrix/releases/latest). The app updates itself.                                                                                                                                                                                           |
| **Android**               | Download the APK from the [latest release](https://github.com/kapsikkum/mudrix/releases/latest), or add `https://kapsikkum.github.io/apps/fdroid/repo` to F-Droid.                                                                                                                                                       |
| **Linux (Flatpak)**       | Add the [kapsikkum apps Flatpak repository](https://kapsikkum.github.io/apps/flatpak/kapsikkum-apps.flatpakrepo), then install `chat.mudrix.desktop` from your software center or with `flatpak install --user kapsikkum-apps chat.mudrix.desktop//stable` (the full ref, in case an old test branch is also installed). |
| **iOS**                   | Add `https://kapsikkum.github.io/apps/sidestore.json` to [SideStore](https://sidestore.io) (iOS 18), or sideload `Mudrix-unsigned.ipa` from the release.                                                                                                                                                                 |

The installers are not code-signed, so your system warns the first time:

- **Windows:** click "More info", then "Run anyway".
- **macOS (Apple silicon):** open **System Settings -> Privacy & Security** and click **Open Anyway**.
- **Linux:** make the AppImage executable (`chmod +x`) and run it, install the `.deb` or `.rpm`, or use the Flatpak above.
  Flatpak installs update from that repository: in the app under **Settings -> About**, in the software center or with
  `flatpak update`. For test builds, install `chat.mudrix.desktop//next` from the same repository. You can
  [switch between stable and next](packaging/flatpak/README.md#branches-the-launcher-and-qa-builds) at any time.

## Features

- **Private by default:** end-to-end encryption, device verification, key backup, streamer mode, and no tracking
- **Conversations:** threads, replies, reactions, edits, forwarding, pinned and saved messages, reminders, polls, voice
  messages, galleries, location sharing, stickers, emoji and GIFs
- **Calls:** voice and video, voice rooms, screen sharing with sound, noise suppression, soundboards and watching videos
  together
- **Communities:** spaces with sub-spaces, roles and permissions, public room directory, bridges and widgets
- **Your style:** 34 themes and a theme editor, message layouts, avatar decorations, frames, banners and personas
- **Everywhere:** several accounts at once, sign-in with a password, SSO, OAuth or a QR code, 13 languages, and
  right-to-left layout support

New here? The [help pages](https://kapsikkum.github.io/mudrix/help/) explain how it all works,
[Coming from Discord](https://kapsikkum.github.io/mudrix/help/discord.html) compares the two, and the
[privacy policy](https://kapsikkum.github.io/mudrix/help/privacy.html) says what Mudrix sends where.

## Calls and watching together

Voice and video calls, with screen sharing, noise suppression and a soundboard:

<img src="docs/screenshots/call.webp" width="860" alt="A video call between three people, in the desktop app on a laptop" />

Watch a YouTube video in sync with everyone in the call:

<img src="docs/screenshots/watch-together.webp" width="860" alt="Three people in a call watching Big Buck Bunny together" />

<sub>Film shown: <a href="https://peach.blender.org">Big Buck Bunny</a>, © Blender Foundation,
<a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>.</sub>

## Make your own cosmetics

You can upload your own avatar decorations, nameplates, profile frames and effects. The
[cosmetics guide](docs/help/cosmetics.md) has the sizes, templates to draw on and tips for animation.

## For developers

```sh
npm install
npm run core:web:dev   # builds the core for the browser once
npm run dev            # web app on http://localhost:5180
```

You need Rust (via rustup), wasm-pack and Node 22+.

| Guide                                          | What it covers                               |
| ---------------------------------------------- | -------------------------------------------- |
| [Development](docs/DEVELOPMENT.md)             | Setting up and running every app             |
| [Working on the codebase](docs/CODEBASE.md)    | Where code goes, and the conventions         |
| [Contributing](CONTRIBUTING.md)                | Bug reports, ideas and pull requests         |
| [Building](docs/BUILDING.md)                   | Release builds and distribution packages     |
| [Testing](TESTING.md)                          | Test builds and the manual checklist         |
| [Self-hosting](docs/SELFHOSTING.md)            | Running the web app on your own server       |
| [Releasing](RELEASING.md) and [CI](docs/CI.md) | How releases and the workflows work          |
| [Unread indicators](docs/UNREAD-INDICATORS.md) | What dots and badges mean, and how they work |
| [Account data](docs/ACCOUNT-DATA-SYNC.md)      | Which settings sync between devices          |
| [Matrix support](docs/MATRIX-SUPPORT.md)       | Which Matrix features and proposals work     |
| [CEF migration](docs/CEF-ACCOUNT-MIGRATION.md) | WebKitGTK → CEF sign-in import (Linux)       |

## License

- **Code:** [AGPL-3.0](LICENSE). Forks and modified versions must stay under the AGPL, and if you host a modified version,
  its users must be able to get the source code.
- **Logo and app icons:** original Mudrix artwork, see [docs/BRANDING.md](docs/BRANDING.md).
- **Credits:** Mudrix is an independent fork of [WizardChat](https://gitlab.com/wizardchat/wizardchat) (AGPL-3.0, (c) its
  authors), which much of the core and the apps come from. It is not affiliated with that project. Sounds, icons and
  libraries are credited in **Settings → About** and in the notices beside them.

## A big thank you to WizardChat

Mudrix would not exist without [WizardChat](https://gitlab.com/wizardchat/wizardchat). Its authors built the app this one
grew out of and shared it as free software, and a great deal of their work is still in every Mudrix app. If you like what
you see here, a good part of the credit is theirs. Thank you!
