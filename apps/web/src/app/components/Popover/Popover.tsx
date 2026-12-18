import { useRef, useEffect, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  computePosition,
  autoUpdate,
  flip,
  shift,
  offset,
  size,
  type Placement,
  type VirtualElement,
} from '@floating-ui/dom';
import { useSwipeDownDismiss } from '@/app/hooks/useSwipeDownDismiss';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useBackToClose } from '@/app/hooks/useBackToClose';
import { usePortalContainer } from '@/app/components/PortalContainer';
import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import * as css from './Popover.css';

/** A viewport rect captured at click time (see `anchorRect` below). */
export interface PopoverAnchorRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /**
   * Anchor element. Optional when `anchorRect` is given instead: some callers only have the
   * click's bounding rect (no live element to hold a ref to by the time the popover opens).
   */
  anchorRef?: RefObject<HTMLElement | null>;
  /**
   * Presses inside this element do not count as outside presses, without anchoring the
   * popover to it. For virtual anchors: the trigger that opened the popover gets its
   * mousedown before its click, so ignoring it here is what lets a re-click toggle
   * (close on click) instead of closing on mousedown and reopening on click.
   */
  outsidePressIgnoreRef?: RefObject<HTMLElement | null>;
  /**
   * Virtual anchor: a rect snapshot in viewport coordinates. The popover is positioned from it
   * once (and re-positioned on window resize); it does not track the original element if that
   * element moves or unmounts afterwards.
   */
  anchorRect?: PopoverAnchorRect;
  children: React.ReactNode;
  placement?: Placement;
  role?: string;
  id?: string;
  labelledBy?: string;
  ariaLabel?: string;
  matchAnchorWidth?: boolean;
  contentWidth?: boolean;
  dense?: boolean;
  shiftCrossAxis?: boolean;
  className?: string;
  popoverRef?: RefObject<HTMLDivElement | null>;
  maxHeight?: number;
  /** Caller already handles the small-screen layout. */
  anchoredOnly?: boolean;
}

