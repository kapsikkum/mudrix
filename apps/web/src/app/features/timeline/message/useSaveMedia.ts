import { useCallback } from 'react';
import type { MediaInfo, MudrixClient } from '@mudrix/core';
import { useDownloads } from '@/app/features/downloads/useDownloads';

/** Saves a message's file; the download list shows how it goes. It never rejects. */
export function useSaveMedia(client: MudrixClient) {
  const { saveMessageMedia } = useDownloads();
  return useCallback(
    (media: MediaInfo, name?: string) => saveMessageMedia(client, media, name),
    [client, saveMessageMedia]
  );
}
