import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import {
  XIcon,
  ChatCircleIcon,
  DownloadSimpleIcon,
  ImagesIcon,
  UploadSimpleIcon,
  TrashIcon,
  MinusIcon,
  PlusIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/app/components/Avatar';
import { Spinner } from '@/app/components/Spinner';
import { MediaSpoiler } from '@/app/features/timeline/message/MediaSpoiler';
import { DownloadLink } from '@/app/components/DownloadLink/DownloadLink';
import { VideoOverlayControls } from '@/app/components/VideoOverlayControls';
import { isLinuxDesktop } from '@/bridge/desktop';
import { useBackToClose } from '@/app/hooks/useBackToClose';
import { useEscape } from '@/app/hooks/useEscape';
import { useLocalMediaMenu } from '@/app/features/contextMenu/LocalMediaMenu';
import { formatShortDateLabel, formatTime } from '@/util/format';
import * as css from './MediaLightbox.css';
import { DEFAULT_LIGHTBOX_RESERVES, lightboxReserves, type LightboxReserves } from './lightboxFit';
import { useLightboxTouch } from './useLightboxTouch';
import { CaretLeftIcon, CaretRightIcon } from '@/app/components/icons/directional';
import { isRtl } from '@/i18n/direction';
import { pauseOtherPlayback } from '@/app/hooks/useAudioPlayback';

export interface LightboxMedia {
  /** Tells items apart when the list around them changes (the room viewer loading more). */
  key?: string;
  src: string | null;
  type?: 'image' | 'video';
  /** A video's still, shown while the video itself loads */
  poster?: string | null;
  /** Where a video starts playing */
  initialTime?: number;
  /** The full-size picture is still on its way */
  loadingFull?: boolean;
  /** Shown while there is no `src`, in place of the loading box */
  placeholder?: ReactNode;
  onError?: () => void;
  filename?: string;
  isSpoiler?: boolean;
  spoilerReason?: string;
  label?: string;
  revealed?: boolean;
  /** Who sent this item, when the items come from different messages */
  senderName?: string;
  senderId?: string;
  senderAvatar?: string | null;
  timestamp?: number;
}

interface MediaLightboxProps {
  src?: string;
  name?: string;
  filename?: string;
  client?: MatrixClient | null;
  avatarMxc?: string | null;
  /** The user or room id, which picks the placeholder's colour */
  avatarId?: string;
  type?: 'image' | 'video';
  initialTime?: number;
  onClose: () => void;
  onReplace?: () => void;
  onRemove?: () => void;
  onShowInChat?: () => void;
  onShowAll?: () => void;
  items?: LightboxMedia[];
  itemIndex?: number;
  onPrev?: () => void;
  onNext?: () => void;
  onRevealItem?: (index: number) => void;
  /** Gallery only: save every item at once. */
  onSaveAll?: () => void;
  saveAllBusy?: boolean;
  /** A picture from a third-party site: no referrer is sent, and there is nothing to save. */
  remote?: boolean;
  loadingFull?: boolean;
  /** A strip of thumbnails along the bottom, under the toolbar */
  thumbnails?: ReactNode;
}

interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

const DEFAULT_ZOOM = 2.5;
const MAX_ZOOM = 10;
const ZOOM_EPSILON = 1.05; // a zoom this close to fitting snaps back to it
const WHEEL_ZOOM_STEP = 1.15;
const BUTTON_ZOOM_STEP = 1.5; // the toolbar's plus and minus
const ZOOM_SPEED = 0.01; // per pixel of a pinch's wheel delta
const DRAG_THRESHOLD_PX = 4;

/** Keeps the zoomed picture covering the window: an axis that still fits stays centred. */
const clampToViewport = (x: number, y: number, w: number, h: number) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return {
    x: w <= vw ? (vw - w) / 2 : Math.min(0, Math.max(vw - w, x)),
    y: h <= vh ? (vh - h) / 2 : Math.min(0, Math.max(vh - h, y)),
  };
};

