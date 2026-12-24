import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowsOutSimpleIcon,
  DotsThreeVerticalIcon,
  EyeSlashIcon,
  MinusIcon,
  QueueIcon,
  SkipForwardIcon,
  StopIcon,
  YoutubeLogoIcon,
} from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { Popover } from '@/app/components/Popover';
import { useConfirm } from '@/app/hooks/useConfirm';
import { callPopoutOpenAtom } from '@/app/store/atoms/call';
import { useMemberLookup } from '../useMemberLookup';
import { WatchTogetherInvite } from './WatchTogetherInvite';
import { WatchTogetherPlayer } from './WatchTogetherPlayer';
import { WatchViewers } from './WatchViewers';
import { PlayPauseButton, WatchControls } from './WatchControls';
import { Marquee } from './NowPlayingPill';
import { useVideoInfo } from './useVideoInfo';
import {
  expectedPosition,
  watchActionsAtom,
  watchInviteHiddenAtom,
  watchQueueOpenAtom,
  watchStateAtom,
  watchingVideoIdAtom,
  youtubeWatchUrl,
  type WatchState,
} from './watchTogether';
import * as css from './WatchTogether.css';
import * as tileCss from './WatchTile.css';
import * as menuCss from '../CallControlBar.css';
import { ArrowSquareOutIcon } from '@/app/components/icons/directional';
import { isRtl } from '@/i18n/direction';

export const WATCH_TILE_KEY = 'watch-together';

/**
 * Where the player is shown: the focused tile (controls under the video), the floating box in a
 * corner of the stage, or a small picture (grid, strip, docked, floating call).
 */
export type WatchSlotVariant = 'main' | 'mini' | 'compact';

interface Slot {
  el: HTMLElement;
  clip: HTMLElement | null;
  variant: WatchSlotVariant;
  onSelect?: () => void;
}

const slotAtom = atom<Slot | null>(null);

type Corner = 'tl' | 'tr' | 'bl' | 'br';

const miniCornerAtom = atom<Corner>('bl');
const DRAG_THRESHOLD_PX = 4;
const SNAP_MS = 220;

function scrollParent(el: HTMLElement, stop: HTMLElement | null): HTMLElement | null {
  for (let node = el.parentElement; node && node !== stop; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX !== 'visible' || overflowY !== 'visible') return node;
  }
  return null;
}

function artwork(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function useSlotRef(variant: WatchSlotVariant, active: boolean, onSelect?: () => void) {
  const setSlot = useSetAtom(slotAtom);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    setSlot({ el, clip: variant === 'mini' ? null : scrollParent(el, null), variant, onSelect });
    return () => setSlot((prev) => (prev?.el === el ? null : prev));
  });
  return ref;
}

function TitleText({ videoId }: { videoId: string }) {
  const { data } = useVideoInfo(videoId);
  return <Marquee text={data?.title ?? ''} />;
}

