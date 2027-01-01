import type { SettingsPage } from '@/app/store/atoms';
import { SHORTCUT_GROUPS } from '@/app/features/keyboardShortcuts/shortcuts';
import type { SettingsIndexEntry as Entry } from '@/app/components/Settings/SettingsSearch';

type SettingsIndexEntry = Entry<SettingsPage>;

const SOUNDS = [
  'mute',
  'deafen',
  'camera',
  'screenshare',
  'join',
  'leave',
  'ringtone',
  'ringback',
  'callEnded',
  'raiseHand',
  'reaction',
  'watchTogether',
];

const BANNER_ENTRY: SettingsIndexEntry = [
  'notifications',
  'settings.notifications.notificationBanners',
  'settings.notifications.notificationBannersNote',
];

const BLOCK_CAPTURE_ENTRY: SettingsIndexEntry = [
  'desktop',
  'settings.desktop.blockScreenCapture',
  'settings.desktop.blockScreenCaptureNote',
];

export const SETTINGS_INDEX: SettingsIndexEntry[] = [
  ['account', 'settings.account.displayName'],
  ['account', 'settings.account.username'],
  ['account', 'presence.title'],
  ['account', 'status.customStatus'],
  ['account', 'settings.account.changePasswordTitle'],
  ['account', 'settings.account.emailTitle'],
  ['account', 'settings.account.deactivateAccount'],

  ['privacy', 'settings.privacy.typingIndicators', 'settings.privacy.typingIndicatorsNote'],
  ['privacy', 'settings.privacy.sendReadReceipts', 'settings.privacy.sendReadReceiptsNote'],
  ['privacy', 'settings.privacy.linkPreviews', 'settings.privacy.linkPreviewsNote'],
  ['privacy', 'settings.privacy.mediaVisibility'],
  ['media', 'settings.privacy.inviteAvatars', 'settings.privacy.inviteAvatarsNote'],
  ['privacy', 'settings.privacy.syncSettings', 'settings.privacy.syncSettingsNote'],
  ['privacy', 'settings.privacy.blockInvites', 'settings.privacy.blockInvitesNote'],
  ['privacy', 'settings.privacy.friendRequests', 'settings.privacy.friendRequestsNote'],
  ['media', 'settings.media.linkEmbeds.title', 'settings.media.linkEmbeds.note'],
  ['media', 'settings.media.linkEmbeds.title', 'settings.media.linkEmbeds.via'],
  ['media', 'settings.media.linkEmbeds.title', 'settings.media.linkEmbeds.desc.youtube'],
  ['privacy', 'settings.privacy.ignoredUsers'],

  [
    'emojis-stickers',
    'settings.emojisStickers.defaultPack',
    'settings.emojisStickers.defaultPackNote',
  ],
  [
    'emojis-stickers',
    'settings.emojisStickers.favoritePacks',
    'settings.emojisStickers.favoritePacksNote',
  ],

  ['cosmetics', 'settings.cosmetics.title', 'settings.cosmetics.note'],
  ['cosmetics', 'settings.cosmetics.showPacks', 'settings.cosmetics.showPacksDescription'],
  ['cosmetics', 'settings.cosmetics.kindPlural.decoration'],
  ['cosmetics', 'settings.cosmetics.kindPlural.effect'],
  ['cosmetics', 'settings.cosmetics.kindPlural.nameplate'],
  ['cosmetics', 'settings.cosmetics.kindPlural.profile_frame'],
  ['cosmetics', 'profile.cosmetics.myUploads'],
  ['cosmetics', 'settings.cosmetics.more'],

  [
    'notifications',
    'settings.notifications.notificationSounds',
    'settings.notifications.notificationSoundsNote',
  ],
  // Desktop hides the banners toggle; the OS notification settings control banners there.
  ...(import.meta.env.DESKTOP === true ? [] : [BANNER_ENTRY]),
  ['notifications', 'settings.notifications.dms'],
  ['notifications', 'settings.notifications.rooms'],
  ['notifications', 'settings.notifications.userMention'],
  ['notifications', 'settings.notifications.roomMention'],
  ['notifications', 'settings.notifications.keywordsLabel', 'settings.notifications.keywordsNote'],

  ['voice-video', 'call.inputDevice'],
  ['voice-video', 'call.outputDevice'],
  ['voice-video', 'call.camera'],
  ['voice-video', 'settings.voiceVideo.inputLevel', 'settings.voiceVideo.testNote'],
  ['voice-video', 'settings.voiceVideo.inputMode'],
  ['voice-video', 'settings.voiceVideo.pushToTalkKey'],
  ['voice-video', 'settings.voiceVideo.sounds'],
  ['voice-video', 'settings.voiceVideo.noiseFilter.title', 'settings.voiceVideo.noiseFilter.hint'],
  ['voice-video', 'settings.voice.echoCancellation', 'settings.voice.echoCancellationNote'],
  ['voice-video', 'settings.voice.autoGainControl', 'settings.voice.autoGainControlNote'],
  ['voice-video', 'settings.voice.hearYourself', 'settings.voice.hearYourselfNote'],
  ['voice-video', 'settings.voice.playTestSound'],
  ['voice-video', 'settings.voice.callTitle'],
  ['voice-video', 'settings.voice.showReactions', 'settings.voice.showReactionsNote'],
  ['voice-video', 'settings.voice.allowMoves', 'settings.voice.allowMovesNote'],
  ['voice-video', 'settings.voice.soundsTitle', 'settings.voice.soundsNote'],
  ['soundboard', 'settings.voice.soundboardTitle', 'settings.voice.soundboardEnableNote'],
  ...SOUNDS.map((id): SettingsIndexEntry => ['voice-video', `settings.voiceVideo.sound.${id}`]),
  ['voice-video', 'settings.voiceVideo.callServer.title'],

  ['soundboard', 'settings.soundboard.defaultPack', 'settings.soundboard.defaultPackNote'],
  ['soundboard', 'settings.soundboard.favoritePacks', 'settings.soundboard.favoritePacksNote'],
  ['soundboard', 'settings.soundboard.packName', 'settings.soundboard.sounds'],
  ['personas', 'settings.personas.yours', 'settings.personas.note'],
  ['personas', 'settings.personas.default', 'settings.personas.defaultNote'],

  ['appearance', 'settings.appearance.theme'],
  ['appearance', 'settings.appearance.customTheme.title', 'settings.appearance.customTheme.note'],
  ['appearance', 'settings.appearance.messageLayout'],
  ['appearance', 'settings.appearance.alignOwnRight'],
  ['appearance', 'settings.appearance.alwaysShowTime', 'settings.appearance.alwaysShowTimeNote'],
  ['appearance', 'settings.appearance.showLastMessage', 'settings.appearance.showLastMessageNote'],
  ['appearance', 'settings.appearance.mergeHomeAndDms'],
  ['appearance', 'settings.appearance.textSize'],
  ['appearance', 'settings.appearance.density'],
  ['appearance', 'settings.appearance.sidebarZoom', 'settings.appearance.sidebarZoomNote'],
  ['appearance', 'settings.appearance.colorUsernames'],
  ['appearance', 'settings.appearance.prettifyLinks', 'settings.appearance.prettifyLinksNote'],
  ['appearance', 'settings.appearance.themedAppIcon'],
  ['appearance', 'settings.appearance.showRoomAvatars'],
  ['appearance', 'settings.appearance.avatarPlaceholder'],
  ['appearance', 'settings.appearance.showSpaceAvatars'],
  [
    'appearance',
    'settings.appearance.showPresenceDots',
    'settings.appearance.showPresenceDotsNote',
  ],
  ['appearance', 'settings.appearance.markdown', 'settings.appearance.markdownNote'],

  [
    'accessibility',
    'settings.accessibility.reducedMotion',
    'settings.accessibility.reducedMotionNote',
  ],
  [
    'accessibility',
    'settings.accessibility.autoplayGifs',
    'settings.accessibility.autoplayGifsNote',
  ],

  ...SHORTCUT_GROUPS.flatMap((group) =>
    group.items.map((item): SettingsIndexEntry => ['keybinds', item.labelKey])
  ),

  ['language', 'settings.language.languageDisplay'],
  ['language', 'settings.language.mirrorRtl'],
  ['language', 'spellcheck.title'],
  ['language', 'spellcheck.enabled', 'spellcheck.enabledNote'],
  ['language', 'spellcheck.languages', 'spellcheck.languagesNote'],

  ['sessions', 'settings.sessions.currentDevice'],
  ['sessions', 'settings.sessions.yourDevices', 'settings.sessions.devicesDescription'],

  ['desktop', 'settings.desktop.launchAtLogin', 'settings.desktop.launchAtLoginNote'],
  ['desktop', 'settings.desktop.startMinimized', 'settings.desktop.startMinimizedNote'],
  ['desktop', 'settings.desktop.closeToTray', 'settings.desktop.closeToTrayNote'],
  ['desktop', 'settings.desktop.muteNotifications', 'settings.desktop.muteNotificationsNote'],
  ['desktop', 'settings.desktop.windowControls', 'settings.desktop.windowControlsNote'],
  ...(typeof window !== 'undefined' && window.desktopAPI?.getPlatform?.() === 'win32'
    ? [BLOCK_CAPTURE_ENTRY]
    : []),
  ['permissions', 'settings.permissions.microphone', 'settings.permissions.microphoneNote'],
  ['permissions', 'settings.permissions.camera', 'settings.permissions.cameraNote'],
  ['permissions', 'settings.permissions.location', 'settings.permissions.locationNote'],

  ['encryption', 'settings.encryption.endToEnd'],
  ['encryption', 'settings.encryption.excludeInsecure', 'settings.encryption.excludeInsecureNote'],
  ['encryption', 'settings.encryption.reset', 'settings.encryption.resetNote'],

  ['developer', 'developer.enable', 'developer.enableDescription'],
  ['developer', 'developer.homeserverUrl'],
  ['developer', 'developer.accessToken'],
  ['developer', 'developer.accountData.title'],

  ['about', 'titleBar.help'],
  ['about', 'settings.about.openLogs'],
  ['about', 'settings.about.downloadLogs'],
  ['about', 'settings.about.credits'],
  ['about', 'settings.about.privacyPolicy'],
];
