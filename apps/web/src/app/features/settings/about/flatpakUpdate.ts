/** What About shows for the Flatpak build's update: the button, if any, and the line under it. */
export interface FlatpakUpdateView {
  button: 'updateNow' | 'installing' | null;
  /** Whole percent of the install, or null while nothing installs (or the size is unknown). */
  percent: number | null;
  message: 'managed' | 'available' | 'installed' | 'failed';
  busy: boolean;
}

/**
 * A shell that says nothing (older build, or no update waiting) keeps the plain "your software
 * center installs updates" line. An installed update only takes effect once the app is quit and
 * opened again, so it gets text and no button: restarting inside the old sandbox would not apply it.
 */
export function flatpakUpdateView(state: FlatpakUpdateState | null): FlatpakUpdateView {
  switch (state?.status) {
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
      // The button retries; the line names the way to install it by hand.
      return { button: 'updateNow', percent: null, message: 'failed', busy: false };
    default:
      return { button: null, percent: null, message: 'managed', busy: false };
  }
}

function wholePercent(percent: number | null): number | null {
  if (percent == null || !Number.isFinite(percent)) return null;
  return Math.min(100, Math.max(0, Math.round(percent)));
}
