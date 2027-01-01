import { useCallback, useEffect, useRef, useState } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import type { MediaPreviewConfig, MudrixClient as MatrixClient } from '@mudrix/core';
import {
  themeAtom,
  customThemesAtom,
  messageLayoutAtom,
  messageLayoutMobileAtom,
  languageAtom,
  preferencesAtom,
  keybindsAtom,
} from '@/app/store/atoms';
import { useSyncReady } from '@/app/hooks/useSync';
import i18n from '@/i18n';
import { isSupportedLanguage } from '@/i18n/languages';
import { changedSettings, withChanges } from '@/client/settingsChanges';
import { parseSettings, syncablePreferences, type SyncedSettings } from '@/client/settingsSync';

const PUSH_DEBOUNCE_MS = 500;

/** Applies settings that came from the account to the local atoms (and the display language) */
export function useApplySettings(): (settings: Partial<SyncedSettings>) => void {
  const setTheme = useSetAtom(themeAtom);
  const setCustomThemes = useSetAtom(customThemesAtom);
  const setMessageLayout = useSetAtom(messageLayoutAtom);
  const setMessageLayoutMobile = useSetAtom(messageLayoutMobileAtom);
  const setLanguage = useSetAtom(languageAtom);
  const setPreferences = useSetAtom(preferencesAtom);
  const setKeybinds = useSetAtom(keybindsAtom);
  return useCallback(
    (settings) => {
      if (settings.customThemes) setCustomThemes(settings.customThemes);
      if (settings.theme) setTheme(settings.theme);
      if (settings.messageLayout) setMessageLayout(settings.messageLayout);
      if (settings.messageLayoutMobile) setMessageLayoutMobile(settings.messageLayoutMobile);
      if (settings.language && isSupportedLanguage(settings.language)) {
        setLanguage(settings.language);
        if (i18n.language !== settings.language) void i18n.changeLanguage(settings.language);
      }
      const remotePrefs = settings.preferences;
      if (remotePrefs) setPreferences((prev) => ({ ...prev, ...remotePrefs }));
      if (settings.keybinds) setKeybinds(settings.keybinds);
    },
    [
      setTheme,
      setCustomThemes,
      setMessageLayout,
      setMessageLayoutMobile,
      setLanguage,
      setPreferences,
      setKeybinds,
    ]
  );
}

/**
 * Keeps theme, layout, language, every preference and keybinds in step with what the core has for
 * this device: the account's settings, or the device's own while the sync is turned off (see
 * settingsSync.ts for what is deliberately left out and who can read it).
 */
export function useSettingsSync(client: MatrixClient | null): void {
  const [theme] = useAtom(themeAtom);
  const [customThemes] = useAtom(customThemesAtom);
  const [messageLayout] = useAtom(messageLayoutAtom);
  const [messageLayoutMobile] = useAtom(messageLayoutMobileAtom);
  const [language] = useAtom(languageAtom);
  const [preferences] = useAtom(preferencesAtom);
  const [keybinds] = useAtom(keybindsAtom);
  const syncReady = useSyncReady();
  const applyRemote = useApplySettings();
  const queryClient = useQueryClient();
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  /** The settings as saved, with the ones on their way */
  const savedRef = useRef<Partial<SyncedSettings>>({});
  /** Nothing is saved for this account yet, so the first save sends every setting */
  const isNewRef = useRef(false);
  // Bumped whenever the saved settings change, which re-runs the push below
  const [revision, setRevision] = useState<number | null>(null);

  // Pull: core -> local
  useEffect(() => {
    setRevision(null);
    savedRef.current = {};
    if (!client || !syncReady) return;
    let cancelled = false;
    let syncedLoaded = false;
    let migrated = false;
    let latestMediaPreview: MediaPreviewConfig | null = null;
    const maybeMigrate = () => {
      if (migrated || !syncedLoaded || !latestMediaPreview) return;
      migrated = true;
      if (latestMediaPreview.mediaPreviews !== null || latestMediaPreview.inviteAvatars !== null) {
        return;
      }
      const savedPrefs = savedRef.current.preferences;
      const localPrefs = preferencesRef.current;
      const mediaVisibility = savedPrefs?.mediaVisibility ?? localPrefs.mediaVisibility ?? 'always';
      const inviteAvatars = savedPrefs?.inviteAvatars ?? localPrefs.inviteAvatars ?? true;
      void client
        .settingsSyncEnabled()
        .then((enabled) => {
          if (!enabled || cancelled) return undefined;
          return client.setMediaPreviewConfig(mediaVisibility, inviteAvatars);
        })
        .catch(() => {});
    };
    const subscription = client.watchSyncedSettings(({ settings, saved }) => {
      const before = savedRef.current;
      savedRef.current = parseSettings(settings);
      isNewRef.current = !saved;
      syncedLoaded = true;
      const changed = changedSettings(before, savedRef.current);
      if (Object.keys(changed).length > 0) applyRemote(changed);
      setRevision((r) => (r ?? 0) + 1);
      maybeMigrate();
    });
    const mediaPreviewSub = client.watchMediaPreviewConfig((config) => {
      latestMediaPreview = config;
      const prefsPatch: Partial<SyncedSettings['preferences']> = {};
      if (
        config.mediaPreviews === 'always' ||
        config.mediaPreviews === 'private' ||
        config.mediaPreviews === 'never'
      ) {
        prefsPatch.mediaVisibility = config.mediaPreviews;
      }
      if (config.inviteAvatars !== null) {
        prefsPatch.inviteAvatars = config.inviteAvatars;
      }
      if (Object.keys(prefsPatch).length > 0) {
        applyRemote({ preferences: prefsPatch });
      }
      void queryClient.invalidateQueries({ queryKey: ['room-media-preview-config'] });
      maybeMigrate();
    });
    return () => {
      cancelled = true;
      subscription.cancel();
      mediaPreviewSub.cancel();
    };
  }, [client, syncReady, applyRemote, queryClient]);

  // Push: local -> core, only the keys that changed
  useEffect(() => {
    if (!client || !syncReady || revision === null) return;
    const timer = setTimeout(() => {
      const next: Partial<SyncedSettings> = {
        theme,
        customThemes,
        messageLayout,
        ...(messageLayoutMobile ? { messageLayoutMobile } : {}),
        language,
        preferences: syncablePreferences(preferences),
        keybinds,
      };
      const before = savedRef.current;
      const isNew = isNewRef.current;
      const changes = changedSettings(isNew ? {} : before, next);
      if (Object.keys(changes).length === 0) return;
      const saved = withChanges(before, changes);
      savedRef.current = saved;
      isNewRef.current = false;
      client.updateSyncedSettings(changes).catch(() => {
        // Non-fatal - the local value stays applied and the next change retries
        if (savedRef.current !== saved) return;
        savedRef.current = before;
        isNewRef.current = isNew;
      });
    }, PUSH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    client,
    syncReady,
    revision,
    theme,
    customThemes,
    messageLayout,
    messageLayoutMobile,
    language,
    preferences,
    keybinds,
  ]);
}
