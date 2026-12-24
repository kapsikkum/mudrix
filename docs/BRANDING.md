# Branding and artwork

## Licence situation

Mudrix is a fork of [WizardChat](https://gitlab.com/wizardchat/wizardchat) (AGPL-3.0, see [LICENSE](../LICENSE)).
Upstream licenses its logo and app icons separately: **CC BY-SA 4.0, (c) WizardChat**, and asks forks to use their own
name and logo. The code licence does not cover the WizardChat name or artwork.

The Mudrix logo (the brown mud mound) is original Mudrix artwork from the earlier Mudrix repositories
(`mudrix-web`, `mudrix-desktop`, `mudrix-mobile`) and is not derived from upstream's. No upstream artwork is left in
this repository.

Other asset credits are unchanged: see `packages/sounds/LICENSES.md`, `apps/web/public/assets/homeservers/LICENSES.md`
and the emoji and icon package notices.

## Where the artwork is

| Path                                                                                                                                                                                | What                                                                                                                                                                                                                                                                     | Source                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `apps/web/public/assets/images/logo*.svg`, `logo-notification*.svg`, `logo-outline.svg` (19 files)                                                                                  | web logo, favicon, per-theme and notification variants                                                                                                                                                                                                                   | `mudrix-web/public/assets/images`                                                     |
| `apps/desktop/src-tauri/icons/128x128.png`, `128x128@2x.png`, `32x32.png`, `icon.png`, `icon.ico`, `icon.icns`                                                                      | desktop app icon                                                                                                                                                                                                                                                         | `mudrix-desktop/src-tauri/icons`                                                      |
| `apps/desktop/src-tauri/icons/tray/*.png`                                                                                                                                           | tray icons                                                                                                                                                                                                                                                               | already the Mudrix ones                                                               |
| `apps/web/src/app/components/Avatar/WizardMark.tsx`, `apps/web/src/theme/mudMoundGeometry.ts`                                                                                       | logo drawn inline as the avatar placeholder and read-receipt mark (the component keeps its upstream name)                                                                                                                                                                | `mudrix-web/src`                                                                      |
| `apps/android/app/src/main/res/drawable/ic_launcher_foreground.xml`, `ic_launcher_monochrome.xml`, `res/values/ic_launcher_background.xml`, `res/mipmap-anydpi-v26/ic_launcher.xml` | Android adaptive icon: mound as a vector inside the 66dp safe zone, dark `#1A1B1E` backdrop (the colour of the old `mudrix-mobile/app-icon.png`), themed (monochrome) layer                                                                                              | generated from `logo.svg`                                                             |
| `apps/android/.../ui/Components.kt` (`WizardMark`, `WizardLogo`)                                                                                                                    | in-app logo as a Compose path (names kept); `WizardLogo` uses the Mudrix base tones, or the Parrot/Hallow tones when the themed app icon is on                                                                                                                           | `mudMoundGeometry.ts`, `mudrix-web/src/theme/themeTokens.ts`                          |
| `apps/ios/Shared/CallActivity.swift` (`MudMound`, `WizardLogoShape`), `apps/ios/Mudrix/Views/Components.swift` (`WizardLogo`, `WizardMark`, `ShadedWizardMark`)                     | in-app logo, call Live Activity logo, CallKit icon as SwiftUI paths (names kept)                                                                                                                                                                                         | `mudMoundGeometry.ts`                                                                 |
| `apps/ios/Mudrix/Resources/AppIcon*.icon/Assets/logo.png` (9 files, 400x400) and `icon.json`                                                                                        | iOS layered app icons: the primary icon is the Mudrix mound, the alternates (Parrot, Hallow, Ethereal, Pewter, Umbra, Eclipse, Garnet, Blossom) are the mound in each theme's tones; fill changed from white to the dark `#1A1B1E` and the layer is no longer shifted up | rasterised from `logo*.svg` (Umbra and Eclipse from the theme tone tables, see below) |

Umbra and Eclipse shade the mound in their own accent colours, as the Mudrix themes always did.

`apps/desktop/src-tauri/icons/Assets.car` is `icon.icon` compiled for macOS. The Desktop workflow makes it afresh for
every macOS build and uploads it as `mudrix-macos-icon`; commit that file after changing `icon.icon`.

The notification sound pack with the id `wizardchat` in `packages/sounds` (shown as "Original") is a sound, not a logo;
its credit stays.
