import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue, useSetAtom } from 'jotai';
import { MagnifyingGlassIcon } from '@phosphor-icons/react';
import { currentRoomIdAtom, roomSearchAtom, globalSearchOpenAtom } from '@/app/store/atoms';
import { RoomSearchField } from '@/app/features/roomSearch';
import { MODIFIER_KEY } from '@/app/util/platform';
import { useDrawnWindowControls } from '@/bridge/windowControls';
import { desktopPlatform, type DrawnControls } from '@/bridge/windowControlsStyle';
import { WindowControls } from './WindowControls';
import * as css from './TitleBar.css';

interface TitleBarProps {
  start?: ReactNode;
  center?: ReactNode;
  end?: ReactNode;
  fixed?: boolean;
}

const RESIZE_GRIPS: {
  direction:
    'North' | 'South' | 'East' | 'West' | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';
  className: string;
}[] = [
  { direction: 'North', className: css.resizeNorth },
  { direction: 'South', className: css.resizeSouth },
  { direction: 'East', className: css.resizeEast },
  { direction: 'West', className: css.resizeWest },
  { direction: 'NorthEast', className: css.resizeNorthEast },
  { direction: 'NorthWest', className: css.resizeNorthWest },
  { direction: 'SouthEast', className: css.resizeSouthEast },
  { direction: 'SouthWest', className: css.resizeSouthWest },
];

function startResize(
  e: ReactMouseEvent<HTMLElement>,
  direction: (typeof RESIZE_GRIPS)[number]['direction']
): void {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().startResizeDragging(direction))
    .catch(() => {});
}

/** Invisible X11 frameless resize borders (the CEF Wayland backend handles its own edges). */
function X11ResizeGrips({ controls }: { controls: DrawnControls | null }) {
  if (!import.meta.env.DESKTOP || controls === null) return null;
  return (
    <>
      {RESIZE_GRIPS.map(({ direction, className }) => (
        <div
          key={direction}
          aria-hidden="true"
          className={className}
          onMouseDown={(e) => startResize(e, direction)}
        />
      ))}
    </>
  );
}

export function TitleBar({ start, center, end, fixed }: TitleBarProps) {
  const controls = useDrawnWindowControls();
  // The CEF runtime injects no drag-region handling on X11 (Wry does), so the
  // drawn title bar starts the window move itself there; other shells keep the
  // injected behaviour. Native Wayland is excluded in both startup frames: a
  // system frame owns dragging, and a custom frame is dragged through the
  // title bar's CSS `-webkit-app-region` areas (see TitleBar.css), which the
  // CEF Wayland runtime forwards to the compositor.
  const linuxDrag =
    import.meta.env.DESKTOP &&
    desktopPlatform(navigator.userAgent) === 'linux' &&
    window.__MUDRIX_WAYLAND__ !== true;
  const onTitleMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    // The second click of a double-click must not start a move drag.
    if (e.detail > 1) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, select, a')) return;
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
      .catch(() => {});
  };
  const onTitleDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button, input, textarea, select, a')) return;
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize())
      .catch(() => {});
  };
  return (
    <>
      <header
        className={fixed ? css.titleBarFixed : css.titleBar}
        data-tauri-drag-region
        onMouseDown={linuxDrag ? onTitleMouseDown : undefined}
        onDoubleClick={linuxDrag ? onTitleDoubleClick : undefined}
      >
        {start && <div className={css.start}>{start}</div>}
        {center && (
          <div className={css.center} data-global-search-anchor>
            {center}
          </div>
        )}
        {end && <div className={css.end}>{end}</div>}
        {controls && <WindowControls variant={controls} />}
      </header>
      {linuxDrag && <X11ResizeGrips controls={controls} />}
    </>
  );
}

export function TitleBarSearch() {
  const { t } = useTranslation();
  const openGlobalSearch = useSetAtom(globalSearchOpenAtom);
  const roomSearch = useAtomValue(roomSearchAtom);
  const currentRoomId = useAtomValue(currentRoomIdAtom);
  if (roomSearch && roomSearch.roomId === currentRoomId) return <RoomSearchField />;
  return (
    <button type="button" className={css.search} onClick={() => openGlobalSearch(true)}>
      <MagnifyingGlassIcon size={14} />
      <span className={css.searchLabel}>{t('titleBar.search')}</span>
      <kbd className={css.searchKbd}>{MODIFIER_KEY} K</kbd>
    </button>
  );
}
