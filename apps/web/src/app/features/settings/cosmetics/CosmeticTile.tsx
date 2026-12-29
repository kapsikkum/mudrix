import { memo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { useMediaBlobUrl } from '@/app/components/Avatar/useMediaBlobUrl';
import { ProfileEffect } from '@/app/features/profile/ProfileEffect';
import { ProfileFrame } from '@/app/features/profile/ProfileFrame';
import { useInView } from '@/app/hooks/useInView';
import { useProfile } from '@/app/hooks/useProfile';
import { getBuiltinNameplate, builtinNameplateSrc } from '@/util/builtinCosmetics';
import { cosmeticValueOf, type CosmeticPackItem } from '@/util/cosmeticPacks';
import { avatarDecorationSrc, nameplatePaletteRgb } from '@/util/profileCosmetics';
import * as css from './Cosmetics.css';

const THUMB_PX = { decoration: 128, effect: 192, nameplate: 320, profile_frame: 256 };

interface ArtProps {
  client: MudrixClient;
  item: CosmeticPackItem;
  /** Near the screen; nothing is downloaded before that */
  inView: boolean;
  /** Plays the real file; otherwise a small still from the server is enough */
  live: boolean;
}

/** The picture of a pack item. It shows even while packs are switched off, so it can be managed. */
function useItemSrc({ client, item, inView, live }: ArtProps): string | undefined {
  const url = item.url.startsWith('mxc://') ? item.url : null;
  const size = THUMB_PX[item.kind];
  const { src: still } = useMediaBlobUrl(client, url, {
    width: size,
    height: size,
    enabled: inView,
    queue: true,
  });
  const { src: full } = useMediaBlobUrl(client, url, { enabled: inView && live, queue: true });
  return full ?? still;
}

function DecorationArt(props: ArtProps) {
  const { client, item } = props;
  const { profile } = useProfile(client);
  const id = client.userId() ?? '';
  const mediaSrc = useItemSrc(props);
  const src = item.url.startsWith('mxc://') ? mediaSrc : avatarDecorationSrc(item.url);
  return (
    <span className={css.avatarStage}>
      <Avatar
        client={client}
        mxcUrl={profile?.avatarUrl}
        name={profile?.displayName || id}
        id={id}
        size="lg"
        placeholder="logo"
      />
      {src && <img src={src} alt="" className={css.decorationArt} draggable={false} />}
    </span>
  );
}

function NameplateArt(props: ArtProps) {
  const { client, item } = props;
  const { profile } = useProfile(client);
  const builtin = getBuiltinNameplate(item.url);
  const mediaSrc = useItemSrc(props);
  const src = builtin ? builtinNameplateSrc(builtin) : mediaSrc;
  const rgb = nameplatePaletteRgb(item.palette ?? builtin?.palette);
  return (
    <span
      className={css.plate}
      style={{ backgroundImage: `linear-gradient(90deg, rgba(${rgb}, 0.2), rgba(${rgb}, 0.55))` }}
    >
      {src && <img src={src} alt="" className={css.plateArt} draggable={false} />}
      <span className={css.plateName}>{profile?.displayName || client.userId()}</span>
    </span>
  );
}

/** A small stand-in for a profile card, drawn large and scaled down so its art keeps its size */
function CardStage({ children }: { children: ReactNode }) {
  return (
    <span className={css.cardStage}>
      <span className={css.card}>
        <span className={css.cardBanner} />
        <span className={css.cardAvatar} />
        {children}
      </span>
    </span>
  );
}

function EffectArt(props: ArtProps) {
  const { item, inView } = props;
  const src = useItemSrc(props);
  const builtin = !item.url.startsWith('mxc://');
  return (
    <CardStage>
      {builtin && inView && <ProfileEffect effect={item.url as never} />}
      {src && <img src={src} alt="" className={css.effectArt} draggable={false} />}
    </CardStage>
  );
}

function FrameArt(props: ArtProps) {
  const { client, item, inView } = props;
  const whole = item.url.startsWith('mxc://') && !item.pieces;
  const src = useItemSrc(props);
  return (
    <CardStage>
      {!whole && inView && <ProfileFrame frame={cosmeticValueOf(item)} client={client} />}
      {whole && src && <img src={src} alt="" className={css.frameArt} draggable={false} />}
    </CardStage>
  );
}

const ART = {
  decoration: DecorationArt,
  effect: EffectArt,
  nameplate: NameplateArt,
  profile_frame: FrameArt,
};

/** One cosmetic. Pressing it wears it, pressing the one you wear takes it off. */
export const CosmeticTile = memo(function CosmeticTile({
  client,
  item,
  worn,
  disabled,
  animated = false,
  onPress,
  onMenu,
  menu,
}: {
  client: MudrixClient;
  item: CosmeticPackItem;
  worn: boolean;
  disabled: boolean;
  /** Plays without waiting for the pointer */
  animated?: boolean;
  onPress: (item: CosmeticPackItem) => void;
  onMenu?: (event: React.MouseEvent, item: CosmeticPackItem) => void;
  /** Shown next to the name */
  menu?: ReactNode;
}) {
  const { t } = useTranslation();
  const [viewRef, inView] = useInView<HTMLLIElement>();
  const [hovered, setHovered] = useState(false);
  const Art = ART[item.kind];
  return (
    <li
      ref={viewRef}
      className={css.tile}
      data-worn={worn || undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onContextMenu={onMenu && ((event) => onMenu(event, item))}
    >
      <button
        type="button"
        className={css.wear}
        aria-pressed={worn}
        aria-label={t(worn ? 'settings.cosmetics.takeOff' : 'settings.cosmetics.wear', {
          name: item.name,
        })}
        disabled={disabled}
        onClick={() => onPress(item)}
      >
        <span className={css.art} aria-hidden="true">
          <Art client={client} item={item} inView={inView} live={animated || hovered || worn} />
        </span>
        {worn && (
          <span className={css.wornMark} aria-hidden="true">
            <CheckIcon size={12} weight="bold" />
          </span>
        )}
      </button>
      <span className={css.caption}>
        <bdi className={css.name} title={item.name}>
          {item.name}
        </bdi>
        {menu}
      </span>
    </li>
  );
});
