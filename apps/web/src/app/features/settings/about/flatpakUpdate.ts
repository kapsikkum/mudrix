/**
 * Applies one full shell snapshot — the only state path, for `flatpak-update` events,
 * the subscription replay and explicit refreshes alike. A snapshot whose revision is not
 * newer than the last applied one is dropped whole (the shell bumps the revision together
 * with the fields): events and fetches race on (re)mount, and the revision orders them.
 */
export function applyFlatpakSnapshot(
  state: FlatpakUpdateSnapshot | null,
  snapshot: FlatpakUpdateSnapshot
): FlatpakUpdateSnapshot {
  if (state && snapshot.revision <= state.revision) return state;
  return snapshot;
}

/**
 * Reconciles after an install attempt settled. Equal revisions are the point: the hook's
 * optimistic "installing" reuses the revision it started from, so only a reconcile (never
 * an event, never a fetch racing one) may replace it with the shell's same-revision word —
 * while a genuinely newer event that landed meanwhile still wins over an older answer.
 */
export function reconciledFlatpakSnapshot(
  state: FlatpakUpdateSnapshot | null,
  snapshot: FlatpakUpdateSnapshot
): FlatpakUpdateSnapshot {
  if (state && snapshot.revision < state.revision) return state;
  return snapshot;
}

/**
 * Whether a click may start (or retry) the portal install. Only a waiting remote update —
 * or the clean failure of a previous try — may; installing, installed-awaiting-reopen and
 * everything else refuse, so no surface can queue a second or unsolicited install.
 */
export function canInstallFlatpak(state: FlatpakUpdateState | null): boolean {
  return state?.status === 'available' || (state?.status === 'failed' && state.retryable);
}

/** What About shows for the Flatpak build's update: the button, if any, and the line under it. */
export interface FlatpakUpdateView {
  button: 'check' | 'updateNow' | 'installing' | null;
  /** Whole percent of the install, or null while nothing installs (or the size is unknown). */
  percent: number | null;
  message: 'managed' | 'available' | 'installed' | 'failed' | null;
  busy: boolean;
}

/**
 * A shell without the update portal keeps the plain "your software center installs updates" line;
 * with it, the app checks and installs by itself. An installed update only takes effect once the app is quit and
 * opened again, so it gets text and no button: restarting inside the old sandbox would not apply it.
 */
export function flatpakUpdateView(state: FlatpakUpdateState | null): FlatpakUpdateView {
  switch (state?.status) {
    case 'upToDate':
      return { button: 'check', percent: null, message: null, busy: false };
    case 'available':
      return { button: 'updateNow', percent: null, message: 'available', busy: false };
    case 'installing':
      return {
        button: 'installing',
        percent: wholePercent(state.percent),
        message: 'available',
        busy: true,
      };
    case 'installed':
      return { button: null, percent: null, message: 'installed', busy: false };
    case 'failed':
      return {
        button: state.retryable ? 'updateNow' : null,
        percent: null,
        message: 'failed',
        busy: false,
      };
    default:
      return { button: null, percent: null, message: 'managed', busy: false };
  }
}

function wholePercent(percent: number | null): number | null {
  if (percent == null || !Number.isFinite(percent)) return null;
  return Math.min(100, Math.max(0, Math.round(percent)));
}
