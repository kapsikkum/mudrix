import { useLayoutEffect, useState, type RefObject } from 'react';

/** Below this the controls and the reaction button don't fit beside each other */
const NARROW_CALL_PX = 520;

/** Whether the call around `ref` is narrow: a phone, a floating tile, a small window of its own */
export function useNarrowCall(ref: RefObject<HTMLElement | null>, present = true): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const call = ref.current?.offsetParent;
    if (!present || !call) return undefined;
    const update = () => setNarrow(call.clientWidth < NARROW_CALL_PX);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(call);
    return () => observer.disconnect();
  }, [ref, present]);
  return narrow;
}
