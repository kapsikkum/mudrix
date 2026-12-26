import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { LogoHover } from '@/app/components/AppLoading';
import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  GithubLogoIcon,
  DownloadSimpleIcon,
  FileTextIcon,
  QuestionIcon,
  ShieldCheckIcon,
  SparkleIcon,
} from '@phosphor-icons/react';
import { useSetAtom } from 'jotai';
import { getAppsOpenAtom, updateAvailableAtom, whatsNewOpenAtom } from '@/app/store/atoms';
import { isTauriDesktop } from '@/util/desktop';
import { checkForUpdate, type UpdateCheck } from '@/util/versionCheck';
import { displayVersion } from '@/util/versionDisplay';
import { latestWhatsNew } from '@/app/features/whatsNew';
import { useUpdateProgress } from '@/app/hooks/useUpdateProgress';
import { aboutUpdateLabel } from '@/app/components/UpdateButton/updateProgress';
import { useFlatpakUpdate } from '@/app/hooks/useFlatpakUpdate';
import * as css from '../Settings.css';
import { HELP_URL, PRIVACY_URL, SOURCE_URL } from '@/const/links';
import * as heroCss from './About.css';
import { flatpakUpdateView } from './flatpakUpdate';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { downloadLogs } from '@/util/appLog';

const WIZARDCHAT_URL = 'https://gitlab.com/wizardchat/wizardchat-web';

