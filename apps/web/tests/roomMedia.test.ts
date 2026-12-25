import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventEntry } from '../src/app/features/timeline/message/entry.ts';
import {
  collectRoomFiles,
  collectRoomLinks,
  collectRoomMedia,
  mediaKeysOf,
} from '../src/app/features/timeline/message/roomMedia.ts';

const media = (mimetype: string) => ({ filename: 'f', mimetype }) as never;

let n = 0;
function entry(content: unknown, extra: Partial<EventEntry> = {}): EventEntry {
  n += 1;
  return {
    kind: 'event',
    id: `id${n}`,
    itemKey: `id${n}`,
    eventId: `$e${n}`,
    sender: '@alice:example.org',
    senderName: 'Alice',
    senderAvatar: null,
    timestamp: n,
    sendState: null,
    content,
    ...extra,
  } as EventEntry;
}

const ctx = { myId: '@me:example.org', ignoredUsers: new Set<string>() };

test('pictures and videos are collected in order, other messages are skipped', () => {
  const photo = entry({ type: 'image', media: media('image/png') });
  const text = entry({ type: 'text', body: 'hi' });
  const video = entry({ type: 'video', media: media('video/mp4') });
  const items = collectRoomMedia([photo, text, video], ctx, new Set());
  assert.deepEqual(
    items.map((i) => [i.key, i.kind]),
    [
      [photo.id, 'image'],
      [video.id, 'video'],
    ]
  );
});

test('SVGs, failed sends, redacted events and ignored senders are left out', () => {
  const svg = entry({ type: 'image', media: media('image/svg+xml') });
  const failed = entry({ type: 'image', media: media('image/png') }, { sendState: 'failed' });
  const redacted = entry({ type: 'image', media: media('image/png') });
  const ignored = entry({ type: 'image', media: media('image/png') }, { sender: '@troll:x' });
  const kept = entry({ type: 'image', media: media('image/png') });
  const items = collectRoomMedia(
    [svg, failed, redacted, ignored, kept],
    { ...ctx, ignoredUsers: new Set(['@troll:x']) },
    new Set([redacted.eventId as string])
  );
  assert.deepEqual(
    items.map((i) => i.key),
    [kept.id]
  );
});

test('a gallery message gives one item per picture or video, keyed by its index', () => {
  const gallery = entry({
    type: 'gallery',
    body: '',
    html: null,
    rich: null,
    items: [
      { kind: 'image', media: media('image/jpeg') },
      { kind: 'file', media: media('application/pdf') },
      { kind: 'video', media: media('video/mp4') },
    ],
  });
  const items = collectRoomMedia([gallery], ctx, new Set());
  assert.deepEqual(
    items.map((i) => [i.key, i.kind, i.eventId]),
    [
      [`${gallery.id}#0`, 'image', gallery.eventId],
      [`${gallery.id}#2`, 'video', gallery.eventId],
    ]
  );
  assert.deepEqual(mediaKeysOf([gallery]), [
    `${gallery.id}#0`,
    `${gallery.id}#1`,
    `${gallery.id}#2`,
  ]);
});

test('every photo of a group the core made is collected, not only the first', () => {
  const image = (i: number) => ({
    id: `g${i}`,
    itemKey: `g${i}`,
    eventId: `$g${i}`,
    timestamp: i,
    media: media('image/png'),
  });
  const host = entry(
    { type: 'image', media: media('image/png') },
    { id: 'g1', eventId: '$g1', group: { images: [image(1), image(2), image(3)] } as never }
  );
  const found = collectRoomMedia([host], ctx as never, new Set(['$g2']));
  assert.deepEqual(
    found.map((item) => [item.key, item.entry.eventId]),
    [
      ['g1', '$g1'],
      ['g3', '$g3'],
    ]
  );
});

test('files are collected on their own and from galleries, voice messages are not', () => {
  const file = entry({ type: 'file', media: media('application/pdf') });
  const song = entry({ type: 'audio', media: media('audio/mpeg') });
  const voice = entry({ type: 'audio', media: { filename: 'v', voice: true } });
  const photo = entry({ type: 'image', media: media('image/png') });
  const gallery = entry({
    type: 'gallery',
    body: '',
    items: [
      { kind: 'image', media: media('image/jpeg') },
      { kind: 'file', media: media('application/zip') },
    ],
  });
  assert.deepEqual(
    collectRoomFiles([file, song, voice, photo, gallery], ctx, new Set()).map((i) => i.key),
    [file.id, song.id, `${gallery.id}#1`]
  );
});

test('links are collected once per message, newest last, without code and mentions', () => {
  const text = entry({
    type: 'text',
    body: 'https://a.example and https://b.example, again https://a.example `https://c.example`',
  });
  const mention = entry({ type: 'text', body: 'https://matrix.to/#/@a:example.org' });
  const masked = entry({
    type: 'text',
    body: 'https://secret.example',
    masked: '████ https://d.example',
  });
  assert.deepEqual(
    collectRoomLinks([text, mention, masked], ctx, new Set()).map((i) => i.url),
    ['https://b.example', 'https://a.example', 'https://d.example']
  );
});
