import { memo, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { useMediaBlobUrl } from '@/app/components/Avatar/useMediaBlobUrl';
import { Spinner } from '@/app/components/Spinner';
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

const SAMPLE_PX = 24;

/** Whether nothing can be seen in a picture */
function useIsEmptyImage(src: string | undefined): boolean {
  const [emptySrc, setEmptySrc] = useState<string | null>(null);
  useEffect(() => {
    if (!src) return undefined;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = SAMPLE_PX;
      canvas.height = SAMPLE_PX;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (cancelled || !context) return;
      context.drawImage(image, 0, 0, SAMPLE_PX, SAMPLE_PX);
      const { data } = context.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX);
      if (data.every((value, i) => i % 4 !== 3 || value < 16)) setEmptySrc(src);
    };
    image.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);
  return !!src && emptySrc === src;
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
  // Many animations start on an empty picture, which says nothing about them
  const empty = useIsEmptyImage(still);
  const { src: full } = useMediaBlobUrl(client, url, {
    enabled: inView && (live || empty),
    queue: true,
  });
  return full ?? (empty ? undefined : still);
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

function Wait() {
  return (
    <span className={css.wait}>
      <Spinner size="sm" />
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
      {!builtin && !src && <Wait />}
    </CardStage>
  );
}

function FrameArt(props: ArtProps) {
  const { client, item, inView, live } = props;
  const src = useItemSrc(props);
  const isMedia = item.url.startsWith('mxc://');
  // A frame in pieces takes several large files; until it plays, its one flat picture will do
  if (isMedia && item.pieces && !live) {
    return src ? <img src={src} alt="" className={css.framePicture} draggable={false} /> : <Wait />;
  }
  if (!isMedia || item.pieces) {
    return (
      <CardStage>
        {inView && <ProfileFrame frame={cosmeticValueOf(item)} client={client} />}
      </CardStage>
    );
  }
  return (
    <CardStage>
      {src ? <img src={src} alt="" className={css.frameArt} draggable={false} /> : <Wait />}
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
