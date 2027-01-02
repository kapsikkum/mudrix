import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom } from 'jotai';
import { HashStraightIcon, MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import { roomSearchAtom } from '@/app/store/atoms';
import { useRoom } from '@/app/data';
import * as css from './RoomSearchField.css';

export function RoomSearchField() {
  const { t } = useTranslation();
  const [roomSearch, setRoomSearch] = useAtom(roomSearchAtom);
  const inputRef = useRef<HTMLInputElement>(null);

  const room = useRoom(roomSearch?.roomId);
  const openedAt = roomSearch?.openedAt;
  useEffect(() => {
    if (openedAt !== undefined) inputRef.current?.focus();
  }, [openedAt]);

  if (!roomSearch) return null;

  const roomName = room?.name ?? '';
  const close = () => setRoomSearch(null);

  return (
    <div className={css.field}>
      <MagnifyingGlassIcon size={14} />
      <span className={css.scope}>
        <HashStraightIcon size={11} weight="bold" />
        <span className={css.scopeName}>
          <bdi>{roomName}</bdi>
        </span>
      </span>
      <input
        ref={inputRef}
        className={css.input}
        placeholder={t('room.header.searchMessages')}
        value={roomSearch.query}
        onChange={(e) => setRoomSearch({ ...roomSearch, query: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
        autoComplete="off"
        spellCheck={false}
      />
      <button type="button" className={css.iconBtn} onClick={close} aria-label={t('common.close')}>
        <XIcon size={14} />
      </button>
    </div>
  );
}
