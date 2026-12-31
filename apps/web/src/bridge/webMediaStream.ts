import type { MediaSource } from '@mudrix/core';

const AES_BLOCK_BYTES = 16;
const SW_MESSAGE_TIMEOUT_MS = 5000;
const STREAM_PREFIX = '__mudrix_stream__/';

export interface ByteRange {
  start: number;
  end: number | null;
}

export interface AlignedBlockRange {
  alignedStart: number;
  alignedEnd: number;
  startBlock: bigint;
  sliceOffset: number;
  length: number;
}

export interface MediaDownloadRequest {
  url: string;
  authorization: string | null;
}

export interface MediaRequestClient {
  mediaDownloadRequest?: (source: MediaSource) => Promise<MediaDownloadRequest>;
}

interface EncryptedCipherSpec {
  key: Uint8Array;
  iv: Uint8Array;
  sha256: Uint8Array;
}

interface StreamOpenReply {
  ok: boolean;
  streamUrl?: string;
  error?: string;
}

const openStreamsByUrl = new Map<string, { key: string; count: number }>();
const urlByKey = new Map<string, string>();

/** Parses a single `bytes=start-` or `bytes=start-end` HTTP Range header. */
export function parseRangeHeader(header: string | null): ByteRange | null {
  if (!header) return null;
  const match = /^bytes=\s*(\d+)-\s*(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (match[2] === '') return { start, end: null };
  const end = Number(match[2]);
  if (!Number.isSafeInteger(end) || end < start) return null;
  return { start, end };
}

/** Expands an inclusive byte range `[start, end]` to covering 16-byte AES block bounds. */
export function alignedBlockRange(start: number, end: number): AlignedBlockRange {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new Error('Invalid byte range');
  }
  const startBlock = BigInt(Math.floor(start / AES_BLOCK_BYTES));
  const alignedStart = Number(startBlock) * AES_BLOCK_BYTES;
  const endBlock = Math.floor(end / AES_BLOCK_BYTES);
  const alignedEnd = (endBlock + 1) * AES_BLOCK_BYTES - 1;
  return {
    alignedStart,
    alignedEnd,
    startBlock,
    sliceOffset: start - alignedStart,
    length: end - start + 1,
  };
}

/** Adds `blockOffset` to a 16-byte big-endian counter, matching `ctr::Ctr128BE`. */
export function addCounter128BE(iv: Uint8Array, blockOffset: bigint | number): Uint8Array {
  if (iv.byteLength !== AES_BLOCK_BYTES) {
    throw new Error('AES-CTR IV must be 16 bytes');
  }
  const offset = typeof blockOffset === 'bigint' ? blockOffset : BigInt(Math.trunc(blockOffset));
  if (offset < 0n) {
    throw new Error('AES-CTR block offset must be non-negative');
  }
  let value = 0n;
  for (let i = 0; i < AES_BLOCK_BYTES; i++) {
    value = (value << 8n) | BigInt(iv[i]);
  }
  value = (value + offset) & ((1n << 128n) - 1n);
  const out = new Uint8Array(AES_BLOCK_BYTES);
  for (let i = AES_BLOCK_BYTES - 1; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Decrypts the requested inclusive byte range `[start, end]` from an AES-256-CTR ciphertext slice
 * that begins at `alignedBlockRange(start, end).alignedStart`.
 */
export async function decryptCtrRange(
  alignedCiphertext: Uint8Array,
  key: CryptoKey | Uint8Array,
  iv: Uint8Array,
  start: number,
  end: number
): Promise<Uint8Array> {
  const { startBlock, sliceOffset, length } = alignedBlockRange(start, end);
  if (alignedCiphertext.byteLength < sliceOffset + length) {
    throw new Error('Ciphertext slice shorter than requested range');
  }
  const cryptoKey =
    key instanceof Uint8Array
      ? await crypto.subtle.importKey('raw', toArrayBuffer(key), { name: 'AES-CTR' }, false, [
          'decrypt',
        ])
      : key;
  const out = new Uint8Array(alignedCiphertext.byteLength);
  const maxSafeBlocks = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / AES_BLOCK_BYTES));
  let byteOffset = 0;
  let currentBlock = startBlock;
  // Split at the 64-bit low counter boundary so carry into the upper 64 bits matches Ctr128BE.
  while (byteOffset < alignedCiphertext.byteLength) {
    const counter = addCounter128BE(iv, currentBlock);
    let low64 = 0n;
    for (let i = 8; i < AES_BLOCK_BYTES; i++) {
      low64 = (low64 << 8n) | BigInt(counter[i]);
    }
    const blocksUntilCarry = (1n << 64n) - low64;
    const remainingBytes = alignedCiphertext.byteLength - byteOffset;
    const maxBytesThisCall =
      blocksUntilCarry > maxSafeBlocks
        ? remainingBytes
        : Math.min(remainingBytes, Number(blocksUntilCarry) * AES_BLOCK_BYTES);
    const chunk = toArrayBuffer(
      alignedCiphertext.subarray(byteOffset, byteOffset + maxBytesThisCall)
    );
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-CTR', counter: toArrayBuffer(counter), length: 64 },
        cryptoKey,
        chunk
      )
    );
    out.set(plain, byteOffset);
    byteOffset += maxBytesThisCall;
    currentBlock += blocksUntilCarry;
  }
  return out.subarray(sliceOffset, sliceOffset + length);
}

