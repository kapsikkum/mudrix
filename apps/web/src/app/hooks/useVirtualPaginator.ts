import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { OnIntersectionCallback, useIntersectionObserver } from './useIntersectionObserver';
import { canFitInScrollView, isInScrollView, isIntersectingScrollView } from '@/util/dom';

/** Rows added at a time while scrolling: few enough to draw within a frame or two */
const STEP_ROWS = 24;
/** How far beyond the view rows are kept ready, so the end of what is drawn is not scrolled into */
const AHEAD_PX = 2400;
/** More rows than this are trimmed, once scrolling has stopped, to those near the view */
const MAX_ROWS = 240;
/** Long enough to read a line or two and scroll straight back, over rows that are still there */
const IDLE_MS = 5000;
/** So many rows slow every frame down, and go at the first pause */
const TOO_MANY_ROWS = 400;
const PAUSE_MS = 150;

export enum Direction {
  Backward = 'b',
  Forward = 'f',
}

const PAGINATOR_ANCHOR_ATTR = 'data-paginator-anchor';

export type ItemRange = {
  start: number;
  end: number;
};

export type ScrollToOptions = {
  offset?: number;
  align?: 'start' | 'center' | 'end';
  behavior?: 'auto' | 'instant' | 'smooth';
  stopInView?: boolean;
};

export type ScrollToElement = (element: HTMLElement, opts?: ScrollToOptions) => boolean;

export type ScrollToItem = (index: number, opts?: ScrollToOptions) => boolean;

type HandleObserveAnchor = (element: HTMLElement | null) => void;

type VirtualPaginatorOptions<TScrollElement extends HTMLElement> = {
  count: number;
  limit: number;
  range: ItemRange;
  onRangeChange: (range: ItemRange) => void;
  getScrollElement: () => TScrollElement | null;
  getItemElement: (index: number) => HTMLElement | undefined;
  onEnd?: (back: boolean) => void;
};

type VirtualPaginator = {
  getItems: () => number[];
  scrollToElement: ScrollToElement;
  scrollToItem: ScrollToItem;
  observeBackAnchor: HandleObserveAnchor;
  observeFrontAnchor: HandleObserveAnchor;
  /** Loads more when an end anchor is in view, as scrolling there would */
  checkAnchors: () => void;
};

const generateItems = (range: ItemRange) => {
  const items: number[] = [];
  for (let i = range.start; i < range.end; i += 1) {
    items.push(i);
  }

  return items;
};

/** The rows of `range` within `margin` pixels of the view */
const rowsNearView = (
  scrollEl: HTMLElement,
  range: ItemRange,
  getItemElement: (index: number) => HTMLElement | undefined,
  margin: number
): ItemRange => {
  const view = scrollEl.getBoundingClientRect();
  let { start, end } = range;
  while (start < end - 1) {
    const el = getItemElement(start);
    if (el && el.getBoundingClientRect().bottom > view.top - margin) break;
    start += 1;
  }
  while (end > start + 1) {
    const el = getItemElement(end - 1);
    if (el && el.getBoundingClientRect().top < view.bottom + margin) break;
    end -= 1;
  }
  return { start, end };
};

const useObserveAnchorHandle = (
  intersectionObserver: ReturnType<typeof useIntersectionObserver>,
  anchorType: Direction
): HandleObserveAnchor =>
  useMemo<HandleObserveAnchor>(() => {
    let anchor: HTMLElement | null = null;
    return (element) => {
      if (element === anchor) return;
      if (anchor) {
        intersectionObserver?.unobserve(anchor);
      }
      if (!element) return;
      anchor = element;
      element.setAttribute(PAGINATOR_ANCHOR_ATTR, anchorType);
      intersectionObserver?.observe(element);
    };
  }, [intersectionObserver, anchorType]);

