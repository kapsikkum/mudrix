import { useEffect, useState } from 'react';
import { MapPinIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { LiveLocationView, RoomTimeline } from '@mudrix/core';
import { useLiveLocations } from '@/app/data';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { formatUserId } from '@/util/matrix';
import { liveLocationStatus, openStreetMapUrl } from './liveLocationText';
import * as css from './LiveLocation.css';

const REFRESH_MS = 30_000;

/** The time now, kept current so the age of a place counts up while it shows */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

function Status({ share }: { share: LiveLocationView }) {
  const { t, i18n } = useTranslation();
  const now = useNow(!share.ended);
  return (
    <span className={css.status}>
      {liveLocationStatus(share, now, t, i18n.language).map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}

function Actions({ share, timeline }: { share: LiveLocationView; timeline: RoomTimeline | null }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [stopping, setStopping] = useState(false);
  const canStop = share.isOwn && !share.ended && timeline !== null;
  if (!share.place && !canStop) return null;

  const stop = async () => {
    setStopping(true);
    try {
      await timeline?.stopLiveLocation();
    } catch (err) {
      toast.error(t('timeline.liveLocation.stopFailed', { error: getErrorMessage(err) }));
      setStopping(false);
    }
  };

  return (
    <span className={css.actions}>
      {share.place && (
        <a
          href={openStreetMapUrl(share.place.latitude, share.place.longitude)}
          target="_blank"
          rel="noopener noreferrer"
          className={css.link}
        >
          {t('timeline.openInOpenStreetMap')}
        </a>
      )}
      {canStop && (
        <button type="button" className={css.stop} disabled={stopping} onClick={() => void stop()}>
          {t('timeline.liveLocation.stop')}
        </button>
      )}
    </span>
  );
}

/** The message of someone sharing where they are for a while */
export function LiveLocationMessage({
  share,
  timeline,
}: {
  share: LiveLocationView;
  timeline: RoomTimeline | null;
}) {
  const { t } = useTranslation();
  return (
    <span className={css.message}>
      <MapPinIcon size={18} weight="fill" className={share.ended ? css.iconEnded : css.icon} />
      <span className={css.details}>
        <span className={share.ended ? css.ended : css.title}>
          {t(share.ended ? 'timeline.liveLocation.ended' : 'timeline.liveLocation.title')}
        </span>
        {!share.ended && <Status share={share} />}
        <Actions share={share} timeline={timeline} />
      </span>
    </span>
  );
}

/** Who shares where they are in the room now: their messages may be far up */
export function LiveLocationBar({ timeline }: { timeline: RoomTimeline | null }) {
  const { t } = useTranslation();
  const shares = useLiveLocations(timeline);
  if (shares.length === 0) return null;
  return (
    <ul className={css.bar} aria-label={t('timeline.liveLocation.title')}>
      {shares.map((share) => (
        <li key={share.eventId} className={css.barRow}>
          <MapPinIcon size={16} weight="fill" className={css.icon} />
          <span className={css.barText}>
            <span className={css.name}>
              {share.isOwn ? t('nav.you') : (share.userName ?? formatUserId(share.userId))}
            </span>
            <Status share={share} />
          </span>
          <Actions share={share} timeline={timeline} />
        </li>
      ))}
    </ul>
  );
}
