import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sniffMimeType } from '../src/util/sniffMimeType.ts';

const bytes = (...parts: (string | number[])[]): Uint8Array =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part
    )
  );

test('recognises common image, audio and video headers', () => {
  assert.equal(sniffMimeType(bytes([0x89], 'PNG\r\n\x1a\n')), 'image/png');
  assert.equal(sniffMimeType(bytes([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffMimeType(bytes('GIF89a')), 'image/gif');
  assert.equal(sniffMimeType(bytes('RIFF', [0, 0, 0, 0], 'WEBP')), 'image/webp');
  assert.equal(sniffMimeType(bytes('RIFF', [0, 0, 0, 0], 'WAVE')), 'audio/wav');
  assert.equal(sniffMimeType(bytes([0, 0, 0, 0x20], 'ftypavif')), 'image/avif');
  assert.equal(sniffMimeType(bytes([0, 0, 0, 0x20], 'ftypM4A ')), 'audio/mp4');
  assert.equal(sniffMimeType(bytes([0, 0, 0, 0x20], 'ftypisom')), 'video/mp4');
  assert.equal(sniffMimeType(bytes([0x1a, 0x45, 0xdf, 0xa3])), 'video/webm');
  assert.equal(sniffMimeType(bytes('OggS')), 'audio/ogg');
  assert.equal(sniffMimeType(bytes('ID3')), 'audio/mpeg');
  assert.equal(sniffMimeType(bytes('%PDF-1.7')), 'application/pdf');
});

test('returns null for unknown or short input', () => {
  assert.equal(sniffMimeType(bytes('<svg xmlns="http://www.w3.org/2000/svg">')), null);
  assert.equal(sniffMimeType(bytes('RIFF')), null);
  assert.equal(sniffMimeType(new Uint8Array()), null);
});
