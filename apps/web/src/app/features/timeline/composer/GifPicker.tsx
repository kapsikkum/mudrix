import {
  Fragment,
  useState,
  useEffect,
  useRef,
  useCallback,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue, useSetAtom } from 'jotai';
import {
  XIcon,
  SpinnerGapIcon,
  StarIcon,
  LinkSimpleIcon,
  CopyIcon,
  TrendUpIcon,
  HandWavingIcon,
  SmileyIcon,
  HeartIcon,
  CakeIcon,
  HandsPrayingIcon,
  ConfettiIcon,
  ThumbsUpIcon,
  ThumbsDownIcon,
  SunIcon,
  MoonIcon,
  SmileySadIcon,
  SmileyXEyesIcon,
  HandsClappingIcon,
  HandHeartIcon,
  SmileyNervousIcon,
  SmileyMehIcon,
  type Icon,
} from '@phosphor-icons/react';
import type { MediaSource, MudrixClient as MatrixClient } from '@mudrix/core';
import { useRoom } from '@/app/data';
import { useToast } from '@/app/hooks/useToast';
import { Tooltip } from '@/app/components/Tooltip';
import { useCoarsePointer } from '@/app/hooks/useCoarsePointer';
import { useOutsideDismiss, usePickerDrawer } from '@/app/hooks/usePickerShell';
import { gifProviderAtom } from '@/app/store/atoms';
import { useContextMenu } from '@/app/hooks/useContextMenu';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';
import { type ReplyTarget } from './sendMessageContent';
import { sendGif } from './sendGif';
import { useComposerTimeline } from './composerTimeline';
import { GIF_FAVOURITES_CAP, useGifFavourites } from '@/app/hooks/useGifFavourites';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';
import { useMediaUrl } from '@/core/media';
import { readRecentGifs, withRecentGif, writeRecentGifs } from './gifRecent';
import { favouriteGifItem, gifShareLink } from './gifFavourites';
import {
  GIF_PROVIDER_IDS,
  GifNotConfiguredError,
  GifRateLimitedError,
  getGifProvider,
  isGifProviderConfigured,
  isAbortError,
  parseGifProviderId,
  type GifItem,
  type GifProviderId,
} from './gifProviders';
import { GIF_CATEGORIES, gifCategoryTerm, type GifCategoryId } from './gifCategories';
import * as css from './GifPicker.css';

const CATEGORY_ICONS: Record<GifCategoryId, Icon> = {
  hello: HandWavingIcon,
  lol: SmileyIcon,
  love: HeartIcon,
  birthday: CakeIcon,
  thanks: HandsPrayingIcon,
  excited: ConfettiIcon,
  yes: ThumbsUpIcon,
  no: ThumbsDownIcon,
  goodMorning: SunIcon,
  goodNight: MoonIcon,
  sad: SmileySadIcon,
  facepalm: SmileyXEyesIcon,
  applause: HandsClappingIcon,
  hug: HandHeartIcon,
  sorry: SmileyNervousIcon,
  shrug: SmileyMehIcon,
};

type FeedError = 'rateLimited' | 'failed' | 'notConfigured' | null;

function toFeedError(err: unknown): FeedError {
  if (err instanceof GifRateLimitedError) return 'rateLimited';
  if (err instanceof GifNotConfiguredError) return 'notConfigured';
  return 'failed';
}

type Tab = GifProviderId | 'favourites' | 'recent';

interface Feed {
  query: string;
  /** The category browsed while nothing is typed; null shows trending. */
  category: GifCategoryId | null;
  /** Query the current items were loaded for. */
  loadedSig: string | null;
  items: GifItem[];
  nextCursor: number | null;
  loading: boolean;
  error: FeedError;
}

const EMPTY_FEED: Feed = {
  query: '',
  category: null,
  loadedSig: null,
  items: [],
  nextCursor: null,
  loading: false,
  error: null,
};

function isProviderTab(tab: Tab): tab is GifProviderId {
  return tab === 'giphy' || tab === 'klipy';
}

/** A saved GIF is only its URL; which service it came from follows from the host. */

