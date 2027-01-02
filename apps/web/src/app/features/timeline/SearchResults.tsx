import { useTranslation } from 'react-i18next';
import type { MessageSearch, SearchHit } from '@mudrix/core';
import { highlightQuery } from '@/app/hooks/useSearch';
import { formatShortDateLabel, formatTime } from '@/util/format';
import { formatUserId } from '@/util/matrix';
import { Spinner } from '@/app/components/Spinner';
import { makeSnippet, matchedPart } from './searchSnippet';
import { SearchReach } from './SearchReach';
import * as css from './SearchResults.css';

interface Props {
  query: string;
  found: MessageSearch | null;
  searching: boolean;
  loadingOlder: boolean;
  onLoadMore: () => void;
  onLoadOlder: () => void;
  onJump: (result: SearchHit) => void;
}

/** What a search of the room's messages found, and how far back it reached */
export function SearchResults({
  query,
  found,
  searching,
  loadingOlder,
  onLoadMore,
  onLoadOlder,
  onJump,
}: Props) {
  const { t, i18n } = useTranslation();

  const hits = found?.hits ?? [];
  if (searching && hits.length === 0) {
    return (
      <div className={css.list}>
        <div className={css.status}>
          <Spinner />
        </div>
      </div>
    );
  }

  const reach = found?.reach;
  const busy = searching || loadingOlder;
  return (
    <div className={css.list}>
      {hits.length === 0 && (
        <div className={css.status}>{t('room.header.searchEmpty', { query })}</div>
      )}
      {hits.map((hit) => {
        const senderName = hit.persona?.displayName ?? hit.senderName ?? formatUserId(hit.sender);
        const match = matchedPart(hit.body, query);
        const parts = highlightQuery(makeSnippet(hit.body, match), match);
        return (
          <button key={hit.eventId} type="button" className={css.item} onClick={() => onJump(hit)}>
            <span className={css.itemMeta}>
              <span className={css.itemSender}>{senderName}</span>
              <span className={css.itemTime}>
                {formatShortDateLabel(hit.timestamp, t, i18n.language)}{' '}
                {formatTime(hit.timestamp, i18n.language)}
              </span>
            </span>
            <span className={css.itemBody}>
              {parts.map((part, i) =>
                part.highlighted ? (
                  <mark key={i} className={css.highlight}>
                    {part.text}
                  </mark>
                ) : (
                  <span key={i}>{part.text}</span>
                )
              )}
            </span>
          </button>
        );
      })}
      {found?.more && (
        <button type="button" className={css.loadMore} onClick={onLoadMore} disabled={busy}>
          {busy ? t('common.searching') : t('room.header.loadMoreResults')}
        </button>
      )}
      {reach && <SearchReach reach={reach} inRoom className={css.reach} />}
      {reach && reach.partialRooms > 0 && !found.more && (
        <button type="button" className={css.loadMore} onClick={onLoadOlder} disabled={busy}>
          {busy ? t('search.searchingOlder') : t('search.reach.older')}
        </button>
      )}
    </div>
  );
}
