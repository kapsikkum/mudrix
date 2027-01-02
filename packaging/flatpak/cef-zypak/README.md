# CEF in Flatpak: Zypak sandbox evaluation (#435)

Production packaging lane plus QA harness. The production Flatpak
(`.github/workflows/flatpak.yml` → `../chat.mudrix.desktop-cef.yml`)
ships the CEF payload through Zypak, staged by `stage-cef.sh` in this
directory and checked fail-closed by `check-package-sandbox.sh`. The
smoke/migration drivers here stay disposable QA only: QA app id or
private installs, synthetic profiles, nothing published. The former
WebKitGTK manifest (`../chat.mudrix.desktop.yml`) is kept unbuilt as
the rollback reference.

## Verdict

The supported Flatpak sandbox-broker mechanism — **Zypak**, which redirects
Chromium's setuid-helper sandbox onto the Flatpak `Spawn` portal
(`org.freedesktop.portal.Flatpak`) — **does work for this exact embedded
CEF artifact** (initial proof: Chromium 152.0.7977.83, Mudrix `7b091e08c`;
current pin: CEF 158.0.7 / Chromium 158.0.8127.108; GNOME 51 runtime) with **no `--no-sandbox`, no setuid file, no host filesystem, no
privileged mode and no seccomp disabling**, in a disposable X11 test.
The app binary is unchanged; only the Flatpak launch wrapper changes.

That is a packaging/sandbox proof for startup and renderer isolation,
not a production rollout proof. GPU, Wayland, portal media, login and
upgrade flows are not proven here (see Limits).

## Why the raw repack fails, and why upstream's fix is rejected

Prior preflight (`/tmp/opencode/mudrix-cef-flatpak-preflight/`):

| Variant                                          | Result                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| CEF files as staged (`chrome-sandbox` mode 0755) | Exit 133: `The SUID sandbox helper binary was found, but is not configured correctly` |
| Helper omitted (built-in user-namespace sandbox) | Exit 133: `No usable sandbox!`                                                        |

Flatpak applications cannot create new user namespaces for themselves
(they would be able to impersonate another Flatpak app), so Chromium's
own namespace/setuid sandbox cannot initialise inside the outer
sandbox. The supported way out is not to turn Chromium's sandbox off;
it is to have the host-side Flatpak portal create a _nested_ sandbox
per sandboxed Chromium process. That is exactly what Zypak does.

Upstream (`bb052f599`, `ca5006b5a`, `ec3651f0e` on `upstream/main`)
copies the CEF resources/layout but returns `--no-sandbox` whenever
`/.flatpak-info` exists. That trades away Chromium renderer isolation
and is **rejected for Mudrix** — see the checker, which fails any
package or app source that grows that branch.

## Exact mechanism (primary sources)

- Flatpak's Electron guide keeps Chromium's sandbox working by running
  the app through **`zypak-wrapper`** from the Electron BaseApp
  (docs.flatpak.org/en/latest/electron.html). Zypak is a small upstream
  project (`github.com/refi64/zypak`), not Electron-specific code.
- Zypak preloads libraries that pretend the setuid helper exists, then
  redirect Chromium's exec of that helper to `zypak-sandbox`.
  For CEF, upstream Zypak documents one extra setting:
  `ZYPAK_CEF_LIBRARY_PATH` must be the absolute path to `libcef.so`
  (here `/app/lib/mudrix/libcef.so` — the checker requires exactly
  this value in the launch wrapper, matching the verified launches),
  so the preload also applies inside libcef.
- Two strategies (Zypak README + source):
  - **Spawn strategy** (default when the portal is new enough): a
    supervisor thread in the browser process calls
    `org.freedesktop.portal.Flatpak.Spawn` with flags
    `SANDBOX | NO_NETWORK | EXPOSE_PIDS | NOTIFY_START`; the only
    `sandbox-flags` bit ever set is `SHARE_GPU`, and only for
    `--type=gpu-process`. The real Chromium zygote runs inside the
    nested sandbox, as in Chromium's own model.
  - **Mimic strategy** (fallback): a fake zygote turns each child
    launch into `flatpak-spawn --sandbox --no-network --watch-bus …` —
    one nested sandbox per renderer/utility process, at higher
    startup/memory cost.
