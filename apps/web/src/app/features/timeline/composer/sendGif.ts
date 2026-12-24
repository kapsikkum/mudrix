import type { RoomTimeline, MudrixClient } from '@mudrix/core';
import { probeIsAnimated } from '../utils/imageAnimation';
import { getImageDimensions } from './imageDimensions';
import { cacheOwnUpload } from '../message/mediaCache';
import { sendRawEvent, type ReplyTarget } from './sendMessageContent';
import { downloadGif, type GifItem } from './gifProviders';
import { GIF_EVENT_TYPE, GIF_SOURCE_FIELD, gifContent, type GifImageInfo } from './gifEventContent';

export { GIF_SOURCE_FIELD };

export interface SendGifOptions {
  client: MudrixClient;
  timeline: RoomTimeline;
  isEncrypted: boolean;
  threadId?: string | null;
  replyTo?: ReplyTarget | null;
}

/**
 * Sends `item` to the room as a GIF: the file is downloaded from the provider, uploaded to the
 * homeserver (encrypted in encrypted rooms) and posted as an ordinary image, so it keeps the
 * image bubble and gallery behaviour Mudrix has always used for GIFs.
 */
export async function sendGif(
  item: GifItem,
  { client, timeline, isEncrypted, threadId, replyTo }: SendGifOptions
): Promise<void> {
  // A GIF favourited from a message is already on the homeserver: send it as it is.
  if (item.sendUrl.startsWith('mxc://')) {
    await sendRawEvent(
      GIF_EVENT_TYPE,
      gifContent(item, { url: item.sendUrl }, { mimetype: 'image/gif', is_animated: true }),
      { timeline, threadId, replyTo: replyTo ?? null, myId: client.userId() ?? '' }
    );
    return;
  }

  const { blob, fileName } = await downloadGif(item);
  const file = new File([blob], fileName, { type: blob.type || 'image/gif' });

  const mimetype = file.type || 'image/gif';
  const bytes = new Uint8Array(await file.arrayBuffer());
  // The upload and the local probes run side by side instead of one after another.
  const [source, isAnimated, dims] = await Promise.all([
    isEncrypted
      ? client.uploadEncryptedMedia(bytes).then((encrypted) => ({ file: encrypted }))
      : client.uploadMedia(bytes, mimetype).then((mxc) => ({ url: mxc })),
    probeIsAnimated(mimetype, file),
    getImageDimensions(file),
  ]);
  // The sender's own message shows the GIF from memory instead of downloading it again.
  cacheOwnUpload(source, file, mimetype);

  const info: GifImageInfo = { mimetype, size: file.size };
  if (typeof isAnimated === 'boolean') info.is_animated = isAnimated;
  if (dims) {
    info.w = dims.w;
    info.h = dims.h;
  }

  await sendRawEvent(GIF_EVENT_TYPE, gifContent(item, source, info), {
    timeline,
    threadId,
    replyTo: replyTo ?? null,
    myId: client.userId() ?? '',
  });
}
