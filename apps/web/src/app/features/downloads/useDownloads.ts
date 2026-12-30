import { useCallback, useMemo } from 'react';
import { useSetAtom } from 'jotai';
import type { MediaInfo, MudrixClient } from '@mudrix/core';
import { saveBlob } from '@/util/download';
import { saveMedia } from '@/app/features/timeline/message/mediaActions';
import { downloadsAtom, startDownload, type DownloadJob } from './downloads';

/** A browser shows its own downloads, so there only a slow fetch before that gets an entry. */
const BROWSER_SHOW_AFTER_MS = 500;

let blobCounter = 0;

/** Saves files with an entry in the download list. The promises resolve when it ended, either way. */
export function useDownloads() {
  const setDownloads = useSetAtom(downloadsAtom);

  const start = useCallback(
    (job: DownloadJob) =>
      startDownload(job, setDownloads, window.desktopAPI?.saveDownload ? 0 : BROWSER_SHOW_AFTER_MS),
    [setDownloads]
  );

  /** Saves a message's file, under `name` when its own isn't one */
  const saveMessageMedia = useCallback(
    (client: MudrixClient, media: MediaInfo, name?: string) =>
      start({
        key: `${JSON.stringify(media.source)}:${name ?? ''}`,
        name: name ?? media.filename ?? 'file',
        size: media.size,
        run: (context) => saveMedia(client, media, { ...context, name }),
      }),
    [start]
  );

  /** Saves something the app already holds */
  const saveFile = useCallback(
    (content: Blob | (() => Promise<Blob>), name: string) => {
      blobCounter += 1;
      return start({
        key: `blob-${blobCounter}`,
        name,
        run: async ({ signal }) => {
          const blob = typeof content === 'function' ? await content() : content;
          signal.throwIfAborted();
          return { name, path: await saveBlob(blob, name) };
        },
      });
    },
    [start]
  );

  return useMemo(() => ({ saveMessageMedia, saveFile }), [saveMessageMedia, saveFile]);
}