- The portal interface is version 8 in current Flatpak
  (`data/org.freedesktop.portal.Flatpak.xml`): `Spawn` creates "a new
  instance of your application, optionally enabling a tighter
  sandbox". No extra app permission is needed: `org.freedesktop.portal.*`
  is always reachable through Flatpak's session-bus proxy, unlike
  `org.freedesktop.Flatpak`, which would enable `flatpak-spawn --host`
  and must never be granted for this.
- CEF's own docs state the point of the Chromium sandbox: renderer
  sub-processes that run hostile web content must not get direct
  filesystem/network access (chromiumembedded.github.io/cef/sandbox_setup.html).
- Chromium's `--no-zygote-sandbox` switch (sandbox/policy/switches.cc)
  is _not_ `--no-sandbox`: it launches a zygote whose forked children
  "apply their own custom sandboxes later". The badged native CEF run
  below shows the same outer zygote, so Zypak introduces nothing here.

## Evidence (2026-12-27, disposable, private install/bus/display)

Harness: `cef-flatpak-zypak-smoke.sh` in this directory (QA app id
`chat.mudrix.qa.CefZypak`), Zypak `v2025.09` built inside the GNOME 51
SDK, exact `7b091e08c` CEF artifact, private `flatpak-portal` attached
to the private session bus, `flatpak run --unshare=network
--nodevice=all`, Xvfb. Both strategies reached the welcome screen and
exited 0 on window close; OCR text reads "Welcome to Mudrix".

Process topology, spawn strategy (host pid / outer / nested):

| Process                                         | NSpid depth            | pid/net/mnt/ipc ns                  | Seccomp filters                        |
| ----------------------------------------------- | ---------------------- | ----------------------------------- | -------------------------------------- |
| Browser (`mudrix-desktop`)                      | 2                      | outer Flatpak namespaces            | 1 (Flatpak)                            |
| `--no-zygote-sandbox` zygote                    | 2 (same ns as browser) | outer                               | 1                                      |
| Nested zygote (`--type=zygote`)                 | 3                      | **distinct nested** pid/net/mnt/ipc | 1                                      |
| Zygote-forked child (renderer)                  | 3                      | same nested ns as zygote            | **2** (Chromium renderer filter added) |
| Network utility (`--service-sandbox-type=none`) | 2                      | outer                               | 1                                      |

Mimic strategy instead: each renderer is a fresh
`flatpak-spawn --sandbox --no-network` execution in its own nested
sandbox (six concurrent Flatpak instances observed), with explicit
`--type=renderer` command lines. Those nested sandboxes are created
by the host-side portal, so from the host they are _siblings_ of the
outer sandbox (NSpid depth 2, like the browser) — but with distinct
pid, net, mount **and user** namespace ids per renderer, and the
final renderer processes again carry 2 seccomp filters. Namespace
identity, not NSpid depth, is the right assertion; the harness
checks identity against the browser's namespaces.

Native (no Flatpak) baseline on the same binary, for comparison:
browser depth 1 (host ns, 0 filters); the same `--no-zygote-sandbox`
outer zygote at depth 1; a sandboxed zygote at depth 2 with its own
user/pid/net namespaces; renderer children at depth 3 in
**per-renderer pid namespaces**, user/net/mnt namespaces shared with
the zygote/browser; network utility again `--service-sandbox-type=none`
in the host namespace. So the network-utility exposure and the outer
zygote are CEF baseline behaviour, not Zypak regressions — in a
Flatpak both are still confined by the outer Flatpak sandbox.

Differences to state honestly:

- Spawn-strategy renderers share the nested pid namespace with the
  zygote and each other (native Chromium gives each renderer its own
  pid namespace). They cannot see or signal browser/outer-sandbox
  processes (different pid namespace), keep `CapEff=0`,
  `NoNewPrivs=1`, and gain Chromium's renderer seccomp filter
  (2 filters observed) — but sibling renderers are mutually visible
  inside the nested sandbox. Mimic avoids that by sandboxing each
  renderer separately, at exec-per-child cost.
