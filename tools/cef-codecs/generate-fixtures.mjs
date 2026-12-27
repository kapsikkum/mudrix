#!/usr/bin/env node
// Generates the deterministic, synthetic CEF codec fixtures (no copyrighted
// media: lavfi colour segments + a 440 Hz sine tone) and writes a manifest
// with hashes, probed streams, and decoded segment colours. See
// docs/CEF_CODECS.md for the acceptance procedure that consumes these.
//
//   node tools/cef-codecs/generate-fixtures.mjs <out-dir>
//
// Requires ffmpeg/ffprobe on PATH (or $FFMPEG/$FFPROBE). The fixture itself
// is verified here: each video segment (red 0-1s, green 1-2s, blue 2-3s) is
// decoded at its midpoint and its mean colour asserted, so a "plays but
// paints black" codec result cannot be a broken fixture.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// lavfi colour values: red (255,0,0), green (0,128,0), blue (0,0,255).
export const SEGMENTS = [
  { at: 0.5, rgb: [255, 0, 0], name: 'red' },
  { at: 1.5, rgb: [0, 128, 0], name: 'green' },
  { at: 2.5, rgb: [0, 0, 255], name: 'blue' },
];

const VIDEO_FILTER = '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]';
const colourInputs = SEGMENTS.map(({ name }) => [
  '-f',
  'lavfi',
  '-i',
  `color=c=${name}:s=320x180:r=10:d=1`,
]).flat();
const sineInput = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:d=3'];

export const FIXTURE_SPECS = [
  {
    name: 'h264-aac.mp4',
    kind: 'video',
    streams: [
      { codec_type: 'video', codec_name: 'h264' },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    ffmpegArgs: (out) => [
      ...colourInputs,
      ...sineInput,
      '-filter_complex',
      VIDEO_FILTER,
      '-map',
      '[v]',
      '-map',
      '3:a',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-threads',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '48k',
      '-movflags',
      '+faststart',
      '-y',
      out,
    ],
  },
  {
    name: 'vp9.webm',
    kind: 'video',
    streams: [{ codec_type: 'video', codec_name: 'vp9' }],
    ffmpegArgs: (out) => [
      ...colourInputs,
      '-filter_complex',
      VIDEO_FILTER,
      '-map',
      '[v]',
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '200k',
      '-threads',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-y',
      out,
    ],
  },
  {
    name: 'tone.m4a',
    kind: 'audio',
    streams: [{ codec_type: 'audio', codec_name: 'aac' }],
    ffmpegArgs: (out) => [
      ...sineInput,
      '-map',
      '0:a',
      '-c:a',
      'aac',
      '-b:a',
      '48k',
      '-movflags',
      '+faststart',
      '-y',
      out,
    ],
  },
];

export function meanRgb(buffer) {
  if (buffer.length % 3 !== 0)
    throw new Error(`raw RGB frame size ${buffer.length} is not a multiple of 3`);
  let r = 0,
    g = 0,
    b = 0;
  for (let i = 0; i < buffer.length; i += 3) {
    r += buffer[i];
    g += buffer[i + 1];
    b += buffer[i + 2];
  }
  const n = buffer.length / 3;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

export function isSegmentColour(mean, rgb) {
  // On-channels must be clearly lit (lavfi green is 128, the grey
  // "never paints" tile is ~35); off-channels must be dark (blue leaks a
  // little into green after YUV conversion, hence 110 not 60).
  return rgb.every((channel, i) => (channel > 0 ? mean[i] > 80 : mean[i] < 110));
}

// probe: parsed `ffprobe -show_format -show_streams -of json` output.
export function assertProbe(spec, probe) {
  const duration = Number(probe.format?.duration);
  if (!Number.isFinite(duration) || duration < 2.5 || duration > 3.5) {
    throw new Error(`${spec.name}: duration ${probe.format?.duration}s, expected ~3s`);
  }
  for (const want of spec.streams) {
    const found = (probe.streams ?? []).some(
      (s) => s.codec_type === want.codec_type && s.codec_name === want.codec_name
    );
    if (!found) throw new Error(`${spec.name}: no ${want.codec_type} stream ${want.codec_name}`);
  }
}

function run(cmd, args, { capture = false } = {}) {
  const result = spawnSync(cmd, args, {
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${result.status}`);
  return result.stdout;
}

export function generateFixtures(
  outDir,
  { ffmpeg = process.env.FFMPEG ?? 'ffmpeg', ffprobe = process.env.FFPROBE ?? 'ffprobe' } = {}
) {
  mkdirSync(outDir, { recursive: true });
  const manifest = { fixtures: [] };
  for (const spec of FIXTURE_SPECS) {
    const path = join(outDir, spec.name);
    run(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...spec.ffmpegArgs(path)]);
    const probe = JSON.parse(
      run(
        ffprobe,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-show_format',
          '-show_streams',
          '-of',
          'json',
          path,
        ],
        { capture: true }
      ).toString()
    );
    assertProbe(spec, probe);
    const bytes = readFileSync(path);
    const entry = {
      name: spec.name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      streams: probe.streams.map((s) => `${s.codec_type}:${s.codec_name}`),
      segments: [],
    };
    if (spec.kind === 'video') {
      for (const segment of SEGMENTS) {
        const frame = run(
          ffmpeg,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            String(segment.at),
            '-i',
            path,
            '-frames:v',
            '1',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            '-',
          ],
          { capture: true }
        );
        const mean = meanRgb(frame);
        if (!isSegmentColour(mean, segment.rgb)) {
          throw new Error(`${spec.name} @${segment.at}s: mean ${mean}, expected ${segment.name}`);
        }
        entry.segments.push({ at: segment.at, colour: segment.name, mean });
      }
    }
    manifest.fixtures.push(entry);
    console.log(`${spec.name}: ${entry.size} B sha256=${entry.sha256}`);
  }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const outDir = process.argv[2];
  if (!outDir) throw new Error('usage: node tools/cef-codecs/generate-fixtures.mjs <out-dir>');
  generateFixtures(outDir);
}
