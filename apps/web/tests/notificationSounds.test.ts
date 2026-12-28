import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import {
  DEFAULT_SOUND_PACK,
  NOTIFICATION_BURST_MS,
  SOUND_KINDS,
  SOUND_PACKS,
  getSoundUrl,
  planNotificationBurst,
  playNotificationSoundFor,
  previewSound,
  resolveSoundPack,
} from '../src/util/notificationSounds.ts';

const rawDir = new URL('../../../packages/sounds/raw/', import.meta.url);

test('every sound a pack names is in packages/sounds/raw with an Android-safe name', () => {
  for (const pack of SOUND_PACKS) {
    for (const file of Object.values(pack.files)) {
      assert.match(file, /^[a-z0-9_]+\.(wav|mp3|ogg)$/, `${pack.id}: ${file}`);
      assert.ok(existsSync(new URL(file, rawDir)), `${pack.id}: ${file} is missing`);
    }
  }
});

test('the default pack has every sound, and call sounds fall back to it', () => {
  const fallback = SOUND_PACKS.find((p) => p.id === DEFAULT_SOUND_PACK);
  assert.ok(fallback);
  for (const kind of SOUND_KINDS) assert.ok(fallback.files[kind], `default pack lacks ${kind}`);
  assert.equal(getSoundUrl('cinny', 'ring'), getSoundUrl(DEFAULT_SOUND_PACK, 'ring'));
  assert.equal(getSoundUrl('cinny', 'mention'), '/assets/sounds/snd_cinny_mention.ogg');
  assert.equal(getSoundUrl('commet', 'mention'), '/assets/sounds/snd_commet_message.ogg');
  assert.equal(getSoundUrl('element', 'mute'), '/assets/sounds/mute.wav');
});

test('an override picks the pack, off silences, an unknown pack reads as the main one', () => {
  assert.equal(resolveSoundPack('mention', 'bloop', { mention: 'glass' }), 'glass');
  assert.equal(resolveSoundPack('mention', 'bloop', { mention: 'off' }), null);
  assert.equal(resolveSoundPack('mention', 'bloop', { mention: 'gone' }), 'bloop');
  assert.equal(resolveSoundPack('message', 'gone', {}), DEFAULT_SOUND_PACK);
});

test('a sound the webview refuses to play is retried as a blob URL', async () => {
  const played: string[] = [];
  const realAudio = globalThis.Audio;
  const realFetch = globalThis.fetch;
  const realCreateObjectURL = URL.createObjectURL;
  class FakeAudio {
    volume = 1;
    src: string;
    constructor(src: string) {
      this.src = src;
    }
    play(): Promise<void> {
      played.push(this.src);
      return this.src.startsWith('blob:')
        ? Promise.resolve()
        : Promise.reject(new Error('refused'));
    }
  }
  globalThis.Audio = FakeAudio as unknown as typeof Audio;
  globalThis.fetch = (async () => ({
    ok: true,
    blob: async () => new Blob(['x'], { type: 'audio/mpeg' }),
  })) as unknown as typeof fetch;
  URL.createObjectURL = () => 'blob:sound';
  try {
    previewSound('message', 'bloop', 70);
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    globalThis.Audio = realAudio;
    globalThis.fetch = realFetch;
    URL.createObjectURL = realCreateObjectURL;
  }
  assert.deepEqual(played, ['/assets/sounds/snd_bloop_message.mp3', 'blob:sound']);
});

test('messages in one burst play one sound, and a later burst plays again', () => {
  const first = planNotificationBurst(null, false, 1_000);
  assert.equal(first.play, true);
  const grouped = planNotificationBurst(first.burst, false, 1_000 + NOTIFICATION_BURST_MS - 1);
  assert.equal(grouped.play, false);
  assert.equal(grouped.burst, first.burst);
  const later = planNotificationBurst(grouped.burst, false, 1_000 + NOTIFICATION_BURST_MS);
  assert.equal(later.play, true);
  assert.deepEqual(later.burst, { since: 1_000 + NOTIFICATION_BURST_MS, priority: false });
});

test('a mention in a burst upgrades a plain sound, but nothing downgrades a mention', () => {
  const plain = planNotificationBurst(null, false, 0);
  const upgraded = planNotificationBurst(plain.burst, true, 100);
  assert.equal(upgraded.play, true);
  assert.deepEqual(upgraded.burst, { since: 100, priority: true });
  // A plain message after the mention joins its burst instead of replacing it
  assert.equal(planNotificationBurst(upgraded.burst, false, 200).play, false);
  // A second mention in the same burst adds no sound either
  assert.equal(planNotificationBurst(upgraded.burst, true, 300).play, false);
});

test('a burst of notifications plays one sound, with the mention replacing the message', () => {
  const played: string[] = [];
  const realAudio = globalThis.Audio;
  class FakeAudio {
    volume = 1;
    constructor(src: string) {
      played.push(src);
    }
    pause(): void {}
    play(): Promise<void> {
      return Promise.resolve();
    }
  }
  globalThis.Audio = FakeAudio as unknown as typeof Audio;
  try {
    playNotificationSoundFor(false);
    playNotificationSoundFor(false);
    playNotificationSoundFor(true);
    playNotificationSoundFor(false);
  } finally {
    globalThis.Audio = realAudio;
  }
  assert.deepEqual(played, [
    getSoundUrl(DEFAULT_SOUND_PACK, 'message'),
    getSoundUrl(DEFAULT_SOUND_PACK, 'mention'),
  ]);
});