export const useVirtualPaginator = <TScrollElement extends HTMLElement>(
  options: VirtualPaginatorOptions<TScrollElement>
): VirtualPaginator => {
  const { count, limit, range, onRangeChange, getScrollElement, getItemElement, onEnd } = options;

  const initialRenderRef = useRef(true);

  const scrollToItemRef = useRef<
    | {
        index: number;
        opts?: ScrollToOptions;
      }
    | undefined
  >(undefined);

  const propRef = useRef({
    range,
    limit,
    count,
  });
  propRef.current = {
    range,
    count,
    limit,
  };

  const getItems = useMemo(() => {
    const items = generateItems(range);
    return () => items;
  }, [range]);

  const scrollToElement = useCallback<ScrollToElement>(
    (element, opts) => {
      const scrollElement = getScrollElement();
      if (!scrollElement) return false;

      if (opts?.stopInView && isInScrollView(scrollElement, element)) {
        return false;
      }
      // offsetTop counts from the nearest positioned ancestor, which is above the scroller
      const elementTop =
        element.getBoundingClientRect().top -
        scrollElement.getBoundingClientRect().top +
        scrollElement.scrollTop;
      let scrollTo = elementTop;
      if (opts?.align === 'center' && canFitInScrollView(scrollElement, element)) {
        scrollTo =
          elementTop -
          Math.round(scrollElement.offsetHeight / 2) +
          Math.round(element.clientHeight / 2);
      } else if (opts?.align === 'end' && canFitInScrollView(scrollElement, element)) {
        scrollTo = elementTop - scrollElement.offsetHeight + element.clientHeight;
      }

      scrollElement.scrollTo({
        top: scrollTo - (opts?.offset ?? 0),
        behavior: opts?.behavior,
      });
      return true;
    },
    [getScrollElement]
  );

  const scrollToItem = useCallback<ScrollToItem>(
    (index, opts) => {
      const { range: currentRange, limit: currentLimit, count: currentCount } = propRef.current;

      if (index < 0 || index >= currentCount) return false;
      if (index < currentRange.start || index >= currentRange.end) {
        onRangeChange({
          start: Math.max(index - currentLimit, 0),
          end: Math.min(index + currentLimit, currentCount),
        });
        scrollToItemRef.current = {
          index,
          opts,
        };
        return true;
      }

      const targetItems = generateItems({ start: currentRange.start, end: index + 1 });
      const targetItem = targetItems.reverse().find((i) => getItemElement(i) !== undefined);
      const itemElement = targetItem === undefined ? undefined : getItemElement(targetItem);

      if (!itemElement) {
        const scrollElement = getScrollElement();
        scrollElement?.scrollTo({
          top: opts?.offset ?? 0,
          behavior: opts?.behavior,
        });
        return true;
      }
      return scrollToElement(itemElement, opts);
    },
    [getScrollElement, scrollToElement, getItemElement, onRangeChange]
  );

  const paginate = useCallback(
    (direction: Direction) => {
      const { range: currentRange, count: currentCount } = propRef.current;
      const { start, end } = currentRange;

      if (direction === Direction.Backward) {
        if (start === 0) onEnd?.(true);
        else onRangeChange({ start: Math.max(start - STEP_ROWS, 0), end });
        return;
      }
      if (end === currentCount) onEnd?.(false);
      else onRangeChange({ start, end: Math.min(end + STEP_ROWS, currentCount) });
    },
    [onEnd, onRangeChange]
  );

  const handlePaginatorElIntersection: OnIntersectionCallback = useCallback(
    (entries) => {
      const anchorB = entries.find(
        (entry) => entry.target.getAttribute(PAGINATOR_ANCHOR_ATTR) === Direction.Backward
      );
      const anchorF = entries.find(
        (entry) => entry.target.getAttribute(PAGINATOR_ANCHOR_ATTR) === Direction.Forward
      );
      if (anchorB?.isIntersecting) {
        paginate(Direction.Backward);
      }
      if (anchorF?.isIntersecting) {
        paginate(Direction.Forward);
      }
    },
    [paginate]
  );

  const intersectionObserver = useIntersectionObserver(
    handlePaginatorElIntersection,
    useCallback(
      () => ({
        root: getScrollElement(),
        rootMargin: `${AHEAD_PX}px 0px`,
      }),
      [getScrollElement]
    )
  );

  const observeBackAnchor = useObserveAnchorHandle(intersectionObserver, Direction.Backward);
  const observeFrontAnchor = useObserveAnchorHandle(intersectionObserver, Direction.Forward);

  useLayoutEffect(() => {
    if (scrollToItemRef.current === undefined) return;
    const { index, opts } = scrollToItemRef.current;
    scrollToItem(index, {
      ...opts,
      behavior: 'instant',
    });
    scrollToItemRef.current = undefined;
  }, [range, scrollToItem]);

  const checkAnchors = useCallback(() => {
    const scrollElement = getScrollElement();
    if (!scrollElement) return;
    for (const direction of [Direction.Backward, Direction.Forward]) {
      const anchor = scrollElement.querySelector<HTMLElement>(
        `[${PAGINATOR_ANCHOR_ATTR}="${direction}"]`
      );
      if (!anchor) continue;
      // The view can also be above all the messages, in the space kept for older ones
      const reached =
        direction === Direction.Backward
          ? anchor.getBoundingClientRect().bottom >
            scrollElement.getBoundingClientRect().top - AHEAD_PX
          : isIntersectingScrollView(scrollElement, anchor, AHEAD_PX);
      if (reached) {
        paginate(direction);
        return;
      }
    }
  }, [getScrollElement, paginate]);

  // One step may not reach far enough; the next is drawn in a frame of its own
  useEffect(() => {
    if (initialRenderRef.current) {
      initialRenderRef.current = false;
      return undefined;
    }
    const frame = requestAnimationFrame(checkAnchors);
    return () => cancelAnimationFrame(frame);
  }, [range, checkAnchors]);

  const trim = useCallback(() => {
    const scrollElement = getScrollElement();
    const { range: currentRange } = propRef.current;
    if (!scrollElement || currentRange.end - currentRange.start <= MAX_ROWS) return;
    // Past the distance at which rows are added again, or the two would take turns
    const near = rowsNearView(scrollElement, currentRange, getItemElement, AHEAD_PX * 2);
    if (near.start !== currentRange.start || near.end !== currentRange.end) onRangeChange(near);
  }, [getScrollElement, getItemElement, onRangeChange]);

  useEffect(() => {
    const scrollElement = getScrollElement();
    if (!scrollElement) return undefined;
    let rafId = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(idle);
      const { start, end } = propRef.current.range;
      idle = setTimeout(trim, end - start > TOO_MANY_ROWS ? PAUSE_MS : IDLE_MS);
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        checkAnchors();
      });
    };
    scrollElement.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(idle);
      if (rafId) cancelAnimationFrame(rafId);
      scrollElement.removeEventListener('scroll', onScroll);
    };
  }, [getScrollElement, checkAnchors, trim]);

  return {
    getItems,
    scrollToItem,
    scrollToElement,
    observeBackAnchor,
    observeFrontAnchor,
    checkAnchors,
  };
};
