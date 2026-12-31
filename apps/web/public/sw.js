const STREAM_PREFIX = '__mudrix_stream__/';
const OPFS_DIR = 'mudrix-streams';
const MAX_STREAMS = 8;
const MAX_STREAM_BYTES = 8 * 1024 * 1024 * 1024;
const SEG_SIZE = 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;
const AES_BLOCK_BYTES = 16;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const streams = new Map();
const tokenByKey = new Map();
let streamsRootPromise = null;

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function createSha256() {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const buf = new Uint8Array(64);
  let bufLen = 0;
  let totalBytes = 0;

  function compress(block, offset) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] =
        ((block[idx] << 24) | (block[idx + 1] << 16) | (block[idx + 2] << 8) | block[idx + 3]) >>>
        0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  function feed(bytes) {
    let offset = 0;
    if (bufLen > 0) {
      const take = Math.min(64 - bufLen, bytes.byteLength);
      buf.set(bytes.subarray(0, take), bufLen);
      bufLen += take;
      offset += take;
      if (bufLen === 64) {
        compress(buf, 0);
        bufLen = 0;
      }
    }
    while (offset + 64 <= bytes.byteLength) {
      compress(bytes, offset);
      offset += 64;
    }
    if (offset < bytes.byteLength) {
      buf.set(bytes.subarray(offset), 0);
      bufLen = bytes.byteLength - offset;
    }
  }

  return {
    update(bytes) {
      totalBytes += bytes.byteLength;
      feed(bytes);
    },
    digest() {
      const padLen = bufLen < 56 ? 64 - bufLen : 128 - bufLen;
      const pad = new Uint8Array(padLen);
      pad[0] = 0x80;
      const view = new DataView(pad.buffer);
      view.setUint32(padLen - 8, Math.floor(totalBytes / 0x20000000) >>> 0, false);
      view.setUint32(padLen - 4, (totalBytes << 3) >>> 0, false);
      feed(pad);
      const out = new Uint8Array(32);
      const outView = new DataView(out.buffer);
      outView.setUint32(0, h0, false);
      outView.setUint32(4, h1, false);
      outView.setUint32(8, h2, false);
      outView.setUint32(12, h3, false);
      outView.setUint32(16, h4, false);
      outView.setUint32(20, h5, false);
      outView.setUint32(24, h6, false);
      outView.setUint32(28, h7, false);
      return out;
    },
  };
}

function bytesEqual(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function canUseOpfsStreams() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof self.FileSystemFileHandle?.prototype?.createWritable === 'function' &&
    typeof self.crypto?.subtle?.importKey === 'function'
  );
}

function getStreamsRoot() {
  if (!streamsRootPromise) {
    streamsRootPromise = navigator.storage
      .getDirectory()
      .then((root) => root.getDirectoryHandle(OPFS_DIR, { create: true }))
      .catch((err) => {
        streamsRootPromise = null;
        throw err;
      });
  }
  return streamsRootPromise;
}

async function cleanupStaleStreamDirs() {
  streamsRootPromise = null;
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
    return;
  }
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR, { recursive: true });
  } catch {
    // Missing directory or unsupported OPFS
  }
}