export function MediaLightbox({
  src,
  name,
  filename,
  client,
  avatarMxc,
  avatarId,
  type: singleType = 'image',
  initialTime = 0,
  onClose,
  onReplace,
  onRemove,
  onShowInChat,
  onShowAll,
  items,
  itemIndex = 0,
  onPrev,
  onNext,
  onRevealItem,
  onSaveAll,
  saveAllBusy = false,
  remote = false,
  loadingFull = false,
  thumbnails,
}: MediaLightboxProps) {
  // Click the image to zoom in on the spot you clicked; drag to move around, scroll to change the
  // zoom, and click without dragging to zoom back out. A trackpad's two-finger pan moves the
  // picture instead of zooming it, its pinch zooms around the fingers, and a double click puts the
  // picture back to fitting the window.
  const [zoomed, setZoomed] = useState(false);
  const [zoomFactor, setZoomFactor] = useState(DEFAULT_ZOOM);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const suppressClick = useRef(false);
  const pressAt = useRef({ x: 0, y: 0 });
  const [fitW, setFitW] = useState(0);
  const [fitH, setFitH] = useState(0);
  const imgRef = useRef<HTMLImageElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  /** Every pointer that is down on the picture: two of them pinch and pan together. */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  /** The two pointers that started the pinch; a later finger must not take over. */
  const pinchPair = useRef<[number, number] | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hasStartedPlayback = useRef(false);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  /** What had focus when the viewer opened, to give it back on close. */
  const openerRef = useRef<HTMLElement | null>(null);

  // The wheel, gesture and pointer handlers run outside a render and need the view as it is now.
  const view = useRef({ zoomed, zoomFactor, offset, fitW, fitH });
  view.current = { zoomed, zoomFactor, offset, fitW, fitH };

  const isCarousel = items && items.length > 0;
  const curIndex = isCarousel
    ? Math.max(0, Math.min(itemIndex, (items as LightboxMedia[]).length - 1))
    : 0;
  const current = isCarousel ? (items as LightboxMedia[])[curIndex] : null;
  const curSrc = isCarousel ? (current?.src ?? '') : src;
  const type = isCarousel ? (current?.type ?? 'image') : singleType;
  const curFilename = isCarousel ? (current?.filename ?? '') : (filename ?? '');
  const curKey = current?.key ?? String(curIndex);
  const curInitialTime = current?.initialTime ?? initialTime;
  const curLoadingFull = current?.loadingFull ?? loadingFull;
  const curPoster = current?.poster ?? null;
  // Items from different messages carry their own sender; a gallery's share the message's.
  const curName = current?.senderName ?? name;
  const curAvatar = current?.senderName !== undefined ? (current.senderAvatar ?? null) : avatarMxc;
  const curAvatarId = current?.senderName !== undefined ? current.senderId : avatarId;

  useEffect(() => {
    pointers.current.clear();
    pinchPair.current = null;
    hasStartedPlayback.current = false;
    setZoomed(false);
    setZoomFactor(DEFAULT_ZOOM);
    setFitW(0);
    setFitH(0);
  }, [curKey, src]);

  useBackToClose(true, onClose);
  useEscape(true, onClose);

  // On touch screens: pinch and double-tap to zoom, drag to pan, swipe down to dismiss (the picture
  // follows the finger and the black fades), swipe sideways between pictures, tap to hide the bars.
  const dragRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const [chromeHidden, setChromeHidden] = useState(false);
  const showsImage =
    !!curSrc && type !== 'video' && !(isCarousel && current?.isSpoiler && !current.revealed);
  useLightboxTouch({
    enabled: true,
    layerRef: dragRef,
    wrapRef,
    imgRef,
    backdropRef,
    chromeRef,
    canZoom: showsImage,
    canSwipe: !!isCarousel && (items?.length ?? 0) > 1,
    resetKey: `${curKey}:${src ?? ''}`,
    onTap: () => setChromeHidden((hidden) => !hidden),
    onClose,
    onPrev: () => onPrev?.(),
    onNext: () => onNext?.(),
  });

  // Modal keyboard behaviour: focus starts inside the viewer (on Close) and stays there — Tab
  // cycles through the viewer's own controls instead of the covered timeline — and closing
  // gives focus back to whatever opened it.
  useLayoutEffect(() => {
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    (closeBtnRef.current ?? dragRef.current)?.focus({ preventScroll: true });
    return () => {
      const opener = openerRef.current;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const handleOverlayKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key !== 'Tab' || e.isComposing || e.defaultPrevented) return;
    const root = overlayRef.current;
    if (!root) return;
    const selector =
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), ' +
      'textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), video[controls], audio[controls]';
    const focusable = [...root.querySelectorAll<HTMLElement>(selector)].filter(
      (el) =>
        el.getClientRects().length > 0 &&
        !el.closest('[data-hidden="true"]') &&
        el.getAttribute('aria-hidden') !== 'true'
    );
    if (focusable.length === 0) {
      e.preventDefault();
      dragRef.current?.focus({ preventScroll: true });
      return;
    }
    const current = focusable.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey
      ? current <= 0
        ? focusable[focusable.length - 1]
        : focusable[current - 1]
      : current === -1 || current === focusable.length - 1
        ? focusable[0]
        : focusable[current + 1];
    if (next) {
      e.preventDefault();
      next.focus({ preventScroll: true });
    }
  }, []);

  // Listening on the window (capture) keeps the trap even if a click on the backdrop drops focus
  // to the body: Tab can then neither leave for the covered timeline nor be lost.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => handleOverlayKeyDown(e);
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [handleOverlayKeyDown]);

  useEffect(() => {
    if (!isCarousel) return;
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      // The previous item sits on the reading start side, so the arrows swap in right-to-left
      const prevKey = isRtl() ? 'ArrowRight' : 'ArrowLeft';
      const nextKey = isRtl() ? 'ArrowLeft' : 'ArrowRight';
      if (e.key === prevKey) onPrev?.();
      if (e.key === nextKey) onNext?.();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onPrev, onNext, isCarousel]);

  const openLocalMediaMenu = useLocalMediaMenu();
  // Stops the message menu behind the viewer from opening; a right-click on the picture gets the app's own menu.
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      openLocalMediaMenu(e.nativeEvent);
    },
    [openLocalMediaMenu]
  );

  // A click closes only when it also started on the backdrop: selecting text or dragging out of
  // the picture and letting go over the backdrop must not close the viewer.
  const pressedBackdropRef = useRef(false);
  const handleOverlayPointerDown = useCallback((e: React.PointerEvent) => {
    pressedBackdropRef.current = e.target === e.currentTarget || e.target === dragRef.current;
  }, []);
  const handleOverlayClick = useCallback(
    (e: React.MouseEvent) => {
      const pressed = pressedBackdropRef.current;
      pressedBackdropRef.current = false;
      if (!pressed || (e.target !== e.currentTarget && e.target !== dragRef.current)) return;
      if (zoomed) setZoomed(false);
      else onClose();
    },
    [onClose, zoomed]
  );

  const resetZoom = useCallback(() => {
    setZoomed(false);
    setZoomFactor(DEFAULT_ZOOM);
    setOffset({ x: 0, y: 0 });
  }, []);

  /** The zoom in use, counting a picture that still fits the window as 1. */
  const currentZoom = useCallback(() => (view.current.zoomed ? view.current.zoomFactor : 1), []);

  /**
   * Zooms to `next` so the point under (clientX, clientY) stays under it — carried by `dx`/`dy`
   * when the whole picture travels too, as a pinch's midpoint does — and keeps it in the window.
   */
  const zoomAround = useCallback(
    (next: number, clientX: number, clientY: number, dx = 0, dy = 0) => {
      const v = view.current;
      const rect = imgRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) return;
      const factor = Math.min(Math.max(next, 1), MAX_ZOOM);
      if (factor <= ZOOM_EPSILON) {
        resetZoom();
        return;
      }
      const baseW = v.fitW > 0 ? v.fitW : rect.width;
      const baseH = v.fitH > 0 ? v.fitH : rect.height;
      // The spot under the pointer, as a share of the picture.
      const fx = (clientX - rect.left) / rect.width;
      const fy = (clientY - rect.top) / rect.height;
      const w = baseW * factor;
      const h = baseH * factor;
      setFitW(baseW);
      setFitH(baseH);
      setZoomFactor(factor);
      setOffset(clampToViewport(clientX + dx - fx * w, clientY + dy - fy * h, w, h));
      setZoomed(true);
    },
    [resetZoom]
  );

  const panBy = useCallback((dx: number, dy: number) => {
    const v = view.current;
    if (!v.zoomed) return;
    const w = v.fitW * v.zoomFactor;
    const h = v.fitH * v.zoomFactor;
    if (w === 0 || h === 0) return;
    setOffset(clampToViewport(v.offset.x + dx, v.offset.y + dy, w, h));
  }, []);

  const handleImagePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    // Fingers belong to useLightboxTouch, which knows about flicks and dismissing.
    if (e.pointerType === 'touch') return;
    if (e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      return;
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      suppressClick.current = false;
      pressAt.current = { x: e.clientX, y: e.clientY };
    } else if (pointers.current.size === 2) {
      const [first, second] = [...pointers.current.keys()];
      pinchPair.current = [first, second];
    }
  };

  const handleImagePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    const down = pointers.current;
    const prev = down.get(e.pointerId);
    if (!prev) return;
    const pair = pinchPair.current;
    if (down.size === 1 || !pair) {
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const moved = Math.hypot(e.clientX - pressAt.current.x, e.clientY - pressAt.current.y);
      if (moved > DRAG_THRESHOLD_PX) {
        suppressClick.current = true;
        if (view.current.zoomed) setDragging(true);
      }
      panBy(e.clientX - prev.x, e.clientY - prev.y);
      return;
    }
    // A third finger does not join or replace the pinch; it is carried along untouched.
    if (e.pointerId !== pair[0] && e.pointerId !== pair[1]) {
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    // Two pointers or more: pinch around their midpoint and carry the picture along with it.
    const a = down.get(pair[0]);
    const b = down.get(pair[1]);
    if (!a || !b) return;
    const beforeDist = Math.hypot(a.x - b.x, a.y - b.y);
    const beforeX = (a.x + b.x) / 2;
    const beforeY = (a.y + b.y) / 2;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const c = down.get(pair[0]);
    const d = down.get(pair[1]);
    if (!c || !d) return;
    const afterX = (c.x + d.x) / 2;
    const afterY = (c.y + d.y) / 2;
    suppressClick.current = true;
    if (beforeDist > 0) {
      const afterDist = Math.hypot(c.x - d.x, c.y - d.y);
      zoomAround(
        (currentZoom() * afterDist) / beforeDist,
        afterX,
        afterY,
        afterX - beforeX,
        afterY - beforeY
      );
    } else {
      panBy(afterX - beforeX, afterY - beforeY);
    }
  };

  const handleImagePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    pointers.current.delete(e.pointerId);
    if (pinchPair.current?.includes(e.pointerId)) pinchPair.current = null;
    if (pointers.current.size === 0) setDragging(false);
  };

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    e.stopPropagation();
    // The first click does the work; a second click would only undo it. A double click on an
    // unzoomed picture therefore zooms once, and a double click while zoomed is back to fit after
    // its first click already.
    if (e.detail > 1) return;
    if (zoomed) {
      // A drag ends in a click too; only a plain click zooms back out.
      if (!suppressClick.current) resetZoom();
      suppressClick.current = false;
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    // Zoom in so the spot that was clicked stays under the pointer.
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    const w = rect.width * DEFAULT_ZOOM;
    const h = rect.height * DEFAULT_ZOOM;
    setFitW(rect.width);
    setFitH(rect.height);
    setZoomFactor(DEFAULT_ZOOM);
    setOffset(clampToViewport(e.clientX - fx * w, e.clientY - fy * h, w, h));
    setZoomed(true);
  };

  /** The toolbar zooms around the middle of the screen, where the eye already is. */
  const zoomToCentre = useCallback(
    (next: number) => {
      zoomAround(next, window.innerWidth / 2, window.innerHeight / 2);
    },
    [zoomAround]
  );

  const handleZoomIn = useCallback(() => {
    zoomToCentre(currentZoom() * BUTTON_ZOOM_STEP);
  }, [currentZoom, zoomToCentre]);

  const handleZoomOut = useCallback(() => {
    zoomToCentre(currentZoom() / BUTTON_ZOOM_STEP);
  }, [currentZoom, zoomToCentre]);

  // Wheel and gesture events need native listeners for `preventDefault` to work: a trackpad pinch
  // must not zoom the page instead, and two fingers gliding across the pad must pan.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !showsImage) return undefined;

    let inGesture = false;
    let lastGestureScale = 1;
    const unitsOf = (e: WheelEvent) =>
      e.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? window.innerHeight
          : 1;
    // A wheel sends notches; a trackpad's two-finger pan sends small, often fractional deltas.
    const isTrackpadPan = (e: WheelEvent) =>
      e.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
      (e.deltaX !== 0 || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 50);

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        // A trackpad pinch arrives as a ctrl-wheel; Safari sends its own gesture events instead.
        e.preventDefault();
        if (inGesture) return;
        const delta = Math.min(Math.max(e.deltaY * unitsOf(e), -50), 50);
        zoomAround(currentZoom() * Math.exp(-delta * ZOOM_SPEED), e.clientX, e.clientY);
        return;
      }
      if (!view.current.zoomed) return;
      if (isTrackpadPan(e)) {
        e.preventDefault();
        panBy(-e.deltaX * unitsOf(e), -e.deltaY * unitsOf(e));
        return;
      }
      // A wheel notch still changes the zoom, as it always has.
      e.preventDefault();
      zoomAround(
        e.deltaY < 0 ? currentZoom() * WHEEL_ZOOM_STEP : currentZoom() / WHEEL_ZOOM_STEP,
        e.clientX,
        e.clientY
      );
    };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      inGesture = true;
      lastGestureScale = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as WebKitGestureEvent;
      if (!(g.scale > 0)) return;
      zoomAround(currentZoom() * (g.scale / lastGestureScale), g.clientX, g.clientY);
      lastGestureScale = g.scale;
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      inGesture = false;
    };
    const onResize = () => {
      const v = view.current;
      if (!v.zoomed) return;
      const w = v.fitW * v.zoomFactor;
      const h = v.fitH * v.zoomFactor;
      if (w === 0 || h === 0) return;
      setOffset(clampToViewport(v.offset.x, v.offset.y, w, h));
    };

    overlay.addEventListener('wheel', onWheel, { passive: false });
    overlay.addEventListener('gesturestart', onGestureStart);
    overlay.addEventListener('gesturechange', onGestureChange);
    overlay.addEventListener('gestureend', onGestureEnd);
    window.addEventListener('resize', onResize);
    return () => {
      overlay.removeEventListener('wheel', onWheel);
      overlay.removeEventListener('gesturestart', onGestureStart);
      overlay.removeEventListener('gesturechange', onGestureChange);
      overlay.removeEventListener('gestureend', onGestureEnd);
      window.removeEventListener('resize', onResize);
    };
  }, [showsImage, zoomAround, panBy, currentZoom]);

  const handleImgLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setFitW(rect.width);
    setFitH(rect.height);
  }, []);

  // Fullscreen the wrap rather than the video itself, so the custom control bar (a sibling of
  // the video inside the wrap) stays on screen in fullscreen. A refusal leaves the lightbox
  // exactly as it is.
  const handleVideoFullscreen = useCallback(() => {
    const target = wrapRef.current ?? videoRef.current;
    if (!target) return;
    try {
      const result = target.requestFullscreen() as Promise<void> | undefined;
      result?.catch(() => undefined);
    } catch {
      // Fullscreen was refused: nothing to fall back to, and nothing to undo.
    }
  }, []);

  const isZoomed = zoomed && fitW > 0 && fitH > 0;

  let imgClassName = css.image;
  const imgStyle: React.CSSProperties = {};

  if (isZoomed) {
    imgClassName = dragging ? `${css.imageZoomed} ${css.imageDragging}` : css.imageZoomed;
    imgStyle.width = fitW * zoomFactor;
    imgStyle.height = fitH * zoomFactor;
    imgStyle.transform = `translate(${offset.x}px, ${offset.y}px)`;
  }

  const { t, i18n } = useTranslation();
  const curTimestamp = current?.timestamp;
  const curMeta = [
    curTimestamp !== undefined
      ? `${formatShortDateLabel(curTimestamp, t, i18n.language)}, ${formatTime(curTimestamp, i18n.language)}`
      : null,
    curFilename || null,
  ]
    .filter(Boolean)
    .join(' · ');
  const zoomPercent = isZoomed ? `${Math.round(zoomFactor * 100)}%` : t('mediaLightbox.fit');
  const canZoomIn = showsImage && fitW > 0 && (!zoomed || zoomFactor < MAX_ZOOM);
  const canZoomOut = zoomed;

  // Space the fitted picture must keep clear of the chrome, measured from the real toolbar and
  // close button (their height varies with wrapping and with the thumbnail strip), shared with
  // the stylesheet as CSS variables on the overlay.
  const [reserves, setReserves] = useState<LightboxReserves>(DEFAULT_LIGHTBOX_RESERVES);
  const measureReserves = useCallback(() => {
    const toolbar = toolbarRef.current;
    const close = closeBtnRef.current;
    const next = lightboxReserves(
      window.innerHeight,
      toolbar ? toolbar.getBoundingClientRect().top : null,
      close ? close.getBoundingClientRect().bottom : null
    );
    setReserves((prev) => (prev.top === next.top && prev.bottom === next.bottom ? prev : next));
  }, []);
  useLayoutEffect(() => {
    measureReserves();
    window.addEventListener('resize', measureReserves);
    return () => window.removeEventListener('resize', measureReserves);
  }, [
    measureReserves,
    curKey,
    curFilename,
    curName,
    zoomPercent,
    thumbnails,
    items?.length,
    i18n.language,
  ]);

  const toolbarContent = (
    <div ref={toolbarRef} className={css.toolbar}>
      {curName ? (
        <>
          <Avatar
            name={curName}
            id={curAvatarId}
            mxcUrl={curAvatar}
            client={client}
            size="xs"
            placeholder="logo"
          />
          <div className={css.toolbarMeta}>
            <span className={css.senderName}>{curName}</span>
            {curMeta && <span className={css.imageName}>{curMeta}</span>}
          </div>
        </>
      ) : (
        curFilename && (
          <div className={css.toolbarMeta}>
            <span className={css.imageName}>{curFilename}</span>
          </div>
        )
      )}

      {isCarousel && (
        <>
          <span className={css.counter}>
            {curIndex + 1}/{items?.length}
          </span>
          <button
            type="button"
            className={css.navBtn}
            onClick={onPrev}
            disabled={!onPrev}
            aria-label={t('mediaLightbox.previous')}
          >
            <CaretLeftIcon size={18} weight="bold" />
          </button>
          <button
            type="button"
            className={css.navBtn}
            onClick={onNext}
            disabled={!onNext}
            aria-label={t('mediaLightbox.next')}
          >
            <CaretRightIcon size={18} weight="bold" />
          </button>
        </>
      )}

      {showsImage && (
        <>
          <button
            type="button"
            className={css.zoomBtn}
            onClick={handleZoomOut}
            disabled={!canZoomOut}
            aria-label={t('mediaLightbox.zoomOut')}
          >
            <MinusIcon size={14} />
          </button>
          <button
            type="button"
            className={css.zoomLabel}
            onClick={resetZoom}
            disabled={!canZoomOut}
            aria-label={t('mediaLightbox.fit')}
          >
            {zoomPercent}
          </button>
          <button
            type="button"
            className={css.zoomBtn}
            onClick={handleZoomIn}
            disabled={!canZoomIn}
            aria-label={t('mediaLightbox.zoomIn')}
          >
            <PlusIcon size={14} />
          </button>
        </>
      )}

      {onReplace && (
        <button type="button" className={css.actionBtn} onClick={onReplace}>
          <UploadSimpleIcon size={14} /> {t('mediaLightbox.replace')}
        </button>
      )}
      {onRemove && (
        <button type="button" className={css.actionBtn} onClick={onRemove}>
          <TrashIcon size={14} /> {t('common.remove')}
        </button>
      )}
      {onShowInChat && (
        <button
          type="button"
          className={css.actionBtn}
          onClick={() => {
            onClose();
            onShowInChat();
          }}
        >
          <ChatCircleIcon size={14} /> {t('timeline.showInChat')}
        </button>
      )}
      {onShowAll && (
        <button
          type="button"
          className={css.actionBtn}
          onClick={() => {
            onClose();
            onShowAll();
          }}
        >
          <ImagesIcon size={14} /> {t('timeline.allMedia')}
        </button>
      )}
      {curSrc && !remote && (
        <DownloadLink
          href={curSrc}
          filename={curFilename || 'image.png'}
          className={css.downloadBtn}
        >
          <DownloadSimpleIcon size={14} />
          {t('common.download')}
        </DownloadLink>
      )}
      {isCarousel && onSaveAll && (
        <button
          type="button"
          className={css.downloadBtn}
          onClick={onSaveAll}
          disabled={saveAllBusy}
        >
          <DownloadSimpleIcon size={14} />
          {saveAllBusy
            ? t('mediaLightbox.savingAll')
            : t('mediaLightbox.saveAll', { count: items?.length ?? 0 })}
        </button>
      )}
    </div>
  );

  return createPortal(
    <div
      ref={overlayRef}
      className={thumbnails ? `${css.overlay} ${css.overlayWithStrip}` : css.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={curFilename || curName || undefined}
      data-back-escape
      style={
        {
          '--lb-top-reserve': `${reserves.top}px`,
          '--lb-bottom-reserve': `${reserves.bottom}px`,
        } as React.CSSProperties
      }
      onPointerDown={handleOverlayPointerDown}
      onClick={handleOverlayClick}
      onContextMenu={handleContextMenu}
    >
      <div ref={backdropRef} className={css.backdrop} aria-hidden="true" />
      <div ref={dragRef} className={css.dragLayer} tabIndex={-1}>
        <div className={css.mediaWrap} ref={wrapRef} data-zoomed={isZoomed ? 'true' : undefined}>
          {isCarousel && current?.isSpoiler && !current.revealed ? (
            <div className={css.spoilerSlide}>
              <MediaSpoiler
                reason={current.spoilerReason}
                label={current.label}
                onReveal={() => onRevealItem?.(curIndex)}
              />
            </div>
          ) : curSrc && type === 'video' ? (
            <>
              <video
                key={curSrc}
                ref={videoRef}
                src={curSrc}
                poster={curPoster ?? undefined}
                className={css.video}
                controls={!isLinuxDesktop}
                autoPlay
                playsInline
                onPlay={(e) => {
                  hasStartedPlayback.current = true;
                  pauseOtherPlayback(e.currentTarget);
                }}
                onLoadedMetadata={() => {
                  const el = videoRef.current;
                  if (el && curInitialTime > 0 && !hasStartedPlayback.current) {
                    el.currentTime = curInitialTime;
                  }
                }}
                onError={current?.onError}
                onContextMenu={handleContextMenu}
              />
              {isLinuxDesktop && (
                <VideoOverlayControls videoRef={videoRef} onFullscreen={handleVideoFullscreen} />
              )}
            </>
          ) : curSrc ? (
            <img
              ref={imgRef}
              src={curSrc}
              alt=""
              referrerPolicy={remote ? 'no-referrer' : undefined}
              className={imgClassName}
              style={imgStyle}
              onLoad={handleImgLoad}
              onClick={handleImageClick}
              onPointerDown={handleImagePointerDown}
              onPointerMove={handleImagePointerMove}
              onPointerUp={handleImagePointerUp}
              onPointerCancel={handleImagePointerUp}
              onLostPointerCapture={handleImagePointerUp}
              draggable={false}
            />
          ) : current?.placeholder ? (
            <div className={css.placeholder}>{current.placeholder}</div>
          ) : type === 'video' && curPoster ? (
            <img src={curPoster} alt="" className={css.video} draggable={false} />
          ) : (
            <div className={css.loading} />
          )}
          {((curLoadingFull && showsImage) || (type === 'video' && !curSrc && !!curPoster)) && (
            <div className={css.fullResLoading} role="status" aria-label={t('common.loading')}>
              <Spinner size="sm" className={css.fullResSpinner} />
            </div>
          )}
        </div>
        <div
          ref={chromeRef}
          className={css.chrome}
          data-lightbox-chrome
          data-hidden={chromeHidden ? 'true' : undefined}
        >
          <button
            ref={closeBtnRef}
            type="button"
            className={css.closeBtn}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <XIcon size={20} />
          </button>
          {toolbarContent}
          {thumbnails}
        </div>
      </div>
    </div>,
    document.body
  );
}
