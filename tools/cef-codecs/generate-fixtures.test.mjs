import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_SPECS, assertProbe, isSegmentColour, meanRgb } from './generate-fixtures.mjs';

test('fixture specs cover H.264+AAC, VP9 and a standalone AAC tone', () => {
  const byName = Object.fromEntries(FIXTURE_SPECS.map((s) => [s.name, s]));
  assert.deepEqual(byName['h264-aac.mp4'].streams, [
    { codec_type: 'video', codec_name: 'h264' },
    { codec_type: 'audio', codec_name: 'aac' },
  ]);
  assert.deepEqual(byName['vp9.webm'].streams, [{ codec_type: 'video', codec_name: 'vp9' }]);
  assert.deepEqual(byName['tone.m4a'].streams, [{ codec_type: 'audio', codec_name: 'aac' }]);
  for (const spec of FIXTURE_SPECS) {
    const args = spec.ffmpegArgs('/tmp/out.bin').join(' ');
    assert.ok(!args.includes('http'), `${spec.name} must be generated offline`);
  }
});

test('meanRgb and segment colour checks', () => {
  assert.deepEqual(meanRgb(Buffer.from([255, 0, 0, 255, 0, 0])), [255, 0, 0]);
  assert.ok(isSegmentColour([248, 12, 9], [255, 0, 0]));
  assert.ok(!isSegmentColour([35, 36, 40], [255, 0, 0])); // the grey "never paints" tile
  assert.ok(isSegmentColour([0, 127, 0], [0, 128, 0])); // lavfi green
  assert.ok(!isSegmentColour([0, 127, 0], [255, 0, 0]));
  assert.throws(() => meanRgb(Buffer.from([1, 2])), /multiple of 3/);
});

test('assertProbe requires the expected streams and a ~3s duration', () => {
  const spec = FIXTURE_SPECS[0];
  const probe = (streams, duration = '3.000000') => ({ format: { duration }, streams });
  assert.doesNotThrow(() =>
    assertProbe(
      spec,
      probe([
        { codec_type: 'video', codec_name: 'h264' },
        { codec_type: 'audio', codec_name: 'aac' },
      ])
    )
  );
  assert.throws(
    () => assertProbe(spec, probe([{ codec_type: 'video', codec_name: 'vp9' }])),
    /no video stream h264/
  );
  assert.throws(
    () => assertProbe(spec, probe([{ codec_type: 'video', codec_name: 'h264' }], '9')),
    /duration/
  );
});
