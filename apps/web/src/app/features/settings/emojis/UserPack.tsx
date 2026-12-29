import { useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { PencilSimpleIcon, StickerIcon } from '@phosphor-icons/react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useUserPack, type UserPackImage, type UserPackData } from '@/app/hooks/useUserPacks';
import { useAccountData } from '@/app/data';
import { useToast } from '@/app/hooks/useToast';
import { cosmeticKindOf } from '@/util/cosmeticPacks';
import { getErrorMessage } from '@/util/error';
import { PersonalPackUnreadable, changePersonalPack, replaceEmoji } from '@/util/personalPack';
import { Button } from '@/app/components/Button';
import {
  PackEditor,
  type PackData,
  type ImageEntry,
} from '@/app/features/room/roomsettings/PackEditor';
import * as css from './EmojisStickers.css';
import * as panelCss from '@/app/components/Settings/Settings.css';
import { USER_PACK, parsePackInfo } from '@/app/features/settings/emojis/imagePackTypes';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';

interface Props {
  client: MatrixClient;
  editing: boolean;
  onEdit: () => void;
  onBack: () => void;
}

function toImageEntry(
  shortcode: string,
  img: {
    url: string;
    usage: string[];
    body?: string;
    mimetype?: string;
    info?: Record<string, unknown>;
  }
): ImageEntry {
  return {
    shortcode,
    url: img.url,
    usage: img.usage,
    body: img.body,
    mimetype: img.mimetype,
    info: img.info,
  };
}

/** The emoji and stickers of the personal pack; its cosmetics have their own page */
function emojiEntries(pack: UserPackData): Record<string, ImageEntry> {
  const entries: Record<string, ImageEntry> = {};
  for (const [shortcode, img] of Object.entries(pack.images)) {
    if (cosmeticKindOf(img.usage)) continue;
    // One that is used like the rest of the pack follows it when that changes
    const usage = img.usage.join() === pack.usage.join() ? [] : img.usage;
    entries[shortcode] = toImageEntry(shortcode, { ...img, usage });
  }
  return entries;
}

function toContentImages(images: Record<string, ImageEntry>): Record<string, UserPackImage> {
  return Object.fromEntries(
    Object.entries(images).map(([key, img]) => [
      key,
      {
        url: img.url,
        usage: img.usage,
        body: img.body ?? key,
        mimetype: img.mimetype,
        info: img.info,
      },
    ])
  );
}

export function UserPack({ client, editing, onEdit, onBack }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const userPack = useUserPack(client);
  const [saving, setSaving] = useState(false);

  const content = useAccountData(USER_PACK);
  const packData: PackData = useMemo(() => {
    const { avatarUrl, attribution } = parsePackInfo(content ?? undefined);
    return {
      stateKey: USER_PACK,
      displayName: userPack?.displayName ?? 'personal',
      usage: userPack?.usage ?? ['emoticon', 'sticker'],
      images: userPack ? emojiEntries(userPack) : {},
      avatarUrl,
      attribution,
    };
  }, [userPack, content]);
  const previewUrl = packData.avatarUrl ?? Object.values(packData.images)[0]?.url;

  const handleSave = useCallback(
    async (updated: PackData) => {
      setSaving(true);
      try {
        const { displayName, usage, avatarUrl, attribution } = updated;
        const images = toContentImages(updated.images);
        await changePersonalPack(client, (pack) =>
          replaceEmoji(pack, { displayName, usage, images, avatarUrl, attribution })
        );
        onBack();
      } catch (err) {
        toast.error(
          err instanceof PersonalPackUnreadable
            ? t('settings.cosmetics.unreadable')
            : t('common.saveFailed', { error: getErrorMessage(err) })
        );
      } finally {
        setSaving(false);
      }
    },
    [client, toast, t, onBack]
  );

  if (editing) {
    return (
      <PackEditor
        client={client}
        roomId=""
        pack={packData}
        onSave={handleSave}
        onBack={onBack}
        emojiOnly
      />
    );
  }

  return (
    <div>
      <h3 className={panelCss.sectionTitle}>{t('settings.emojisStickers.defaultPack')}</h3>
      <p className={panelCss.settingNote} style={{ marginBottom: 12 }}>
        {t('settings.emojisStickers.defaultPackNote')}
      </p>

      <div className={css.packCard}>
        <div className={css.packCardPreview}>
          {previewUrl ? (
            <AuthMediaImg
              client={client}
              mxcUrl={previewUrl}
              width={64}
              height={64}
              alt=""
              className={css.packCardPreviewImg}
            />
          ) : (
            <StickerIcon size={20} />
          )}
        </div>
        <div className={css.packCardInfo}>
          <span className={css.packCardName}>
            <bdi>{packData.displayName}</bdi>
          </span>
          <span className={css.packCardMeta}>
            {t('settings.emojisStickers.imageCount', {
              count: Object.keys(packData.images).length,
            })}
          </span>
        </div>
        <div className={css.packCardActions}>
          <Button variant="secondary" size="sm" onClick={onEdit} disabled={saving}>
            <PencilSimpleIcon size={14} />
            {t('common.edit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
