import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { XIcon, StickerIcon } from '@phosphor-icons/react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useRoomNames } from './roomNames';
import {
  useFavoritePackList,
  saveFavoritePacks,
  packKindOf,
  type PackKind,
  type RoomPackSummary,
} from '@/app/hooks/useUserPacks';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { IconButton, Button } from '@/app/components/Button';
import { FavoritePacksSelect } from './SelectFavoritePacksModal';
import * as css from './EmojisStickers.css';
import * as panelCss from '@/app/components/Settings/Settings.css';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';

interface Props {
  client: MatrixClient;
  /** Which kind of pack to list; emoji and sticker packs unless told otherwise. */
  kind?: PackKind;
  /** Heading, note (null for none) and empty text for kinds other than emoji. */
  title?: string;
  note?: string | null;
  empty?: string;
  /** Inside a section that has its own heading: a smaller title, and one plain line when empty */
  nested?: boolean;
}

export function FavoritePacks({ client, kind = 'emoji', title, note, empty, nested }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const favoriteList = useFavoritePackList(client);
  const allFavorites = useMemo(() => favoriteList.data.map((p) => p.summary), [favoriteList.data]);
  const favoritePacks = useMemo(
    () => allFavorites.filter((f) => packKindOf(f.usage) === kind),
    [allFavorites, kind]
  );
  const roomNames = useRoomNames();
  const [removing, setRemoving] = useState(false);

  const handleRemove = useCallback(
    async (fav: RoomPackSummary) => {
      setRemoving(true);
      try {
        const next = allFavorites.filter(
          (f) => !(f.roomId === fav.roomId && f.stateKey === fav.stateKey)
        );
        await saveFavoritePacks(client, next);
      } catch (err) {
        toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
      } finally {
        setRemoving(false);
      }
    },
    [allFavorites, client, toast, t]
  );

  const handleSave = useCallback(
    async (favorites: RoomPackSummary[]) => {
      try {
        await saveFavoritePacks(client, favorites);
      } catch (err) {
        toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
      }
    },
    [client, toast, t]
  );

  const renderPack = (fav: RoomPackSummary) => {
    return (
      <div key={`${fav.roomId}/${fav.stateKey}`} className={css.packCard}>
        <div className={css.packCardPreview}>
          {fav.avatarMxc ? (
            <AuthMediaImg
              client={client}
              mxcUrl={fav.avatarMxc}
              width={112}
              height={112}
              alt=""
              className={css.packCardPreviewImg}
            />
          ) : (
            <StickerIcon size={20} />
          )}
        </div>
        <div className={css.packCardInfo}>
          <span className={css.packCardName}>
            <bdi>{fav.displayName}</bdi>
          </span>
          <span className={css.packCardMeta}>{roomNames.get(fav.roomId) ?? fav.roomId}</span>
        </div>
        <div className={css.packCardActions}>
          <IconButton
            size="sm"
            onClick={() => handleRemove(fav)}
            disabled={removing}
            aria-label={t('settings.emojisStickers.removeFavorite')}
            tooltip={t('settings.emojisStickers.removeFavorite')}
          >
            <XIcon size={14} />
          </IconButton>
        </div>
      </div>
    );
  };

  return (
    <div>
      <div className={css.headerRow}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {nested ? (
            <h4 className={css.nestedTitle}>{title}</h4>
          ) : (
            <h3 className={panelCss.sectionTitle}>
              {title ?? t('settings.emojisStickers.favoritePacks')}
            </h3>
          )}
          {note !== null && (
            <p className={panelCss.settingNote} style={{ marginBottom: 4 }}>
              {note ?? t('settings.emojisStickers.favoritePacksNote')}
            </p>
          )}
        </div>
        <div className={css.headerButton}>
          <FavoritePacksSelect
            client={client}
            current={allFavorites}
            onSave={handleSave}
            kind={kind}
          />
        </div>
      </div>

      <div style={{ marginTop: nested ? 8 : 12 }}>
        {favoriteList.error ? (
          <div
            className={css.emptyPacks}
            style={{ display: 'grid', gap: 8, justifyItems: 'center' }}
          >
            {t('settings.emojisStickers.packsLoadFailed')}
            <Button variant="secondary" size="sm" onClick={favoriteList.retry}>
              {t('common.retry')}
            </Button>
          </div>
        ) : favoritePacks.length === 0 ? (
          <div className={nested ? panelCss.settingNote : css.emptyPacks}>
            {favoriteList.loading
              ? t('common.loading')
              : (empty ?? t('settings.emojisStickers.noFavoritePacks'))}
          </div>
        ) : (
          <div className={css.packList}>{favoritePacks.map(renderPack)}</div>
        )}
      </div>
    </div>
  );
}
