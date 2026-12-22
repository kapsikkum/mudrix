import i18n, { type BackendModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '@mudrix/i18n/locales/en.json';
import { STORAGE_KEY_LANGUAGE } from '@/const/storageKeys';
import { detectBrowserLanguage } from '@/i18n/languages';

const STORAGE_KEY = STORAGE_KEY_LANGUAGE;
const savedLang = localStorage.getItem(STORAGE_KEY) ?? detectBrowserLanguage();

// English comes with the app as the fallback; the others are files of their own, so nobody
// downloads the ten languages they don't read.
const LOCALES: Record<string, () => Promise<{ default: object }>> = {
  de: () => import('@mudrix/i18n/locales/de.json'),
  es: () => import('@mudrix/i18n/locales/es.json'),
  fr: () => import('@mudrix/i18n/locales/fr.json'),
  it: () => import('@mudrix/i18n/locales/it.json'),
  pt: () => import('@mudrix/i18n/locales/pt.json'),
  ru: () => import('@mudrix/i18n/locales/ru.json'),
  ja: () => import('@mudrix/i18n/locales/ja.json'),
  tr: () => import('@mudrix/i18n/locales/tr.json'),
  nl: () => import('@mudrix/i18n/locales/nl.json'),
  pl: () => import('@mudrix/i18n/locales/pl.json'),
};

const localeFiles: BackendModule = {
  type: 'backend',
  init: () => {},
  read: (language, _namespace, callback) => {
    const load = LOCALES[language];
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (file) => callback(null, { ...file.default }),
      (error: unknown) => callback(error instanceof Error ? error : String(error), null)
    );
  },
};

const setDocumentLanguage = (language: string) => {
  document.documentElement.lang = language;
};
i18n.on('languageChanged', setDocumentLanguage);

/** The desktop app's tray speaks the same language; it fills in `{name}` and `{count}` itself */
const setTrayLanguage = () => {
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