- The nested sandbox shares the caller's user namespace (observed:
  same `user:[…]` id); separation comes from pid/net/mount/ipc
  namespaces, the Flatpak seccomp filter, and Chromium's own filters.
- No renderer process had network: Spawn is called with
  `NO_NETWORK`, and the nested net namespace differs from the outer
  one. The outlier is the CEF network utility itself (see above),
  which by design holds the network stack for the browser process.

An external report (deadlock-mod-manager, CEF/Chromium 147) claims
both Zypak strategies fail for CEF. On this Chromium 152 artifact both
strategies pass the harness above. Treat Zypak/CEF compatibility as
per-version: rerun this harness on every CEF bump; do not merge a
CEF bump that has not passed it.

Stability note: across repeated harness runs, the spawn strategy
passed in `auto` and forced-`spawn` modes, with **one transient hang**
observed (app reached Chromium startup, logged a browser-info frame
timeout, never painted welcome, killed by the harness 55 s timeout;
a rerun passed). Mimic passed every run. Treat spawn-strategy
flakiness as an open risk to characterise (supervisor stub-pid
handling) before relying on it in production; the harness fails
closed on a hang (exit 124 / non-zero is a failure, never a pass).

### Functional gate: synthetic login + external reopen (mimic)

`cef-flatpak-zypak-smoke.sh mimic login` extends the startup proof:
the QA wrapper starts the trusted synthetic Matrix mock
(`mock_homeserver.py`, sha256 recorded in the run dir) on loopback
**inside the outer sandbox** — `--unshare=network` is kept, the mock
shares only the app's private loopback net namespace, and no host
network, device or display is shared and no sandbox allowance is
added. The driver (private Xvfb, host xdotool/xclip against that
display only) pastes `http://127.0.0.1:8765` into the server-address
field (Podman-QA-verified coordinates for the exact 1280×820 window;
any other geometry fails), signs in as the synthetic `qa` account,
closes cleanly (exit 0), then reopens via a second external
`flatpak run` against the same private profile and must land on Home
with **exactly one** `POST /_matrix/client/v3/login` in the mock log
across both launches. Renderer topology assertions run on the
reopened launch, and cleanup accounting is unchanged.

Evidence (2026-12-27): `/tmp/opencode/mudrix-cef-flatpak-zypak/run.wAma1uHW/`
— PASS: login POST count 1, `signed-in`/`reopened` OCR show Home
("Search rooms and messages", "Get started"), reopened-launch
renderer pid satisfies all same-pid conditions, clean exit 0, no
own leftovers (`cleanup.log`). Mock log:
`run.wAma1uHW/home/.var/app/chat.mudrix.qa.CefZypak/qa-mock-http.log`.

### Migration gate: WebKitGTK → CEF → rollback (private Flatpak deployments)

`migration-flatpak.sh` (this directory) proves the engine switch as
real Flatpak deployment changes, not a raw binary swap: same app id
`chat.mudrix.desktop`, same private user installation and profile,
same ref branch `qa-migration` re-exported from a private repo.
Stage 1 installs the exact shipped WebKitGTK binary (signed
26.12.21 Flatpak extract, sha256 in RESULTS) and signs in **once**
against the in-sandbox loopback mock. Stage 3 exports the exact CEF
artifact and switches deployment (named-remote reinstall — plain
`flatpak update` cannot resolve the hardlinked runtime's origin
remote in the private install), must land on Home with no re-login,
same core-store directory (`.../data/chat.mudrix.desktop/mudrix-<uuid>/`),
and passes the same-pid mimic renderer proof. Stage 4 re-exports
WebKit and switches back, again Home with no second login POST.
WebKit stages close via windowclose + scoped TERM (rc=143 recorded
honestly; WebKit hides on close); the CEF stage closes cleanly rc=0.
`--unshare=network` is kept for every launch and the mock runs only
on loopback inside each launch's sandbox.

