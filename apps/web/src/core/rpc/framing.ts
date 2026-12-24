/** The binary framing of core calls to the native core (desktop.ts, loopback.ts) */
import type { Encoded } from './runtime';

const text = new TextEncoder();
const utf8 = new TextDecoder();

/** One binary body: header length, header JSON, then the blobs back to back */
export function frame(method: string, self: number | null, args: Encoded): Uint8Array {
  const header = text.encode(
    JSON.stringify({ method, self, args: args.json, blobs: args.blobs.map((b) => b.length) })
  );
  const size = 4 + header.length + args.blobs.reduce((n, b) => n + b.length, 0);
  const body = new Uint8Array(size);
  new DataView(body.buffer).setUint32(0, header.length, true);
  body.set(header, 4);
  let offset = 4 + header.length;
  for (const blob of args.blobs) {
    body.set(blob, offset);
    offset += blob.length;
  }
  return body;
}

/**
 * JSON length, JSON, blob count, then each blob with its length. A length past the end of the
 * reply throws instead of reading a short or empty part.
 */
export function unframe(buffer: ArrayBuffer): Encoded {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const take = (offset: number, length: number) => {
    if (offset + length > bytes.length) throw new Error('malformed reply from the core');
    return offset + length;
  };
  const u32 = (offset: number) => {
    take(offset, 4);
    return view.getUint32(offset, true);
  };
  const jsonLength = u32(0);
  let offset = take(4, jsonLength);
  const json = utf8.decode(bytes.subarray(4, offset));
  const count = u32(offset);
  offset += 4;
  const blobs: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const length = u32(offset);
    offset += 4;
    const end = take(offset, length);
    blobs.push(bytes.slice(offset, end));
    offset = end;
  }
  return { json, blobs };
}
