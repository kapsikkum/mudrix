import { useCallback, useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import type { LinkPreviewChoice } from '@mudrix/core';
import { linkPreviewsAtom } from '@/app/store/atoms';
import { isPreviewableUrl } from '@/app/hooks/useLinkPreview';
import { extractFirstUrl } from '@/util/extractFirstUrl';
import { attachesLinkPreviews } from '@/util/linkPreviewSource';

const SHOW_DELAY_MS = 600;

export interface ComposerLinkPreview {
  /** The link whose preview card the composer shows */
  url: string | null;
  dismiss: () => void;
  /** What to tell the core about previews when `body` is sent */
  choiceFor: (body: string) => LinkPreviewChoice | null;
  reset: () => void;
}

/** The first previewable link in a message, if any. */
function previewUrlOf(text: string): string | null {
  const url = extractFirstUrl(text);
  return isPreviewableUrl(url) ? url : null;
}

export function useComposerLinkPreview(
  text: string,
  isEncrypted: boolean | undefined,
  enabled: boolean
): ComposerLinkPreview {
  const setting = useAtomValue(linkPreviewsAtom);
  const attaches = enabled && attachesLinkPreviews(setting, isEncrypted);
  const typedUrl = attaches ? previewUrlOf(text) : null;
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setShownUrl(typedUrl), typedUrl ? SHOW_DELAY_MS : 0);
    return () => clearTimeout(id);
  }, [typedUrl]);

  const choiceFor = useCallback(
    (body: string): LinkPreviewChoice | null => {
      if (!attaches) return null;
      const url = previewUrlOf(body);
      if (!url) return null;
      return url === dismissed ? { type: 'hide' } : { type: 'attach', url };
    },
    [attaches, dismissed]
  );

  const dismiss = useCallback(() => setDismissed(shownUrl), [shownUrl]);
  const reset = useCallback(() => setDismissed(null), []);

  return {
    url: shownUrl && shownUrl === typedUrl && shownUrl !== dismissed ? shownUrl : null,
    dismiss,
    choiceFor,
    reset,
  };
}
