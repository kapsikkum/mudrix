import type { ThreadInfo } from '@mudrix/core';

export type ThreadListFilter = 'all' | 'my';
export type ThreadListSort = 'activity' | 'newest';

/**
 * Pages loaded in the background for "Newest first". Pages come in activity order, so the
 * newest root can sit on any of them; ten pages (300 threads) is the most the panel waits for.
 */
export const NEWEST_PAGE_CAP = 10;

/**
 * What the thread panel shows for one room and filter. `key` names that pair: a view
 * of another key is never shown or extended, so switching the filter cannot mix pages.
 */
export interface ThreadListView {
  key: string;
  threads: ThreadInfo[];
  /** Cursor for the next page of this key, null when the server has no more. */
  next: string | null;
  /** False until the first page of this key has arrived. */
  loaded: boolean;
  /** Pages of this key loaded so far, the first included. */
  pages: number;
  /** The last page request for the current cursor failed. */
  pageFailed: boolean;
  status: 'loading' | 'ready' | 'error';
}

export function threadListKey(roomId: string, filter: ThreadListFilter): string {
  return `${roomId}\0${filter}`;
}

export function emptyThreadListView(key: string): ThreadListView {
  return {
    key,
    threads: [],
    next: null,
    loaded: false,
    pages: 0,
    pageFailed: false,
    status: 'loading',
  };
}

/** The view to render: one that belongs to another room or filter counts as not loaded yet. */
export function viewFor(view: ThreadListView, key: string): ThreadListView {
  return view.key === key ? view : emptyThreadListView(key);
}

/**
 * The newest page of a key arrived. The first one sets the list and its cursor; a later
 * refresh puts fresh rows in front and keeps the pages already loaded with their cursor.
 */
export function applyFirstPage(
  prev: ThreadListView,
  key: string,
  page: { threads: ThreadInfo[]; next: string | null }
): ThreadListView {
  const base = viewFor(prev, key);
  if (!base.loaded) {
    return {
      key,
      threads: page.threads,
      next: page.next,
      loaded: true,
      pages: 1,
      pageFailed: false,
      status: 'ready',
    };
  }
  const fresh = new Set(page.threads.map((th) => th.rootEventId));
  return {
    ...base,
    threads: [...page.threads, ...base.threads.filter((th) => !fresh.has(th.rootEventId))],
    status: 'ready',
  };
}

/** A failed first page keeps a list that is already shown. */
export function applyFirstPageError(prev: ThreadListView, key: string): ThreadListView {
  const base = viewFor(prev, key);
  return base.status === 'ready' ? base : { ...base, status: 'error' };
}

/**
 * A later page arrived. It only counts when the view is still the one that asked, at the
 * cursor it asked from; a late answer for another filter or an older cursor is dropped.
 */
export function applyNextPage(
  prev: ThreadListView,
  key: string,
  from: string,
  page: { threads: ThreadInfo[]; next: string | null }
): ThreadListView {
  if (prev.key !== key || prev.next !== from) return prev;
  const known = new Set(prev.threads.map((th) => th.rootEventId));
  return {
    ...prev,
    threads: [...prev.threads, ...page.threads.filter((th) => !known.has(th.rootEventId))],
    next: page.next,
    pages: prev.pages + 1,
    pageFailed: false,
  };
}

/** A later page failed to load: stop loading ahead on its own until a scroll tries again. */
export function applyNextPageError(
  prev: ThreadListView,
  key: string,
  from: string
): ThreadListView {
  if (prev.key !== key || prev.next !== from) return prev;
  return { ...prev, pageFailed: true };
}

/**
 * Whether the panel should fetch the next page by itself: "Newest first" needs every root
 * (up to the cap) before its top row is true, and an empty list with more pages behind it
 * is not yet "no threads". One page at a time: the caller asks again after each arrives.
 */
export function wantsMorePages(view: ThreadListView, sort: ThreadListSort): boolean {
  return (
    view.status === 'ready' &&
    view.next !== null &&
    !view.pageFailed &&
    view.pages < NEWEST_PAGE_CAP &&
    (sort === 'newest' || view.threads.length === 0)
  );
}