export function Popover({
  open,
  onClose,
  anchorRef,
  outsidePressIgnoreRef,
  anchorRect,
  children,
  placement = 'bottom-start',
  role = 'menu',
  id,
  labelledBy,
  ariaLabel,
  matchAnchorWidth,
  contentWidth,
  dense,
  shiftCrossAxis,
  className,
  popoverRef: externalRef,
  maxHeight,
  anchoredOnly,
}: PopoverProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const surfaceRef = externalRef ?? innerRef;
  // Same breakpoint as the context menu: phones and touch tablets get bottom sheets.
  const sheet = useMediaQuery(PANEL_OVERLAY_QUERY) && !anchoredOnly;
  const insidePress = useRef(new WeakSet<MouseEvent>());
  const portalContainer = usePortalContainer();

  useBackToClose(open && sheet, onClose);
  useSwipeDownDismiss({ enabled: open && sheet, sheetRef: surfaceRef, onClose });

  useEffect(() => {
    if (!open || sheet || !surfaceRef.current) return;
    const elementAnchor = anchorRef?.current ?? null;
    if (!elementAnchor && !anchorRect) return;

    // A virtual anchor is just a frozen rect: floating-ui only ever calls getBoundingClientRect
    // on it, so it can stand in for an element that no longer exists (or never had a ref).
    const virtualAnchor: VirtualElement | null = anchorRect
      ? {
          getBoundingClientRect: () => ({
            x: anchorRect.left,
            y: anchorRect.top,
            width: anchorRect.width,
            height: anchorRect.height,
            top: anchorRect.top,
            left: anchorRect.left,
            right: anchorRect.left + anchorRect.width,
            bottom: anchorRect.top + anchorRect.height,
          }),
        }
      : null;
    const anchor = elementAnchor ?? virtualAnchor;
    if (!anchor) return;

    const update = () => {
      // Element anchors bail once unmounted; a virtual rect has nothing to disconnect from.
      if (elementAnchor && !elementAnchor.isConnected) return;
      const surface = surfaceRef.current;
      if (!surface) return;

      const sizing = size({
        padding: 8,
        apply({ availableWidth, availableHeight }) {
          if (matchAnchorWidth) {
            const width = elementAnchor
              ? elementAnchor.getBoundingClientRect().width
              : (anchorRect?.width ?? 0);
            surface.style.minWidth = `${width}px`;
          }
          surface.style.maxWidth = `${availableWidth}px`;
          surface.style.maxHeight = `${Math.min(availableHeight, maxHeight ?? Infinity)}px`;
        },
      });

      computePosition(anchor, surface, {
        placement,
        middleware: [offset(8), flip(), shift({ padding: 8, crossAxis: shiftCrossAxis }), sizing],
      }).then(({ x, y }) => {
        Object.assign(surface.style, { left: `${x}px`, top: `${y}px` });
      });
    };

    if (virtualAnchor && !elementAnchor) {
      // autoUpdate needs a live element to observe; a frozen rect only needs recomputing when
      // the viewport changes (which can flip/shift the placement) or when the surface itself
      // changes size (content arriving after the first positioning was computed for the old
      // size; autoUpdate's elementResize covers this for live anchors).
      update();
      window.addEventListener('resize', update);
      let lastSize = '';
      const observer =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver((entries) => {
              const rect = entries[0]?.contentRect;
              if (!rect) return;
              const sizeKey = `${rect.width}x${rect.height}`;
              if (sizeKey === lastSize) return;
              lastSize = sizeKey;
              update();
            })
          : null;
      if (observer && surfaceRef.current) observer.observe(surfaceRef.current);
      return () => {
        window.removeEventListener('resize', update);
        observer?.disconnect();
      };
    }
    const cleanup = autoUpdate(elementAnchor!, surfaceRef.current, update);
    return cleanup;
  }, [
    open,
    sheet,
    placement,
    anchorRef,
    anchorRect,
    surfaceRef,
    matchAnchorWidth,
    shiftCrossAxis,
    maxHeight,
  ]);

  useEffect(() => {
    if (!open || sheet) return;
    const handleMouseDown = (e: MouseEvent) => {
      // A nested Select can render its list in a portal outside the surface DOM.
      if (insidePress.current.has(e)) return;
      const el = e.target as Node;
      if (anchorRef?.current?.contains(el)) return;
      if (outsidePressIgnoreRef?.current?.contains(el)) return;
      if (surfaceRef.current?.contains(el)) return;
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    const doc = portalContainer.ownerDocument;
    doc.addEventListener('mousedown', handleMouseDown);
    doc.addEventListener('keydown', handleKeyDown);
    return () => {
      doc.removeEventListener('mousedown', handleMouseDown);
      doc.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, sheet, onClose, anchorRef, outsidePressIgnoreRef, surfaceRef, portalContainer]);

  // A sheet has no outside-press handler: its backdrop closes it, and Escape still does.
  useEffect(() => {
    if (!open || !sheet) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const doc = portalContainer.ownerDocument;
    doc.addEventListener('keydown', handleKeyDown);
    return () => doc.removeEventListener('keydown', handleKeyDown);
  }, [open, sheet, onClose, portalContainer]);

  if (!open) return null;

  return createPortal(
    <>
      {sheet && (
        <div className={css.sheetBackdrop} data-sheet-scrim onClick={onClose} aria-hidden="true" />
      )}
      <div
        ref={surfaceRef}
        id={id}
        role={role}
        data-popover
        onMouseDownCapture={(event) => {
          insidePress.current.add(event.nativeEvent);
        }}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        className={[
          css.popover,
          sheet ? css.popoverSheet : undefined,
          dense ? css.popoverDense : undefined,
          matchAnchorWidth ? css.popoverMatchWidth : undefined,
          contentWidth ? css.popoverContentWidth : undefined,
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {sheet && <div className={css.sheetHandle} aria-hidden="true" />}
        {children}
      </div>
    </>,
    portalContainer
  );
}
