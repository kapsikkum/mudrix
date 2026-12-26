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
}

/**
 * Applies the shell's pending kind. This is the only way `ready` becomes true: reaching
 * 100% of the bytes (a progress event) never does, and neither does a release link.
 * `none` keeps `percent`, so reconciling after a check that lost the single-flight race
 * to a background download does not blank the progress that download is still reporting.
 */
export function applyPendingKind(
  state: UpdateProgressState,
  kind: UpdatePendingKind
): UpdateProgressState {
  switch (kind) {
    case 'install':
      return { percent: null, ready: true, linkReady: false };
    case 'download':
      return { percent: null, ready: false, linkReady: true };
    case 'none':
      return state.ready || state.linkReady
        ? { percent: state.percent, ready: false, linkReady: false }
        : state;
  }
}

export type AboutUpdateLabel =
  'upToDate' | 'updateNow' | 'installing' | 'downloading' | 'checking' | 'checkNow';

/**
 * Which label the About button shows. `ready` is only an installable, downloaded and
 * verified update (see `applyPendingKind`); `mode` still guards it, so a release-link-only
 * (`manual`) or Flatpak build never offers "Update now" even if a kind raced through.
 * `webRefreshReady` is the web analogue: a completed check found a newer deployed version,
 * and the click it awaits only reloads the page. It is never set on desktop.
 */
export function aboutUpdateLabel(state: {
  checking: boolean;
  upToDate: boolean;
  percent: number | null;
  ready: boolean;
  mode?: 'flatpak' | 'selfManaged' | 'manual' | null;
  installing?: boolean;
  webRefreshReady?: boolean;
}): AboutUpdateLabel {
  if (state.upToDate) return 'upToDate';
  if (state.installing) return 'installing';
  const installable = state.mode !== 'flatpak' && state.mode !== 'manual';
  if (installable && (state.ready || state.webRefreshReady)) return 'updateNow';
  if (state.percent !== null && !state.ready) return 'downloading';
  return state.checking ? 'checking' : 'checkNow';
}
