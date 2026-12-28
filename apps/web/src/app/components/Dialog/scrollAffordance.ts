/** Measurements of a scroll container, as read from the DOM element. */
export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

/**
 * Whether more content sits below the visible part. A couple of pixels of slack covers
 * sub-pixel rounding at the very bottom, where the last rows sit flush.
 */
export function hasMoreBelow(metrics: ScrollMetrics, tolerancePx = 4): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight > tolerancePx;
}