This tests session continuity across deployments, not the production
manifest or the updater's `flatpak update`/portal path. It does not
cover encrypted history, multiple accounts, or logout.

Evidence (2026-12-27): `/tmp/opencode/mudrix-cef-flatpak-upgrade-qa/run.VTEHQMyH/`
— PASS: refs/commits `56168d56…` (WebKit) → `d7b8e9ed…` (CEF) →
`45b7672d…` (rollback), installed binary hashes match the exact
sources, core-store dir `mudrix-647403c7-…` unchanged across stages
with per-stage `restore_session` core-log lines, mock login POST
count 1 total, CEF renderer candidate pid satisfies all same-pid
conditions, no own leftovers. (Regenerable repo/build/install dirs
were pruned from the evidence run; RESULTS/inventories/topology/
screenshots/mock log retained.)

The checked-in driver repeated the pass with required deployment-path
and installed-hash checks in `run.IOZyBjy5/`. It also refused to launch
when its private scratch base was missing.

### Product lane: production CEF package (wired into CI)

`../chat.mudrix.desktop-cef.yml` is the production package lane: same
app id, GNOME 51 runtime/SDK, command name, `stable` branch and
finish-args permissions model as the former WebKit manifest, with
three differences: the payload is the CEF binary plus `lib/mudrix/`
runtime files, the launch command is a wrapper that execs it through
Zypak with the mimic strategy pinned (`ZYPAK_ZYGOTE_STRATEGY_SPAWN=0`,
`ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so`), and Zypak itself
is a manifest module pinned to `v2025.09` /
`693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53` (flatpak-builder fetches
its git submodules itself, as the exercised build below verified).
`stage-cef.sh` stages `packaging/flatpak/stage-cef/` from a prebuilt
CEF artifact (hash-pinned; production CI overrides the pins with the
hashes of the artifact it just built), then can assemble a candidate
`/app` tree and run `check-package-sandbox.sh` with
`MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop`, which additionally
requires the mimic pin and forbids any QA mock or Zypak debug logging
in the product wrapper. The checker also rejects `--no-sandbox`
wrappers (tamper test verified), setuid files, host/home filesystems,
system bus, all-devices, and `org.freedesktop.Flatpak` (host-spawn)
talk names. Zypak needs no extra permission: it uses the Spawn portal
that Flatpak always grants, with `--sandbox --no-network`
sub-sandboxes (mimic) and GPU sharing only for the GPU process.

CI wiring (`.github/workflows/flatpak.yml`, unchanged triggers,
concurrency cancellation, `contents: read` permissions, artifact-only
upload on manual/PR runs and the existing `release.yml` tag call):
the build job fetches CEF into the shared `CEF_PATH` staging path,
stages `cef-dist` with `stage-cef.mjs`, builds the release binary,
assembles the artifact layout above, and stages with this run's hash
pins and metainfo version; the flatpak job builds the CEF manifest on
the `stable` branch under the same bundle/artifact names, then runs
the checker fail-closed on the builder-produced tree.

Exercised 2026-12-27: `stage-cef.sh` PASS (candidate preflight,
tamper `--no-sandbox` wrapper correctly rejected); a full
flatpak-builder build of the real manifest with the real pinned
shared-modules (71K tarball, `c91a8110…`) into a scratch repo —
Zypak built in-builder at `v2025.09` (builder fetches its git
submodules itself), app commit `1722547b…`, checker PASS on the
builder-produced `/app` tree + generated metadata, and an isolated
boot installed from that builder repo reached welcome with same-pid
mimic renderer proof and clean exit 0 (evidence
`/tmp/opencode/mudrix-cef-product-lane/boot.DXPHlLaL/`, builder log
`builder4.log` alongside it). Manual reproduction (no publish, no
stable install):