function newToken() {
  const bytes = new Uint8Array(16);
  self.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function parseRangeHeader(header) {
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

function alignedBlockRange(start, end) {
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

function addCounter128BE(iv, blockOffset) {
  let value = 0n;
  for (let i = 0; i < AES_BLOCK_BYTES; i++) {
    value = (value << 8n) | BigInt(iv[i]);
  }
  value = (value + blockOffset) & ((1n << 128n) - 1n);
  const out = new Uint8Array(AES_BLOCK_BYTES);
  for (let i = AES_BLOCK_BYTES - 1; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function toArrayBuffer(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function decryptCtrRange(alignedCiphertext, cryptoKey, iv, start, end) {
  const { startBlock, sliceOffset, length } = alignedBlockRange(start, end);
  const out = new Uint8Array(alignedCiphertext.byteLength);
  const maxSafeBlocks = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / AES_BLOCK_BYTES));
  let byteOffset = 0;
  let currentBlock = startBlock;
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
      await self.crypto.subtle.decrypt(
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

function playableMime(mime) {
  if (
    typeof mime === 'string' &&
    (mime.startsWith('video/') || mime.startsWith('audio/')) &&
    /^[\x20-\x7e]+$/.test(mime)
  ) {
    return mime;
  }
  return 'application/octet-stream';
}

function isHttpUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function tokenFromUrl(url) {
  if (typeof url !== 'string') return null;
  const prefix = self.registration.scope + STREAM_PREFIX;
  if (!url.startsWith(prefix)) return null;
  const token = url.slice(prefix.length).split('?')[0].split('#')[0];
  return /^[0-9a-f]{32}$/.test(token) ? token : null;
}

function notifyWaiters(entry) {
  const pending = entry.waiters.splice(0);
  for (const resolve of pending) resolve();
}

function isReady(entry, want) {
  if (entry.closed || entry.failed !== null || entry.done) return true;
  const reachesEnd = entry.total !== null && want >= entry.total;
  const verify = Boolean(entry.cipher) || !entry.confirmed;
  if (verify && reachesEnd) return false;
  const target = entry.total !== null ? Math.min(want, entry.total) : want;
  return entry.len >= target;
}

function waitForBytes(entry, want) {
  if (isReady(entry, want)) return Promise.resolve();
  return new Promise((resolve) => {
    entry.waiters.push(() => {
      if (isReady(entry, want)) {
        resolve();
      } else {
        waitForBytes(entry, want).then(resolve);
      }
    });
  });
}

async function deleteEntryDir(entry) {
  await entry.flushChain.catch(() => {});
  try {
    const root = await getStreamsRoot();
    await root.removeEntry(entry.token, { recursive: true });
  } catch {
    // Already removed
  }
}

function closeEntry(entry) {
  if (entry.closed) return Promise.resolve();
  entry.closed = true;
  entry.attempt += 1;
  entry.abort?.abort();
  entry.abort = null;
  entry.flushing.clear();
  entry.currentBuf = new Uint8Array(0);
  entry.currentLen = 0;
  streams.delete(entry.token);
  if (tokenByKey.get(entry.key) === entry.token) {
    tokenByKey.delete(entry.key);
  }
  notifyWaiters(entry);
  return deleteEntryDir(entry);
}

function touchEntry(entry) {
  streams.delete(entry.token);
  streams.set(entry.token, entry);
}

async function writeSegment(entry, segIndex, bytes, attempt) {
  try {
    if (entry.closed || attempt !== entry.attempt || !entry.dir) return;
    const handle = await entry.dir.getFileHandle(String(segIndex), { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  } catch (err) {
    if (!entry.closed && attempt === entry.attempt) {
      entry.flushError = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (attempt === entry.attempt) {
      entry.flushing.delete(segIndex);
    }
  }
}

function failAttempt(entry, attempt, message) {
  if (entry.closed || attempt !== entry.attempt) return;
  entry.failed = message;
  entry.downloading = false;
  entry.abort = null;
  notifyWaiters(entry);
}

function startDownload(entry) {
  if (entry.downloading || entry.done || entry.closed) return;
  const attempt = ++entry.attempt;
  entry.abort?.abort();
  const controller = new AbortController();
  entry.abort = controller;
  entry.downloading = true;
  entry.failed = null;
  entry.flushError = null;
  entry.len = 0;
  entry.total = entry.sizeHint;
  entry.confirmed = false;
  entry.flushing.clear();
  entry.currentSeg = 0;
  entry.currentBuf = new Uint8Array(SEG_SIZE);
  entry.currentLen = 0;
  const previousFlush = entry.flushChain;
  entry.flushChain = Promise.resolve();
  void runDownload(entry, attempt, controller, previousFlush);
}

async function runDownload(entry, attempt, controller, previousFlush) {
  try {
    await previousFlush.catch(() => {});
    if (entry.closed || attempt !== entry.attempt) return;

    const root = await getStreamsRoot();
    try {
      await root.removeEntry(entry.token, { recursive: true });
    } catch {
      // Directory does not exist yet
    }
    if (entry.closed || attempt !== entry.attempt) return;
    entry.dir = await root.getDirectoryHandle(entry.token, { create: true });

    const headers = entry.authorization ? { Authorization: entry.authorization } : undefined;
    const response = await fetch(entry.url, {
      headers,
      signal: controller.signal,
      credentials: 'omit',
    });
    if (entry.closed || attempt !== entry.attempt) return;
    if (!response.ok || !response.body) {
      failAttempt(entry, attempt, `media download failed: ${response.status}`);
      return;
    }

    const clHeader = response.headers.get('content-length');
    const announced =
      clHeader !== null && /^\d+$/.test(clHeader.trim()) ? Number(clHeader.trim()) : null;
    if (announced !== null && Number.isSafeInteger(announced) && announced >= 0) {
      entry.total = announced;
      entry.confirmed = true;
    } else {
      entry.total = entry.sizeHint;
      entry.confirmed = false;
    }
    notifyWaiters(entry);

    const sha = entry.cipher ? createSha256() : null;
    const reader = response.body.getReader();
    let reading = true;
    while (reading) {
      const { value, done } = await reader.read();
      if (entry.closed || attempt !== entry.attempt) {
        void reader.cancel().catch(() => {});
        return;
      }
      if (done) {
        reading = false;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      if (entry.len + value.byteLength > MAX_STREAM_BYTES) {
        void reader.cancel().catch(() => {});
        failAttempt(entry, attempt, 'media is too large');
        return;
      }
      if (sha) sha.update(value);

      let offset = 0;
      while (offset < value.byteLength) {
        const room = SEG_SIZE - entry.currentLen;
        const take = Math.min(room, value.byteLength - offset);
        entry.currentBuf.set(value.subarray(offset, offset + take), entry.currentLen);
        entry.currentLen += take;
        offset += take;
        entry.len += take;
        if (entry.total !== null && entry.len > entry.total) {
          entry.total = null;
        }
        if (entry.currentLen === SEG_SIZE) {
          const segIndex = entry.currentSeg;
          const full = entry.currentBuf;
          entry.flushing.set(segIndex, full);
          entry.currentSeg += 1;
          entry.currentBuf = new Uint8Array(SEG_SIZE);
          entry.currentLen = 0;
          await entry.flushChain;
          if (entry.closed || attempt !== entry.attempt) {
            entry.flushing.delete(segIndex);
            void reader.cancel().catch(() => {});
            return;
          }
          if (entry.flushError !== null) {
            entry.flushing.delete(segIndex);
            void reader.cancel().catch(() => {});
            failAttempt(entry, attempt, entry.flushError);
            return;
          }
          entry.flushChain = writeSegment(entry, segIndex, full, attempt);
        }
        notifyWaiters(entry);
      }
    }

    if (entry.currentLen > 0) {
      const segIndex = entry.currentSeg;
      const tail = entry.currentBuf.slice(0, entry.currentLen);
      entry.flushing.set(segIndex, tail);
      entry.currentSeg += 1;
      entry.currentBuf = new Uint8Array(0);
      entry.currentLen = 0;
      await entry.flushChain;
      if (entry.closed || attempt !== entry.attempt) {
        entry.flushing.delete(segIndex);
        return;
      }
      if (entry.flushError !== null) {
        entry.flushing.delete(segIndex);
        failAttempt(entry, attempt, entry.flushError);
        return;
      }
      entry.flushChain = writeSegment(entry, segIndex, tail, attempt);
    }
    await entry.flushChain;
    if (entry.closed || attempt !== entry.attempt) return;
    if (entry.flushError !== null) {
      failAttempt(entry, attempt, entry.flushError);
      return;
    }

    if (sha && !bytesEqual(sha.digest(), entry.cipher.sha256)) {
      failAttempt(entry, attempt, 'encrypted attachment hash mismatch');
      return;
    }

    entry.total = entry.len;
    entry.confirmed = true;
    entry.done = true;
    entry.downloading = false;
    entry.abort = null;
    notifyWaiters(entry);
  } catch (err) {
    failAttempt(entry, attempt, err instanceof Error ? err.message : String(err));
  }
}

async function readRawRange(entry, start, endInclusive, attempt) {
  const out = new Uint8Array(endInclusive - start + 1);
  let writePos = 0;
  let pos = start;
  while (pos <= endInclusive) {
    if (entry.closed || attempt !== entry.attempt) {
      throw new Error('stream closed');
    }
    const segIndex = Math.floor(pos / SEG_SIZE);
    const segOffset = pos % SEG_SIZE;
    const take = Math.min(SEG_SIZE - segOffset, endInclusive - pos + 1);
    if (segIndex === entry.currentSeg) {
      out.set(entry.currentBuf.subarray(segOffset, segOffset + take), writePos);
    } else if (entry.flushing.has(segIndex)) {
      out.set(entry.flushing.get(segIndex).subarray(segOffset, segOffset + take), writePos);
    } else {
      const handle = await entry.dir.getFileHandle(String(segIndex));
      const file = await handle.getFile();
      const buf = new Uint8Array(await file.slice(segOffset, segOffset + take).arrayBuffer());
      if (entry.closed || attempt !== entry.attempt) {
        throw new Error('stream closed');
      }
      if (buf.byteLength !== take) {
        throw new Error('truncated media segment');
      }
      out.set(buf, writePos);
    }
    pos += take;
    writePos += take;
  }
  return out;
}

async function readStreamChunk(entry, start, max) {
  startDownload(entry);
  const want = start + max;
  await waitForBytes(entry, want);
  if (entry.closed) throw new Error('stream closed');
  if (entry.failed !== null) throw new Error(entry.failed);
  const total = entry.total !== null ? entry.total : entry.done ? entry.len : null;
  const endExclusive = Math.min(want, entry.len);
  if (start >= endExclusive) {
    return { bytes: new Uint8Array(0), total };
  }
  const endInclusive = endExclusive - 1;
  const attempt = entry.attempt;
  if (!entry.cipher) {
    const bytes = await readRawRange(entry, start, endInclusive, attempt);
    return { bytes, total };
  }
  const { alignedStart, alignedEnd } = alignedBlockRange(start, endInclusive);
  const cipherEnd = Math.min(alignedEnd, entry.len - 1);
  const ciphertext = await readRawRange(entry, alignedStart, cipherEnd, attempt);
  const bytes = await decryptCtrRange(
    ciphertext,
    entry.cipher.cryptoKey,
    entry.cipher.iv,
    start,
    endInclusive
  );
  return { bytes, total };
}

async function handleStreamOpen(data) {
  if (!canUseOpfsStreams()) {
    return { ok: false, error: 'OPFS streaming is unavailable' };
  }
  if (!data || typeof data.key !== 'string' || !isHttpUrl(data.url)) {
    return { ok: false, error: 'invalid stream request' };
  }
  const existingToken = tokenByKey.get(data.key);
  if (existingToken) {
    const existing = streams.get(existingToken);
    if (existing && !existing.closed) {
      touchEntry(existing);
      return { ok: true, streamUrl: self.registration.scope + STREAM_PREFIX + existing.token };
    }
    tokenByKey.delete(data.key);
  }

  let cipher = null;
  if (data.cipher) {
    const keyBytes = data.cipher.key instanceof Uint8Array ? data.cipher.key : null;
    const ivBytes = data.cipher.iv instanceof Uint8Array ? data.cipher.iv : null;
    const hashBytes = data.cipher.sha256 instanceof Uint8Array ? data.cipher.sha256 : null;
    if (
      !keyBytes ||
      keyBytes.byteLength !== 32 ||
      !ivBytes ||
      ivBytes.byteLength !== AES_BLOCK_BYTES ||
      !hashBytes ||
      hashBytes.byteLength !== 32
    ) {
      return { ok: false, error: 'invalid stream cipher' };
    }
    const cryptoKey = await self.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(keyBytes),
      { name: 'AES-CTR' },
      false,
      ['decrypt']
    );
    cipher = {
      cryptoKey,
      iv: new Uint8Array(ivBytes),
      sha256: new Uint8Array(hashBytes),
    };
  }

  const sizeHint =
    typeof data.size === 'number' &&
    Number.isSafeInteger(data.size) &&
    data.size >= 1 &&
    data.size <= MAX_STREAM_BYTES
      ? data.size
      : null;

  const token = newToken();
  const entry = {
    token,
    key: data.key,
    url: data.url,
    authorization: typeof data.authorization === 'string' ? data.authorization : null,
    mimetype: playableMime(data.mimetype),
    sizeHint,
    cipher,
    dir: null,
    len: 0,
    total: sizeHint,
    confirmed: false,
    done: false,
    failed: null,
    flushError: null,
    downloading: false,
    closed: false,
    attempt: 0,
    abort: null,
    waiters: [],
    currentSeg: 0,
    currentBuf: new Uint8Array(0),
    currentLen: 0,
    flushing: new Map(),
    flushChain: Promise.resolve(),
  };

  while (streams.size >= MAX_STREAMS) {
    const oldest = streams.values().next().value;
    if (!oldest) break;
    void closeEntry(oldest);
  }
  streams.set(token, entry);
  tokenByKey.set(entry.key, token);
  return { ok: true, streamUrl: self.registration.scope + STREAM_PREFIX + token };
}

async function handleStreamClose(data) {
  const token =
    (typeof data?.token === 'string' && /^[0-9a-f]{32}$/.test(data.token) ? data.token : null) ??
    tokenFromUrl(data?.url);
  if (!token) return { ok: true };
  const entry = streams.get(token);
  if (entry) await closeEntry(entry);
  return { ok: true };
}

async function handleStreamClear() {
  const all = Array.from(streams.values());
  await Promise.all(all.map((entry) => closeEntry(entry)));
  await cleanupStaleStreamDirs();
  return { ok: true };
}

async function handleStreamFetch(request, token) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, statusText: 'Method Not Allowed' });
  }
  const entry = streams.get(token);
  if (!entry || entry.closed) {
    return new Response(null, { status: 404, statusText: 'Not Found' });
  }
  touchEntry(entry);

  if (request.method === 'HEAD') {
    const headers = {
      'Content-Type': entry.mimetype,
      'Accept-Ranges': 'bytes',
    };
    if (entry.total !== null) {
      headers['Content-Length'] = String(entry.total);
    }
    return new Response(null, { status: 200, headers });
  }

  const parsedRange = parseRangeHeader(request.headers.get('range'));
  let rangeForReply = parsedRange;
  let start = parsedRange ? parsedRange.start : 0;
  let end = parsedRange ? parsedRange.end : null;
  let first;
  let total;

  try {
    const firstSize =
      end !== null ? Math.min(CHUNK_SIZE, Math.max(1, end - start + 1)) : CHUNK_SIZE;
    const result = await readStreamChunk(entry, start, firstSize);
    first = result.bytes;
    total = result.total;
    if (first.byteLength === 0) {
      return new Response(null, {
        status: 416,
        statusText: 'Range Not Satisfiable',
        headers: { 'Content-Range': `bytes */${total !== null ? total : '*'}` },
      });
    }
    // Without a known total length, serve from byte 0 instead of stalling until EOF.
    if (total === null && (start !== 0 || end !== null)) {
      const reset = await readStreamChunk(entry, 0, CHUNK_SIZE);
      first = reset.bytes;
      total = reset.total;
      start = 0;
      end = null;
      rangeForReply = null;
    }
  } catch {
    return new Response(null, { status: 502, statusText: 'Bad Gateway' });
  }

  const effectiveRange = total !== null ? rangeForReply : null;
  const partial = total !== null && effectiveRange !== null;
  const effectiveEnd =
    end !== null ? (total !== null ? Math.min(end, Math.max(0, total - 1)) : end) : null;
  const headers = {
    'Content-Type': entry.mimetype,
    'Accept-Ranges': 'bytes',
  };
  if (total !== null) {
    const rangeEnd = effectiveEnd !== null ? effectiveEnd : Math.max(0, total - 1);
    if (partial) {
      headers['Content-Range'] = `bytes ${start}-${rangeEnd}/${total}`;
    }
    headers['Content-Length'] = String(Math.max(0, rangeEnd - start + 1));
  }

  if (effectiveEnd !== null) {
    const room = Math.max(1, effectiveEnd - start + 1);
    if (first.byteLength > room) first = first.subarray(0, room);
  }

  let sentFirst = false;
  let position = start;
  let stopped = false;
  const body = new ReadableStream({
    async pull(controller) {
      if (stopped) return;
      try {
        let chunk;
        if (!sentFirst) {
          sentFirst = true;
          chunk = first;
        } else {
          const nextSize =
            effectiveEnd !== null
              ? Math.min(CHUNK_SIZE, Math.max(1, effectiveEnd - position + 1))
              : CHUNK_SIZE;
          const next = await readStreamChunk(entry, position, nextSize);
          if (total !== null && next.total !== total) {
            controller.error(new Error('media length changed'));
            return;
          }
          if (next.bytes.byteLength === 0) {
            if (total !== null && position < total) {
              controller.error(new Error('media ended early'));
              return;
            }
            controller.close();
            return;
          }
          chunk = next.bytes;
          if (effectiveEnd !== null) {
            const room = Math.max(1, effectiveEnd - position + 1);
            if (chunk.byteLength > room) chunk = chunk.subarray(0, room);
          }
        }
        controller.enqueue(chunk);
        position += chunk.byteLength;
        const done =
          (total !== null && position >= total) ||
          (effectiveEnd !== null && position > effectiveEnd);
        if (done) controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      stopped = true;
    },
  });

  return new Response(body, {
    status: partial ? 206 : 200,
    headers,
  });
}

function reply(event, payload) {
  event.ports?.[0]?.postMessage(payload);
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), cleanupStaleStreamDirs()]));
});

self.addEventListener('message', (event) => {
  const type = event.data?.type;
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (type === 'MUDRIX_STREAM_OPEN') {
    event.waitUntil(
      handleStreamOpen(event.data)
        .then((res) => reply(event, res))
        .catch((err) =>
          reply(event, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
    );
    return;
  }
  if (type === 'MUDRIX_STREAM_CLOSE') {
    event.waitUntil(handleStreamClose(event.data).then((res) => reply(event, res)));
    return;
  }
  if (type === 'MUDRIX_STREAM_CLEAR') {
    event.waitUntil(handleStreamClear().then((res) => reply(event, res)));
  }
});

self.addEventListener('fetch', (event) => {
  const token = tokenFromUrl(event.request.url);
  if (!token) return;
  event.respondWith(handleStreamFetch(event.request, token));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const roomUrl = event.notification.data?.url;
  const targetUrl = roomUrl ? new URL(roomUrl, self.location.origin).href : null;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      if (clientList.length > 0) {
        const client = clientList[0];
        if (targetUrl) client.postMessage({ type: 'navigateTo', url: targetUrl });
        return client.focus();
      }
      if (self.clients.openWindow)
        return self.clients.openWindow(targetUrl ?? self.registration.scope);
      return undefined;
    })
  );
});
