import { useCallback, useEffect, useRef, useState } from 'react';
import * as css from './PanelResizer.css';
import { inlineSign } from '@/i18n/direction';

interface PanelResizerProps {
  width: number;
  onWidthChange: (width: number) => void;
  defaultWidth?: number;
  min?: number;
  max?: number;
  /** Which edge of the panel the handle sits on. Dragging away from it grows the panel. */
  edge?: 'start' | 'end';
}

export function PanelResizer({
  width,
  onWidthChange,
  defaultWidth,
  min,
  max,
  edge = 'start',
}: PanelResizerProps) {
  const stateRef = useRef({ width, min, max });
  stateRef.current.width = width;
  stateRef.current.min = min;
  stateRef.current.max = max;
  const [dragging, setDragging] = useState(false);
  const direction = edge === 'start' ? -1 : 1;
  const endDragRef = useRef<(() => void) | null>(null);

  // A panel that unmounts mid-drag must not leave the listeners behind.
  useEffect(() => () => endDragRef.current?.(), []);

  const clamp = useCallback((next: number) => {
    const { min, max } = stateRef.current;
    let value = next;
    if (min !== undefined) value = Math.max(min, value);
    if (max !== undefined) value = Math.min(max, value);
    return Math.round(value);
  }, []);

  const onDoubleClick = useCallback(() => {
    if (defaultWidth !== undefined) onWidthChange(defaultWidth);
  }, [defaultWidth, onWidthChange]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!e.isPrimary) return;
      e.preventDefault();
      endDragRef.current?.();
      const el = e.currentTarget;
      const pointerId = e.pointerId;
      setDragging(true);
      const startX = e.clientX;
      // The panel's rendered width, not the stored one: a clamped or flex-shrunk column must not
      // jump back to its stored width when the drag starts.
      const rendered = el.parentElement?.getBoundingClientRect().width;
      const startWidth = clamp(rendered || stateRef.current.width);
      const sign = inlineSign();
      const onMove = (ev: PointerEvent) => {
        onWidthChange(clamp(startWidth + (ev.clientX - startX) * direction * sign));
      };
      const onUp = () => {
        if (endDragRef.current !== onUp) return;
        endDragRef.current = null;
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onUp);
        el.removeEventListener('lostpointercapture', onUp);
        try {
          el.releasePointerCapture(pointerId);
        } catch {
          // The capture is already gone.
        }
        setDragging(false);
      };
      // Captured pointer events keep reaching the handle while the pointer is over an iframe (a
      // widget or an embed), which would otherwise swallow them and leave the drag stuck.
      el.setPointerCapture(pointerId);
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onUp);
      el.addEventListener('lostpointercapture', onUp);
      endDragRef.current = onUp;
    },
    [onWidthChange, clamp, direction]
  );

  return (
    <div
      className={`${css.handle} ${edge === 'start' ? css.handleStart : css.handleEnd}`}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      data-dragging={dragging ? 'true' : undefined}
      role="separator"
      aria-orientation="vertical"
    />
  );
}
