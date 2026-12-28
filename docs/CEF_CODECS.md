# CEF media codecs: H.264/AAC acceptance (#434)

Status: **codec-enabled CEF is the Linux default since 2026-12-28.** The
private QA codec gate passed the same day with the pinned source build
(`proprietary_codecs=true`, `ffmpeg_branding="Chrome"`), and the project owner
then confirmed redistribution (Gate 2 below). Linux release builds
(`desktop.yml`, `flatpak.yml`) now default to `custom`: they download the
pinned archive from [mudrix-cef releases](https://github.com/kapsikkum/mudrix-cef/releases), recorded in `apps/desktop/cef-distribution.json`
(`custom.hostedArchive`), SHA-256-verify it, extract it at `$CEF_PATH`, and
byte-verify the staged manifest before any Cargo build. `official` remains
available as a dispatch choice. This document traces where the CEF
distribution comes from, why H.264/AAC need a source build, and how the
candidate was accepted.

Publish rebuilt CEF archives in `kapsikkum/mudrix-cef` under a new tag. Update
`custom.hostedArchive` and the unpacked file hashes in Mudrix together. Keep
the Mudrix releases page for app installers and updates. The pinned
`cef-custom-152.0.6-wayland` archive includes the frameless Wayland patch.

## Evidence (2026-12-28, pinned source build, private QA)

- Source build record: CEF commit `708dc140cbc3286826a8abef89dc23a44ff9ea72`,
  Chromium commit `79460ebecaa5625e57a5fb679a735659e73dc687`, depot_tools
  commit `f16280dcfa3b87960a46ddd57f019f0f6a66c683`; actual `args.gn` carries
  `is_official_build=true`, `proprietary_codecs=true`, `ffmpeg_branding="Chrome"`,
  `symbol_level=0`, `use_sysroot=true`.
- Archive `cef_binary_152.0.6+g708dc14+chromium-152.0.7977.83_linux64_minimal.tar.bz2`:
  SHA1 `0070921b30982d02abdbf1c57292b78a7e882272`; SHA256 provenance record
  `00a7f47dd851d13931100f87900c9745dee74059037fca3f1235c9018c0c56ef`. The
  filled `apps/desktop/cef-distribution.json` manifest has 15 files and
  `verify-cef-distribution.mjs --mode custom` reports `byteValidated: true` on
  the local layout.
- In a rootless Podman Ubuntu 24.04 build rootfs with Rust 1.101.0, the repo
  built `Mudrix_26.12.21_amd64.deb` against that layout. Extracted artifact
  binary sha256 `bab758ca70ad7af91e38f7fc2d9b97a1d4d077ed9995990aa7a81a4ff9449265`
  (build ID `0f7081c236f58ebe6fb7e09368735a878666b868`), staged post-strip
  `libcef.so` sha256 `2fb206d649e0a8245e14fa78dafa64c00891d52a5bae4f5f7742acd9de666afb`;
  no setuid/setgid files; no WebKitGTK/libjavascriptcore/libsoup NEEDED
  entries; `check-artifact.mjs` passes.
- Fast rootless X11 playback harness: VP9/WebM and H.264+AAC/MP4 each painted
  red at ~0.2-0.6 s, green at ~1.0-1.6 s, blue at ~2.0-3.6 s; VP9 pause held
  0:01 green for 0.5 s, resume resumed playback, and seek moved to 0:02 blue.
  H.264 pause held 0:00 green (clock/frame held), resume advanced to 0:01 green,
  and seek moved to 0:02 blue. Standalone AAC progress advanced, pause exposed
  the play control and held progress, and resume advanced to 0:00 remaining.
- Private PulseAudio null-sink capture of the standalone AAC tone:
  `mudrix-aac-tone` detected at 440.0 Hz for 3.11 s, 61/61 loud windows,
  median purity 0.6658, max RMS -20.8 dBFS. Mock delivered full bytes for
  `vp9clip` (1296 B), `h264clip` (23900 B), and `aactone` (19715 B).
- Sandbox evidence: no `--no-sandbox`; browser has seccomp filter 1 and nested
  content processes show seccomp mode 2, no-new-privs 1, extra filter, and
  separate user namespace; clean window close.
- Existing gate on the same custom artifact: 7-stage migration/reopen/logout/
  reset passed (WebKit login/reopen/rollback, CEF import/Home, in-process
  logout to Welcome in 0.5 s with one logout POST, signed-out reopen, profile
  reset, legacy WebKit registry unchanged). No codec-enabled binary or archive
  is committed or published.

## Evidence (2026-12-27, exact build `7b091e08c`)

Two independent disposable runs of the CI CEF artifact, host and rootless
Podman (`--network=none`, sandbox on, mock homeserver on loopback, full file
bytes delivered):

| Fixture                           | Result                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VP9/WebM (red→green→blue, 3 s)    | Plays and pauses in both runs. The host smoke proved a seek jump; the short container clip did not independently establish a seek jump.                                                                                                                                                                                                               |
| H.264/MP4 (same picture, silent)  | **Never paints.** The clock stays at 0:00 despite full byte delivery from the mock, while the same Mudrix playback path paints VP9. The host run displayed the MP4 duration; the container run did not.                                                                                                                                               |
| AAC tone (.m4a, generated 440 Hz) | Inconclusive: player enters playing state and progress moves, but the audio widget has no elapsed readout and the test containers have no audio device, so decode-clock advance could neither be confirmed nor refuted. No direct `canPlayType` was measured (the raw artifact has no JS-eval path without remote-debug flags, which the QA forbids). |

WebKitGTK with GStreamer played both video fixtures. A decoder gap is
consistent with the official CEF distribution's build settings and the full
byte delivery observed in the container. The playback runs did not log the
CEF decoder selection or independently capture its loopback range responses.

## Where our pinned CEF distribution comes from, exactly

1. `apps/desktop/src-tauri/Cargo.toml:68` pins
   `tauri-runtime-cef = { git = "https://github.com/SableClient/tauri-runtime-cef", rev = "98deb1763" }`
   for Linux only. That crate's `Cargo.toml` pins `cef = "=152.3.0"` and
   `cef-dll-sys = "=152.3.0"`; `Cargo.lock` resolves both to
   `152.3.0+152.0.6` (`cef` at Cargo.lock:945, `cef-dll-sys` at 965,
   `download-cef 3.0.1` at 1950).
2. `cef-dll-sys`'s `build.rs` (cef-rs 152.3.0) derives the CEF version
   `152.0.6` from the crate version (the `+152.0.6` build part) and resolves
   the distribution directory from `$CEF_PATH` (versioned
   `$CEF_PATH/152.0.6/cef_linux_x86_64`, or `$CEF_PATH` itself), with
   `$FLATPAK`/`$NIX_CEF_BINARY` able to redirect resolution entirely. The
   exact branches — including the ones that silently download a _different_
   distribution — are tabled under "Exact `cef-dll-sys` resolution" below;
   our verifier exists to make those branches unreachable in custom mode.
3. If that directory is not already provisioned and valid, `download-cef`
   3.0.1 fetches `https://cef-builds.spotifycdn.com/index.json` (constant
   `DEFAULT_CDN_URL`; overridable via `CEF_DOWNLOAD_URL`, which we now refuse
   unless it is exactly that URL — see `apps/desktop/scripts/cef-distribution.mjs`),
   finds `cef_binary_152.0.6+g708dc14+chromium-152.0.7977.83_linux64`, and
   downloads `CefVersion::minimal()` — the **minimal** file, with the archive
   bytes SHA1-verified against the index _at download time_ by download-cef
   itself (`linux64` minimal:
   `cef_binary_152.0.6+g708dc14+chromium-152.0.7977.83_linux64_minimal.tar.bz2`,
   sha1 `9711b86c…`, 321,503,907 B; `linuxarm64` minimal sha1 `d05e2254…`).
   `apps/desktop/cef-distribution.json` records these pins.
4. `apps/desktop/scripts/stage-cef.mjs` then copies the runtime files
   (`libcef.so`, `libEGL.so`, …) into `apps/desktop/src-tauri/cef-dist/`,
   stripped, en-US locale only. `.github/workflows/cef-spike.yml:24,49` sets
   `CEF_PATH=$workspace/.cef` and runs the plain `cargo build`, i.e. step 3.
   There is no codec flag anywhere in this chain — and no runtime flag can
   add one: Chromium codec support is compile-time (`proprietary_codecs` /
   `ffmpeg_branding`, see below).

The upstream reference branch at `upstream/main@4517be6f9` handles this identically: same
`tauri-runtime-cef` rev `98deb1763`, same `stage-cef.mjs`, `.gitlab/ci/desktop.yml`
exports `CEF_PATH=$CI_PROJECT_DIR/.cef` and runs the same plain build. No
codec configuration exists upstream either; upstream inherits the same
limitation. (Mudrix's `chromium_args()` at `src/lib.rs:297` follows
upstream's sandbox-helper logic but deliberately never emits `--no-sandbox`;
that stays.)

## Why H.264 cannot paint in this libcef

Chromium (primary docs: chromium.org/audio-video, CEF/Chromium source):

- Open codecs included by default: VP8/VP9/AV1 video; FLAC/MP3/Opus/Vorbis/PCM
  audio. That is why VP9/WebM plays above.
- Proprietary codecs — **H.264/AVC video and AAC audio** — are listed as
  "Limited to Google Chrome": they require Chromium built with
  `proprietary_codecs = true` **and** `ffmpeg_branding = "Chrome"` (the
  `Chromium` branding builds the default codec set; `proprietary_codecs`
  defaults to `false`). These GN arguments are what a CEF source build must
  set (CEF issue #3559 and the Chromium VA-API/HW-decode docs describe the
  same pair).
- The official Spotify-CDN index for `152.0.6` offers only
  `minimal`/`standard`/`client`/`tools` distribution types — none is a
  codec-enabled build, and `download-cef` only ever fetches `minimal`.
  Switching the download to `standard` would change payload (sample/test
  files), not codec support, and is **not** a fix; we do not do it.

So the fix is a custom CEF distribution built from CEF/Chromium source at the
pinned version with the two GN flags on, provisioned explicitly, verified by
hash, and accepted by the test below before it may ship. This candidate would
decode the same bytes natively, without transcoding, opening another browser,
uploading media, or changing the sandbox. Playback and performance still have
to be verified on a built candidate.

## Candidate path (implemented here, heavy build is CI-only)

Implemented in this branch — build preparation and QA only:

- `apps/desktop/cef-distribution.json` — the pin: crate/CEF/Chromium versions,
  trusted index/download URLs, official minimal+standard archive name/SHA1/size
  per Linux arch, and a `custom` section that starts unfilled and fails
  closed: `archiveName`/`archiveSha1` (cross-checked against the unpacked
  dir's `archive.json` only), `archiveSha256Provenance` (provenance record
  only — see below), and `stagedFilesSha256`, the hash manifest over every
  built/staged distribution file (`MANIFEST_FILES` in `cef-distribution.mjs`).
- `apps/desktop/scripts/cef-distribution.mjs` + `verify-cef-distribution.mjs`
  (`node --test` covered) — given `--mode official|custom`, it resolves the
  **one canonical directory**: the one `cef-dll-sys` build.rs resolves from
  `$CEF_PATH`. `--dir`/`$MUDRIX_CEF_DIST_DIR` are accepted only if they
  resolve to that same directory (mismatch → refuse); on their own they
  prove nothing about what Cargo built. It:
  - refuses `$FLATPAK`/`$NIX_CEF_BINARY` on _presence_ in either mode
    (build.rs uses `env::var(..).is_ok()` — even an empty value redirects:
    FLATPAK forces `/usr/lib` ignoring `$CEF_PATH`; NIX_CEF_BINARY installs
    nixpkgs cef-binary when the cef dir is missing);
  - refuses any `CEF_DOWNLOAD_URL` other than exactly
    `https://cef-builds.spotifycdn.com` (no provider substitution, no
    downloads from untrusted sites), and any at all in custom mode;
  - in custom mode requires `$CEF_PATH`, an existing canonical directory,
    an `archiveName` starting `cef_binary_152.0.6+` (the shape
    `check_archive_json` semver-parses), and a filled pin whose
    `stagedFilesSha256` manifest hash-matches **every** manifest file on
    disk — byte validation (`byteValidated: true`). `archive.json` remains
    a cross-check only: it is self-reported by the directory and untrusted;
  - in official mode checks a provisioned directory's `archive.json`
    against the pin as _metadata consistency only_ (`byteValidated: false`
    in the output — matching a self-reported name/SHA1 proves nothing about
    the bytes beside it), and with no directory reports the one pinned
    Spotify-CDN minimal download `cef-dll-sys` will perform, which
    download-cef SHA1-verifies at fetch time (nothing new is authorised).
- `apps/desktop/scripts/stage-cef.mjs` runs the same gate before staging:
  provider envs/untrusted download URL → refuse; an official `archive.json`
  that disagrees with the pin → refuse. In `MUDRIX_CEF_DIST_MODE=custom` it
  stages **only the canonical `$CEF_PATH` directory after manifest
  verification** — the old multi-directory search fallbacks do not exist in
  custom mode, so stage can never silently pick a different distribution
  than Cargo built against.
- `verify-cef-distribution.mjs --emit-manifest <built-dir>` prints the
  `stagedFilesSha256` JSON for a built custom distribution (refusing
  partial directories), to be reviewed into the pin. `archiveSha256Provenance`
  is renamed to say what it is: the build job's archive-hash _record_. It is
  deliberately not verified against the unpacked directory (the archive is
  not an input to the app build once provisioned); trust in the unpacked
  bytes comes from the manifest, not from that record or from `archive.json`.
- `.github/workflows/desktop.yml` has a dispatch-only `cef-dist-mode`
  choice (`custom` default since 2026-12-28, `official` still offered),
  passed to the `cef-spike` job. In custom mode the workflows download
  `custom.hostedArchive` from the pin (URL and SHA-256 read from
  `cef-distribution.json`, never from caller env), extract it at `$CEF_PATH`,
  then run `verify-cef-distribution.mjs --mode <input>` before `cargo build`.
- `tools/cef-codecs/` — the offline acceptance kit (below).

### Exact `cef-dll-sys` 152.3.0 resolution (verified against crate source)

`cef-dll-sys/build.rs` in the pinned crate (cef-rs 152.3.0, `download-cef`
3.0.1), branch by branch. `check_archive_json` is weaker than it looks: it
reads the directory's own `archive.json`, extracts the version from its
`name` with `^cef_binary_([^+]+)(\+…)?$`, semver-parses it, and accepts iff
`archive <= 152.0.6` — no type, SHA1, platform, or byte check. Older versions
pass too. Our verifier is stricter on every axis (exact name+SHA1 cross-check,
manifest hashes, canonical path, provider-env refusal) precisely because
build.rs is not.

| Condition                                                                 | build.rs 152.3.0 behaviour                                                                                                                          | Custom-mode consequence                                                                                                                                            |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `$FLATPAK` present (any value, incl. empty)                               | Uses `/usr/lib`, ignores `$CEF_PATH`; only `check_archive_json` there.                                                                              | Refused before cargo (`rejectProviderEnv`).                                                                                                                        |
| `$CEF_PATH/<ver>` exists, `cef_linux_*` present                           | Uses it, then `check_archive_json` (fail = build error, **no download**).                                                                           | **The custom layout.** Verifier requires this dir (or direct layout) + manifest match _before_ cargo, so passing build.rs's weak check is never the only evidence. |
| `$CEF_PATH/<ver>` exists, `cef_linux_*` missing                           | `resolve_cef_dir` **downloads official minimal** into it — or installs nixpkgs CEF if `$NIX_CEF_BINARY` present. Silently a different distribution. | Verifier fails first (canonical dir must exist); `$NIX_CEF_BINARY` refused. Unreachable in custom mode.                                                            |
| `$CEF_PATH` exists, no `<ver>` subdir, `archive.json` valid (`<=152.0.6`) | Uses `$CEF_PATH` directly.                                                                                                                          | Also accepted as canonical **only** with manifest match; verifier's `archiveName` prefix rule keeps build.rs's parse+version check passing for the intended dir.   |
| `$CEF_PATH` exists, no `<ver>`, `archive.json` missing/invalid            | **Silently downloads official minimal** into `$CEF_PATH/152.0.6/…` and builds that.                                                                 | Verifier fails first (missing/invalid `archive.json` cross-check + manifest). Unreachable in custom mode.                                                          |
| `$CEF_PATH` missing, or unset                                             | Downloads official minimal (into `$CEF_PATH/152.0.6/…` or the build `OUT_DIR`).                                                                     | Custom mode requires `$CEF_PATH` set by the workflow/job env and the dir present; refused otherwise.                                                               |

So yes, build.rs _can_ consume the proposed custom directory — versioned
(`$CEF_PATH/152.0.6/cef_linux_x86_64` + `archive.json` whose name starts
`cef_binary_152.0.6+…`) or direct — without downloading, **provided** our
pre-build verification has already passed: on the versioned branch build.rs
re-checks only the weak `archive.json` version test, and on the direct branch
a failed weak test would silently download. The CI order (verify → cargo →
stage-from-canonical) plus the refusal of `$FLATPAK`/`$NIX_CEF_BINARY`/
`$CEF_DOWNLOAD_URL` in custom mode closes each silent-substitution branch.
build.rs also declares `cargo::rerun-if-env-changed` for `CEF_PATH`,
`FLATPAK`, and `NIX_CEF_BINARY`, so env changes do re-trigger resolution.

### Building the custom distribution (manual source-build script + prep)

Implemented and run locally for the private QA build on 2026-12-28 (record at
`workspace/out/cef-source-build-record.json` on the build host). Two thin entry points
wrap the one script, `tools/cef-codecs/build-cef-source.mjs` (dry-run by
default; `--execute` builds; it installs nothing, uploads nothing, and
refuses `--upload*`/`--publish*`):

- Local/manual (primary path today):
  `node tools/cef-codecs/build-cef-source.mjs --dry-run --arch linux64 --download-dir <abs> --out-dir <abs>`,
  then the same with `--execute` on an approved build host.
- `.github/workflows/cef-source-build.yml` — `workflow_dispatch` only, on
  runners labelled `[self-hosted, linux, mudrix-cef-source-build]`. **No
  such runner is registered yet**, and the job only accepts dispatches
  targeting `next`. Dispatch also requires the workflow on the default
  branch. Until both are available, use the local script
  instead. The workflow has deliberately no upload/release step; outputs
  stay on the runner under `$RUNNER_TEMP` and only the JSON record
  (including `sourcePatches`) is printed to the log. Publishing a rebuilt
  archive is a separate maintainer action in `kapsikkum/mudrix-cef` releases
  (new tag), followed by a pin update here.

Routine desktop and Flatpak builds reuse the pinned archive. Normal CI runs
the packaging and verification tests on fixtures, without compiling Chromium.
For a new linux64 build, package the finished layout locally, then verify
the extracted bytes against the generated candidate pin:

```sh
node tools/cef-codecs/package-cef-candidate.mjs \
  --record "$OUT/cef-source-build-record.json" --out-dir "$CANDIDATE"
(cd "$CANDIDATE" && sha256sum -c *.sha256)
export CEF_PATH="$(mktemp -d)"
tar -xjf "$CANDIDATE"/*.tar.bz2 -C "$CEF_PATH"
node apps/desktop/scripts/verify-cef-distribution.mjs --mode custom \
  --pin "$CANDIDATE/cef-distribution.candidate.json"
```

Use a fresh `$CANDIDATE` directory outside the build output. Require
`byteValidated: true`. The candidate has no download URL or frameless
capability marker. Add the marker only after confirming the source patch
record and testing the rebuilt library on KDE. Publish separately and use
the actual release URL when updating the shipped pin.

Use a dedicated Linux build environment with a dedicated scratch volume.
The regular hosted Desktop runner is too small for the source checkout and
build. A host with a suitable local volume can run the manual script
without GitHub runner registration. A passing dry run checks space, memory,
and basic tools, not whether all OS build dependencies are installed.

Pinned inputs (in `cef-distribution.json:custom.sourceBuild`, verified
against the CEF repo at that revision):

1. CEF commit `708dc140cbc3286826a8abef89dc23a44ff9ea72` — the exact
   `152.0.6+g708dc14` build's commit, on CEF branch `7977`. Its
   `CHROMIUM_BUILD_COMPATIBILITY.txt` pins Chromium `refs/tags/152.0.7977.83`,
   which automate-git.py uses by default; the script never passes
   `--chromium-checkout`, `--url`, or `--depot-tools-archive`, so CEF
   (`github.com/chromiumembedded/cef`), Chromium, and depot_tools
   (`chromium.googlesource.com/chromium/tools/depot_tools.git`) come only
   from their official sources. This CEF revision does not pin depot_tools;
   the record captures the actual checkout. The script extracts
   `automate-git.py` from the pinned CEF commit
   (CEF docs suggest the latest master script; we pin script+source together
   for reproducibility — every flag used exists at this revision, checked)
   and invokes it in the official Linux configuration shape
   (CEF Automated Build Setup) in two phases with the source-patch step
   between them: `GN_DEFINES` = official base
   (`linux64`: `use_sysroot=true is_cfi=false …`; `linuxarm64` adds
   `use_thin_lto=false chrome_pgo_phase=0` + `CEF_INSTALL_SYSROOT=arm64`)
   merged with the pin's `proprietary_codecs=true ffmpeg_branding=Chrome
symbol_level=0`, `CEF_ARCHIVE_FORMAT=tar.bz2`, carried by both phases.

   - Fetch: automate-git.py `--no-build --no-distrib` on fresh
     download/out dirs (no clean-checkout pass needed): depot_tools,
     Chromium at the compat tag, and CEF at the pinned commit, copied into
     `chromium/src/cef`. `--x64-build`/`--arm64-build` (+ `--with-pgo-profiles`
     on linux64, as official) ride along so the gclient config/hooks created
     during fetch carry the pinned arch/profile choice.
   - Patch: the selected patches from `tools/cef-codecs/patches/` are applied
     with `git apply` to `<downloadDir>/chromium/src/cef` (local only, no
     network; selection and auto-skip below).
   - Build: automate-git.py `--no-update --force-build --force-distrib
--minimal-distrib-only --no-chromium-history --no-debug-build
--build-target=cefsimple --x64-build/--arm64-build`
     (+ `--with-pgo-profiles` on linux64). `--no-update` leaves the
     fetched/patched trees untouched; `--force-build` recompiles the patched
     sources and, in automate-git.py, forces a distribution —
     `--force-distrib` states that explicitly.

   Deliberate deviations, recorded here: minimal-only + release-only (the only
   layout cef-dll-sys consumes; also what makes the disk floor below
   plausible), `symbol_level=0` (size; official base is 1), pinned
   script/commit (reproducibility), and the split fetch/patch/build phases
   (so a local patch lands before anything compiles it). Preflight (enforced before any
   fetch): ≥150GB free disk (Chromium guidance ≥100GB + margin for this
   reduced config; CEF's full official configs recommend 200GB — the script
   prints both numbers), ≥5GB free on the output filesystem, and ≥16 GiB
   RAM, plus `git` and `python3`. Use fresh paths under existing parent
   directories. Installing the other OS build dependencies
   (`build/install-build-deps.sh` per CEF docs) is manual host prep by the
   build-host owner, never done by this script. No sandbox-related GN or
   runtime change is made anywhere in this path.

   #### Frameless Wayland source patch

   `custom.waylandFrameless: true` in the pin is the build wrapper's
   capability flag selecting `tools/cef-codecs/patches/frameless-wayland.patch`
   (byte-exact upstream CEF PR 4274) for this pipeline. It applies to the
   pinned `708dc140` `libcef/browser/views/window_view.cc`: it adds
   `IsRunningOnWayland()` — the `ui/ozone/public/ozone_platform.h` header it
   uses is already included in that file under `IS_OZONE`, so no include
   changes — and an `#elif BUILDFLAG(IS_OZONE)` branch so a frameless window
   on Wayland sets `remove_standard_frame` (requesting client-side
   decorations) instead of keeping the standard frame.

   Patch application is upstream-aware, local-only (`git apply`, no network):

   - Auto-skip: if the patch reverse-applies cleanly, or the fetched source
     already carries the equivalent Wayland frameless branch (a Wayland
     platform check tied to a frameless-conditioned
     `remove_standard_frame`), the patch is skipped untouched with status
     `skipped-upstream`. This is what keeps the pipeline working unchanged
     once upstream merges PR 4274 (or an equivalent) into a future pin.
   - Otherwise a forward `git apply --check` must pass, then the patch is
     applied (`status: applied`). If neither holds — drift between patch and
     pinned source — the script fails with a message naming the patch, the
     target file and both check failures, and builds nothing.
   - After apply/skip the target is re-read and verified to actually carry
     the Wayland frameless fix (an applied patch must also reverse-apply
     again). The patch phase writes `<out-dir>/cef-source-patches.json`
     (`[{file, sha256, status}]`); the post-build record carries the same
     array as `sourcePatches`.

   On 2026-12-29, `cef-custom-152.0.6-wayland` passed nested KDE testing
   without a window rule. Custom controls requested `set_mode(1)` and
   received `configure(1)`; System frame requested `set_mode(2)`. Both
   passed all eight resize directions. The wrapper requires both the source
   flag and `custom.hostedArchive.waylandFrameless: true` so the earlier
   archive still falls back to XWayland for custom controls.

2. Package the result exactly like an official minimal archive
   (`cef_binary_<version>_<platform>_minimal.tar.bz2` containing
   `Release/`, `Resources/`, `CMakeLists.txt`, `cmake/`, `include/`,
   `libcef_dll/`, `CREDITS.html`), because `download-cef`'s extraction layout
   is the contract `cef-dll-sys` consumes: after extraction the provisioned
   directory must contain `archive.json` = `{"type":"minimal","name":<archive
file name>,"sha1":<archive sha1>}` plus the files in `MANIFEST_FILES`
   (`REQUIRED_DISTRIBUTION_FILES` ∪ `STAGED_FILES` in `cef-distribution.mjs`:
   `libcef.so`, `libEGL.so`, `libGLESv2.so`, `libvk_swiftshader.so`,
   `libvulkan.so.1`, `vk_swiftshader_icd.json`, `icudtl.dat`,
   `v8_context_snapshot.bin`, `resources.pak`, `chrome_*_percent.pak`,
   `chrome-sandbox`, `locales/en-US.pak`, `CMakeLists.txt`,
   `include/cef_api_versions.h`, `libcef_dll/`). The archive file name
   **must** start with `cef_binary_152.0.6+…` (e.g.
   `cef_binary_152.0.6+g<build>+chromium-152.0.7977.83_linux64_minimal.tar.bz2`):
   `check_archive_json` semver-parses the part before `+`, so any other
   shape fails the cargo build. Provision it at
   `$CEF_PATH/152.0.6/cef_linux_x86_64` (or `cef_linux_aarch64`) on the build
   runner — no download at app-build time.
3. The script's post-build step writes a local record
   (`cef-source-build-record.json` under `--out-dir`, never uploaded):
   the **actual** `args.gn` values parsed from the built
   `out/Release_GN_x64|arm64/args.gn` (`is_official_build`,
   `proprietary_codecs`, `ffmpeg_branding`, `symbol_level`, `use_sysroot` —
   the script refuses to record a build whose `args.gn` lacks
   `proprietary_codecs=true` / Chrome branding), actual source revisions,
   `sourcePatches` (`[{file, sha256, status}]` from the patch status file;
   empty when no patch is selected),
   the merged cef-dll-sys layout (make_distrib root + `Release/*` and
   `Resources/*` promoted), archive metadata and provenance SHA256, and
   `stagedFilesSha256` computed over that layout. From the record, fill
   `cef-distribution.json` (and only there):
   `archiveName`, `archiveSha1`, `archiveSha256Provenance` (provenance
   record only), and `stagedFilesSha256`. Set `custom.status`, then let the
   verifier pass in custom mode against the provisioned `$CEF_PATH` before
   building Mudrix against it.
4. Run the acceptance test below against an artifact built from it.
   (`check-artifact.mjs` presence checks must pass; if you pass it
   `--libcef-sha256`, use the _staged artifact's_ post-strip `libcef.so`
   hash recorded at staging time — not the distribution pin hash, which is
   the pre-strip file.)

### Licensing gate (nothing is permitted by this document)

Review the codec/patent position before distributing any codec-enabled
build. Building a codec-enabled CEF for private QA is not permission to
redistribute it. This branch makes no legal claims, holds no licence
position, and publishes no proprietary-codec tool or binary; the custom
artifact stays on the build host/scratch until that review exists.

## Acceptance test (deterministic, offline, generated fixtures only)

Kit in `tools/cef-codecs/`:

- `generate-fixtures.mjs` — ffmpeg `lavfi` only (colour segments + 440 Hz
  sine; no copyrighted music, no network): `h264-aac.mp4` (H.264 video +
  AAC-LC audio in one MP4, faststart), `vp9.webm` (silent VP9), `tone.m4a`
  (standalone AAC tone). Each is ffprobe-asserted (codec/duration) and each
  video segment is decoded at 0.5 s/1.5 s/2.5 s and colour-asserted
  (red/green/blue), so the fixture cannot be the reason a frame is missing.
  Writes `manifest.json` (sha256/size/streams/segment means).
- `mock-server.py` — loopback-only synthetic homeserver (sliding sync, login,
  media with Range/206, thumbnails 404) serving one synthetic room with the
  three fixtures as `m.video`/`m.audio` messages. Adapted from the proven
  #434 scratch mock; logs paths only.
- `check-artifact.mjs` — artifact preflight (runtime files present, binary
  executable, optional pinned `libcef.so` sha256).

Procedure for a candidate artifact (host or rootless container, sandbox on —
never `--no-sandbox`, throwaway profile/XDG, private Xvfb/D-Bus, loopback
mock only; the #434 `video_x11.py` driver pattern: real UI login, open room,
click each tile, screenshot + tile-mean/OCR per stage):

```sh
node tools/cef-codecs/generate-fixtures.mjs /tmp/cef-codec-fixtures
python3 tools/cef-codecs/mock-server.py 8765 /tmp/cef-codec-mock.log /tmp/cef-codec-fixtures &
node tools/cef-codecs/check-artifact.mjs <artifact-dir>  # presence/executable preflight; custom-mode byte trust is the stagedFilesSha256 manifest verified pre-build, and the staged libcef is stripped, so do not compare it to the pin hash
# launch <artifact-dir>/bin/mudrix-desktop in the private X11 env,
# log in as qa / public-fixture-password at http://127.0.0.1:8765,
# open "CEF Codec QA (synthetic)", play each clip, screenshot each stage.
```

Pass criteria — all required, per codec (H.264+AAC combined MP4 counts for
both H.264 video and AAC audio decode; standalone tone is a cross-check):

- **VP9/WebM:** red frame painted at play start, green mid-playback, blue
  near end; clock advances; pause/resume toggle works; scrubber seek paints
  the blue segment. (Regression guard: must stay green.)
- **H.264+AAC/MP4:** same frame/clock/seek criteria as VP9. Clock advancing
  with the AAC audio track muxed in proves the media pipeline clocks through
  both decoders; a grey tile or frozen 0:00 is a fail, however good the
  download log looks.
- **AAC tone:** player enters playing state, toggle responds, and progress
  advances. To close the #434 inconclusive gap, run this leg where an audio
  device exists (e.g. host PipeWire/PulseAudio null sink): with no device the
  verdict stays "inconclusive", never a pass.
- Mock log shows each media id delivered (200/206, full bytes); window-close
  exits 0; sandbox evidence shows seccomp-filtered, separate-userns content
  processes and no `--no-sandbox` token.

## Gate before CEF becomes the Linux default

1. Custom CEF source build produced in CI at the pin with the GN flags above;
   `stagedFilesSha256` manifest (plus provenance record) recorded in
   `cef-distribution.json`; verifier passes in custom mode against the
   canonical `$CEF_PATH` directory with no provider envs set.
2. Licence/rights confirmation by project owners for redistribution (above).
3. Acceptance test passes end-to-end on the custom-built Mudrix artifact
   (all three fixtures, seek + pause included), with sandbox evidence.
4. No regressions in the existing CEF QA/startup gate on the same artifact.
5. Only then: flip packaging/default selection, and re-run the acceptance
   test on the packaged artifact (deb/tarball layout, `chrome-sandbox` helper
   present), not just the raw CI binary.

Gates 1, 3 and 4 passed privately on the 2026-12-28 build. Gate 2 was
confirmed by the project owner on 2026-12-28 (ship codec-enabled CEF), and
Gate 5's flip is applied: `desktop.yml`, `cef-spike.yml` and `flatpak.yml`
default to `custom` and provision the pinned hosted archive
(`custom.hostedArchive` in `cef-distribution.json`). The packaged-artifact
acceptance was re-run on 2026-12-28 on a freshly built custom-CEF Debian
package (`Mudrix_26.12.21_amd64.deb` sha256
`ce409fbc602ccf990dd6e718a76f6463b3dfeebe866f9abc81566011091bc481`;
extracted binary `319e2b6f…`, custom `libcef.so` `2fb206d6…`): VP9/WebM and
H.264/AAC/MP4 painted frames (including H.264 red/green/blue progression),
mock delivered full bytes for all three fixtures, and the private PulseAudio
null-sink capture detected the standalone AAC tone at 440.0 Hz for 3.45 s
(28 loud windows, purity 0.6661, −20.9 dBFS). The first custom-default CI
release build still has to run, but the packaged layout itself passed. The
official minimal distribution remains available via the `official` dispatch
choice; it contains no H.264/AAC codecs.
