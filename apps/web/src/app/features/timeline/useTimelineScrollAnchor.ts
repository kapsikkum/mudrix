import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { TimelinePinState } from './scrollPin';
// A remounted row keeps its last measured height as a min-height for this long
// while its async content (replies, previews, media) comes back.
const HEIGHT_HINT_TTL_MS = 1500;
const MAX_CACHED_ROWS = 1500;
const MIN_DELTA_PX = 0.5;

/** Attribute rows must carry so their measured height can be remembered across remounts. */
export const ROW_KEY_ATTR = 'data-row-key';

interface CachedRow {
  height: number;
  width: number;
}

export interface TimelineScrollAnchor {
  /**
   * Stable ref callback for every message row wrapper (give the element a
   * `data-row-key`). It observes the row's size so height changes can be
   * compensated, and seeds remounted rows with their last known height.
   */
  registerRow: (el: HTMLElement | null) => void | (() => void);
  /** Call whenever the timeline is deliberately scrolled to the bottom. */
  markPinned: (smooth?: boolean) => void;
  releasePin: () => void;
  isPinned: () => boolean;
}

/**
 * Keeps the timeline visually stable while content sizes settle.
 *
 * The timeline is a windowed (not height-virtualised) list: every rendered row is
 * real DOM with its true height, but row heights still change after first paint
 * (images and previews loading, replies being fetched, decryption finishing).
 * Native scroll anchoring is disabled on the container (overflow-anchor: none)
 * because the paginator restores scroll itself, so this hook provides it:
 *
 * - while the user is pinned to the bottom of the live timeline, any growth keeps
 *   the bottom in view;
 * - otherwise, when a row that is entirely above the viewport changes height,
 *   scrollTop is shifted by the same amount so the content being read stays put;
 * - measured heights are cached per row key so a remounted row starts at its
 *   previous height instead of collapsing and re-growing.
 *
 * Prepends are still handled by useVirtualPaginator's restore; the first
 * observation of a row never adjusts anything, so the two do not double-correct.
 */