```sh
CEF_ARTIFACT_DIR=/path/to/cef-artifact \
  EXPECTED_CEF_BIN_SHA256=$(sha256sum /path/to/cef-artifact/bin/mudrix-desktop | awk '{print $1}') \
  EXPECTED_CEF_LIBCEF_SHA256=$(sha256sum /path/to/cef-artifact/lib/mudrix/libcef.so | awk '{print $1}') \
  packaging/flatpak/cef-zypak/stage-cef.sh   # fresh stage-cef/ required; override the hash pins for any artifact other than the verified one
# fetch pinned shared-modules into packaging/flatpak/shared-modules/
# (see ../README.md "Building it locally"), then:
flatpak-builder --disable-rofiles-fuse \
  --state-dir=<scratch-state> --force-clean --repo=<scratch-repo> \
  <scratch-build> packaging/flatpak/chat.mudrix.desktop-cef.yml
MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop \
  packaging/flatpak/cef-zypak/check-package-sandbox.sh \
  <scratch-build>/files <scratch-build>/metadata
```

(`--disable-rofiles-fuse` works around hosts that deny FUSE mounts;
`appstreamcli` must be on PATH for the compose step — both are
environment quirks, not manifest changes.) The CI lane above now
produces the artifact/stage and publishes through the existing
controls on the `stable` branch under the same app id, so the switch
is a normal in-place `flatpak update` against the same profile (the
migration gate above proved WebKit→CEF→rollback continuity on
disposable profiles); the release workflow itself is unchanged.

## What is implemented here

- `check-package-sandbox.sh` — fail-closed preflight over an assembled
  app `files/` tree + Flatpak metadata: required upstream layout
  (`lib/mudrix/*`, `locales/en-US.pak`), Zypak binaries/libraries,
  ELF checks, no setuid bits, wrapper must call `zypak-wrapper` with
  `ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so`, wrapper/app
  source must contain no `--no-sandbox` (and friends), metadata must
  use only the QA id, no host/home filesystem, no system bus, no
  all-devices, no `org.freedesktop.Flatpak` talk name.
  `--self-test` builds good/bad fixtures and asserts both outcomes.
- `migration-flatpak.sh` — the WebKit→CEF→rollback gate above
  (exact-artifact hash checks, in-sandbox mock, real ref updates,
  core-store inventories per stage).
- `stage-cef.sh` + `../chat.mudrix.desktop-cef.yml` — the production
  product lane above (staging, candidate preflight, manifest), wired
  into `.github/workflows/flatpak.yml` on the existing controls.
- `cef-flatpak-zypak-smoke.sh [auto|spawn|mimic]` — assembles the QA
  package with `flatpak build-finish/build-export` (no downloads;
  GNOME 51 runtime hardlinked read-only from a private deploy),
  installs it into a private user installation, runs it on a private
  D-Bus session with the real `flatpak-portal` broker attached,
  private HOME/profile and Xvfb. Topology evidence is scoped to this
  launch only: descendants of this run's app/portal roots plus
  processes carrying this run's unique `--user-data-dir` marker,
  minus a prelaunch pid snapshot (no host-wide `ps`/`flatpak ps`
  listings, no unrelated command lines). It then asserts the welcome
  screen **and clean exit 0** (a bounded-timeout hang is a failure),
  that the exact `--no-sandbox` token appears on no own command line
  (even alongside `--no-zygote-sandbox`), the strategy actually used,
  and that **one dedicated renderer/content pid itself** — not
  separate conditions on arbitrary rows — has the marker, pid/net
  namespaces distinct from this run's sole browser, an added seccomp
  filter and `NoNewPrivs=1` (mimic: `--type=renderer` row; spawn: a
  zygote-forked child whose own parent row is the nested zygote in
  the same nested pid namespace — wrapper rows that merely carry
  `--type=zygote` in their arguments never qualify). Cleanup kills
  only this run's
  recorded roots, their descendants and marker-bearing leftovers
  (including private-broker children), then verifies none remain.
  Evidence stays in the printed scratch run directory; nothing
  touches the real profile, session, system install, or production
  app id.

