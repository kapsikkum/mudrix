import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addCounter128BE,
  alignedBlockRange,
  canStreamWebMedia,
  decryptCtrRange,
  parseRangeHeader,
} from '../src/bridge/webMediaStream.ts';

test('parseRangeHeader handles open-ended, bounded, case-insensitive, and invalid headers', () => {
  assert.deepEqual(parseRangeHeader('bytes=0-1'), { start: 0, end: 1 });
  assert.deepEqual(parseRangeHeader('bytes=5-'), { start: 5, end: null });
  assert.deepEqual(parseRangeHeader('bytes=5-9'), { start: 5, end: 9 });
  assert.deepEqual(parseRangeHeader('BYTES=16-31'), { start: 16, end: 31 });
  assert.equal(parseRangeHeader('bytes=100-50'), null);
  assert.equal(parseRangeHeader('bytes=-500'), null);
  assert.equal(parseRangeHeader('bytes=0-1, 2-3'), null);
  assert.equal(parseRangeHeader('items=0-1'), null);
  assert.equal(parseRangeHeader(null), null);
});

test('alignedBlockRange expands inclusive byte ranges to 16-byte AES blocks', () => {
  assert.deepEqual(alignedBlockRange(0, 15), {
    alignedStart: 0,
    alignedEnd: 15,
    startBlock: 0n,
    sliceOffset: 0,
    length: 16,
  });
  assert.deepEqual(alignedBlockRange(17, 35), {
    alignedStart: 16,
    alignedEnd: 47,
    startBlock: 1n,
    sliceOffset: 1,
    length: 19,
  });
  assert.deepEqual(alignedBlockRange(32, 32), {
    alignedStart: 32,
    alignedEnd: 47,
    startBlock: 2n,
    sliceOffset: 0,
    length: 1,
  });
});

test('addCounter128BE increments big-endian counters with 64-bit carry and 128-bit wrap', () => {
  const iv = new Uint8Array(16);
  iv[15] = 0xfe;
  assert.deepEqual(addCounter128BE(iv, 0n), iv);

  const carryIv = new Uint8Array(16);
  carryIv.fill(0xff, 8);
  const carried = addCounter128BE(carryIv, 1n);
  const expectedCarry = new Uint8Array(16);
  expectedCarry[7] = 1;
  assert.deepEqual(carried, expectedCarry);

  const maxIv = new Uint8Array(16).fill(0xff);
  assert.deepEqual(addCounter128BE(maxIv, 1n), new Uint8Array(16));
});

test('decryptCtrRange matches full-file AES-256-CTR decryption across carry boundary', async () => {
  const keyBytes = new Uint8Array(32);
  for (let i = 0; i < keyBytes.byteLength; i++) keyBytes[i] = (i * 7 + 3) & 0xff;
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CTR' }, false, [
    'encrypt',
    'decrypt',
  ]);
  const plain = new Uint8Array(73);
  for (let i = 0; i < plain.byteLength; i++) plain[i] = (i * 13 + 5) & 0xff;

  const iv = new Uint8Array(16);
  iv[7] = 0x12;
  iv.fill(0xff, 8);
  iv[15] = 0xfe; // block 0 = ...12 fff...fe, block 1 = ...12 fff...ff, block 2 = ...13 000...00

  // Encrypt block-by-block with Ctr128BE semantics so the carry boundary is exact.
  const ciphertext = new Uint8Array(plain.byteLength);
  for (let block = 0; block * 16 < plain.byteLength; block++) {
    const start = block * 16;
    const end = Math.min(plain.byteLength, start + 16);
    const counter = new Uint8Array(addCounter128BE(iv, BigInt(block)));
    const enc = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-CTR', counter, length: 64 },
        key,
        plain.subarray(start, end)
      )
    );
    ciphertext.set(enc, start);
  }

  for (const [start, end] of [
    [0, 1],
    [17, 52],
    [32, 32],
    [60, 72],
    [0, 72],
  ]) {
    const { alignedStart, alignedEnd } = alignedBlockRange(start, end);
    const slice = ciphertext.subarray(
      alignedStart,
      Math.min(alignedEnd + 1, ciphertext.byteLength)
    );
    const decrypted = await decryptCtrRange(slice, key, iv, start, end);
    assert.deepEqual(decrypted, plain.subarray(start, end + 1));
  }
});

test('canStreamWebMedia returns false when service worker and OPFS are unavailable', () => {
  assert.equal(canStreamWebMedia(), false);
});
