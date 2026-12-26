import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import { DownloadSimpleIcon } from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { updateAvailableAtom } from '@/app/store/atoms';
import { useUpdateProgress } from '@/app/hooks/useUpdateProgress';
import { barPercent } from './updateProgress';
import * as css from './UpdateButton.css';

export function UpdateButton() {
  const { t } = useTranslation();
  const updateAvailable = useAtomValue(updateAvailableAtom);
  const { percent, ready, linkReady } = useUpdateProgress();
  const downloading = percent !== null && !ready;
  const [installing, setInstalling] = useState(false);
  const busyRef = useRef(false);

  if (!ready && !linkReady && !updateAvailable) return null;

  const handleUpdate = async () => {
    // A download in flight, or an install already started: a second click must not
    // reload the webview mid-download or install twice. (On the web `ready`/`linkReady`
    // never arrive, so the reload below stays the refresh path there.)
    if (busyRef.current || downloading) return;
    if (ready || linkReady) {
      busyRef.current = true;
      setInstalling(true);
      try {
        await window.desktopAPI?.installUpdate?.();
      } catch {
        // The shell puts a failed install back, so this button stays for a retry;
        // there is no room for its message here, but the rejection must not surface.
      } finally {
        busyRef.current = false;
        setInstalling(false);
      }
    } else {
      window.location.reload();
    }
  };

  const label = downloading ? t('update.downloading', { percent }) : t('update.action');

  return (
    <Tooltip placement="bottom" content={label}>
      <button
        type="button"
        className={css.button}
        onClick={() => void handleUpdate()}
        disabled={downloading || installing}
        aria-label={label}
        aria-busy={downloading || installing ? true : undefined}
      >
        {downloading ? (
          <>
            <span className={css.percent}>{percent}%</span>
            <span className={css.bar} style={{ width: `${barPercent(percent)}%` }} aria-hidden />
          </>
        ) : (
          <DownloadSimpleIcon size={18} weight="bold" />
        )}
      </button>
    </Tooltip>
  );
}
