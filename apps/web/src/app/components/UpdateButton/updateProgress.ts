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
 * Applies one progress report. Any report means bytes are moving, so activity becomes
 * `downloading` even when the server announced no size and `percent` stays null.
 */
export function applyProgress(
  state: UpdateProgressState,
  progress: UpdateDownloadProgress
): UpdateProgressState {
  if (state.percent === progress.percent && state.activity === 'downloading') return state;
  return { ...state, percent: progress.percent, activity: 'downloading' };
}

/** Applies an activity change from the shell (operation started, phase changed, finished). */
export function applyActivity(
  state: UpdateProgressState,
  activity: UpdateActivityKind | null
): UpdateProgressState {
  return state.activity === activity ? state : { ...state, activity };
}

/**
 * Applies the shell's pending kind. This is the only way `ready` becomes true: reaching
 * 100% of the bytes (a progress event) never does, and neither does a release link.
 * `none` (the installer was taken for an install, or a check settled with nothing new)
 * clears readiness but keeps `percent` and `activity`, so an install or download still
 * in flight stays visible instead of blanking. Activity is in fact never touched here:
 * a kind says what waits, not what is running, and the shell publishes activity
 * separately — a replayed release link must not clear a download already on screen.
 */
export function applyPendingKind(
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
 * Applies a full shell snapshot atomically: pending kind, in-flight activity and the
 * last download progress together. This is the mount replay — fetching it only after
 * every listener is live (see `joinUpdateSubscriptions`) is what keeps a mid-download
 * mount (existing link, bytes still coming) from replaying an idle-looking state.
 */
export function applySnapshot(
  state: UpdateProgressState,
  snapshot: UpdateStateSnapshot
): UpdateProgressState {
  const next = applyPendingKind(state, snapshot.pending);
  return {
    ...next,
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

/** One live shell-event subscription, as the bridge's `liveListen` provides it. */
export interface UpdateSubscriptionLike {
  stop: () => void;
  /** Resolves once this channel's registration is live at the shell (or failed). */
  registered: Promise<void>;
  stopped: () => boolean;
  /** Whether an accepted event has already been delivered on this channel. */
  sawEvent: () => boolean;
}

/**
 * Joint subscription: starts every channel, waits until ALL registrations are live,
 * then fetches one authoritative snapshot and delivers it — unless any channel already
 * delivered an event (that event is newer than the snapshot) or the subscription was
 * stopped (unmounted) meanwhile. The snapshot covers pending + activity + progress,
 * so the mount replay can never present a busy shell as idle.
 */
export function joinUpdateSubscriptions(
  subs: readonly UpdateSubscriptionLike[],
  fetchSnapshot: () => Promise<UpdateStateSnapshot>,
  deliverSnapshot: (snapshot: UpdateStateSnapshot) => void
): () => void {
  let stopped = false;
  const anyEvent = () => subs.some((sub) => sub.sawEvent());
  void Promise.all(subs.map((sub) => sub.registered)).then(async () => {
    if (stopped || anyEvent()) return;
    let snapshot: UpdateStateSnapshot;
    try {
      snapshot = await fetchSnapshot();
    } catch {
      return;
    }
    if (stopped || anyEvent()) return;
    deliverSnapshot(snapshot);
  });
  return () => {
    stopped = true;
    for (const sub of subs) sub.stop();
  };
}

/**
 * A snapshot is fetched asynchronously and races the events it summarizes: if any event
 * landed after the fetch started (`seqAtStart` no longer matches), the events are newer
 * and the snapshot must not overwrite them. The hook bumps its sequence on every event.
 */
export function applySnapshotIfCurrent(
  state: UpdateProgressState,
  snapshot: UpdateStateSnapshot,
  seqAtStart: number,
  seqNow: number
): UpdateProgressState {
  return seqAtStart === seqNow ? applySnapshot(state, snapshot) : state;
}

export type AboutUpdateLabel =
  'upToDate' | 'updateNow' | 'installing' | 'downloading' | 'checking' | 'checkNow';

/**
 * Which label the About button shows. `ready` is only an installable, downloaded and
 * verified update (see `applyPendingKind`); `mode` still guards it, so a release-link-only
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
