# Build-time keys and embedded identifiers

No third-party API key is committed to this repository. Keys are supplied when an app is built, locally from a git-ignored
file and in CI from repository secrets. This page lists every key, where each platform reads it, and the audit of what
else in the tree belongs to somebody else's account. Never write a real value into a tracked file, a doc or an issue.

The GIPHY key that older revisions of the Android, iOS and web apps shipped is WizardChat's (upstream's), not ours. It stays
in git history and in upstream's public repository; history is not rewritten here.

## Keys

| Key              | Used by                   | Variable per platform                                                  | Where to put it locally                             | Without it                                   |
| ---------------- | ------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------- |
| GIPHY API key    | web, desktop (web bundle) | `VITE_GIPHY_API_KEY`                                                   | `apps/web/.env.local` (see `apps/web/.env.example`) | GIPHY tab disabled, "not configured" tooltip |
| GIPHY API key    | Android                   | `GIPHY_API_KEY`: Gradle property, else environment variable, else file | `apps/android/local.properties` (git-ignored)       | GIF picker shows "not configured"            |
| GIPHY API key    | iOS                       | `GIPHY_API_KEY` build setting, surfaced as Info.plist `WZGiphyApiKey`  | `apps/ios/Config/Secrets.xcconfig` (git-ignored)    | GIF picker shows "not configured"            |
| KLIPY API key    | web, desktop (web bundle) | `VITE_KLIPY_API_KEY`                                                   | `apps/web/.env.local`                               | KLIPY tab disabled                           |
| KLIPY API key    | Android                   | `KLIPY_API_KEY`: same lookup as `GIPHY_API_KEY`                        | `apps/android/local.properties`                     | KLIPY tab disabled, GIPHY still offered      |
| KLIPY API key    | iOS                       | `KLIPY_API_KEY` build setting, surfaced as Info.plist `WZKlipyApiKey`  | `apps/ios/Config/Secrets.xcconfig` (git-ignored)    | KLIPY tab hidden, GIPHY still offered        |
| Push gateway URL | Android                   | `PUSH_GATEWAY_URL` (same lookup as `GIPHY_API_KEY`)                    | `apps/android/local.properties`                     | No pusher is registered                      |

Notes:

- `VITE_*` values are embedded in the built JavaScript, so the web and desktop keys are visible to anyone who can load the
  app. Use keys you own and restrict them at the provider where it allows. Android and iOS keys end up in the app binary
  the same way.
- Vite reads `apps/web/.env.local` because the web app's Vite root is `apps/web`. Restart the dev server after a change.
- Android: `./gradlew -PGIPHY_API_KEY=... :app:assembleGplayRelease`, `GIPHY_API_KEY=... ./gradlew ...` and a
  `GIPHY_API_KEY=...` line in `local.properties` all work, in that order of precedence. Values become `BuildConfig` fields.
- iOS: copy `apps/ios/Config/Secrets.example.xcconfig` to `Secrets.xcconfig` and fill it in. The include is optional
  (`#include?`), so builds work without the file. In CI write the file from the secret before `xcodegen`/`xcodebuild`, or
  pass `GIPHY_API_KEY=...` to `xcodebuild` as a build setting. Keep `//` out of values (xcconfig comment syntax).
- iOS: `KLIPY_API_KEY` works the same way and fills `WZKlipyApiKey`; without it the picker offers GIPHY alone.
- The Android and iOS builds in CI now take both keys from the same repository secrets (`GIPHY_API_KEY` /
  `KLIPY_API_KEY` in the Gradle and xcodebuild environments), so the release artifacts include the GIF tabs.

## GitHub repository secrets

Define these in the repository settings (Settings > Secrets and variables > Actions). One value feeds every platform; the
workflows map the same secret to each platform's variable name.

| Secret               | Maps to                                                               |
| -------------------- | --------------------------------------------------------------------- |
| `VITE_GIPHY_API_KEY` | web and desktop `VITE_GIPHY_API_KEY`; Android and iOS `GIPHY_API_KEY` |
| `VITE_KLIPY_API_KEY` | web and desktop `VITE_KLIPY_API_KEY`; Android and iOS `KLIPY_API_KEY` |

Signing secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, the Android keystore) are described in
[RELEASING.md](../RELEASING.md). `PUSH_GATEWAY_URL` is not set in CI until a Mudrix push gateway exists.

Workflow `env:` for each job:

```yaml
# web build (Pages and release) and desktop build
env:
  VITE_GIPHY_API_KEY: ${{ secrets.VITE_GIPHY_API_KEY }}
  VITE_KLIPY_API_KEY: ${{ secrets.VITE_KLIPY_API_KEY }}

# Android build
env:
  GIPHY_API_KEY: ${{ secrets.VITE_GIPHY_API_KEY }}
  KLIPY_API_KEY: ${{ secrets.VITE_KLIPY_API_KEY }}

# iOS build (and write apps/ios/Config/Secrets.xcconfig from it, or pass it to xcodebuild)
env:
  GIPHY_API_KEY: ${{ secrets.VITE_GIPHY_API_KEY }}
  KLIPY_API_KEY: ${{ secrets.VITE_KLIPY_API_KEY }}
```

## What the tree may contain

No API keys, client secrets, analytics ids, TURN or LiveKit credentials, or signing identities. OIDC clients register
dynamically with the app name and `https://github.com/kapsikkum/mudrix`. These values are public on purpose:

| Where                                                                                             | What                                                                                      |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `apps/web/src/app/features/integrations/officialKeys.ts` and the two `IntegrationSignature` files | the Ed25519 public key that marks the official integrations repository                    |
| `apps/desktop/src-tauri/tauri.conf.json`                                                          | the minisign public key for in-app updates; the private half lives only in the CI secrets |
| `apps/ios/Config/Signing.xcconfig`                                                                | a placeholder Apple team id, replaced through `Config/Local.xcconfig`                     |

The push gateway and Firebase settings are empty by default; a build that wants push supplies its own.
