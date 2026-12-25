import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { distanceFromBottom } from '@/util/dom';
import { TimelinePinState } from './scrollPin';

// A remounted row keeps its last measured height as a min-height for this long
// while its async content (replies, previews, media) comes back.
const HEIGHT_HINT_TTL_MS = 1500;
const MAX_CACHED_ROWS = 1500;
const MIN_DELTA_PX = 0.5;
/** A row that changes this soon after being pressed was opened or closed by the reader */
const PRESS_MS = 1000;
/** Space kept above the messages while there are older ones to load */
const RESERVE_PX = 30000;
/** No scrolling for this long means that a scroll, with what it glides on afterwards, has ended */
const SCROLL_END_MS = 150;

/** Attribute rows must carry so their measured height can be remembered across remounts. */
export const ROW_KEY_ATTR = 'data-row-key';

/** A row being read, and where one of its edges is, counted from the bottom of the view */
interface Reference {
  el: HTMLElement;
  edge: 'top' | 'bottom';
  offset: number;
  scrollTop: number;
}

interface CachedRow {
  height: number;
  width: number;
}

export interface TimelineScrollAnchor {
  /**
   * Stable ref callback for every message row wrapper (give the element a
   * `data-row-key`). It remembers the row's height and seeds a
   * remounted row with it.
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
 *
 * The container scrolls from its bottom, so older messages loading, or anything
 * above the view changing height, moves nothing and needs no correction; writing
 * the scroll position there would also stop a touchpad or touch scroll. WebKit does
 * count a scroll that is still gliding from the top, though, and jumps when the
 * content gets taller. So space is reserved above, which older messages take from:
 * the height of the whole only changes between scrolls. A wheel can cross all of that
 * space in a moment, so it is held where the messages begin and goes on as they load.
 * What is left is done here, before the next paint:
 *
 * - at the bottom of the live timeline, new messages and growth keep the bottom in view;
 * - otherwise, when something below the view changes (new messages, a late image),
 *   the scroll position follows so the message being read stays put;
 * - measured heights are cached per row key so a remounted row starts at its
 *   previous height instead of collapsing and re-growing.
 */
export function useTimelineScrollAnchor(
  scrollRef: RefObject<HTMLElement | null>,
  isLiveEnd: () => boolean,
  /** False while the scroll container is not mounted (e.g. invite placeholder). */
  active = true,
  bodyRef?: RefObject<HTMLElement | null>,
  pinState?: TimelinePinState,
  /** The empty element above the messages, and whether there are older ones to come */
  reserveRef?: RefObject<HTMLElement | null>,
  hasOlder = false
): TimelineScrollAnchor {
  const isLiveEndRef = useRef(isLiveEnd);
  isLiveEndRef.current = isLiveEnd;

  const heightCacheRef = useRef(new Map<string, CachedRow>());
  const observerRef = useRef<ResizeObserver | null>(null);
  /** Read once per resize: reading it for every row lays out all the messages every time */
  const widthRef = useRef(0);
  /** Rows that keep their remembered height for now, and the timers that end it, one a batch */
  const hintsRef = useRef<Set<HTMLElement> | undefined>(undefined);

  const pinRef = useRef(pinState ?? new TimelinePinState());

  const hasOlderRef = useRef(hasOlder);
  hasOlderRef.current = hasOlder;
  const totalRef = useRef(0);
  const scrollingRef = useRef(false);
  /** A touch scroll glides on by itself, and stops when the scroll position is written */
  const touchingRef = useRef(false);

  /** Gives the reserved space the height the messages leave it */
  const fitReserve = useCallback(() => {
    const container = scrollRef.current;
    const body = bodyRef?.current;
    const reserve = reserveRef?.current;
    if (!container || !body || !reserve) return;
    const { height, top } = body.getBoundingClientRect();
    const atStart = !hasOlderRef.current && top >= container.getBoundingClientRect().top;
    const scrolling = scrollingRef.current;

    let space = hasOlderRef.current ? RESERVE_PX : 0;
    if (scrolling && !atStart) space = Math.max(0, totalRef.current - height);
    totalRef.current = height + space;
    const next = `${space}px`;
    if (reserve.style.height === next) return;
    reserve.style.height = next;
    // Nothing is left to scroll to: end the scroll here rather than let it glide on
    if (scrolling && atStart) container.scrollTop = container.clientHeight - height;
  }, [scrollRef, bodyRef, reserveRef]);

  /** Out in the reserved space, goes back to where the messages begin */
  const returnToMessages = useCallback(() => {
    const container = scrollRef.current;
    const body = bodyRef?.current;
    if (!container || !body) return;
    const beyond = body.getBoundingClientRect().top - container.getBoundingClientRect().top;
    if (beyond > 0) container.scrollTop += beyond;
  }, [scrollRef, bodyRef]);

  const referenceRef = useRef<Reference | undefined>(undefined);
  /** What the last correction missed by: WebKit rounds scroll positions to whole pixels */
  const missedRef = useRef(0);
  const pressRef = useRef<{ row: HTMLElement; at: number } | undefined>(undefined);

  const record = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const view = container.getBoundingClientRect();
    const { scrollTop } = container;
    const refer = (el: HTMLElement, edge: Reference['edge']) => {
      const offset = el.getBoundingClientRect()[edge] - view.bottom;
      referenceRef.current = { el, edge, offset, scrollTop };
    };

    const press = pressRef.current;
    if (press && press.row.isConnected && performance.now() - press.at < PRESS_MS) {
      refer(press.row, 'top');
      return;
    }

    const rows = container.querySelectorAll<HTMLElement>(`[${ROW_KEY_ATTR}]`);
    // The last row that ends inside the view
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rows[middle].getBoundingClientRect().bottom <= view.bottom + 1) low = middle + 1;
      else high = middle;
    }
    const last = rows[low - 1];
    if (last && last.getBoundingClientRect().bottom > view.top) refer(last, 'bottom');
    else if (rows[low]) refer(rows[low], 'top');
    else referenceRef.current = undefined;
  }, [scrollRef]);

  /** Puts the row being read back where it was */
  const settle = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const isCut = () => container.scrollTop <= container.clientHeight - container.scrollHeight + 1;
    const cutBefore = isCut();
    fitReserve();

    if (pinRef.current.pinned && isLiveEndRef.current()) {
      if (container.scrollTop !== 0 && !pinRef.current.isSmooth(performance.now())) {
        container.scrollTop = 0;
        pinRef.current.recordScroll(0);
      }
      referenceRef.current = undefined;
      return;
    }

    const reference = referenceRef.current;
    if (reference?.el.isConnected) {
      const { el, edge, offset, scrollTop } = reference;
      const now = el.getBoundingClientRect()[edge] - container.getBoundingClientRect().bottom;
      const current = container.scrollTop;
      const moved = now - offset + (current - scrollTop) + missedRef.current;
      missedRef.current = moved;
      if (Math.abs(moved) >= MIN_DELTA_PX) {
        // With much less content the browser has already cut the position short, maybe before the
        // reserved space made up for it
        const from = cutBefore || isCut() ? Math.min(current, scrollTop) : current;
        container.scrollTop = from + moved;
        const missed = from + moved - container.scrollTop;
        missedRef.current = Math.abs(missed) < 1 ? missed : 0;
        pinRef.current.recordScroll(container.scrollTop);
      }
    }
    record();
  }, [scrollRef, record, fitReserve]);

  // Before any other layout effect scrolls somewhere on purpose
  useLayoutEffect(settle);

  const handleResize = useCallback(
    (entries: ResizeObserverEntry[]) => {
      const container = scrollRef.current;
      if (!container) return;
      const cache = heightCacheRef.current;

      const width = container.clientWidth;
      widthRef.current = width;

      for (const entry of entries) {
        const key = entry.target.getAttribute(ROW_KEY_ATTR);
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        if (!key || height <= 0) continue;
        cache.delete(key);
        cache.set(key, { height, width });
        if (cache.size > MAX_CACHED_ROWS) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
      }
      settle();
    },
    [scrollRef, settle]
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

      const key = el.getAttribute(ROW_KEY_ATTR);
      const cached = key ? heightCacheRef.current.get(key) : undefined;
      if (cached && Math.abs(cached.width - widthRef.current) < 2) {
        el.style.minHeight = `${cached.height}px`;
        if (!hintsRef.current) {
          const batch = new Set<HTMLElement>();
          hintsRef.current = batch;
          queueMicrotask(() => {
            hintsRef.current = undefined;
          });
          setTimeout(() => {
            for (const row of batch) row.style.minHeight = '';
          }, HEIGHT_HINT_TTL_MS);
        }
        hintsRef.current.add(el);
      }
      const hints = hintsRef.current;

      getObserver()?.observe(el);
      return () => {
        hints?.delete(el);
        observerRef.current?.unobserve(el);
      };
    },
    [getObserver]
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
    let scrollEnd: ReturnType<typeof setTimeout> | undefined;
    let scrollEndFrame = 0;
    const cancelScrollEnd = () => {
      clearTimeout(scrollEnd);
      cancelAnimationFrame(scrollEndFrame);
    };
    const noteScrolling = () => {
      scrollingRef.current = true;
      cancelScrollEnd();
      scrollEnd = setTimeout(() => {
        // While messages were being drawn, scroll events may have piled up behind this timer
        scrollEndFrame = requestAnimationFrame(() => {
          scrollEndFrame = requestAnimationFrame(() => {
            scrollingRef.current = false;
            fitReserve();
            returnToMessages();
          });
        });
      }, SCROLL_END_MS);
    };
    const onScroll = () => {
      noteScrolling();
      if (!hasOlderRef.current && totalRef.current > (bodyRef?.current?.offsetHeight ?? 0) + 1) {
        fitReserve();
      }
      if (!touchingRef.current) returnToMessages();
      pinRef.current.scroll(container.scrollTop, distanceFromBottom(container), performance.now());
      record();
    };
    const onUserInput = () => {
      pinRef.current.interrupt();
    };
    const onPointerDown = (event: PointerEvent) => {
      onUserInput();
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(`[${ROW_KEY_ATTR}]`)
          : null;
      pressRef.current = row ? { row, at: performance.now() } : undefined;
      record();
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      onUserInput();
      noteScrolling();
      touchingRef.current = false;
      pressRef.current = undefined;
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
      touchingRef.current = true;
      touchY = event.touches[0]?.clientY;
    };
    const onTouchMove = (event: TouchEvent) => {
      noteScrolling();
      const y = event.touches[0]?.clientY;
      if (y !== undefined && touchY !== undefined && y > touchY) releasePin();
      touchY = y;
    };

    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('wheel', onWheel, { passive: true });
    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: true });
    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    container.addEventListener('keydown', onKeyDown, { passive: true });

    const observer = getObserver();
    observer?.observe(container);
    if (bodyRef?.current) observer?.observe(bodyRef.current);

    return () => {
      cancelScrollEnd();
      scrollingRef.current = false;
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('keydown', onKeyDown);
      observer?.disconnect();
      observerRef.current = null;
    };
  }, [scrollRef, getObserver, active, bodyRef, releasePin, record, fitReserve, returnToMessages]);

  return { registerRow, markPinned, releasePin, isPinned };
}
