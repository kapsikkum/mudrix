import { useCallback, useEffect, useRef, useState } from 'react';

type Listener = (inView: boolean) => void;

const listeners = new WeakMap<Element, Set<Listener>>();
let sharedObserver: IntersectionObserver | null = null;

function getObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedObserver) {
    // One observer for every tile: cheaper than hundreds of observers in a big grid.
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          listeners.get(entry.target)?.forEach((listener) => listener(entry.isIntersecting));
        }
      },
      { rootMargin: '240px' }
    );
  }
  return sharedObserver;
}

// Several hooks can watch the same element: each keeps its own listener, and the element stays
// observed until the last one leaves.
function watch(observer: IntersectionObserver, node: Element, listener: Listener): void {
  let nodeListeners = listeners.get(node);
  if (!nodeListeners) {
    nodeListeners = new Set();
    listeners.set(node, nodeListeners);
  } else {
    // Observing again reports the current state, which a listener joining late needs too.
    observer.unobserve(node);
  }
  nodeListeners.add(listener);
  observer.observe(node);
}

function unwatch(observer: IntersectionObserver | null, node: Element, listener: Listener): void {
  const nodeListeners = listeners.get(node);
  if (!nodeListeners?.delete(listener) || nodeListeners.size > 0) return;
  listeners.delete(node);
  observer?.unobserve(node);
}

/**
 * Tracks whether an element is within ~240px of the viewport (clipped by scroll containers, so it
 * works inside modals). Attach the returned ref callback to the element. Where
 * IntersectionObserver is missing it reports `true` so content still loads.
 */
export function useInView<T extends Element = HTMLElement>(): [(node: T | null) => void, boolean] {
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined');
  const nodeRef = useRef<T | null>(null);

  const setRef = useCallback((node: T | null) => {
    const observer = getObserver();
    const prev = nodeRef.current;
    if (prev && prev !== node) unwatch(observer, prev, setInView);
    nodeRef.current = node;
    if (node && observer) watch(observer, node, setInView);
  }, []);

  useEffect(() => {
    // Re-attach after a StrictMode simulated unmount (ref callbacks are not re-run).
    const node = nodeRef.current;
    const observer = getObserver();
    if (node && observer && !listeners.get(node)?.has(setInView)) watch(observer, node, setInView);
    return () => {
      const current = nodeRef.current;
      if (current) unwatch(sharedObserver, current, setInView);
    };
  }, []);

  return [setRef, inView];
}