export function About() {
  const { t } = useTranslation();
  // APP_VERSION is injected by Vite define (typed in src/vite-env.d.ts)
  const [version, setVersion] = useState(import.meta.env.APP_VERSION ?? 'unknown');
  const setWhatsNewOpen = useSetAtom(whatsNewOpenAtom);
  const setGetAppsOpen = useSetAtom(getAppsOpenAtom);
  const hasWhatsNew = !!latestWhatsNew('en');
  const toast = useToast();
  // The desktop app keeps a log file to open; the web app's logs are downloaded
  const openLogFolder = window.desktopAPI?.openLogFolder;
  const openLogs = () => {
    if (!openLogFolder) {
      void downloadLogs();
      return;
    }
    void openLogFolder().catch((error: unknown) =>
      toast.error(t('settings.about.logsOpenFailed', { error: getErrorMessage(error) }))
    );
  };
  const setUpdateAvailable = useSetAtom(updateAvailableAtom);
  const [updateCheck, setUpdateCheck] = useState<UpdateCheck | 'checking' | null>(null);
  const [updateMode, setUpdateMode] = useState<'flatpak' | 'selfManaged' | 'manual' | null>(null);
  const managedByFlatpak = updateMode === 'flatpak';
  const { state: flatpakState, install: installFlatpak } = useFlatpakUpdate(managedByFlatpak);
  const flatpakView = flatpakUpdateView(flatpakState);
  const { percent: downloadPercent, ready: updateReady } = useUpdateProgress();
  const checking = updateCheck === 'checking';
  const updateLabel = aboutUpdateLabel({
    checking,
    upToDate: updateCheck === 'upToDate',
    percent: downloadPercent,
    ready: updateReady,
  });

  const [prereleases, setPrereleases] = useState(
    () => localStorage.getItem('mudrix.updates.prereleases') === '1'
  );
  const togglePrereleases = (on: boolean) => {
    setPrereleases(on);
    localStorage.setItem('mudrix.updates.prereleases', on ? '1' : '0');
  };

  const handleCheck = async () => {
    setUpdateCheck('checking');
    let result: UpdateCheck;
    if (isTauriDesktop() && window.desktopAPI?.checkForUpdate) {
      try {
        const outcome = await window.desktopAPI.checkForUpdate(prereleases);
        result = outcome.status === 'upToDate' ? 'upToDate' : 'available';
      } catch {
        result = 'error';
      }
    } else {
      result = await checkForUpdate();
    }
    if (result === 'available') setUpdateAvailable(true);
    setUpdateCheck(result);
  };

  // "You're up to date" replaces the button's label for a few seconds, then it goes back.
  useEffect(() => {
    if (updateCheck !== 'upToDate') return undefined;
    const timer = window.setTimeout(() => setUpdateCheck(null), 4000);
    return () => window.clearTimeout(timer);
  }, [updateCheck]);

  useEffect(() => {
    window.desktopAPI?.getAppVersion?.().then((v) => v && setVersion(v));
    window.desktopAPI?.updateMode?.().then(setUpdateMode, () => setUpdateMode(null));
  }, []);

  return (
    <div>
      <h2 className={css.panelTitle}>{t('settings.about.title')}</h2>

      <div className={heroCss.hero}>
        <LogoHover size={64} />
        <div className={heroCss.heroInfo}>
          <div className={heroCss.nameRow}>
            <span className={heroCss.appName}>Mudrix</span>
            <span className={heroCss.versionTag}>v{displayVersion(version)}</span>
          </div>
          <div className={heroCss.heroActions}>
            {!managedByFlatpak &&
              !import.meta.env.DEV &&
              (!isTauriDesktop() || !!window.desktopAPI?.checkForUpdate) && (
                <button
                  type="button"
                  className={heroCss.downloadBtn}
                  onClick={() => void handleCheck()}
                  disabled={checking}
                  aria-busy={updateLabel === 'downloading' ? true : undefined}
                >
                  {updateLabel === 'upToDate' ? (
                    <>
                      <CheckCircleIcon size={16} />
                      {t('update.upToDate')}
                    </>
                  ) : (
                    <>
                      <ArrowClockwiseIcon
                        size={16}
                        className={
                          updateLabel === 'checking' || updateLabel === 'downloading'
                            ? heroCss.spinning
                            : undefined
                        }
                      />
                      {updateLabel === 'downloading'
                        ? t('update.downloading', { percent: downloadPercent })
                        : updateLabel === 'checking'
                          ? t('update.checking')
                          : t('update.checkNow')}
                    </>
                  )}
                </button>
              )}
            {managedByFlatpak && flatpakView.button === 'updateNow' && (
              <button type="button" className={heroCss.downloadBtn} onClick={installFlatpak}>
                <DownloadSimpleIcon size={16} />
                {t('update.flatpakUpdateNow')}
              </button>
            )}
            {managedByFlatpak && flatpakView.button === 'installing' && (
              <button type="button" className={heroCss.downloadBtn} disabled aria-busy>
                <ArrowClockwiseIcon size={16} className={heroCss.spinning} />
                {flatpakView.percent === null
                  ? t('update.flatpakInstallingUnknown')
                  : t('update.flatpakInstalling', { percent: flatpakView.percent })}
              </button>
            )}
            <button
              type="button"
              className={heroCss.sourceBtn}
              onClick={() => setGetAppsOpen(true)}
            >
              <DownloadSimpleIcon size={16} />
              {t('getApps.title')}
            </button>
            <a
              href={HELP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={heroCss.sourceBtn}
            >
              <QuestionIcon size={16} />
              {t('titleBar.help')}
            </a>
            <a
              href={SOURCE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={heroCss.sourceBtn}
            >
              <GithubLogoIcon size={16} />
              {t('settings.about.viewSourceOnGitHub')}
            </a>
            {hasWhatsNew && (
              <button
                type="button"
                className={heroCss.sourceBtn}
                onClick={() => setWhatsNewOpen(true)}
              >
                <SparkleIcon size={16} />
                {t('whatsNew.title')}
              </button>
            )}
            <button type="button" className={heroCss.sourceBtn} onClick={openLogs}>
              <FileTextIcon size={16} />
              {openLogFolder ? t('settings.about.openLogs') : t('settings.about.downloadLogs')}
            </button>
            <a
              href={PRIVACY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={heroCss.sourceBtn}
            >
              <ShieldCheckIcon size={16} />
              {t('settings.about.privacyPolicy')}
            </a>
          </div>
          {managedByFlatpak && (
            <span
              className={heroCss.updateStatus}
              role="status"
              data-error={flatpakView.message === 'failed' ? 'true' : undefined}
            >
              {flatpakView.message === 'available'
                ? t('update.flatpakAvailable')
                : flatpakView.message === 'installed'
                  ? t('update.flatpakInstalled')
                  : flatpakView.message === 'failed'
                    ? t('update.flatpakFailed')
                    : t('update.flatpakManaged')}
            </span>
          )}
          {!managedByFlatpak && !import.meta.env.DEV && isTauriDesktop() && (
            <label className={heroCss.prereleaseRow}>
              <input
                type="checkbox"
                checked={prereleases}
                onChange={(e) => togglePrereleases(e.target.checked)}
              />
              {t('update.includePrereleases')}
            </label>
          )}
          {!import.meta.env.DEV && (updateCheck === 'error' || updateCheck === 'available') && (
            <span
              className={heroCss.updateStatus}
              role="status"
              data-error={updateCheck === 'error' ? 'true' : undefined}
            >
              {updateCheck === 'error' ? t('update.checkFailed') : t('update.available')}
            </span>
          )}
        </div>
      </div>

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.about.credits')}</h3>
        <p className={heroCss.credit}>
          <Trans
            i18nKey="settings.about.forkOf"
            values={{ upstream: 'WizardChat' }}
            components={{
              wizardLink: (
                // eslint-disable-next-line jsx-a11y/anchor-has-content
                <a
                  href={WIZARDCHAT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={css.externalLink}
                />
              ),
            }}
          />
        </p>
        <p className={heroCss.credit}>
          <Trans
            i18nKey="settings.about.matrixSdk"
            components={{
              sdkLink: (
                // eslint-disable-next-line jsx-a11y/anchor-has-content
                <a
                  href="https://github.com/matrix-org/matrix-rust-sdk"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={css.externalLink}
                />
              ),
            }}
          />
        </p>
        <p className={heroCss.credit}>
          <Trans
            i18nKey="settings.about.phosphorIcons"
            components={{
              phosphorLink: (
                // eslint-disable-next-line jsx-a11y/anchor-has-content
                <a
                  href="https://phosphoricons.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={css.externalLink}
                />
              ),
            }}
          />
        </p>
        <p className={heroCss.credit}>
          <Trans
            i18nKey="settings.about.rnnoise"
            values={{ name: 'RNNoise', port: 'nnnoiseless' }}
            components={{
              rnnoiseLink: (
                // eslint-disable-next-line jsx-a11y/anchor-has-content
                <a
                  href="https://github.com/xiph/rnnoise"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={css.externalLink}
                />
              ),
            }}
          />
        </p>
        <p className={heroCss.credit}>
          <Trans
            i18nKey="settings.about.elementCall"
            components={{
              elementCallLink: (
                // eslint-disable-next-line jsx-a11y/anchor-has-content
                <a
                  href="https://github.com/element-hq/element-call"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={css.externalLink}
                />
              ),
            }}
          />
        </p>
      </div>
    </div>
  );
}