No app code changes for the sandbox: `chromium_args()` in
`apps/desktop/src-tauri/src/lib.rs` returns no sandbox flags and never
selects a setuid helper, so the tested binary is bit-identical with and
without Zypak (Flatpak's wrapper activates Zypak's mimic strategy).
Production packaging adds exactly the Zypak module,
the wrapper command, and the CEF layout (the manifest + `stage-cef.sh`

- CI wiring above); the product wrapper carries no QA mock and no
  debug logging.

## Building Zypak for the harness (light, pinned)

```sh
# Pinned to the exact tested source: tag v2025.09 == commit
# 693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53 (verify both before building;
# a shallow --branch clone must land on that commit).
git clone --depth 1 --branch v2025.09 --recurse-submodules --shallow-submodules \
  https://github.com/refi64/zypak /tmp/opencode/mudrix-cef-flatpak-zypak/zypak
test "$(git -C /tmp/opencode/mudrix-cef-flatpak-zypak/zypak rev-parse HEAD)" = \
  693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53
test "$(git -C /tmp/opencode/mudrix-cef-flatpak-zypak/zypak describe --tags)" = v2025.09
# Build only inside the private scratch directory. The SDK command merely
# executes the already-installed GNOME 51 SDK; nothing is installed into
# or built in the real Flatpak user installation.
flatpak run --user --filesystem=/tmp/opencode/mudrix-cef-flatpak-zypak \
  --share=ipc --unshare=network --command=bash org.gnome.Sdk//51 -c \
  'cd /tmp/opencode/mudrix-cef-flatpak-zypak/zypak && make -j4'
ZYPAK_BUILD_DIR=/tmp/opencode/mudrix-cef-flatpak-zypak/zypak/build \
  packaging/flatpak/cef-zypak/cef-flatpak-zypak-smoke.sh auto
```

## Limits and unresolved blockers (not proven here)

- **GPU**: tested with `--nodevice=all`; the GPU process exits during
  init and Chromium falls back. With `--device=dri`, Zypak requests
  `SHARE_GPU` sandbox-flags for the GPU process only — still to be
  exercised with a real GPU device.
- **Wayland**: tested on X11/Xvfb only. Native Wayland, portals
  (file chooser, notifications, camera/mic, screen share), deep
  links, single-instance, tray and media flows need the existing
  disposable-profile QA before any rollout. (Synthetic password
  login + external reopen _is_ proven, mimic only, above.)
- **Real-session activation**: the broker exercised here is the real
  `flatpak-portal` binary, but manually attached to a private bus.
  On a user system it is systemd-activated on the real session bus.
  That path (plus older Flatpak/portal versions, where auto mode
  must fall back to mimic or fail) is untested.
- **Per-renderer pid namespaces** (spawn strategy): see Differences.
  If that is judged unacceptable, mimic is the alternative proven
  here, with its startup/memory cost.
- **CEF network utility** runs with `--service-sandbox-type=none`
  (CEF baseline, also native). It is confined by the outer Flatpak
  sandbox only. Any future CEF change here must be re-baselined.
- **Packaging proof scope**: the QA packages above are built with
  `build-finish`; the production manifest has had one full
  flatpak-builder run into a scratch repo plus an isolated boot (see
  Product lane), and CI now builds it on every relevant change and
  runs the checker on the builder-produced tree. Signing/Flathub
  submission was never in scope (unsigned bundle, `type: dir` source,
  lowercase `.desktop` app-id suffix — see `../README.md`).

## Decision gates before any default change

1. Harness passes (`auto`) and the `mimic login` functional gate
   passes on the exact production CEF artifact.
2. GPU (`--device=dri`) and Wayland runs pass with the same topology
   assertions, on disposable profiles.
3. Portal/media/login/upgrade QA passes (existing CEF QA suites).
4. `check-package-sandbox.sh` passes on the production manifest's
   assembled output, wired into the package workflow fail-closed.
   (Done in `.github/workflows/flatpak.yml`: self-test in the build
   job, full preflight on the builder-produced tree in the flatpak
   job. Gates 1–3 remain the live pre-release QA per CEF bump.)
5. A reviewer accepts the spawn-strategy shared nested pid namespace
   (or chooses mimic), recorded here.
