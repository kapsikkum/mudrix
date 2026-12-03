import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatPlaybackTime,
  trackInfo,
} from '../src/app/features/calls/watchTogether/watchTogether.ts';

test('a Topic channel is the artist, the title is the song', () => {
  assert.deepEqual(trackInfo('Never Gonna Give You Up', 'Rick Astley - Topic'), {
    title: 'Never Gonna Give You Up',
    artist: 'Rick Astley',
    music: true,
  });
  assert.deepEqual(trackInfo('Song', 'Release - Topic'), {
    title: 'Song',
    artist: '',
    music: true,
  });
});

test('a music video title is split into artist and title', () => {
  assert.deepEqual(
    trackInfo('Rick Astley - Never Gonna Give You Up (Official Video)', 'RickAstleyVEVO'),
    {
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      music: false,
    }
  );
  assert.deepEqual(trackInfo('A - B [Official Music Video] [4K]', 'Someone'), {
    title: 'B',
    artist: 'A',
    music: false,
  });
});

test('a plain video keeps its title and channel', () => {
  assert.deepEqual(trackInfo('How a compiler works', 'Some Channel'), {
    title: 'How a compiler works',
    artist: 'Some Channel',
    music: false,
  });
  assert.deepEqual(trackInfo('How a compiler works', 'SomeChannelVEVO'), {
    title: 'How a compiler works',
    artist: 'SomeChannel',
    music: false,
  });
});

test('playback time is minutes, and hours only when there are any', () => {
  assert.equal(formatPlaybackTime(0), '0:00');
  assert.equal(formatPlaybackTime(9.7), '0:09');
  assert.equal(formatPlaybackTime(65), '1:05');
  assert.equal(formatPlaybackTime(3600), '1:00:00');
  assert.equal(formatPlaybackTime(3723), '1:02:03');
  assert.equal(formatPlaybackTime(-5), '0:00');
  assert.equal(formatPlaybackTime(Number.NaN), '0:00');
});
