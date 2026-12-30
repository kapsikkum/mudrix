import { useCallback, useEffect, useState } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  CheckCircleIcon,
  DownloadSimpleIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { IconButton } from '@/app/components/Button';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { formatFileSize } from '@/util/format';
import { downloadsAtom, type DownloadItem } from './downloads';
import * as css from './DownloadTray.css';

/** A finished file stays this long, and a failed one until it is closed. */
const DONE_MS = 8_000;

function DownloadRow({ item, onDismiss }: { item: DownloadItem; onDismiss: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { name, state, received, total, path } = item;
  const reveal = path ? window.desktopAPI?.revealFile : undefined;
  // More can arrive than the event said; never show over 100%
  const percent = total ? Math.min(100, Math.floor((received / total) * 100)) : null;
  // Everything is here and it is being decrypted or written
  const finishing = percent === 100;

  const showInFolder = () => {
    if (!reveal || !path) return;
    reveal(path).catch((err) =>
      toast.error(t('downloads.showInFolderFailed', { error: getErrorMessage(err) }))
    );
  };

  return (
    <li className={css.row}>
      <span className={css.icon[state]}>
        {state === 'done' ? (
          <CheckCircleIcon size={22} weight="fill" />
        ) : state === 'failed' ? (
          <WarningCircleIcon size={22} weight="fill" />
        ) : (
          <DownloadSimpleIcon size={22} />
        )}
      </span>
      <div className={css.body}>
        <span className={css.name} title={name}>
          {name}
        </span>
        {state === 'running' && (
          <>
            <div
              className={css.track}
              role="progressbar"
              aria-label={name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
            >
              {percent !== null && !finishing ? (
                <div className={css.fill} style={{ width: `${percent}%` }} />
              ) : (
                <div className={css.fillUnknown} />
              )}
            </div>
            <span className={css.detail}>
              {finishing
                ? t('mediaLightbox.savingAll')
                : total
                  ? t('downloads.progress', {
                      received: formatFileSize(received),
                      total: formatFileSize(total),
                    })
                  : received > 0
                    ? formatFileSize(received)
                    : t('downloads.starting')}
            </span>
          </>
        )}
        {state === 'done' && (
          <span className={css.detail}>
            {t('downloads.saved')}
            {reveal && (
              <button type="button" className={css.link} onClick={showInFolder}>
                {t('timeline.showInFolder')}
              </button>
            )}
          </span>
        )}
        {state === 'failed' && (
          <span className={css.detail}>
            <span role="alert">
              {t('timeline.saveMediaFailed', { error: getErrorMessage(item.error) })}
            </span>
            <button type="button" className={css.link} onClick={item.retry}>
              {t('common.retry')}
            </button>
          </span>
        )}
      </div>
      <IconButton
        size="sm"
        onClick={state === 'running' ? item.cancel : onDismiss}
        aria-label={state === 'running' ? t('timeline.video.cancelDownload') : t('common.close')}
      >
        <XIcon size={14} weight="bold" />
      </IconButton>
    </li>
  );
}

/** The files being saved, with their progress, and where they went. Empty when there are none. */
export function DownloadTray() {
  const { t } = useTranslation();
  const [items, setItems] = useAtom(downloadsAtom);
  const [held, setHeld] = useState(false);

  const dismiss = useCallback(
    (ids: string[]) => setItems((prev) => prev.filter((item) => !ids.includes(item.id))),
    [setItems]
  );

  const busy = items.some((item) => item.state === 'running');
  const doneIds = items
    .filter((item) => item.state === 'done')
    .map((item) => item.id)
    .join(' ');

  // Finished files leave together once nothing is running, so the list doesn't shift about while
  // someone reaches for a button in it.
  useEffect(() => {
    if (busy || held || !doneIds) return undefined;
    const timer = setTimeout(() => dismiss(doneIds.split(' ')), DONE_MS);
    return () => clearTimeout(timer);
  }, [busy, held, doneIds, dismiss]);

  // The pointer can't leave a list that is gone.
  const empty = items.length === 0;
  useEffect(() => {
    if (empty) setHeld(false);
  }, [empty]);

  if (empty) return null;
  return (
    <ul
      className={css.tray}
      aria-label={t('downloads.title')}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {items.map((item) => (
        <DownloadRow key={item.id} item={item} onDismiss={() => dismiss([item.id])} />
      ))}
    </ul>
  );
}
