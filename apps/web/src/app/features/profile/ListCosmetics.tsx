import { useEffect, useState } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useMediaBlobUrl } from '@/app/components/Avatar/useMediaBlobUrl';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useExtendedProfile, useStatusLine } from '@/app/hooks/useExtendedProfile';
import {
  avatarDecorationSrc,
  nameplatePaletteRgb,
  type NameplateId,
  type ProfileStatus,
} from '@/util/profileCosmetics';
import { useStillFrame } from '@/app/hooks/useStillFrame';
import { useResolvedNameplate, useResolveCosmetic } from './ProfileCosmetics';
import * as css from './ListCosmetics.css';

/** Decorations in lists are drawn from a small thumbnail (96px covers a 48px avatar at 2x). */
const STATIC_THUMB_SIZE = 96;
/** A wide sidebar at 2x */
const NAMEPLATE_STILL_SIZE = 640;

/**
 * Callback ref plus a flag that turns true the first time the element scrolls near the
 * viewport and stays true. Lists use it so profile requests are only made for rows that are
 * (or were) actually visible.
 */
export function useInViewOnce<T extends Element>(): [(el: T | null) => void, boolean] {
  const [el, setEl] = useState<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '120px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [el, seen]);
  return [setEl, seen];
}

/**
 * Decoration and active custom status for a list row. One react-query entry per user is shared
 * by every row (and the profile card) that shows them; nothing is requested until `enabled`.
 */
export function useListCosmetics(
  client: MatrixClient | null | undefined,
  userId: string | null | undefined,
  enabled: boolean,
  options?: { refetchInterval?: number }
): {
  decoration: string | null;
  nameplate: NameplateId | null;
  status: ProfileStatus | null;
  loaded: boolean;
} {
  const { data } = useExtendedProfile(client ?? null, enabled ? (userId ?? null) : null, options);
  const status = useStatusLine(data?.status, data?.activities);
  return {
    decoration: data?.avatarDecoration ?? null,
    nameplate: data?.nameplate ?? null,
    status,
    loaded: !!data,
  };
}

/**
 * Static image for a decoration id, for use in lists: built-in ids are static SVGs, mxc packs
 * are fetched as a server-rendered thumbnail (which is not animated).
 */
export function useStaticDecorationSrc(
  decoration: string | null | undefined,
  client?: MatrixClient | null
): string | undefined {
  const c = client ?? getMatrixClientOrNull();
  const shown = useResolveCosmetic(decoration);
  const isMxc = !!shown && shown.startsWith('mxc://');
  const { src: thumb } = useMediaBlobUrl(c, isMxc ? shown : null, {
    width: STATIC_THUMB_SIZE,
    height: STATIC_THUMB_SIZE,
    resizeMethod: 'scale',
  });
  if (!shown) return undefined;
  if (isMxc) return thumb;
  return avatarDecorationSrc(shown);
}

/**
 * Decoration overlay for a small avatar. Render it as a child of the avatar's `position:
 * relative` wrapper; it is a no-op until a decoration resolves, and hides itself on load error.
 */
export function ListDecoration({
  decoration,
  client,
}: {
  decoration: string | null | undefined;
  client?: MatrixClient | null;
}) {
  const src = useStaticDecorationSrc(decoration, client);
  if (!decoration || !src) return null;
  return (
    <img
      className={css.listDecoration}
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      loading="lazy"
      onError={(e) => {
        (e.currentTarget as HTMLElement).style.display = 'none';
      }}
    />
  );
}

/** Wraps an avatar and overlays a static decoration around it. */
export function ListDecoratedAvatar({
  decoration,
  client,
  children,
}: {
  decoration: string | null | undefined;
  client?: MatrixClient | null;
  children: React.ReactNode;
}) {
  return (
    <span className={css.listDecorated}>
      {children}
      <ListDecoration decoration={decoration} client={client} />
    </span>
  );
}

/**
 * Nameplate background for a list row; a no-op without a nameplate. It moves only while the row
 * is pointed at: every animated plate in a list would keep the whole window redrawing.
 */
export function ListNameplate({
  nameplate,
  client,
}: {
  nameplate: NameplateId | null | undefined;
  client?: MatrixClient | null;
}) {
  const { src, palette, active } = useResolvedNameplate(nameplate, client);
  const still = useStillFrame(src, NAMEPLATE_STILL_SIZE);
  const [plate, setPlate] = useState<HTMLElement | null>(null);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    const row = plate?.parentElement;
    if (!row) return undefined;
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    row.addEventListener('pointerenter', enter);
    row.addEventListener('pointerleave', leave);
    return () => {
      row.removeEventListener('pointerenter', enter);
      row.removeEventListener('pointerleave', leave);
    };
  }, [plate]);
  if (!active) return null;
  const shown = hovered ? src : still;
  const rgb = nameplatePaletteRgb(palette);
  return (
    <span
      ref={setPlate}
      className={css.listNameplate}
      aria-hidden="true"
      // The artwork is the whole wash; a palette tint is only the fallback for a plate with no art.
      style={src ? undefined : { background: `rgba(${rgb}, 0.35)` }}
    >
      {shown && (
        <img
          src={shown}
          alt=""
          className={css.listNameplateImg}
          draggable={false}
          onError={(e) => {
            (e.currentTarget as HTMLElement).style.display = 'none';
          }}
        />
      )}
      {/* One horizontal scrim over the art: the surface colour on the left behind the text, clear on the
          right where the artwork is. */}
      <span className={css.listNameplateScrim} />
      {/* Hover and selection wash the art itself; the row's background is under it. */}
      <span className={css.listNameplateWash} />
    </span>
  );
}
