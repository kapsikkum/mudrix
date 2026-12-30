import assert from 'node:assert/strict';
import { test } from 'node:test';

class FakeAudio extends EventTarget {
  src = '';
  paused = true;
  ended = false;
  currentTime = 0;
  duration = NaN;
  removeAttribute() {
    this.src = '';
  }
  play() {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}
let audio: FakeAudio;
Object.assign(globalThis, {
  Audio: class extends FakeAudio {
    constructor() {
      super();
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      audio = this;
    }
  },
});
const { AudioPlayback } = await import('../src/app/hooks/useAudioPlayback.ts');
const settle = () => new Promise((resolve) => setTimeout(resolve));

test('a stream that breaks twice falls back to the whole file at the same place', async () => {
  const playback = new AudioPlayback('a');
  let closed = 0;
  playback.toggle(
    async () => 'blob:whole',
    async () => ({ url: 'stream', retryUrl: 'stream?again', close: () => closed++ })
  );
  assert.equal(playback.getState().loading, true);
  await settle();
  assert.equal(audio.src, 'stream');
  assert.equal(playback.getState().playing, true);

  audio.currentTime = 12;
  audio.dispatchEvent(new Event('error'));
  assert.equal(audio.src, 'stream?again');
  assert.equal(closed, 0);
  audio.dispatchEvent(new Event('error'));
  await settle();
  assert.equal(audio.src, 'blob:whole');
  assert.equal(audio.currentTime, 12);
  assert.equal(closed, 1);
  assert.equal(playback.getState().playing, true);
});

test('a file that cannot be loaded or played says so', async () => {
  const missing = new AudioPlayback('b');
  missing.toggle(async () => null);
  await settle();
  assert.equal(missing.getState().failure, 'load');
  assert.equal(missing.getState().loading, false);

  const broken = new AudioPlayback('c');
  broken.toggle(async () => 'blob:broken');
  await settle();
  audio.dispatchEvent(new Event('error'));
  assert.equal(broken.getState().failure, 'play');
  assert.equal(broken.getState().playing, false);
});

test('a stream that opens after the room closed is released', async () => {
  const playback = new AudioPlayback('d');
  let closed = 0;
  playback.toggle(
    async () => null,
    async () => ({ url: 'stream', retryUrl: 'stream?again', close: () => closed++ })
  );
  playback.stop();
  await settle();
  assert.equal(closed, 1);
  assert.equal(playback.getState().src, null);
});
