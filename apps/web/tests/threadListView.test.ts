import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadInfo } from '@mudrix/core';
import {
  applyFirstPage,
  applyFirstPageError,
  applyNextPage,
  applyNextPageError,
  emptyThreadListView,
  NEWEST_PAGE_CAP,
  threadListKey,
  viewFor,
  wantsMorePages,
} from '../src/app/pages/client/threadListView.ts';

const ROOM = '!room:example.org';
const thread = (id: string): ThreadInfo => ({ rootEventId: id }) as ThreadInfo;
const ids = (view: { threads: ThreadInfo[] }) => view.threads.map((th) => th.rootEventId);

const ALL = threadListKey(ROOM, 'all');
const MY = threadListKey(ROOM, 'my');

test('each filter has its own key and its own cursor', () => {
  assert.notEqual(ALL, MY);
  const all = applyFirstPage(emptyThreadListView(ALL), ALL, {
    threads: [thread('a1')],
    next: 'all-2',
  });
  // Switching to My threads shows nothing of the other filter's pages.
  assert.deepEqual(viewFor(all, MY), emptyThreadListView(MY));
  const my = applyFirstPage(all, MY, { threads: [thread('m1')], next: 'my-2' });
  assert.deepEqual(ids(my), ['m1']);
  assert.equal(my.next, 'my-2');
});

test('a late page of the other filter is dropped', () => {
  const all = applyFirstPage(emptyThreadListView(ALL), ALL, {
    threads: [thread('a1')],
    next: 'all-2',
  });
  const my = applyFirstPage(all, MY, { threads: [thread('m1')], next: 'my-2' });
  const late = applyNextPage(my, ALL, 'all-2', { threads: [thread('a2')], next: null });
  assert.equal(late, my);
  // The same filter at an older cursor is dropped too.
  assert.equal(applyNextPage(my, MY, 'my-0', { threads: [thread('m0')], next: null }), my);
});

test('a next page is appended without repeats and moves the cursor', () => {
  const first = applyFirstPage(emptyThreadListView(MY), MY, {
    threads: [thread('m1'), thread('m2')],
    next: 'c2',
  });
  const second = applyNextPage(first, MY, 'c2', {
    threads: [thread('m2'), thread('m3')],
    next: null,
  });
  assert.deepEqual(ids(second), ['m1', 'm2', 'm3']);
  assert.equal(second.next, null);
});

test('a refresh puts fresh rows first and keeps the loaded pages and their cursor', () => {
  const first = applyFirstPage(emptyThreadListView(MY), MY, {
    threads: [thread('m1'), thread('m2')],
    next: 'c2',
  });
  const more = applyNextPage(first, MY, 'c2', { threads: [thread('m3')], next: 'c3' });
  const refreshed = applyFirstPage(more, MY, {
    threads: [thread('m0'), thread('m2')],
    next: 'other',
  });
  assert.deepEqual(ids(refreshed), ['m0', 'm2', 'm1', 'm3']);
  assert.equal(refreshed.next, 'c3');
});

test('a failed first page keeps a shown list and otherwise reports the error', () => {
  const empty = emptyThreadListView(MY);
  assert.equal(applyFirstPageError(empty, MY).status, 'error');
  const ready = applyFirstPage(empty, MY, { threads: [thread('m1')], next: null });
  assert.equal(applyFirstPageError(ready, MY), ready);
  // An error for a key never loaded must not reuse another key's list.
  assert.deepEqual(ids(applyFirstPageError(ready, ALL)), []);
});

test('Newest first loads ahead one page at a time up to the cap', () => {
  let view = applyFirstPage(emptyThreadListView(ALL), ALL, { threads: [thread('t0')], next: 'c1' });
  assert.equal(wantsMorePages(view, 'activity'), false);
  let asked = 0;
  while (wantsMorePages(view, 'newest')) {
    const from = view.next as string;
    asked++;
    view = applyNextPage(view, ALL, from, {
      threads: [thread(`t${asked}`)],
      next: `c${asked + 1}`,
    });
  }
  assert.equal(asked, NEWEST_PAGE_CAP - 1);
  assert.equal(view.pages, NEWEST_PAGE_CAP);
});

test('loading ahead stops at the last page, on a failure, and before the first page', () => {
  const loading = emptyThreadListView(ALL);
  assert.equal(wantsMorePages(loading, 'newest'), false);
  const last = applyFirstPage(loading, ALL, { threads: [thread('t0')], next: null });
  assert.equal(wantsMorePages(last, 'newest'), false);
  const more = applyFirstPage(loading, ALL, { threads: [thread('t0')], next: 'c1' });
  const failed = applyNextPageError(more, ALL, 'c1');
  assert.equal(wantsMorePages(failed, 'newest'), false);
  // A late failure for another filter or cursor changes nothing.
  assert.equal(applyNextPageError(more, MY, 'c1'), more);
  assert.equal(applyNextPageError(more, ALL, 'old'), more);
  // A later success clears the failure.
  assert.equal(applyNextPage(failed, ALL, 'c1', { threads: [], next: 'c2' }).pageFailed, false);
});

test('an empty list with more pages behind it keeps loading, whatever the sort', () => {
  const empty = applyFirstPage(emptyThreadListView(MY), MY, { threads: [], next: 'c1' });
  assert.equal(wantsMorePages(empty, 'activity'), true);
  const some = applyNextPage(empty, MY, 'c1', { threads: [thread('m1')], next: 'c2' });
  assert.equal(wantsMorePages(some, 'activity'), false);
});