/** True when this browser can stream media ranges through the service worker and OPFS. */
export function canStreamWebMedia(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller) &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof crypto !== 'undefined' &&
    Boolean(crypto.subtle) &&
    typeof MessageChannel !== 'undefined'
  );
}

function decodeBase64(raw: string): Uint8Array | null {
  const normalized = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) return null;
  const rem = normalized.length % 4;
  if (rem === 1) return null;
  const padded = rem === 0 ? normalized : normalized + '='.repeat(4 - rem);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function parseEncryptedSpec(source: MediaSource): {
  valid: boolean;
  cipher: EncryptedCipherSpec | null;
} {
  if ('url' in source && typeof source.url === 'string') {
    return { valid: true, cipher: null };
  }
  if (!('file' in source) || !source.file || typeof source.file !== 'object') {
    return { valid: false, cipher: null };
  }
  const file = source.file as {
    url?: unknown;
    v?: unknown;
    key?: { kty?: unknown; alg?: unknown; k?: unknown } | null;
    iv?: unknown;
    hashes?: { sha256?: unknown } | null;
  };
  if (
    typeof file.url !== 'string' ||
    file.v !== 'v2' ||
    file.key?.kty !== 'oct' ||
    file.key?.alg !== 'A256CTR' ||
    typeof file.key.k !== 'string' ||
    typeof file.iv !== 'string' ||
    typeof file.hashes?.sha256 !== 'string'
  ) {
    return { valid: false, cipher: null };
  }
  const key = decodeBase64(file.key.k);
  const iv = decodeBase64(file.iv);
  const sha256 = decodeBase64(file.hashes.sha256);
  if (
    !key ||
    key.byteLength !== 32 ||
    !iv ||
    iv.byteLength !== 16 ||
    !sha256 ||
    sha256.byteLength !== 32
  ) {
    return { valid: false, cipher: null };
  }
  return { valid: true, cipher: { key, iv, sha256 } };
}

function playableMime(mime: string | null | undefined): string {
  if (
    mime &&
    (mime.startsWith('video/') || mime.startsWith('audio/')) &&
    /^[\x20-\x7e]+$/.test(mime)
  ) {
    return mime;
  }
  return 'application/octet-stream';
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function sendSwMessage<T>(controller: ServiceWorker, message: unknown): Promise<T | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, SW_MESSAGE_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve((event.data as T) ?? null);
    };
    try {
      controller.postMessage(message, [channel.port2]);
    } catch {
      clearTimeout(timer);
      channel.port1.close();
      resolve(null);
    }
  });
}

function isStreamUrl(url: string): boolean {
  return url.includes(STREAM_PREFIX);
}

/**
 * Registers a media stream with the active service worker and returns its virtual playback URL,
 * or `null` when streaming is unavailable so callers fall back to whole-file blob downloads.
 */
export async function openWebMediaStream(
  client: MediaRequestClient,
  source: MediaSource,
  mimetype: string | null | undefined,
  size: number | undefined
): Promise<string | null> {
  if (!canStreamWebMedia()) return null;
  const controller = navigator.serviceWorker.controller;
  if (!controller || typeof client.mediaDownloadRequest !== 'function') return null;
  const parsed = parseEncryptedSpec(source);
  if (!parsed.valid) return null;

  const key = JSON.stringify(source);
  const existingUrl = urlByKey.get(key);
  if (existingUrl) {
    const existing = openStreamsByUrl.get(existingUrl);
    if (existing) {
      existing.count += 1;
      return existingUrl;
    }
    urlByKey.delete(key);
  }

  let request: MediaDownloadRequest;
  try {
    request = await client.mediaDownloadRequest(source);
  } catch {
    return null;
  }
  if (!isHttpUrl(request.url)) return null;

  const reply = await sendSwMessage<StreamOpenReply>(controller, {
    type: 'MUDRIX_STREAM_OPEN',
    key,
    url: request.url,
    authorization: request.authorization ?? null,
    mimetype: playableMime(mimetype),
    size: typeof size === 'number' && size > 0 ? size : null,
    cipher: parsed.cipher,
  });
  if (!reply?.ok || !reply.streamUrl || !isStreamUrl(reply.streamUrl)) return null;

  const current = openStreamsByUrl.get(reply.streamUrl);
  if (current) {
    current.count += 1;
  } else {
    openStreamsByUrl.set(reply.streamUrl, { key, count: 1 });
    urlByKey.set(key, reply.streamUrl);
  }
  return reply.streamUrl;
}

/** Decrements a web media stream's reference count and releases its OPFS buffer on zero. */
export function closeWebMediaStream(url: string): void {
  const entry = openStreamsByUrl.get(url);
  if (!entry) return;
  if (entry.count > 1) {
    entry.count -= 1;
    return;
  }
  openStreamsByUrl.delete(url);
  if (urlByKey.get(entry.key) === url) urlByKey.delete(entry.key);
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'MUDRIX_STREAM_CLOSE', url });
  } catch {
    // best effort
  }
}

/** Drops every active web media stream and deletes buffered OPFS temp files (logout / switch). */
export function clearWebMediaStreams(): void {
  openStreamsByUrl.clear();
  urlByKey.clear();
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'MUDRIX_STREAM_CLEAR' });
  } catch {
    // best effort
  }
}
