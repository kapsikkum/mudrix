import type { ThreadInfo } from '@mudrix/core';

export type ThreadListFilter = 'all' | 'my';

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
  status: 'loading' | 'ready' | 'error';
}

export function threadListKey(roomId: string, filter: ThreadListFilter): string {
  return `${roomId}\0${filter}`;
}

export function emptyThreadListView(key: string): ThreadListView {
  return { key, threads: [], next: null, loaded: false, status: 'loading' };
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
    return { key, threads: page.threads, next: page.next, loaded: true, status: 'ready' };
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
  };
}
