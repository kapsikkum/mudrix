import type { TFunction } from 'i18next';
import type { LiveLocationView } from '@mudrix/core';
import { formatRelativeTime, formatShortDateLabel, formatTime } from '@/util/format';

/** The place on OpenStreetMap; only opened by a click, nothing is loaded from there before */
export function openStreetMapUrl(lat: number, lon: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`;
}

function endTime(until: number, now: number, t: TFunction, locale: string): string {
  const time = formatTime(until, locale);
  const sameDay = new Date(until).toDateString() === new Date(now).toDateString();
  return sameDay ? time : `${formatShortDateLabel(until, t, locale)} ${time}`;
}

/** What a live location says below its title: until when it runs, and how old its place is */
export function liveLocationStatus(
  share: LiveLocationView,
  now: number,
  t: TFunction,
  locale: string
): string[] {
  if (share.ended) return [];
  return [
    t('timeline.liveLocation.until', { time: endTime(share.until, now, t, locale) }),
    share.place
      ? t('timeline.liveLocation.updated', {
          time: formatRelativeTime(share.place.timestamp, t, locale),
        })
      : t('timeline.liveLocation.waiting'),
  ];
}
