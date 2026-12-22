import { useEffect, useRef } from 'react';
import { addEscapeLayer, newLayerOrder } from './escapeLayers';

/**
 * Escape closes this layer while it is `active`, unless another layer opened on top of it: one
 * press closes one layer.
 */
export function useEscape(
  active: boolean,
  onClose: (() => void) | undefined,
  doc: Document = document
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Taken while rendering, where a parent comes before its children; effects run the other way.
  const order = useRef<number | null>(null);
  if (!active) order.current = null;
  else order.current ??= newLayerOrder();

  useEffect(() => {
    if (!active) return undefined;
    return addEscapeLayer({
      order: order.current ?? newLayerOrder(),
      win: doc.defaultView ?? window,
      close: () => closeRef.current?.(),
    });
  }, [active, doc]);
}