function TileMenu({ state }: { state: WatchState }) {
  const { t } = useTranslation();
  const setWatching = useSetAtom(watchingVideoIdAtom);
  const actions = useAtomValue(watchActionsAtom);
  const setQueueOpen = useSetAtom(watchQueueOpenAtom);
  // The confirmation is shown in the app's window, so in a popped-out call it is not asked
  const popoutOpen = useAtomValue(callPopoutOpenAtom);
  const confirm = useConfirm();
  const menuRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <span ref={menuRef}>
        <Tooltip content={t('common.moreOptions')}>
          <button
            type="button"
            className={tileCss.iconButton}
            onClick={() => setOpen((value) => !value)}
            aria-label={t('common.moreOptions')}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            <DotsThreeVerticalIcon size={18} weight="bold" />
          </button>
        </Tooltip>
      </span>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={menuRef}
        placement="bottom-end"
        role="menu"
        dense
      >
        <div className={menuCss.menu}>
          <button
            type="button"
            role="menuitem"
            className={menuCss.menuItem}
            onClick={() => {
              setOpen(false);
              setQueueOpen((value) => !value);
            }}
          >
            <QueueIcon size={16} />
            <span className={menuCss.menuItemLabel}>{t('call.watchTogether.queue.title')}</span>
            {state.queue.length > 0 ? (
              <span className={tileCss.menuCount}>{state.queue.length}</span>
            ) : (
              <span className={menuCss.menuItemSpacer} />
            )}
          </button>
          {state.queue.length > 0 && (
            <button
              type="button"
              role="menuitem"
              className={menuCss.menuItem}
              onClick={() => {
                setOpen(false);
                actions?.skip();
              }}
            >
              <SkipForwardIcon size={16} weight="fill" />
              <span className={menuCss.menuItemLabel}>{t('call.watchTogether.queue.skip')}</span>
              <span className={menuCss.menuItemSpacer} />
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className={menuCss.menuItem}
            onClick={() => {
              setOpen(false);
              window.open(
                youtubeWatchUrl(state.videoId, expectedPosition(state)),
                '_blank',
                'noopener,noreferrer'
              );
            }}
          >
            <ArrowSquareOutIcon size={16} />
            <span className={menuCss.menuItemLabel}>{t('call.watchTogether.openOnYouTube')}</span>
            <span className={menuCss.menuItemSpacer} />
          </button>
          <button
            type="button"
            role="menuitem"
            className={menuCss.menuItem}
            onClick={() => {
              setOpen(false);
              setWatching(null);
            }}
          >
            <EyeSlashIcon size={16} />
            <span className={menuCss.menuItemLabel}>{t('call.watchTogether.stopWatching')}</span>
            <span className={menuCss.menuItemSpacer} />
          </button>
          <button
            type="button"
            role="menuitem"
            className={tileCss.menuItemDanger}
            onClick={async () => {
              setOpen(false);
              const ok =
                popoutOpen ||
                (await confirm({
                  title: t('call.watchTogether.stopConfirm'),
                  message: t('call.watchTogether.stopMessage'),
                  confirmLabel: t('call.watchTogether.stopForEveryone'),
                  danger: true,
                }));
              if (ok) actions?.stop();
            }}
          >
            <StopIcon size={16} weight="fill" />
            <span className={menuCss.menuItemLabel}>{t('call.watchTogether.stopForEveryone')}</span>
            <span className={menuCss.menuItemSpacer} />
          </button>
        </div>
      </Popover>
    </>
  );
}

/** The focused video: its title and menu above it, the controls below. */
function WatchTile({ state }: { state: WatchState }) {
  const { t } = useTranslation();
  const actions = useAtomValue(watchActionsAtom);
  const ref = useSlotRef('main', true);

  return (
    <div className={tileCss.root}>
      <div
        className={tileCss.backdrop}
        style={{ backgroundImage: `url(${artwork(state.videoId)})` }}
        aria-hidden="true"
      />
      <div className={tileCss.header}>
        <span className={tileCss.label}>
          <YoutubeLogoIcon size={14} weight="fill" className={tileCss.labelIcon} />
          {t('call.watchTogether.name')}
        </span>
        <WatchViewers className={tileCss.viewers} />
        <span className={tileCss.headerTitle}>
          <TitleText videoId={state.videoId} />
        </span>
        <TileMenu state={state} />
      </div>
      <div className={tileCss.body}>
        <div className={tileCss.video}>
          <div className={tileCss.stack}>
            <div ref={ref} className={tileCss.slot} />
            {actions && <WatchControls state={state} actions={actions} />}
          </div>
        </div>
      </div>
    </div>
  );
}

// The floating box can be dragged to any corner of the stage
function useCornerDrag() {
  const [corner, setCorner] = useAtom(miniCornerAtom);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const fromRef = useRef<DOMRect | null>(null);
  const suppressClickRef = useRef(false);

  // After a move to another corner, slide there from where it was let go
  useLayoutEffect(() => {
    const box = boxRef.current;
    const from = fromRef.current;
    fromRef.current = null;
    if (!box) return;
    box.style.transition = 'none';
    box.style.transform = '';
    if (!from) return;
    const to = box.getBoundingClientRect();
    box.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px)`;
    void box.offsetWidth;
    box.style.transition = `transform ${SNAP_MS}ms cubic-bezier(0.2, 0, 0, 1)`;
    box.style.transform = '';
  }, [corner]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current = { x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    const box = boxRef.current;
    if (!drag || !box) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    box.style.transition = 'none';
    box.style.transform = `translate(${dx}px, ${dy}px)`;
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    const box = boxRef.current;
    dragRef.current = null;
    if (!drag?.moved || !box) return;
    suppressClickRef.current = true;
    const rect = box.getBoundingClientRect();
    const area = (box.offsetParent ?? box.parentElement)?.getBoundingClientRect();
    if (!area) return;
    const top = rect.top + rect.height / 2 < area.top + area.height / 2;
    // Corners are named by reading side ('l' is the start), so the left half is the end in RTL
    const onLeft = rect.left + rect.width / 2 < area.left + area.width / 2;
    const atStart = onLeft !== isRtl();
    const next: Corner = `${top ? 't' : 'b'}${atStart ? 'l' : 'r'}`;
    fromRef.current = rect;
    if (next === corner) {
      box.style.transition = `transform ${SNAP_MS}ms cubic-bezier(0.2, 0, 0, 1)`;
      box.style.transform = '';
      fromRef.current = null;
    } else {
      setCorner(next);
    }
  };

  // A drag ends with a click on the header, which must not focus the video
  const consumeClick = () => {
    const suppressed = suppressClickRef.current;
    suppressClickRef.current = false;
    return suppressed;
  };

  return {
    corner,
    boxRef,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
    consumeClick,
  };
}

interface MiniProps {
  state: WatchState;
  watching: boolean;
  startedByName: string;
  onSelect?: () => void;
}

/** The shared video floating in a corner while something else has the stage. */
function WatchMini({ state, watching, startedByName, onSelect }: MiniProps) {
  const { t } = useTranslation();
  const ref = useSlotRef('mini', watching);
  const focusLabel = t('call.watchTogether.focus');
  const { corner, boxRef, handlers, consumeClick } = useCornerDrag();
  const actions = useAtomValue(watchActionsAtom);
  const setInviteHidden = useSetAtom(watchInviteHiddenAtom);
  return (
    <div ref={boxRef} className={tileCss.mini[corner]}>
      <div
        role="button"
        tabIndex={0}
        className={tileCss.miniHeader}
        {...handlers}
        onClick={() => {
          if (!consumeClick()) onSelect?.();
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
          e.preventDefault();
          onSelect?.();
        }}
        aria-label={focusLabel}
      >
        <YoutubeLogoIcon size={14} weight="fill" className={tileCss.miniIcon} />
        <span className={tileCss.headerTitle}>
          <TitleText videoId={state.videoId} />
        </span>
        {watching && actions && (
          <PlayPauseButton
            state={state}
            actions={actions}
            className={tileCss.miniButton}
            size={12}
          />
        )}
        {!watching && (
          <Tooltip content={t('call.watchTogether.hide')}>
            <button
              type="button"
              className={tileCss.miniButton}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setInviteHidden(true);
              }}
              aria-label={t('call.watchTogether.hide')}
            >
              <MinusIcon size={12} weight="bold" />
            </button>
          </Tooltip>
        )}
        <Tooltip content={focusLabel}>
          <button
            type="button"
            className={tileCss.miniButton}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onSelect?.();
            }}
            aria-label={focusLabel}
          >
            <ArrowsOutSimpleIcon size={12} weight="bold" />
          </button>
        </Tooltip>
      </div>
      {watching ? (
        <div ref={ref} className={tileCss.miniSlot} />
      ) : (
        <div className={tileCss.miniSlot}>
          <WatchTogetherInvite state={state} startedByName={startedByName} compact />
        </div>
      )}
    </div>
  );
}

interface SlotProps {
  startedByName: string;
  variant: WatchSlotVariant;
  onSelect?: () => void;
}

export function WatchSlot({ startedByName, variant, onSelect }: SlotProps) {
  const state = useAtomValue(watchStateAtom);
  const watchingVideoId = useAtomValue(watchingVideoIdAtom);
  const watching = !!state && watchingVideoId === state.videoId;
  const ref = useSlotRef('compact', watching && variant === 'compact', onSelect);

  if (!state) return null;
  if (variant === 'mini') {
    return (
      <WatchMini
        state={state}
        watching={watching}
        startedByName={startedByName}
        onSelect={onSelect}
      />
    );
  }
  if (!watching) {
    return (
      <div className={css.slot} onClick={onSelect}>
        <WatchTogetherInvite
          state={state}
          startedByName={startedByName}
          compact={variant === 'compact'}
        />
      </div>
    );
  }
  if (variant === 'main') return <WatchTile state={state} />;
  return <div ref={ref} className={css.slot} />;
}

interface HostProps {
  roomId: string;
  rootRef: React.RefObject<HTMLElement | null>;
}

/**
 * The shared player, kept mounted for as long as the call is, so it keeps playing while the call
 * view is hidden. It follows whichever slot on the stage is showing it.
 */
export function WatchPlayerHost({ roomId, rootRef }: HostProps) {
  const state = useAtomValue(watchStateAtom);
  const actions = useAtomValue(watchActionsAtom);
  const lookup = useMemberLookup(roomId);
  if (!state || !actions) return null;
  const startedByName = lookup(state.startedBy).member?.displayName ?? state.startedBy;
  return <WatchPlayerLayer rootRef={rootRef} startedByName={startedByName} />;
}

interface LayerProps {
  rootRef: React.RefObject<HTMLElement | null>;
  startedByName: string;
}

function WatchPlayerLayer({ rootRef, startedByName }: LayerProps) {
  const state = useAtomValue(watchStateAtom);
  const actions = useAtomValue(watchActionsAtom);
  const watchingVideoId = useAtomValue(watchingVideoIdAtom);
  const slot = useAtomValue(slotAtom);
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let frame = 0;
    let last = '';
    let lastLayer: HTMLDivElement | null = null;
    const follow = () => {
      const layer = layerRef.current;
      if (layer !== lastLayer) {
        lastLayer = layer;
        last = '';
      }
      const root = rootRef.current;
      const current = slotRef.current;
      if (layer && root) {
        let next = 'hidden';
        if (current?.el.isConnected) {
          const box = current.el.getBoundingClientRect();
          const origin = root.getBoundingClientRect();
          const clip = current.clip?.getBoundingClientRect();
          const inset = clip
            ? [
                Math.max(0, clip.top - box.top),
                Math.max(0, box.right - clip.right),
                Math.max(0, box.bottom - clip.bottom),
                Math.max(0, clip.left - box.left),
              ]
            : [0, 0, 0, 0];
          next = [
            box.left - origin.left,
            box.top - origin.top,
            box.width,
            box.height,
            ...inset,
          ].join(',');
        }
        if (next !== last) {
          last = next;
          if (next === 'hidden') {
            layer.style.visibility = 'hidden';
          } else {
            const [left, top, width, height, t, r, b, l] = next.split(',').map(Number);
            Object.assign(layer.style, {
              visibility: '',
              left: `${left}px`,
              top: `${top}px`,
              width: `${width}px`,
              height: `${height}px`,
              clipPath: t || r || b || l ? `inset(${t}px ${r}px ${b}px ${l}px)` : '',
            });
          }
        }
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [rootRef]);

  if (!state || !actions || watchingVideoId !== state.videoId) return null;
  const small = slot?.variant !== 'main';
  return (
    <div
      ref={layerRef}
      className={slot?.variant === 'mini' ? css.layerMini : css.layer}
      style={{ visibility: 'hidden' }}
    >
      <WatchTogetherPlayer
        state={state}
        compact={small}
        onUpdate={actions.update}
        onAdvance={actions.advance}
      />
      {slot?.variant === 'compact' && slot.onSelect && (
        <button
          type="button"
          className={css.layerSelect}
          onClick={slot.onSelect}
          aria-label={startedByName}
        />
      )}
    </div>
  );
}
