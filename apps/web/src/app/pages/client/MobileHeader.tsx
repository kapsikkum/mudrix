import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { ListIcon, MagnifyingGlassIcon } from '@phosphor-icons/react';
import { useAtomValue, useSetAtom } from 'jotai';
import {
  mobileDrawerOpenAtom,
  currentRoomIdAtom,
  currentSpaceIdAtom,
  globalSearchOpenAtom,
  inboxOpenAtom,
  mobileYouOpenAtom,
  roomSearchAtom,
  sidebarViewAtom,
} from '@/app/store/atoms';
import { useRoom, useRoomDetails } from '@/app/data';
import { useNotJoined } from './hooks/useNotJoined';
import { useMobileListOpen } from './hooks/useMobileListOpen';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { Inbox } from '@/app/features/inbox';
import { UpdateButton } from '@/app/components/UpdateButton/UpdateButton';
import { EncryptionWarningButton } from '@/app/components/EncryptionWarningButton/EncryptionWarningButton';
import { RoomSearchField } from '@/app/features/roomSearch';
import * as css from './MobileHeader.css';

export function MobileHeader() {
  const { t } = useTranslation();
  const setDrawerOpen = useSetAtom(mobileDrawerOpenAtom);
  const listOpen = useMobileListOpen();
  const sidebarView = useAtomValue(sidebarViewAtom);
  const currentSpaceId = useAtomValue(currentSpaceIdAtom);
  const currentRoomId = useAtomValue(currentRoomIdAtom);
  const openGlobalSearch = useSetAtom(globalSearchOpenAtom);
  const roomSearch = useAtomValue(roomSearchAtom);
  const spaceDetails = useRoomDetails(sidebarView === 'space' ? currentSpaceId : null);
  const inboxOpen = useAtomValue(inboxOpenAtom);
  const youOpen = useAtomValue(mobileYouOpenAtom);
  const location = useLocation();
  const inRoomView = !!location.pathname.match(/^\/(?:r|dm)\//);

  // Inbox and the search field share global state, so they only mount here on mobile
  const isMobile = useMediaQuery('(max-width: 768px)');
  const searchingRoom = isMobile && !!roomSearch && roomSearch.roomId === currentRoomId;

  const invited = useRoom(currentRoomId)?.isInvite === true;
  const notJoined = useNotJoined(currentRoomId);

  // In a room the room header carries the menu button, the name and the actions. An invite, or a room that was left, has none.
  if (inRoomView && !invited && !notJoined && !searchingRoom) return null;

  const listTitle = youOpen
    ? t('settings.title')
    : inboxOpen
      ? t('inbox.title')
      : sidebarView === 'dms'
        ? t('room.dm.directMessages')
        : sidebarView === 'space'
          ? (spaceDetails?.name ?? t('nav.spaces'))
          : t('nav.home');

  return (
    <div className={css.mobileHeader}>
      {/* The room header below the search field has the menu button */}
      {searchingRoom ? null : listOpen ? (
        <span className={css.mobileHeaderSpacer} />
      ) : (
        <button
          type="button"
          className={css.mobileMenuBtn}
          onClick={() => setDrawerOpen(true)}
          aria-label={t('common.menu')}
        >
          <ListIcon size={20} />
        </button>
      )}
      {searchingRoom ? (
        <div className={css.mobileSearch}>
          <RoomSearchField />
        </div>
      ) : (
        <>
          <span className={css.mobileHeaderTitle}>
            <span className={css.mobileHeaderTitleText}>
              {listOpen
                ? listTitle
                : location.pathname === '/friends'
                  ? t('friends.title')
                  : 'Mudrix'}
            </span>
          </span>
          <div className={css.mobileActions}>
            <button
              type="button"
              className={css.mobileActionBtn}
              onClick={() => openGlobalSearch(true)}
              aria-label={t('search.switcher.title')}
            >
              <MagnifyingGlassIcon size={16} />
            </button>
            <UpdateButton />
            <EncryptionWarningButton />
            {isMobile && !listOpen && <Inbox />}
          </div>
        </>
      )}
    </div>
  );
}
