import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { DotsThreeIcon, PencilSimpleIcon, TrashIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';
import { Avatar } from '@/app/components/Avatar';
import { IconButton } from '@/app/components/Button';
import { useAccountData } from '@/app/data';
import { USER_PACK } from '@/app/features/settings/emojis/imagePackTypes';
import { useContextMenu } from '@/app/hooks/useContextMenu';
import type { useCosmeticUploads } from '@/app/hooks/useCosmeticUploads';
import {
  useExtendedProfile,
  useExtendedProfileMutations,
  useExtendedProfileSupport,
} from '@/app/hooks/useExtendedProfile';
import { useProfile } from '@/app/hooks/useProfile';
import * as panelCss from '@/app/components/Settings/Settings.css';
import { parseCosmeticPack, type CosmeticKind, type CosmeticPackItem } from '@/util/cosmeticPacks';
import { COSMETIC_MAX_MB } from '@/util/personalPack';
import { nameplatePaletteRgb, type MudrixCosmetics } from '@/util/profileCosmetics';
import * as css from './MyUploads.css';

type Worn = Pick<
  MudrixCosmetics,
  'avatarDecoration' | 'profileEffect' | 'nameplate' | 'profileFrame'
>;

const FIELD = {
  decoration: 'avatarDecoration',
  effect: 'profileEffect',
  nameplate: 'nameplate',
  profile_frame: 'profileFrame',
} as const satisfies Record<CosmeticKind, keyof Worn>;

function fieldValue(item: CosmeticPackItem) {
  if (item.kind === 'nameplate' && item.palette) return { url: item.url, palette: item.palette };
  if (item.kind === 'profile_frame' && item.pieces) return { url: item.url, pieces: item.pieces };
  return item.url;
}

function wornUrl(fields: Worn | undefined, kind: CosmeticKind): string | null {
  const value = fields?.[FIELD[kind]];
  return typeof value === 'object' && value !== null ? value.url : (value ?? null);
}

function Preview({ client, item }: { client: MudrixClient; item: CosmeticPackItem }) {
  const { profile } = useProfile(client);
  const userId = client.userId() ?? '';
  const name = profile?.displayName || userId;
  // Without a size, so it is the real file: a thumbnail of an animation is a still
  const art = (className: string) => (
    <AuthMediaImg
      client={client}
      mxcUrl={item.url}
      alt=""
      className={className}
      placeholder="sticker"
      draggable={false}
    />
  );
  switch (item.kind) {
    case 'decoration':
      return (
        <span className={css.stage}>
          <Avatar client={client} mxcUrl={profile?.avatarUrl} name={name} id={userId} size="lg" />
          {art(css.decorationArt)}
        </span>
      );
    case 'nameplate': {
      const rgb = nameplatePaletteRgb(item.palette);
      return (
        <span
          className={css.plate}
          style={{
            backgroundImage: `linear-gradient(90deg, rgba(${rgb}, 0.2), rgba(${rgb}, 0.55))`,
          }}
        >
          {art(css.plateArt)}
          <span className={css.plateName}>{name}</span>
        </span>
      );
    }
    default:
      return (
        <span className={css.stage}>
          <span className={css.card} aria-hidden="true">
            <span className={css.cardBanner} />
            <span className={css.cardAvatar} />
          </span>
          {art(item.kind === 'effect' ? css.effectArt : css.frameArt)}
        </span>
      );
  }
}

/** Your own uploads of one kind. Pressing one wears it, pressing the one you wear takes it off. */
export function MyUploads({
  client,
  kind,
  actions,
}: {
  client: MudrixClient;
  kind: CosmeticKind;
  actions: ReturnType<typeof useCosmeticUploads>;
}) {
  const { t } = useTranslation();
  const { openContextMenu } = useContextMenu();
  const { supported } = useExtendedProfileSupport(client);
  const { data: fields } = useExtendedProfile(client, client.userId(), { urgent: true });
  const { saveFields, busy } = useExtendedProfileMutations(client);
  const content = useAccountData(USER_PACK);
  const items = useMemo(
    () =>
      parseCosmeticPack(null, 'personal', [content ?? undefined])?.items.filter(
        (item) => item.kind === kind
      ) ?? [],
    [content, kind]
  );
  const worn = wornUrl(fields ?? undefined, kind);

  const wear = async (item: CosmeticPackItem | null) => {
    try {
      await saveFields({ [FIELD[kind]]: item && fieldValue(item) });
    } catch (error) {
      actions.showError(error);
    }
  };

  if (items.length === 0) {
    return (
      <p className={panelCss.settingNote}>
        {t('settings.cosmetics.noUploads', { mb: COSMETIC_MAX_MB[kind] })}
      </p>
    );
  }

  return (
    <ul className={kind === 'nameplate' ? css.gridWide : css.grid}>
      {items.map((item) => {
        const isWorn = item.url === worn;
        return (
          <li key={item.shortcode} className={css.tile} data-worn={isWorn || undefined}>
            <button
              type="button"
              className={css.wear}
              aria-pressed={isWorn}
              aria-label={t(isWorn ? 'settings.cosmetics.takeOff' : 'settings.cosmetics.wear', {
                name: item.name,
              })}
              disabled={!supported || busy}
              onClick={() => void wear(isWorn ? null : item)}
            >
              <Preview client={client} item={item} />
            </button>
            <div className={css.caption}>
              <span className={css.text}>
                <bdi className={css.name}>{item.name}</bdi>
                {isWorn && <span className={css.worn}>{t('settings.cosmetics.wearing')}</span>}
              </span>
              <IconButton
                size="sm"
                aria-label={`${t('common.more')}: ${item.name}`}
                tooltip={t('common.more')}
                aria-haspopup="menu"
                onClick={(e) =>
                  openContextMenu(e, [
                    {
                      label: t('common.rename'),
                      icon: <PencilSimpleIcon size={14} />,
                      onClick: () => void actions.rename(item.url, item.name),
                    },
                    {
                      label: t('common.delete'),
                      icon: <TrashIcon size={14} />,
                      danger: true,
                      onClick: () =>
                        void actions.remove(
                          item.url,
                          item.name,
                          isWorn ? () => saveFields({ [FIELD[kind]]: null }) : undefined
                        ),
                    },
                  ])
                }
              >
                <DotsThreeIcon size={18} weight="bold" />
              </IconButton>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
