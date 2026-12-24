import { useCallback, useRef, useState } from 'react';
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
      setDragging(true);
      const startX = e.clientX;
      // The panel's rendered width, not the stored one: a clamped or flex-shrunk column must not
      // jump back to its stored width when the drag starts.
      const rendered = e.currentTarget.parentElement?.getBoundingClientRect().width;
      const startWidth = clamp(rendered || stateRef.current.width);
      const sign = inlineSign();
      const onMove = (ev: PointerEvent) => {
        onWidthChange(clamp(startWidth + (ev.clientX - startX) * direction * sign));
      };
      const onUp = () => {
        setDragging(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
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
