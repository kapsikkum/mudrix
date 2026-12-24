import { useQuery } from '@tanstack/react-query';
import type { MudrixClient } from '@mudrix/core';
import { avatarColor } from '@/app/components/Avatar';

/**
 * The fallback banner behind a profile or call tile: a gradient of the avatar's main colour (worked
 * out by the core from a small thumbnail), or of the avatar's placeholder colour when there is no usable avatar.
 */
export function useBannerGradient(
  client: MudrixClient | null | undefined,
  avatarMxc: string | null | undefined,
  displayName: string,
  id?: string | null
): string {
  const { data: color } = useQuery({
    queryKey: ['avatar-color', avatarMxc],
    queryFn: () => client!.avatarColor(avatarMxc!),
    enabled: !!client && !!avatarMxc,
    staleTime: Infinity,
    gcTime: Infinity,
  });

  if (avatarMxc && color) {
    return `linear-gradient(135deg, color-mix(in srgb, ${color} 55%, #000), color-mix(in srgb, ${color} 80%, #fff))`;
  }

  const fallback = avatarColor(id, displayName);
  return `linear-gradient(135deg, color-mix(in srgb, ${fallback} 85%, #000), color-mix(in srgb, ${fallback} 75%, #fff))`;
}
