import { atom } from 'jotai';
import type { DownloadProgress } from '@mudrix/core';

export interface DownloadItem {
  id: string;
  name: string;
  state: 'running' | 'done' | 'failed';
  received: number;
  /** Null while nobody knows the size */
  total: number | null;
  /** Where the desktop shell saved it; null in a browser, which keeps its own list */
  path: string | null;
  error: unknown;
  cancel: () => void;
  retry: () => void;
}

/** The files being saved and the ones that just finished, oldest first */
export const downloadsAtom = atom<DownloadItem[]>([]);

export interface DownloadJob {
  /** Starting the same key again while it runs does nothing */
  key: string;
  name: string;
  size?: number | null;
  run: (context: {
    signal: AbortSignal;
    onProgress: (progress: DownloadProgress) => void;
  }) => Promise<{ name: string; path: string | null }>;
}

type SetDownloads = (update: (items: DownloadItem[]) => DownloadItem[]) => void;

const running = new Map<string, Promise<void>>();
let counter = 0;

/**
 * Saves a file and keeps its entry in the list up to date; never rejects. With `showAfterMs` the
 * entry only appears when saving takes longer than that. A failure always shows.
 */
export function startDownload(
  job: DownloadJob,
  setDownloads: SetDownloads,
  showAfterMs = 0
): Promise<void> {
  const existing = running.get(job.key);
  if (existing) return existing;

  counter += 1;
  const id = `download-${counter}`;
  const controller = new AbortController();
  const remove = () => setDownloads((items) => items.filter((item) => item.id !== id));
  let item: DownloadItem = {
    id,
    name: job.name,
    state: 'running',
    received: 0,
    total: job.size ?? null,
    path: null,
    error: null,
    cancel: () => {
      controller.abort();
      remove();
    },
    retry: () => {
      remove();
      void startDownload(job, setDownloads);
    },
  };
  let shown = false;
  const show = () => {
    shown = true;
    setDownloads((items) => [...items, item]);
  };
  const update = (patch: Partial<DownloadItem>) => {
    item = { ...item, ...patch };
    if (shown) setDownloads((items) => items.map((other) => (other.id === id ? item : other)));
  };

  const timer = showAfterMs > 0 ? setTimeout(show, showAfterMs) : undefined;
  if (timer === undefined) show();

  const done = (async () => {
    try {
      const { name, path } = await job.run({
        signal: controller.signal,
        onProgress: ({ received, total }) => {
          if (!controller.signal.aborted) update({ received, total: total ?? item.total });
        },
      });
      clearTimeout(timer);
      // Cancelled too late to stop it: the file is there, so say so.
      if (controller.signal.aborted && path) show();
      update({ name, path, state: 'done' });
    } catch (error) {
      clearTimeout(timer);
      if (controller.signal.aborted) return;
      if (!shown) show();
      update({ state: 'failed', error });
    } finally {
      running.delete(job.key);
    }
  })();
  running.set(job.key, done);
  return done;
}
