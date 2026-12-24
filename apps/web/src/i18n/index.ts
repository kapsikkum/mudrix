import i18n, { type BackendModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '@mudrix/i18n/locales/en.json';
import { STORAGE_KEY_LANGUAGE, STORAGE_KEY_MIRROR_RTL } from '@/const/storageKeys';
import { LOCALE_LOADERS, detectBrowserLanguage } from '@/i18n/languages';
import { isSharePickerWindow } from '@/bridge/sharePicker';

const STORAGE_KEY = STORAGE_KEY_LANGUAGE;
const savedLang = localStorage.getItem(STORAGE_KEY) ?? detectBrowserLanguage();

// English comes with the app as the fallback; the others are files of their own, so nobody
// downloads the languages they don't read.
const localeFiles: BackendModule = {
  type: 'backend',
  init: () => {},
  read: (language, _namespace, callback) => {
    const load = LOCALE_LOADERS[language];
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (strings) => callback(null, { ...strings }),
      (error: unknown) => callback(error instanceof Error ? error : String(error), null)
    );
  },
};

// i18n.dir() goes by the language code, so the page turns right-to-left before the strings load.
// Someone who reads a right-to-left language can keep the left-to-right layout.
export const applyDocumentDirection = (language: string = i18n.language) => {
  const mirror = localStorage.getItem(STORAGE_KEY_MIRROR_RTL) !== 'false';
  document.documentElement.lang = language;
  document.documentElement.dir = mirror ? i18n.dir(language) : 'ltr';
};
i18n.on('languageChanged', applyDocumentDirection);

/**
 * The desktop app's tray speaks the same language; it fills in `{name}` and `{count}` itself. Only
 * the main window sets it, not the share picker window.
 */
const setTrayLanguage = () => {
  if (isSharePickerWindow) return;
  const { t } = i18n;
  window.desktopAPI?.setTrayLabels?.({
    open: t('tray.open', { name: '{name}' }),
    mute: t('tray.mute'),
    quit: t('tray.quit', { name: '{name}' }),
    unread: t('tray.unread', { number: '{count}' }),
    mentions: t('tray.mentions', { number: '{count}' }),
  });
};
i18n.on('languageChanged', setTrayLanguage);

/** Settles once the texts are there (or their file failed to load and English stands in). */
export const i18nReady: Promise<unknown> = i18n
  .use(localeFiles)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en } },
    partialBundledLanguages: true,
    lng: savedLang,
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
    react: { useSuspense: false },
  })
  .catch((error: unknown) => console.warn('[i18n] could not start', error));

export { STORAGE_KEY };
export default i18n;
