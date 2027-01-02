import { useTranslation } from 'react-i18next';
import type { SearchReach as Reach } from '@mudrix/core';

/** What a message search could not look at, one line each; nothing if it covered everything */
export function SearchReach({
  reach,
  inRoom,
  className,
}: {
  reach: Reach;
  inRoom: boolean;
  className: string;
}) {
  const { t, i18n } = useTranslation();
  const lines: string[] = [];
  if (reach.serverFailed) lines.push(t('search.reach.serverFailed'));
  if (reach.partialRooms > 0) {
    const older =
      reach.since === null
        ? t('search.reach.unknown')
        : t('search.reach.since', {
            date: new Date(reach.since).toLocaleString(i18n.language, {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
          });
    lines.push(inRoom ? older : `${older} ${t('search.reach.inRoom')}`);
  }
  if (reach.undecryptable > 0) {
    lines.push(t('search.reach.undecryptable', { count: reach.undecryptable }));
  }
  if (lines.length === 0) return null;
  return (
    <div className={className} role="status">
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </div>
  );
}
