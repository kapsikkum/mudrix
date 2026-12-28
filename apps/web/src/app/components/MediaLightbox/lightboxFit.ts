export interface LightboxReserves {
  /** Space kept clear at the top of the viewport (the close button). */
  top: number;
  /** Space kept clear at the bottom: from the toolbar's top edge — and the thumbnail
   *  strip's, when there is one — down to the bottom of the viewport. */
  bottom: number;
}

/** Fallbacks used before the chrome has been measured (and when it cannot be). */
export const DEFAULT_LIGHTBOX_RESERVES: LightboxReserves = { top: 64, bottom: 76 };

const MIN_TOP_RESERVE = 48;
const MIN_BOTTOM_RESERVE = 56;
const GAP = 8;
const MIN_FIT_HEIGHT = 160;

/**
 * Reserves from the measured chrome: `toolbarTop` is the toolbar's top edge in viewport
 * coordinates (so on short or narrow windows, where the toolbar wraps or sits above the
 * thumbnail strip, the reserve grows with it), `closeBottom` the close button's bottom edge.
 */
export function lightboxReserves(
  viewportHeight: number,
  toolbarTop: number | null,
  closeBottom: number | null
): LightboxReserves {
  return {
    top:
      closeBottom === null
        ? DEFAULT_LIGHTBOX_RESERVES.top
        : Math.max(MIN_TOP_RESERVE, closeBottom + GAP),
    bottom:
      toolbarTop === null
        ? DEFAULT_LIGHTBOX_RESERVES.bottom
        : Math.max(MIN_BOTTOM_RESERVE, viewportHeight - toolbarTop + GAP),
  };
}

/** The height a fitted picture may use: the viewport minus both reserves. */
export function lightboxMaxHeight(viewportHeight: number, reserves: LightboxReserves): number {
  return Math.max(MIN_FIT_HEIGHT, viewportHeight - reserves.top - reserves.bottom);
}
