import { useCallback, useEffect, useRef, useState } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import {
  themeAtom,
  customThemesAtom,
  messageLayoutAtom,
  messageLayoutMobileAtom,
  languageAtom,
  preferencesAtom,
  keybindsAtom,
} from '@/app/store/atoms';
import { watchAccountData } from '@/app/data/accountData';
import { useSyncReady } from '@/app/hooks/useSync';
import i18n from '@/i18n';
import { isSupportedLanguage } from '@/i18n/languages';
import {
  SETTINGS_READ_TYPES,
  SETTINGS_WRITE_TYPES,
  OwnSaves,
  changedSettings,
  hasMudrixSettings,
  mergeSettingsForWrite,
  readSettings,
  settingsEqual,
  syncablePreferences,
  type SettingsContents,
  type SyncedSettings,
} from '@/client/settingsSync';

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

/** What the account has stored in each settings event, as the core has it now */
export async function loadSettingsContents(client: MatrixClient): Promise<SettingsContents> {
  const entries = await Promise.all(
    SETTINGS_READ_TYPES.map(
      async (type) => [type, await client.cachedAccountData(type).catch(() => null)] as const
    )
  );
  return Object.fromEntries(entries);
}

/**
 * Mirrors theme, layout, language, every preference and keybinds to private account data (see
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
  const contentsRef = useRef<SettingsContents>({});
  const ownSavesRef = useRef(new OwnSaves());
  // Bumped whenever the account's settings change, which re-runs the push below
  const [revision, setRevision] = useState<number | null>(null);

  // Pull: server -> local, live via account data
  useEffect(() => {
    setRevision(null);
    contentsRef.current = {};
    ownSavesRef.current = new OwnSaves();
    if (!client || !syncReady) return;
    let cancelled = false;
    const receive = (contents: SettingsContents) => {
      const before = readSettings(contentsRef.current);
      contentsRef.current = contents;
      const changed = changedSettings(before, readSettings(contents));
      if (Object.keys(changed).length > 0) applyRemote(changed);
    };
    const subscriptions = SETTINGS_READ_TYPES.map((type) =>
      watchAccountData(client, type, (content) => {
        if (cancelled || ownSavesRef.current.isOutdated(type, content)) return;
        receive({ ...contentsRef.current, [type]: content });
        setRevision((r) => (r ?? 0) + 1);
      })
    );
    void loadSettingsContents(client).then((initial) => {
      if (cancelled) return;
      receive({ ...initial, ...contentsRef.current });
      setRevision((r) => r ?? 0);
    });
    return () => {
      cancelled = true;
      subscriptions.forEach((subscription) => subscription.cancel());
    };
  }, [client, syncReady, applyRemote]);

  // Push: local -> server, only the keys that changed
  useEffect(() => {
    if (!client || !syncReady || revision === null) return;
    const timer = setTimeout(() => {
      const contents = contentsRef.current;
      const next: Partial<SyncedSettings> = {
        theme,
        customThemes,
        messageLayout,
        ...(messageLayoutMobile ? { messageLayoutMobile } : {}),
        language,
        preferences: syncablePreferences(preferences),
        keybinds,
      };
      const current = readSettings(contents);
      // Until the first save there is no Mudrix event, only (maybe) the upstream base's copy to carry over.
      const hasSaved = hasMudrixSettings(contents);
      if (hasSaved && settingsEqual(next, current)) return;
      // Under the current name and the one earlier versions read, so devices not updated yet
      // keep following the account.
      const saves = SETTINGS_WRITE_TYPES.map((type) => ({
        type,
        content: mergeSettingsForWrite(contents, type, next, current, !hasSaved),
      }));
      // Counts as stored right away: the copies come back one after the other, and the first one
      // alone would look like the account still had the old settings.
      const ownSaves = ownSavesRef.current;
      contentsRef.current = {
        ...contents,
        ...Object.fromEntries(saves.map(({ type, content }) => [type, content])),
      };
      for (const { type, content } of saves) {
        ownSaves.add(type, content);
        client.setAccountData(type, content as never).catch(() => {
          // Non-fatal - the local value stays applied and the next change retries
          ownSaves.remove(type, content);
          if (contentsRef.current[type] === content)
            contentsRef.current = { ...contentsRef.current, [type]: contents[type] };
        });
      }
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
