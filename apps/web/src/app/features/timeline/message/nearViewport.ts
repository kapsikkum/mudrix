import { useEffect, useRef, useState, type RefObject } from 'react';
import { recheckMediaQueue } from './mediaQueue';

/** How far outside its scroll container an element already counts as near. */
const ROOT_MARGIN = '1000px';

type Listener = () => void;

const listeners = new WeakMap<Element, Set<Listener>>();
const observers = new WeakMap<Element, IntersectionObserver>();
let viewportObserver: IntersectionObserver | null = null;

function handleEntries(entries: IntersectionObserverEntry[], observer: IntersectionObserver) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    const targetListeners = listeners.get(entry.target);
    listeners.delete(entry.target);
    targetListeners?.forEach((listener) => listener());
  }
}

// rootMargin only extends the root's box: with the viewport as root, media inside a scrolled
// container would be clipped by it and never count as near.
function scrollParent(el: Element): Element | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    // Sideways too: the media viewer's thumbnail strip scrolls across
    const { overflowX, overflowY } = getComputedStyle(node);
    if ([overflowX, overflowY].some((o) => o === 'auto' || o === 'scroll' || o === 'overlay')) {
      return node;
    }
  }
  return null;
}

function observerFor(root: Element | null): IntersectionObserver {
  if (!root) {
    viewportObserver ??= new IntersectionObserver(handleEntries, { rootMargin: ROOT_MARGIN });
    return viewportObserver;
  }
  let observer = observers.get(root);
  if (!observer) {
    observer = new IntersectionObserver(handleEntries, { root, rootMargin: ROOT_MARGIN });
    observers.set(root, observer);
  }
  return observer;
}

function observeNear(el: Element, listener: Listener): () => void {
  const observer = observerFor(scrollParent(el));
  // More than one component can wait on the same element: each gets told.
  let elListeners = listeners.get(el);
  if (!elListeners) {
    elListeners = new Set();
    listeners.set(el, elListeners);
    observer.observe(el);
  }
  elListeners.add(listener);
  return () => {
    const current = listeners.get(el);
    if (!current?.delete(listener) || current.size > 0) return;
    listeners.delete(el);
    observer.unobserve(el);
  };
}

type ShownListener = (shown: boolean) => void;

const shownListeners = new WeakMap<Element, Set<ShownListener>>();
const shownObservers = new WeakMap<Element, IntersectionObserver>();
let shownViewportObserver: IntersectionObserver | null = null;

function handleShownEntries(entries: IntersectionObserverEntry[]) {
  let cameIn = false;
  for (const entry of entries) {
    if (entry.isIntersecting) cameIn = true;
    shownListeners.get(entry.target)?.forEach((listener) => listener(entry.isIntersecting));
  }
  // Media that waits in the queue goes first now
  if (cameIn) recheckMediaQueue();
}

function shownObserverFor(root: Element | null): IntersectionObserver {
  if (!root) {
    shownViewportObserver ??= new IntersectionObserver(handleShownEntries);
    return shownViewportObserver;
  }
  let observer = shownObservers.get(root);
  if (!observer) {
    observer = new IntersectionObserver(handleShownEntries, { root });
    shownObservers.set(root, observer);
  }
  return observer;
}

function observeShown(el: Element, listener: ShownListener): () => void {
  const observer = shownObserverFor(scrollParent(el));
  let elListeners = shownListeners.get(el);
  if (!elListeners) {
    elListeners = new Set();
    shownListeners.set(el, elListeners);
    observer.observe(el);
  }
  elListeners.add(listener);
  return () => {
    const current = shownListeners.get(el);
    if (!current?.delete(listener) || current.size > 0) return;
    shownListeners.delete(el);
    observer.unobserve(el);
  };
}

/** True when some of the element is on screen right now. */
export function isInViewport(el: Element | null | undefined): boolean {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return (
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  );
}

/**
 * True once the element came within ~1000px of its scroll container's visible area. It latches,
 * so media that started loading keeps loading when it scrolls away again. Without a ref (or
 * without IntersectionObserver) it is true from the start.
 */
export function useNearViewport(
  ref: RefObject<Element | null> | undefined,
  active: boolean
): boolean {
  const [near, setNear] = useState(!ref || typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (near || !active || !ref) return;
    const el = ref.current;
    if (!el) {
      setNear(true);
      return;
    }
    return observeNear(el, () => setNear(true));
  }, [ref, near, active]);

  return near;
}

/**
 * A ref that says whether some of the element is inside its scroll container's visible area
 * right now. It follows the element in and out and never re-renders. It is undefined until
 * the first report (and without IntersectionObserver): use `isInViewport` then.
 */
export function useOnScreenRef(
  ref: RefObject<Element | null> | undefined,
  active: boolean
): RefObject<boolean | undefined> {
  const onScreen = useRef<boolean | undefined>(undefined);

  useEffect(() => {
    const el = ref?.current;
    if (!active || !el || typeof IntersectionObserver === 'undefined') return;
    const stop = observeShown(el, (shown) => {
      onScreen.current = shown;
    });
    return () => {
      stop();
      onScreen.current = undefined;
    };
  }, [ref, active]);

  return onScreen;
}
