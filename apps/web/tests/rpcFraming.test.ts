import test from 'node:test';
import assert from 'node:assert/strict';
import { frame, unframe } from '../src/core/rpc/framing.ts';

/** A reply as the native core frames it: JSON length, JSON, blob count, blobs with lengths */
function reply(json: string, blobs: Uint8Array[], lie = 0): ArrayBuffer {
  const text = new TextEncoder().encode(json);
  const size = 8 + text.length + blobs.reduce((n, b) => n + 4 + b.length, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, text.length, true);
  bytes.set(text, 4);
  let offset = 4 + text.length;
  view.setUint32(offset, blobs.length, true);
  offset += 4;
  for (const blob of blobs) {
    view.setUint32(offset, blob.length + lie, true);
    bytes.set(blob, offset + 4);
    offset += 4 + blob.length;
  }
  return bytes.buffer;
}

test('a reply and its blobs unframe', () => {
  const decoded = unframe(reply('{"a":1}', [new Uint8Array([1, 2]), new Uint8Array([3])]));
  assert.equal(decoded.json, '{"a":1}');
  assert.deepEqual(
    decoded.blobs.map((b) => [...b]),
    [[1, 2], [3]]
  );
});

test('a length past the end of the reply is refused', () => {
  assert.throws(() => unframe(reply('{}', [new Uint8Array([1])], 10)));
  assert.throws(() => unframe(new Uint8Array([200, 0, 0, 0, 1]).buffer));
});

test('a call frames its header and blobs', () => {
  const body = frame('A.b', 3, { json: '[1]', blobs: [new Uint8Array([9])] });
  const length = new DataView(body.buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length)));
  assert.deepEqual(header, { method: 'A.b', self: 3, args: '[1]', blobs: [1] });
  assert.deepEqual([...body.subarray(4 + length)], [9]);
});
