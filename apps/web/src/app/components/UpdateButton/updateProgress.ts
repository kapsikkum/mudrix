/** What the shell says about an update download, as the buttons draw it. */
export interface UpdateDownloadProgress {
  downloaded: number;
  total: number | null;
  percent: number | null;
}

/** The share of the thin bar under the update button to fill, 0 when the size is unknown. */
export function barPercent(percent: number | null | undefined): number {
  if (percent == null || !Number.isFinite(percent)) return 0;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

/** Download state shared by the toolbar button and About. */
export interface UpdateProgressState {
  /** Revision of the last applied shell snapshot; older/equal snapshots never apply. */
  revision: number;
  /** Whole percent of the download, or null while nothing is downloading (or its size is unknown). */
  percent: number | null;
  /** An installable update is fully downloaded and verified; only a click installs it. */
  ready: boolean;
  /** Only a release link is waiting (a manual platform): it can be opened, not installed. */
  linkReady: boolean;
  /**
   * What the shell is doing, independent of `percent` (a download of unknown size has
   * none): checking a feed, downloading bytes, or installing. Null when idle.
   */
  activity: UpdateActivityKind | null;
}

/**
 * The pending-kind half of `applySnapshot`. An installable pending update is the only
 * way `ready` becomes true: reaching 100% of the bytes never does, and neither does a
 * release link. `none` (taken for an install, or settled with nothing new) clears
 * readiness; activity/percent are then set whole from the same snapshot.
 */
function applyPendingKind(
  state: UpdateProgressState,
  kind: UpdatePendingKind
): UpdateProgressState {
  switch (kind) {
    case 'install':
      return { ...state, percent: null, ready: true, linkReady: false };
    case 'download':
      return { ...state, percent: null, ready: false, linkReady: true };
    case 'none':
      return state.ready || state.linkReady ? { ...state, ready: false, linkReady: false } : state;
  }
}

/**
 * Applies one full shell snapshot — the only update path, for `update-state` events,
 * the mount replay and explicit refreshes alike. A snapshot whose revision is not
 * newer than the last applied one is dropped whole: events and fetches race, and the
 * revision (bumped shell-side with the fields) is what orders them. Fields always move
 * together, so no fragment can present a busy shell as idle or vice versa.
 */
export function applySnapshot(
  state: UpdateProgressState,
  snapshot: UpdateStateSnapshot
): UpdateProgressState {
  if (snapshot.revision <= state.revision) return state;
  const next = applyPendingKind(state, snapshot.pending);
  return {
    ...next,
    revision: snapshot.revision,
    activity: snapshot.activity,
    // While downloading (even with a link already waiting to be upgraded) the
    // snapshot's progress is live and authoritative; with nothing pending it is too
    // (null before the first chunk / after a failed download). A landed, idle pending
    // update has spent its progress: null, as `applyPendingKind` left it.
    percent:
      snapshot.activity === 'downloading' || snapshot.pending === 'none'
        ? (snapshot.progress?.percent ?? null)
        : next.percent,
  };
}

export type AboutUpdateLabel =
  'upToDate' | 'updateNow' | 'installing' | 'downloading' | 'checking' | 'checkNow';

/**
 * Which label the About button shows. `ready` is only an installable, downloaded and
 * verified update (see `applySnapshot`); `mode` still guards it, so a release-link-only
 * (`manual`) or Flatpak build never offers "Update now" even if a kind raced through.
 * `activity` is the shell's own in-flight phase, so a background check/download/install
 * labels the button even at an unknown percent. `webRefreshReady` is the web analogue:
 * a completed check found a newer deployed version, and the click it awaits only reloads
 * the page. It is never set on desktop.
 */
export function aboutUpdateLabel(state: {
  checking: boolean;
  upToDate: boolean;
  percent: number | null;
  ready: boolean;
  mode?: 'flatpak' | 'selfManaged' | 'manual' | null;
  installing?: boolean;
  activity?: UpdateActivityKind | null;
  webRefreshReady?: boolean;
}): AboutUpdateLabel {
  if (state.upToDate) return 'upToDate';
  if (state.installing || state.activity === 'installing') return 'installing';
  const installable = state.mode !== 'flatpak' && state.mode !== 'manual';
  if (installable && (state.ready || state.webRefreshReady)) return 'updateNow';
  if (state.activity === 'downloading' || (state.percent !== null && !state.ready)) {
    return 'downloading';
  }
  if (state.checking || state.activity === 'checking') return 'checking';
  return 'checkNow';
}

/**
 * Maps a desktop check outcome to what About does with it. `busy` (another operation is
 * running in the shell) is deliberately neither `available` nor `error`: nothing was
 * learned, so no false "available" state and no toolbar reload may follow from it.
 * `ready` (the shell lock was free and an update already waited) is genuinely available.
 */
export type AboutCheckResult = 'upToDate' | 'available' | 'error' | 'busy';

export function aboutCheckResult(
  status: 'upToDate' | 'available' | 'ready' | 'busy'
): AboutCheckResult {
  switch (status) {
    case 'upToDate':
      return 'upToDate';
    case 'busy':
      return 'busy';
    default:
      return 'available';
  }
}

/**
 * What a toolbar click may do. On desktop the fallback is reconciling with the shell,
 * never reloading the webview (the shell lock/install is authoritative there, and a
 * reload would only lose the very state the button is about); reload is web-only.
 * While the shell is busy (any surface), the click does nothing.
 */
export type ToolbarClickAction = 'install' | 'reload' | 'reconcile' | 'none';

export function toolbarClickAction(state: {
  desktop: boolean;
  ready: boolean;
  linkReady: boolean;
  busy: boolean;
}): ToolbarClickAction {
  if (state.busy) return 'none';
  if (state.ready || state.linkReady) return 'install';
  return state.desktop ? 'reconcile' : 'reload';
}

/** The exact shell busy error (mirrors `BUSY_ERROR` in update.rs). */
export const UPDATE_BUSY_ERROR = 'update operation in progress';

/** Whether an install rejection only means another surface already holds the operation. */
export function isUpdateBusyError(error: unknown): boolean {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  return message.trim() === UPDATE_BUSY_ERROR;
}