export function useTimelineScrollAnchor(
  scrollRef: RefObject<HTMLElement | null>,
  isLiveEnd: () => boolean,
  /** False while the scroll container is not mounted (e.g. invite placeholder). */
  active = true,
  bodyRef?: RefObject<HTMLElement | null>,
  pinState?: TimelinePinState
): TimelineScrollAnchor {
  const isLiveEndRef = useRef(isLiveEnd);
  isLiveEndRef.current = isLiveEnd;

  const sizesRef = useRef(new WeakMap<Element, number>());
  const heightCacheRef = useRef(new Map<string, CachedRow>());
  const observerRef = useRef<ResizeObserver | null>(null);

  const pinRef = useRef(pinState ?? new TimelinePinState());

  const handleResize = useCallback(
    (entries: ResizeObserverEntry[]) => {
      const container = scrollRef.current;
      if (!container) return;

      const sizes = sizesRef.current;
      const cache = heightCacheRef.current;

      let containerResized = false;
      let bodyResized = false;
      const rows: { el: HTMLElement; oldHeight: number; newHeight: number }[] = [];

      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (target === container) {
          containerResized = true;
          continue;
        }
        if (target === bodyRef?.current) {
          bodyResized = true;
          continue;
        }
        const newHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        const oldHeight = sizes.get(target);
        sizes.set(target, newHeight);

        const key = target.getAttribute(ROW_KEY_ATTR);
        if (key && newHeight > 0) {
          cache.delete(key);
          cache.set(key, { height: newHeight, width: container.clientWidth });
          if (cache.size > MAX_CACHED_ROWS) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
        }

        // The first observation only records a baseline.
        if (oldHeight === undefined) continue;
        if (Math.abs(newHeight - oldHeight) < MIN_DELTA_PX) continue;
        rows.push({ el: target, oldHeight, newHeight });
      }

      const pinned = pinRef.current.pinned;
      const liveEnd = isLiveEndRef.current();

      if (pinned && liveEnd) {
        if (rows.length > 0 || containerResized || bodyResized) {
          container.scrollTop = container.scrollHeight - container.clientHeight;
          pinRef.current.recordScroll(container.scrollTop);
        }
        return;
      }

      if (rows.length === 0) return;

      // Document order so each row's pre-change position can be derived by
      // removing the shifts caused by every row above it.
      rows.sort((a, b) =>
        a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      );

      const scrollTop = container.scrollTop;
      const containerTop = container.getBoundingClientRect().top;
      let cumulativeShift = 0;
      let adjustment = 0;
      for (const { el, oldHeight, newHeight } of rows) {
        const delta = newHeight - oldHeight;
        const top = el.getBoundingClientRect().top - containerTop + scrollTop;
        const previousBottom = top - cumulativeShift + oldHeight;
        // Only rows that were completely above the viewport push visible content.
        if (previousBottom <= scrollTop + 1) adjustment += delta;
        cumulativeShift += delta;
      }

      if (adjustment !== 0) {
        container.scrollTop = scrollTop + adjustment;
        pinRef.current.recordScroll(container.scrollTop);
      }
    },
    [scrollRef, bodyRef]
  );

  const getObserver = useCallback(() => {
    if (!observerRef.current && typeof ResizeObserver !== 'undefined') {
      observerRef.current = new ResizeObserver(handleResize);
    }
    return observerRef.current;
  }, [handleResize]);

  const registerRow = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return undefined;

      let hintTimer: ReturnType<typeof setTimeout> | undefined;
      const key = el.getAttribute(ROW_KEY_ATTR);
      const container = scrollRef.current;
      const cached = key ? heightCacheRef.current.get(key) : undefined;
      if (cached && container && Math.abs(cached.width - container.clientWidth) < 2) {
        el.style.minHeight = `${cached.height}px`;
        hintTimer = setTimeout(() => {
          el.style.minHeight = '';
        }, HEIGHT_HINT_TTL_MS);
      }

      getObserver()?.observe(el);
      return () => {
        if (hintTimer !== undefined) clearTimeout(hintTimer);
        observerRef.current?.unobserve(el);
        sizesRef.current.delete(el);
      };
    },
    [scrollRef, getObserver]
  );

  const markPinned = useCallback((smooth = false) => {
    pinRef.current.pin(smooth, performance.now());
  }, []);
  const releasePin = useCallback(() => pinRef.current.unpin(), []);
  const isPinned = useCallback(() => pinRef.current.pinned, []);

  useEffect(() => {
    const container = scrollRef.current;
    if (!active || !container) return;

    pinRef.current.recordScroll(container.scrollTop);
    const onScroll = () => {
      const { scrollTop } = container;
      const distance = container.scrollHeight - scrollTop - container.clientHeight;
      pinRef.current.scroll(scrollTop, distance, performance.now());
    };
    const onUserInput = () => {
      pinRef.current.interrupt();
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      onUserInput();
      // WebKit scroll events lag behind compositor scrolling. Unpin before a resize can snap back.
      if (event.deltaY < 0) releasePin();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, [contenteditable="true"]')
      ) {
        return;
      }
      onUserInput();
      if (
        ['ArrowUp', 'PageUp', 'Home'].includes(event.key) ||
        (event.key === ' ' && event.shiftKey)
      ) {
        releasePin();
      }
    };
    let touchY: number | undefined;
    const onTouchStart = (event: TouchEvent) => {
      onUserInput();
      touchY = event.touches[0]?.clientY;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y !== undefined && touchY !== undefined && y > touchY) releasePin();
      touchY = y;
    };

    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('wheel', onWheel, { passive: true });
    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: true });
    container.addEventListener('pointerdown', onUserInput, { passive: true });
    container.addEventListener('keydown', onKeyDown, { passive: true });

    const observer = getObserver();
    observer?.observe(container);
    if (bodyRef?.current) observer?.observe(bodyRef.current);

    return () => {
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('pointerdown', onUserInput);
      container.removeEventListener('keydown', onKeyDown);
      observer?.disconnect();
      observerRef.current = null;
    };
  }, [scrollRef, getObserver, active, bodyRef, releasePin]);

  return { registerRow, markPinned, releasePin, isPinned };
}
