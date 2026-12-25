import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { MediaInfo, MudrixClient } from '@mudrix/core';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { saveMedia } from './mediaActions';

/** Saves a message's file and says where it went, or why it failed; it never rejects. */
export function useSaveMedia(client: MudrixClient) {
  const { t } = useTranslation();
  const toast = useToast();

  return useCallback(
    async (media: MediaInfo) => {
      try {
        const { name, path } = await saveMedia(client, media);
        const reveal = window.desktopAPI?.revealFile;
        if (!path || !reveal) return;
        toast.success(t('timeline.mediaSaved', { name }), {
          actionLabel: t('timeline.showInFolder'),
          onClick: () => void reveal(path).catch(() => {}),
        });
      } catch (err) {
        toast.error(t('timeline.saveMediaFailed', { error: getErrorMessage(err) }));
      }
    },
    [client, toast, t]
  );
}
