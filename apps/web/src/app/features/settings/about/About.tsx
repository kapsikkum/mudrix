import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { LogoHover } from '@/app/components/AppLoading';
import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  GithubLogoIcon,
  DevicesIcon,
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
import {
  aboutCheckResult,
  aboutUpdateLabel,
  isUpdateBusyError,
} from '@/app/components/UpdateButton/updateProgress';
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
  const {
    percent: downloadPercent,
    ready: updateReady,
    activity: updateActivity,
    refreshPending,
  } = useUpdateProgress();
  const [installing, setInstalling] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const {
    state: flatpakState,
    check: checkFlatpak,
    install: installFlatpak,
  } = useFlatpakUpdate(managedByFlatpak);
  const flatpakView = flatpakUpdateView(flatpakState?.update ?? null);
  const checking = updateCheck === 'checking';
  // The web analogue of a downloaded installer: this visit's own check completed and found a
  // newer deployed version. Its click only reloads. Never set on desktop, where `ready`
  // (a downloaded, verified installer) is the only way to "Update now" — a release link
  // (`linkReady`, manual platforms) and Flatpak never qualify; `aboutUpdateLabel` re-guards.
  const webRefreshReady = !isTauriDesktop() && updateCheck === 'available';
  const updateLabel = aboutUpdateLabel({
    checking,
    upToDate: updateCheck === 'upToDate',
    percent: downloadPercent,
    ready: updateReady,
    mode: updateMode,
    installing,
    activity: updateActivity,
    webRefreshReady,
  });

  const [prereleases, setPrereleases] = useState(
    () => localStorage.getItem('mudrix.updates.prereleases') === '1'
  );
  const togglePrereleases = (on: boolean) => {
    setPrereleases(on);
    localStorage.setItem('mudrix.updates.prereleases', on ? '1' : '0');
    // The shell's background poll cannot read localStorage: it reads its own persisted
    // setting, so the checkbox writes both.
    if (isTauriDesktop()) {
      void window.desktopAPI?.setSettings?.({ includePrereleases: on })?.catch(() => {});
    }
  };
  // Seed the checkbox (and the shell setting) once: the shell setting wins, with a
  // pre-existing localStorage opt-in migrated into it for users from before it existed.
  useEffect(() => {
    if (!isTauriDesktop()) return;
    void window.desktopAPI
      ?.getSettings?.()
      .then((settings) => {
        if (!settings) return;
        if (settings.includePrereleases) {
          setPrereleases(true);
        } else if (localStorage.getItem('mudrix.updates.prereleases') === '1') {
          setPrereleases(true);
          void window.desktopAPI?.setSettings?.({ includePrereleases: true })?.catch(() => {});
        }
      })
      .catch(() => {});
  }, []);

  const handleCheck = async () => {
    // One flight at a time, whatever the click source: the shell is single-flight too,
    // but a second click here must not even get that far.
    if (busyRef.current) return;
    busyRef.current = true;
    setInstallFailed(false);
    setUpdateCheck('checking');
    // `busy` stays internal: the shell operation lock is held elsewhere (a background
    // check/download, an install from the toolbar), so this click learned nothing — it
    // must not set the available atom or show the available note. The snapshot below
    // (and the activity events) relabel the button to whatever is actually running.
    let result: UpdateCheck | 'busy';
    if (isTauriDesktop() && window.desktopAPI?.checkForUpdate) {
      try {
        const outcome = await window.desktopAPI.checkForUpdate(prereleases);
        result = aboutCheckResult(outcome.status);
      } catch {
        result = 'error';
      }
    } else {
      result = await checkForUpdate();
    }
    // The outcome and the `update-state` events race, and `ready` above does not say
    // which kind waits. Ask the shell: an installer turns the button into "Update now", a
    // release link or a still-running background download does not. On the web there is no
    // shell to ask, and `refreshPending` leaves the state alone.
    await refreshPending();
    busyRef.current = false;
    if (!mountedRef.current) return;
    if (result === 'busy') {
      setUpdateCheck(null);
      return;
    }
    if (result === 'available') setUpdateAvailable(true);
    setUpdateCheck(result);
  };

  const handleFlatpakCheck = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setUpdateCheck('checking');
    // An update it finds shows through the Flatpak state, so only the other outcomes stay here
    let result: UpdateCheck | null;
    try {
      result = (await checkFlatpak()) === 'upToDate' ? 'upToDate' : null;
    } catch {
      result = 'error';
    }
    busyRef.current = false;
    if (mountedRef.current) setUpdateCheck(result);
  };

  const handleInstall = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setInstalling(true);
    setInstallFailed(false);
    try {
      if (!isTauriDesktop()) {
        // Web "Update now": a completed check, an explicit click, then a reload. Nothing
        // downloads or installs behind the user's back.
        window.location.reload();
        return;
      }
      await window.desktopAPI?.installUpdate?.();
      // Success restarts the app (the click that got here is consumed); where the shell
      // only opened a release link this is not reached for About, whose `ready` excludes it.
      await refreshPending();
    } catch (error) {
      // Two different rejections: the shell busy error means another surface already
      // holds the operation (its install is running; the activity events will relabel
      // this button) — not a failure of this click. Anything else is a failed install:
      // the shell keeps the downloaded update for a retry, so reconcile and show the
      // failure note next to the still-offered "Update now".
      await refreshPending();
      if (mountedRef.current && !isUpdateBusyError(error)) setInstallFailed(true);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setInstalling(false);
    }
  };

  const handleUpdateButton = async () => {
    if (
      busyRef.current ||
      updateLabel === 'downloading' ||
      updateLabel === 'checking' ||
      updateLabel === 'installing'
    ) {
      return;
    }
    if (updateLabel === 'updateNow') await handleInstall();
    else await handleCheck();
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
                  onClick={() => void handleUpdateButton()}
                  disabled={
                    checking ||
                    installing ||
                    updateLabel === 'downloading' ||
                    updateLabel === 'checking' ||
                    updateLabel === 'installing'
                  }
                  aria-busy={
                    checking ||
                    installing ||
                    updateLabel === 'downloading' ||
                    updateLabel === 'checking' ||
                    updateLabel === 'installing'
                      ? true
                      : undefined
                  }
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
                          updateLabel === 'checking' ||
                          updateLabel === 'downloading' ||
                          updateLabel === 'installing'
                            ? heroCss.spinning
                            : undefined
                        }
                      />
                      {updateLabel === 'downloading'
                        ? downloadPercent !== null
                          ? t('update.downloading', { percent: downloadPercent })
                          : t('update.downloadingUnknown')
                        : updateLabel === 'checking'
                          ? t('update.checking')
                          : updateLabel === 'installing'
                            ? t('update.installing')
                            : updateLabel === 'updateNow'
                              ? t('update.updateNow')
                              : t('update.checkNow')}
                    </>
                  )}
                </button>
              )}
            {managedByFlatpak && flatpakView.button === 'check' && (
              <button
                type="button"
                className={heroCss.downloadBtn}
                onClick={() => void handleFlatpakCheck()}
                disabled={checking}
                aria-busy={checking || undefined}
              >
                {updateCheck === 'upToDate' ? (
                  <CheckCircleIcon size={16} />
                ) : (
                  <ArrowClockwiseIcon
                    size={16}
                    className={checking ? heroCss.spinning : undefined}
                  />
                )}
                {checking
                  ? t('update.checking')
                  : updateCheck === 'upToDate'
                    ? t('update.upToDate')
                    : t('update.checkNow')}
              </button>
            )}
            {managedByFlatpak && flatpakView.button === 'updateNow' && (
              <button
                type="button"
                className={heroCss.downloadBtn}
                onClick={() => void installFlatpak()}
              >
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
            {!isTauriDesktop() && (
              <button
                type="button"
                className={heroCss.sourceBtn}
                onClick={() => setGetAppsOpen(true)}
              >
                <DownloadSimpleIcon size={16} />
                {t('getApps.title')}
              </button>
            )}
          </div>
          {managedByFlatpak && flatpakView.message && (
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
          {!import.meta.env.DEV &&
            (installFailed || updateCheck === 'error' || updateCheck === 'available') && (
              <span
                className={heroCss.updateStatus}
                role="status"
                data-error={installFailed || updateCheck === 'error' ? 'true' : undefined}
              >
                {installFailed
                  ? t('update.installFailed')
                  : updateCheck === 'error'
                    ? t('update.checkFailed')
                    : t('update.available')}
              </span>
            )}
        </div>
      </div>

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.about.support')}</h3>
        <div className={heroCss.linkRow}>
          <a
            href={HELP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={heroCss.sourceBtn}
          >
            <QuestionIcon size={16} />
            {t('titleBar.help')}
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
          <a
            href={SOURCE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={heroCss.sourceBtn}
          >
            <GithubLogoIcon size={16} />
            {t('settings.about.viewSourceOnGitHub')}
          </a>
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
      </div>

      {isTauriDesktop() && (
        <div className={css.section}>
          <h3 className={css.sectionTitle}>{t('settings.about.apps')}</h3>
          <div className={heroCss.linkRow}>
            <button
              type="button"
              className={heroCss.sourceBtn}
              onClick={() => setGetAppsOpen(true)}
            >
              <DevicesIcon size={16} />
              {t('getApps.otherDevices')}
            </button>
          </div>
        </div>
      )}

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.about.diagnostics')}</h3>
        <div className={heroCss.linkRow}>
          <button type="button" className={heroCss.sourceBtn} onClick={openLogs}>
            <FileTextIcon size={16} />
            {openLogFolder ? t('settings.about.openLogs') : t('settings.about.downloadLogs')}
          </button>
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
