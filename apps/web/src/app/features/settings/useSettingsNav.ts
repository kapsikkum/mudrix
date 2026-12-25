import { useTranslation } from 'react-i18next';
import {
  BellIcon,
  DesktopIcon,
  HandPalmIcon,
  DevicesIcon,
  FilmStripIcon,
  GameControllerIcon,
  GlobeSimpleIcon,
  HeadphonesIcon,
  InfoIcon,
  KeyboardIcon,
  LockKeyIcon,
  MaskHappyIcon,
  PaletteIcon,
  PersonSimpleCircleIcon,
  PuzzlePieceIcon,
  ShieldIcon,
  SmileyStickerIcon,
  SparkleIcon,
  UserIcon,
  VinylRecordIcon,
  WrenchIcon,
} from '@phosphor-icons/react';
import type { SettingsPage } from '@/app/store/atoms';
import type { NarrowSettingsItem } from '@/app/components/Settings/NarrowSettings';
import { useKeyboardHints } from '@/app/hooks/useKeyboardHints';
import { isTauriDesktop } from '@/util/desktop';

export function useSettingsNav(): NarrowSettingsItem<SettingsPage>[] {
  const { t } = useTranslation();
  const keyboardHints = useKeyboardHints();
  const hasDesktop = typeof window !== 'undefined' && !!window.desktopAPI?.getSettings;
  return [
    { key: 'account', label: t('settings.account.title'), Icon: UserIcon },
    {
      key: 'appearance',
      label: t('settings.appearance.title'),
      Icon: PaletteIcon,
      dividerBefore: true,
    },
    { key: 'privacy', label: t('settings.privacy.title'), Icon: ShieldIcon },
    ...(isTauriDesktop()
      ? [
          {
            key: 'activity' as const,
            label: t('settings.activity.title'),
            Icon: GameControllerIcon,
          },
        ]
      : []),
    { key: 'integrations', label: t('settings.integrations.title'), Icon: PuzzlePieceIcon },
    {
      key: 'emojis-stickers',
      label: t('settings.emojisStickers.title'),
      Icon: SmileyStickerIcon,
    },
    { key: 'cosmetics', label: t('settings.cosmetics.title'), Icon: SparkleIcon },
    { key: 'soundboard', label: t('settings.soundboard.title'), Icon: VinylRecordIcon },
    { key: 'personas', label: t('settings.personas.title'), Icon: MaskHappyIcon, beta: true },
    { key: 'media', label: t('settings.media.title'), Icon: FilmStripIcon },
    { key: 'notifications', label: t('settings.notifications.title'), Icon: BellIcon },
    { key: 'voice-video', label: t('settings.voiceVideo.title'), Icon: HeadphonesIcon },
    {
      key: 'accessibility',
      label: t('settings.accessibility.title'),
      Icon: PersonSimpleCircleIcon,
      dividerBefore: true,
    },
    ...(keyboardHints
      ? [{ key: 'keybinds' as const, label: t('settings.keybinds.title'), Icon: KeyboardIcon }]
      : []),
    { key: 'language', label: t('settings.language.title'), Icon: GlobeSimpleIcon },
    {
      key: 'sessions',
      label: t('settings.sessions.title'),
      Icon: DevicesIcon,
      dividerBefore: true,
    },
    ...(hasDesktop
      ? [
          { key: 'desktop' as const, label: t('settings.desktop.title'), Icon: DesktopIcon },
          {
            key: 'permissions' as const,
            label: t('settings.permissions.title'),
            Icon: HandPalmIcon,
          },
        ]
      : []),
    { key: 'encryption', label: t('settings.encryption.title'), Icon: LockKeyIcon },
    { key: 'developer', label: t('developer.title'), Icon: WrenchIcon },
    { key: 'about', label: t('settings.about.title'), Icon: InfoIcon },
  ];
}
