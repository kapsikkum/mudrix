import type { TFunction } from 'i18next';
import { DECORATION_LABEL_KEYS } from '@/app/features/profile/ProfileCosmetics';
import { BUILTIN_FRAMES, BUILTIN_NAMEPLATES } from '@/util/builtinCosmetics';
import type { CosmeticKind, CosmeticPackItem } from '@/util/cosmeticPacks';
import { BUILTIN_DECORATION_IDS, BUILTIN_PROFILE_EFFECT_IDS } from '@/util/profileCosmetics';

const EFFECT_LABEL_KEYS: Record<string, string> = {
  'falling-stars': 'profile.effect.fallingStars',
  hearts: 'profile.effect.hearts',
  snow: 'profile.effect.snow',
  sparkles: 'profile.effect.sparkles',
  'claude-sparks': 'profile.effect.claudeSparks',
  bubbles: 'profile.effect.bubbles',
  confetti: 'profile.effect.confetti',
  fireflies: 'profile.effect.fireflies',
  'autumn-leaves': 'profile.effect.autumnLeaves',
  'mud-splatter': 'profile.effect.mudSplatter',
  'creeping-hands': 'profile.effect.creepingHands',
  'signal-intrusion': 'profile.effect.signalIntrusion',
  'broadcast-hijack': 'profile.effect.broadcastHijack',
  'eevee-stars': 'profile.effect.eeveeStars',
};

/** The cosmetics that come with Mudrix; a built-in's `url` is its ID */
export function builtinCosmetics(t: TFunction): Record<CosmeticKind, CosmeticPackItem[]> {
  const item = (kind: CosmeticKind, id: string, name: string): CosmeticPackItem => ({
    kind,
    shortcode: id,
    url: id,
    name,
  });
  return {
    decoration: BUILTIN_DECORATION_IDS.map((id) =>
      item('decoration', id, DECORATION_LABEL_KEYS[id] ? t(DECORATION_LABEL_KEYS[id]) : id)
    ),
    effect: BUILTIN_PROFILE_EFFECT_IDS.map((id) =>
      item('effect', id, EFFECT_LABEL_KEYS[id] ? t(EFFECT_LABEL_KEYS[id]) : id)
    ),
    nameplate: BUILTIN_NAMEPLATES.map(({ id, name }) => item('nameplate', id, name)),
    profile_frame: BUILTIN_FRAMES.map(({ id, name }) => item('profile_frame', id, name)),
  };
}
