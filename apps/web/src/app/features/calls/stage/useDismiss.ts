import { useEffect, type RefObject } from 'react';
import { usePortalContainer } from '@/app/components/PortalContainer';
import { useEscape } from '@/app/hooks/useEscape';

export function useDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  // The element may be in the call's window of its own, which is another document.
  const doc = usePortalContainer().ownerDocument;
  useEscape(true, onClose, doc);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    doc.addEventListener('pointerdown', onPointerDown, true);
    return () => doc.removeEventListener('pointerdown', onPointerDown, true);
  }, [ref, onClose, doc]);
}