interface Props {
  client: MatrixClient;
  roomId: string;
  threadId?: string | null;
  naked?: boolean;
  onClose: () => void;
  onStatusChange?: (sending: boolean) => void;
  replyTo?: ReplyTarget | null;
  onReplySent?: () => void;
  onInsertLink: (url: string) => void;
}

/** An mxc GIF from a favourite that is encrypted on the homeserver; needs its file descriptor to decrypt. */
function EncryptedGifThumb({
  client,
  file,
  className,
  onLoad,
}: {
  client: MatrixClient;
  file: unknown;
  className?: string;
  onLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
}) {
  const src = useMediaUrl(client, { file } as MediaSource, { mimetype: 'image/gif' });
  return <img className={className} src={src ?? undefined} alt="" loading="lazy" onLoad={onLoad} />;
}

export function GifPicker({
  client,
  roomId,
  threadId,
  naked,
  onClose,
  onStatusChange,
  replyTo,
  onReplySent,
  onInsertLink,
}: Props) {
  const { t } = useTranslation();
  const { openContextMenu } = useContextMenu();
  const coarse = useCoarsePointer();
  const providerPref = useAtomValue(gifProviderAtom);
  const setProviderPref = useSetAtom(gifProviderAtom);
  // A provider is disabled when no API key was embedded in this build.
  const providerDisabled = useCallback((id: GifProviderId) => !isGifProviderConfigured(id), []);

  const [tab, setTab] = useState<Tab>(() => parseGifProviderId(providerPref));
  const [feeds, setFeeds] = useState<Record<GifProviderId, Feed>>({
    giphy: EMPTY_FEED,
    klipy: EMPTY_FEED,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const { favourites, files, toggleFavourite } = useGifFavourites(client);
  const [recent, setRecent] = useState(() => readRecentGifs());
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const wrapRef = useRef<HTMLDivElement>(null);
  usePickerDrawer(wrapRef, onClose, !naked);
  const gridRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const abortRef = useRef<AbortController | null>(null);
  const feedsRef = useRef(feeds);
  feedsRef.current = feeds;
  const toast = useToast();
  const getTimeline = useComposerTimeline(client, roomId, threadId);
  const room = useRoom(roomId);
  const encryptionKnown = room != null;
  const isEncrypted = room?.isEncrypted === true;

  const onProviderTab = isProviderTab(tab);
  const activeProvider: GifProviderId = isProviderTab(tab) ? tab : parseGifProviderId(providerPref);
  const feed = isProviderTab(tab) ? feeds[tab] : EMPTY_FEED;
  const typedQuery = feed.query.trim();
  // A typed search wins over the category, which only runs while the search is empty.
  const activeQuery = typedQuery || gifCategoryTerm(feed.category);
  const debounced = typedQuery !== '';

  const patchFeed = useCallback((id: GifProviderId, patch: Partial<Feed>) => {
    setFeeds((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }, []);

  const selectTab = useCallback(
    (next: Tab) => {
      if (isProviderTab(next)) {
        if (providerDisabled(next)) return;
        setProviderPref(next);
      }
      setTab(next);
    },
    [providerDisabled, setProviderPref]
  );

  // If the selected provider turns out to be unconfigured, fall back to the other one.
  useEffect(() => {
    if (isProviderTab(tab) && providerDisabled(tab)) {
      const other = GIF_PROVIDER_IDS.find((id) => !providerDisabled(id));
      if (other) setTab(other);
    }
  }, [tab, providerDisabled]);

  // Load trending (empty query) or search results for the active provider tab. Each provider
  // keeps its own query/results, so switching back is instant when they are already loaded.
  // Switching tabs aborts the in-flight request (effect cleanup) and resets paging.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoadingMore(false);
    if (!isProviderTab(tab) || providerDisabled(tab)) return undefined;
    const id = tab;
    const sig = activeQuery;
    if (feedsRef.current[id].loadedSig === sig) return undefined;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    patchFeed(id, { items: [], nextCursor: null, loading: true, error: null });
    const impl = getGifProvider(id);
    const timer = setTimeout(
      async () => {
        try {
          const opts = { signal: ctrl.signal };
          const page = activeQuery
            ? await impl.search(activeQuery, opts)
            : await impl.trending(opts);
          if (ctrl.signal.aborted) return;
          patchFeed(id, {
            items: page.items,
            nextCursor: page.nextCursor,
            loadedSig: sig,
            loading: false,
          });
        } catch (err) {
          if (ctrl.signal.aborted || isAbortError(err)) return;
          patchFeed(id, { loading: false, loadedSig: sig, error: toFeedError(err) });
        }
      },
      debounced ? 400 : 0
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [tab, activeQuery, debounced, providerDisabled, patchFeed]);

  const loadMore = useCallback(async () => {
    const ctrl = abortRef.current;
    if (!isProviderTab(tab) || !ctrl || ctrl.signal.aborted || loadingMore) return;
    const current = feedsRef.current[tab];
    if (current.nextCursor === null || current.loading || current.error) return;
    const id = tab;
    setLoadingMore(true);
    try {
      const impl = getGifProvider(id);
      const opts = { signal: ctrl.signal, cursor: current.nextCursor };
      const page = activeQuery ? await impl.search(activeQuery, opts) : await impl.trending(opts);
      if (ctrl.signal.aborted) return;
      setFeeds((prev) => {
        const seen = new Set(prev[id].items.map((i) => i.id));
        return {
          ...prev,
          [id]: {
            ...prev[id],
            items: [...prev[id].items, ...page.items.filter((i) => !seen.has(i.id))],
            nextCursor: page.nextCursor,
          },
        };
      });
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err)) return;
      patchFeed(id, { error: toFeedError(err) });
    }
    setLoadingMore(false);
  }, [tab, loadingMore, activeQuery, patchFeed]);

  // Infinite scroll: load the next page when the sentinel scrolls into view.
  const canLoadMore =
    onProviderTab && !feed.loading && !feed.error && feed.nextCursor !== null && !loadingMore;
  useEffect(() => {
    const el = sentinelRef.current;
    if (!canLoadMore || !el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { root: gridRef.current, rootMargin: '200px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [canLoadMore, loadMore]);

  const category = feed.category;
  useEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [tab, category]);

  useOutsideDismiss(wrapRef, onClose, !naked);

  const sendImage = useCallback(
    async (item: GifItem) => {
      if (!encryptionKnown) {
        toast.error(t('composer.gifSendFailed'));
        return;
      }
      // Record in Recent synchronously: onClose() below may unmount the picker.
      const nextRecent = withRecentGif(readRecentGifs(), item);
      writeRecentGifs(nextRecent);
      setRecent(nextRecent);
      onClose();
      onStatusChange?.(true);
      try {
        await sendGif(item, {
          client,
          timeline: await getTimeline(),
          isEncrypted,
          threadId,
          replyTo,
        });
        if (replyTo) onReplySent?.();
      } catch (err) {
        console.warn('[gif] could not send', err);
        toast.error(t('composer.gifSendFailed'));
      } finally {
        onStatusChange?.(false);
      }
    },
    [
      client,
      encryptionKnown,
      isEncrypted,
      threadId,
      getTimeline,
      onClose,
      onStatusChange,
      replyTo,
      onReplySent,
      toast,
      t,
    ]
  );

  const insertLink = useCallback(
    (url: string) => {
      onInsertLink(url);
      onClose();
    },
    [onInsertLink, onClose]
  );

  const isFavourite = useCallback(
    (item: GifItem) => favourites.includes(item.sendUrl),
    [favourites]
  );

  const openItemMenu = (
    e: React.MouseEvent,
    item: GifItem,
    favLabel: string,
    fav: boolean,
    full: boolean
  ) => {
    const link = gifShareLink(item);
    const items: ContextMenuItem[] = [
      {
        label: favLabel,
        icon: <StarIcon size={14} weight={fav ? 'fill' : 'regular'} />,
        disabled: full,
        onClick: () => {
          if (!full) toggleFavourite(item.sendUrl, files[item.sendUrl]);
        },
      },
      ...(link
        ? [
            {
              label: t('composer.formatting.link'),
              icon: <LinkSimpleIcon size={14} />,
              onClick: () => insertLink(link),
            },
            {
              label: t('common.copyLink'),
              icon: <CopyIcon size={14} />,
              onClick: () => {
                void navigator.clipboard
                  .writeText(link)
                  .then(() => toast.success(t('common.copied')))
                  .catch(() => toast.error(t('common.copyFailed')));
              },
            },
          ]
        : []),
    ];
    openContextMenu(e, items);
  };

  const getAspect = (item: GifItem): number =>
    item.width > 0 && item.height > 0 ? item.width / item.height : (aspects[item.sendUrl] ?? 1);

  const favouriteItems = favourites.map(favouriteGifItem);
  let displayItems: GifItem[];
  if (isProviderTab(tab)) displayItems = feed.items;
  else if (tab === 'favourites') displayItems = favouriteItems;
  else displayItems = recent;

  // Remember each item's index so keyboard navigation follows list order.
  const indexOf = new Map<string, number>();
  displayItems.forEach((item, i) => indexOf.set(item.sendUrl, i));

  const buildColumns = (list: GifItem[]): [GifItem[], GifItem[]] => {
    const col1: GifItem[] = [];
    const col2: GifItem[] = [];
    let h1 = 0;
    let h2 = 0;
    for (const item of list) {
      const aspect = getAspect(item);
      if (h1 <= h2) {
        col1.push(item);
        h1 += aspect;
      } else {
        col2.push(item);
        h2 += aspect;
      }
    }
    return [col1, col2];
  };

  const focusTile = (idx: number): boolean => {
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-gif-idx="${idx}"]`);
    if (!el) return false;
    el.focus();
    return true;
  };

  const focusAboveGrid = () => {
    if (searchRef.current) searchRef.current.focus();
    else tabRefs.current[tab]?.focus();
  };

  const onTileKeyDown = (e: ReactKeyboardEvent<HTMLElement>, item: GifItem) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.key === 'Enter' && e.shiftKey) {
        const link = gifShareLink(item);
        if (link) insertLink(link);
        return;
      }
      void sendImage(item);
      return;
    }
    const idx = indexOf.get(item.sendUrl) ?? 0;
    let target: number | null = null;
    if (e.key === 'ArrowRight') target = idx + 1;
    else if (e.key === 'ArrowLeft') target = idx - 1;
    else if (e.key === 'ArrowDown') target = idx + 2;
    else if (e.key === 'ArrowUp') target = idx - 2;
    if (target === null) return;
    e.preventDefault();
    if (target < 0) focusAboveGrid();
    else focusTile(target);
  };

  const onThumbLoad = (item: GifItem, w: number, h: number) => {
    if (item.width > 0 && item.height > 0) return;
    if (w > 0 && h > 0) {
      const ar = w / h;
      setAspects((prev) => (prev[item.sendUrl] === ar ? prev : { ...prev, [item.sendUrl]: ar }));
    }
  };

  const renderItem = (item: GifItem) => {
    const fav = isFavourite(item);
    const full = !fav && favourites.length >= GIF_FAVOURITES_CAP;
    let favLabel = t('composer.addFavourite');
    if (fav) favLabel = t('composer.removeFavourite');
    else if (full) favLabel = t('composer.favouritesFull');
    const itemProviderName = getGifProvider(item.provider).displayName;
    // A GIF favourited from a message lives on the homeserver, so it has no provider to credit.
    const fromMessage = item.thumbUrl.startsWith('mxc://');
    return (
      <div
        key={item.sendUrl}
        className={css.gifItem}
        style={{ aspectRatio: String(getAspect(item)) }}
        role="button"
        tabIndex={0}
        data-gif-idx={indexOf.get(item.sendUrl)}
        aria-label={`${item.title || t('composer.gif')} (${fromMessage ? t('composer.gif') : t('composer.gifSourceTag', { provider: itemProviderName })})`}
        onClick={(e) => {
          if (e.shiftKey) {
            const link = gifShareLink(item);
            if (link) insertLink(link);
            return;
          }
          void sendImage(item);
        }}
        onKeyDown={(e) => onTileKeyDown(e, item)}
        onContextMenu={(e) => openItemMenu(e, item, favLabel, fav, full)}
      >
        {fromMessage ? (
          files[item.thumbUrl] ? (
            <EncryptedGifThumb
              client={client}
              file={files[item.thumbUrl]}
              className={css.gifImg}
              onLoad={(e) =>
                onThumbLoad(item, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
              }
            />
          ) : (
            <AuthMediaImg
              client={client}
              mxcUrl={item.thumbUrl}
              className={css.gifImg}
              alt=""
              placeholder="none"
              onLoad={(e) =>
                onThumbLoad(item, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
              }
            />
          )
        ) : (
          <img
            className={css.gifImg}
            src={item.thumbUrl}
            alt=""
            loading="lazy"
            onLoad={(e) =>
              onThumbLoad(item, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
            }
          />
        )}
        {!fromMessage && (
          <span className={css.sourceTag} aria-hidden="true">
            {itemProviderName}
          </span>
        )}
        <Tooltip content={favLabel} placement="top">
          <button
            type="button"
            className={css.favBtn}
            data-active={fav}
            data-coarse={coarse}
            aria-disabled={full}
            onClick={(e) => {
              e.stopPropagation();
              if (full) return;
              toggleFavourite(item.sendUrl, files[item.sendUrl]);
            }}
            aria-label={favLabel}
          >
            <StarIcon size={14} weight={fav ? 'fill' : 'regular'} />
          </button>
        </Tooltip>
      </div>
    );
  };

  const renderMasonry = (list: GifItem[]) => {
    const [col1, col2] = buildColumns(list);
    return (
      <div className={css.masonry}>
        <div className={css.masonryCol}>{col1.map(renderItem)}</div>
        <div className={css.masonryCol}>{col2.map(renderItem)}</div>
      </div>
    );
  };

  const attributionProviders: GifProviderId[] = isProviderTab(tab) ? [tab] : [...GIF_PROVIDER_IDS];

  const errorText = (e: FeedError) => {
    if (e === 'rateLimited') return t('composer.gifRateLimited');
    if (e === 'notConfigured') return t('composer.gifNotConfiguredTooltip');
    return t('composer.gifLoadFailed');
  };

  const renderFeedState = () => {
    if (!isProviderTab(tab)) {
      if (displayItems.length > 0) return null;
      return (
        <div className={css.emptyState}>
          {tab === 'favourites' ? t('composer.noFavourites') : t('composer.noRecent')}
        </div>
      );
    }
    if (feed.loading) {
      return (
        <div className={css.loadingState}>
          <SpinnerGapIcon size={20} className="icon-spin" />
        </div>
      );
    }
    if (feed.error && feed.items.length === 0) {
      return <div className={css.emptyState}>{errorText(feed.error)}</div>;
    }
    if (feed.items.length === 0) {
      return (
        <div className={css.emptyState}>
          {activeQuery ? t('composer.noResults') : t('composer.searchGifsHint')}
        </div>
      );
    }
    return null;
  };

  const tabs: { id: Tab; label: string }[] = [
    ...GIF_PROVIDER_IDS.map((id) => ({ id: id as Tab, label: getGifProvider(id).displayName })),
    { id: 'favourites', label: t('composer.favourites') },
    { id: 'recent', label: t('composer.gifTabRecent') },
  ];

  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const enabled = tabs.filter((x) => !(isProviderTab(x.id) && providerDisabled(x.id)));
    const cur = enabled.findIndex((x) => x.id === tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (cur + 1) % enabled.length;
    else if (e.key === 'ArrowLeft') next = (cur - 1 + enabled.length) % enabled.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = enabled.length - 1;
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (searchRef.current) searchRef.current.focus();
      else focusTile(0);
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    const { id } = enabled[next];
    selectTab(id);
    tabRefs.current[id]?.focus();
  };

  const providerName = getGifProvider(activeProvider).displayName;

  const renderCategoryChip = (id: GifCategoryId | null, label: string, CategoryIcon: Icon) => {
    const selected = feed.category === id;
    return (
      <button
        key={id ?? 'trending'}
        type="button"
        className={css.categoryChip}
        aria-pressed={selected}
        onClick={() => {
          if (isProviderTab(tab)) patchFeed(tab, { category: id });
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && focusTile(0)) e.preventDefault();
        }}
      >
        <CategoryIcon size={14} weight={selected ? 'bold' : 'regular'} aria-hidden />
        {label}
      </button>
    );
  };

  return (
    <div ref={wrapRef} className={naked ? css.popoverNaked : css.popover}>
      <div className={css.tabsSub} role="tablist" aria-label={t('composer.gifTabsLabel')}>
        {tabs.map(({ id, label }, i) => {
          const disabled = isProviderTab(id) && providerDisabled(id);
          const selected = tab === id;
          const button = (
            <button
              ref={(el) => {
                tabRefs.current[id] = el;
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-disabled={disabled}
              tabIndex={selected ? 0 : -1}
              className={`${css.tabSub} ${selected ? css.tabSubActive : ''} ${disabled ? css.tabSubDisabled : ''}`}
              onClick={() => selectTab(id)}
              onKeyDown={onTabKeyDown}
            >
              {label}
            </button>
          );
          return (
            <Fragment key={id}>
              {i === GIF_PROVIDER_IDS.length && (
                <div className={css.tabsDivider} role="separator" />
              )}
              {disabled ? (
                <Tooltip content={t('composer.gifNotConfiguredTooltip')} placement="top">
                  {button}
                </Tooltip>
              ) : (
                button
              )}
            </Fragment>
          );
        })}
      </div>
      {isProviderTab(tab) && (
        <div className={css.searchWrap}>
          <div className={css.searchInner}>
            <input
              ref={searchRef}
              className={css.searchInput}
              placeholder={
                activeProvider === 'klipy' ? t('composer.searchKlipy') : t('composer.searchGiphy')
              }
              aria-label={providerName}
              value={feed.query}
              onChange={(e) => patchFeed(tab, { query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && focusTile(0)) e.preventDefault();
              }}
              autoFocus={!coarse}
            />
            <button
              type="button"
              className={css.searchClearBtn}
              onClick={() => {
                patchFeed(tab, { query: '' });
                searchRef.current?.focus();
              }}
              aria-label={t('common.clear')}
              style={{ visibility: feed.query ? 'visible' : 'hidden' }}
            >
              <XIcon size={14} />
            </button>
          </div>
        </div>
      )}
      {isProviderTab(tab) && !typedQuery && (
        <div className={css.categoryBar} role="group" aria-label={t('composer.gifCategoriesLabel')}>
          {renderCategoryChip(null, t('composer.trending'), TrendUpIcon)}
          {GIF_CATEGORIES.map(({ id }) =>
            renderCategoryChip(id, t(`composer.gifCategories.${id}`), CATEGORY_ICONS[id])
          )}
        </div>
      )}
      <div ref={gridRef} className={css.gridWrap}>
        {renderFeedState()}
        {displayItems.length > 0 &&
          !(isProviderTab(tab) && feed.loading) &&
          renderMasonry(displayItems)}
        {isProviderTab(tab) && !feed.loading && feed.error && feed.items.length > 0 && (
          <div className={css.emptyState}>{errorText(feed.error)}</div>
        )}
        {isProviderTab(tab) && !feed.loading && feed.nextCursor !== null && !feed.error && (
          <>
            <div ref={sentinelRef} className={css.scrollSentinel} />
            <div className={css.loadMoreWrap}>
              <button
                type="button"
                className={css.consentBtn}
                onClick={() => void loadMore()}
                disabled={loadingMore}
              >
                {loadingMore ? (
                  <SpinnerGapIcon size={14} className="icon-spin" />
                ) : (
                  t('composer.loadMore')
                )}
              </button>
            </div>
          </>
        )}
      </div>
      <div className={css.footer}>
        {attributionProviders.map((id) => (
          <span key={id}>
            {t('composer.poweredBy', { provider: getGifProvider(id).displayName })}
          </span>
        ))}
      </div>
    </div>
  );
}
