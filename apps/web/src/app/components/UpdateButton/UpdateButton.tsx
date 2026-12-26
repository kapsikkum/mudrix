import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import { DownloadSimpleIcon } from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { updateAvailableAtom } from '@/app/store/atoms';
import { useUpdateProgress } from '@/app/hooks/useUpdateProgress';
import { isTauriDesktop } from '@/util/desktop';
import { barPercent, toolbarClickAction } from './updateProgress';
import * as css from './UpdateButton.css';

export function UpdateButton() {
  const { t } = useTranslation();
  const updateAvailable = useAtomValue(updateAvailableAtom);
  const { percent, ready, linkReady, activity, refreshPending } = useUpdateProgress();
  const desktop = isTauriDesktop();
  const downloading =
    !ready && (activity === 'downloading' || (activity === null && percent !== null));
  const busy = activity !== null;
  const [installing, setInstalling] = useState(false);
  const busyRef = useRef(false);

  // On desktop the shell's own state shows this button: a pending kind, or a download
  // in flight (a Flatpak build has neither, and the web-only available atom must not
  // conjure a reload button there); on the web the atom is the signal.
  if (!ready && !linkReady && activity !== 'downloading' && (desktop || !updateAvailable)) {
    return null;
  }

  const handleUpdate = async () => {
    const action = toolbarClickAction({
      desktop,
      ready,
      linkReady,
      busy: busy || installing,
    });
    // A download or install in flight (any surface), or one already started from here:
    // a second click must not reload mid-download or install twice — the shell lock
    // would reject it as busy anyway.
    if (busyRef.current || action === 'none') return;
    if (action === 'install') {
      busyRef.current = true;
      setInstalling(true);
      try {
        await window.desktopAPI?.installUpdate?.();
        // Success restarts the app; a manual link was reopened by the shell and put
        // back. Reconciling covers failure here just as it does in About.
        await refreshPending();
      } catch {
        // Busy from another surface or a failed install: either way the snapshot below
        // is authoritative — an in-flight install reads busy, a restored pending update
        // reads ready again, so this button stays correct (and retryable) either way.
        await refreshPending();
      } finally {
        busyRef.current = false;
        setInstalling(false);
      }
    } else if (action === 'reconcile') {
      // Desktop with no pending kind (a stale web-only signal): ask the shell instead
      // of reloading the webview. This can only discover a kind, never invent one.
      await refreshPending();
    } else {
      window.location.reload();
    }
  };

  const label = downloading
    ? percent !== null
      ? t('update.downloading', { percent })
      : t('update.downloadingUnknown')
    : t('update.action');

  return (
    <Tooltip placement="bottom" content={label}>
      <button
        type="button"
        className={css.button}
        onClick={() => void handleUpdate()}
        disabled={downloading || installing || busy}
        aria-label={label}
        aria-busy={downloading || installing || busy ? true : undefined}
      >
        {downloading ? (
          <>
            {percent !== null && <span className={css.percent}>{percent}%</span>}
            <span className={css.bar} style={{ width: `${barPercent(percent)}%` }} aria-hidden />
          </>
        ) : (
          <DownloadSimpleIcon size={18} weight="bold" />
        )}
      </button>
    </Tooltip>
  );
}
