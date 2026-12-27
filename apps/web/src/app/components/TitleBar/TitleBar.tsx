import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue, useSetAtom } from 'jotai';
import { MagnifyingGlassIcon } from '@phosphor-icons/react';
import { currentRoomIdAtom, roomSearchAtom, globalSearchOpenAtom } from '@/app/store/atoms';
import { RoomSearchField } from '@/app/features/roomSearch';
import { MODIFIER_KEY } from '@/app/util/platform';
import { useDrawnWindowControls } from '@/bridge/windowControls';
import { desktopPlatform } from '@/bridge/windowControlsStyle';
import { WindowControls } from './WindowControls';
import * as css from './TitleBar.css';

interface TitleBarProps {
  start?: ReactNode;
  center?: ReactNode;
  end?: ReactNode;
  fixed?: boolean;
}

export function TitleBar({ start, center, end, fixed }: TitleBarProps) {
  const controls = useDrawnWindowControls();
  // The CEF runtime on Linux injects no drag-region handling (Wry does), so the
  // drawn title bar starts the window move itself there; other shells keep the
  // injected behaviour. On native Wayland the CEF backend cannot move a
  // frameless window from the page, and the call is simply refused.
  const linuxDrag =
    import.meta.env.DESKTOP && desktopPlatform(navigator.userAgent) === 'linux';
  const onTitleMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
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
