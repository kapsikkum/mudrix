import { atom, useAtomValue, useSetAtom } from 'jotai';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowSquareOutIcon,
  DotsThreeVerticalIcon,
  EyeSlashIcon,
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
import { WatchControls } from './WatchControls';
import { Marquee } from './NowPlayingPill';
import { useVideoInfo } from './useVideoInfo';
import {
  expectedPosition,
  watchActionsAtom,
  watchStateAtom,
  watchingVideoIdAtom,
  youtubeWatchUrl,
  type WatchState,
} from './watchTogether';
import * as css from './WatchTogether.css';
import * as tileCss from './WatchTile.css';
import * as menuCss from '../CallControlBar.css';

export const WATCH_TILE_KEY = 'watch-together';

interface Slot {
  el: HTMLElement;
  clip: HTMLElement | null;
  /** The big tile, with the controls under the video; elsewhere the player is a small picture */
  main: boolean;
  onSelect?: () => void;
}

const slotAtom = atom<Slot | null>(null);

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

function useSlotRef(active: boolean, main: boolean, onSelect?: () => void) {
  const setSlot = useSetAtom(slotAtom);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    setSlot({ el, clip: scrollParent(el, null), main, onSelect });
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
  const ref = useSlotRef(true, true);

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

interface SlotProps {
  startedByName: string;
  focused?: boolean;
  compact?: boolean;
  onSelect?: () => void;
}

export function WatchSlot({
  startedByName,
  focused = false,
  compact = false,
  onSelect,
}: SlotProps) {
  const state = useAtomValue(watchStateAtom);
  const watchingVideoId = useAtomValue(watchingVideoIdAtom);
  const watching = !!state && watchingVideoId === state.videoId;
  const main = focused && !compact;
  const ref = useSlotRef(watching && !main, false, onSelect);

  if (!state) return null;
  if (!watching) {
    return (
      <div className={css.slot} onClick={onSelect}>
        <WatchTogetherInvite state={state} startedByName={startedByName} compact={compact} />
      </div>
    );
  }
  if (main) return <WatchTile state={state} />;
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
  const small = !slot?.main;
  return (
    <div ref={layerRef} className={css.layer} style={{ visibility: 'hidden' }}>
      <WatchTogetherPlayer state={state} compact={small} onUpdate={actions.update} />
      {small && slot?.onSelect && (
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
