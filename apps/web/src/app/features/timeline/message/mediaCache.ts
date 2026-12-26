import { getStoredUserId } from '@/const/accountStorage';
import { getSafeMimeType } from '@/util/safeMimeType';

export function mediaCacheDbName(userId: string | null = getStoredUserId()): string {
  return `wz-media-cache-${userId ?? 'anon'}`;
}

const DB_VERSION = 2;
const DATA_STORE = 'decrypted-media';
const META_STORE = 'decrypted-media-meta';

interface CacheRecord {
  data: ArrayBuffer;
  mimeType: string;
}

interface MetaRecord {
  key: string;
  mimeType: string;
  size: number;
  lastAccess: number;
}

const MAX_CACHE_BYTES = 100 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 400;

/**
 * Who a fetch started for. A completion landing after a sign-out, account switch or cache clear
 * belongs to the previous session and must not be cached (or handed back) under the new one.
 */
export interface MediaCacheScope {
  userId: string | null;
  generation: number;
}

let mediaCacheGeneration = 0;
const mediaCacheClearListeners = new Set<() => void>();

export function captureMediaCacheScope(): MediaCacheScope {
  return { userId: getStoredUserId(), generation: mediaCacheGeneration };
}

export function isMediaCacheScopeCurrent(scope: MediaCacheScope): boolean {
  return scope.generation === mediaCacheGeneration && scope.userId === getStoredUserId();
}

/** Runs when the cache is cleared (sign-out, account switch, manual clear). */
export function onMediaCacheCleared(listener: () => void): () => void {
  mediaCacheClearListeners.add(listener);
  return () => void mediaCacheClearListeners.delete(listener);
}

// In-memory blob URL cache, keyed per account so one account's URLs are never served to another.
const blobUrlCache = new Map<string, { blobUrl: string; mimeType: string; size: number }>();
const MAX_MEMORY_ENTRIES = 2000;
// What the loaded pictures and videos may take in memory. The persistent cache has its own limits.
const MAX_MEMORY_BYTES = 384 * 1024 * 1024;
let memoryBytes = 0;
const retained = new Map<string, number>();

function scopedBlobKey(key: string): string {
  return `${getStoredUserId() ?? 'anon'}\0${key}`;
}

/** The bytes held by the in-memory cache. Only for tests. */
export function mediaMemoryBytes(): number {
  return memoryBytes;
}

/**
 * Drops the least recently used entries while the cache is over its count or byte limit. An entry
 * that is on screen (retained) stays, and so does `keep`: the newest one, even when it alone is
 * over the limit.
 */
function evictOverBudget(keep?: string): void {
  if (blobUrlCache.size <= MAX_MEMORY_ENTRIES && memoryBytes <= MAX_MEMORY_BYTES) return;
  for (const [lruKey, entry] of blobUrlCache) {
    if (blobUrlCache.size <= MAX_MEMORY_ENTRIES && memoryBytes <= MAX_MEMORY_BYTES) break;
    if (lruKey === keep || retained.has(entry.blobUrl)) continue;
    URL.revokeObjectURL(entry.blobUrl);
    blobUrlCache.delete(lruKey);
    memoryBytes -= entry.size;
  }
}

export function getCachedBlobUrl(key: string): string | null {
  const scopedKey = scopedBlobKey(key);
  const entry = blobUrlCache.get(scopedKey);
  if (!entry) return null;
  blobUrlCache.delete(scopedKey);
  blobUrlCache.set(scopedKey, entry);
  return entry.blobUrl;
}

/** `size` is the blob's size in bytes: what it counts for against the memory limit. */
export function setCachedBlobUrl(key: string, blobUrl: string, mimeType: string, size = 0): void {
  const scopedKey = scopedBlobKey(key);
  const existing = blobUrlCache.get(scopedKey);
  if (existing) {
    memoryBytes -= existing.size;
    if (existing.blobUrl !== blobUrl) URL.revokeObjectURL(existing.blobUrl);
    blobUrlCache.delete(scopedKey);
  }
  blobUrlCache.set(scopedKey, { blobUrl, mimeType, size });
  memoryBytes += size;
  evictOverBudget(scopedKey);
}

export function deleteCachedBlobUrl(key: string, revoke = false): void {
  const scopedKey = scopedBlobKey(key);
  const existing = blobUrlCache.get(scopedKey);
  if (!existing) return;
  if (revoke) URL.revokeObjectURL(existing.blobUrl);
  blobUrlCache.delete(scopedKey);
  memoryBytes -= existing.size;
}

/** Keeps a URL that is shown or playing from being dropped to make room. Returns the release. */
export function retainCachedBlobUrl(blobUrl: string): () => void {
  retained.set(blobUrl, (retained.get(blobUrl) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (retained.get(blobUrl) ?? 1) - 1;
    if (left > 0) {
      retained.set(blobUrl, left);
    } else {
      retained.delete(blobUrl);
      // What was kept only because it was shown can go now. Not at once: when a component swaps
      // one URL for another, the new one is retained right after this release.
      queueMicrotask(() => evictOverBudget());
    }
  };
}

let dbPromise: Promise<IDBDatabase> | null = null;
let openDbName: string | null = null;
let enforceInFlight: Promise<void> | null = null;

export function clearMediaCache(): Promise<void> {
  // Invalidate every fetch started before the clear, then drop its in-flight bookkeeping.
  mediaCacheGeneration++;
  enforceInFlight = null;
  for (const entry of blobUrlCache.values()) {
    URL.revokeObjectURL(entry.blobUrl);
  }
  blobUrlCache.clear();
  memoryBytes = 0;
  for (const listener of [...mediaCacheClearListeners]) listener();

  const pending = dbPromise;
  dbPromise = null;
  openDbName = null;
  if (!pending) return Promise.resolve();

  const close = pending.then((db) => db.close()).catch(() => {});
  return Promise.race([close, new Promise<void>((resolve) => setTimeout(resolve, 2000))]);
}

function openDB(): Promise<IDBDatabase> {
  const name = mediaCacheDbName();
  if (dbPromise && openDbName === name) return dbPromise;
  if (dbPromise) {
    const previous = dbPromise;
    dbPromise = null;
    void previous.then((db) => db.close()).catch(() => {});
  }

  openDbName = name;
  dbPromise = openDb(name);
  return dbPromise;
}

function openDb(name: string): Promise<IDBDatabase> {
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of Array.from(db.objectStoreNames)) {
        db.deleteObjectStore(store);
      }
      db.createObjectStore(META_STORE, { keyPath: 'key' });
      db.createObjectStore(DATA_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        if (openDbName === name) {
          dbPromise = null;
          openDbName = null;
        }
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    if (openDbName === name) {
      dbPromise = null;
      openDbName = null;
    }
    throw err;
  });

  return promise;
}

export function getMediaCacheKey(file: { url: string; iv: string }): string {
  return `enc:${file.url}:${file.iv}`;
}

/** The in-memory cache key of a media source: `{ url }` or an encrypted `{ file }`. */
export function mediaSourceCacheKey(source: unknown): string | null {
  const { url, file } = (source ?? {}) as {
    url?: unknown;
    file?: { url?: unknown; iv?: unknown };
  };
  if (file && typeof file.url === 'string') {
    return getMediaCacheKey({ url: file.url, iv: typeof file.iv === 'string' ? file.iv : '' });
  }
  return typeof url === 'string' ? `mxc:${url}` : null;
}

/**
 * Keeps what the user just uploaded in the in-memory cache under the uploaded source, so their
 * own message shows it at once instead of downloading (and decrypting) it again.
 */
export function cacheOwnUpload(source: unknown, blob: Blob, mimeType: string): void {
  try {
    const key = mediaSourceCacheKey(source);
    if (!key) return;
    // Never trust the declared type: an SVG/HTML blob opened in a tab would run as the app
    const type = getSafeMimeType(mimeType);
    const safe = blob.type === type ? blob : new Blob([blob], { type });
    setCachedBlobUrl(key, URL.createObjectURL(safe), type, safe.size);
  } catch {
    // Caching is best-effort
  }
}

export async function getCachedMedia(
  key: string,
  scope: MediaCacheScope = captureMediaCacheScope()
): Promise<CacheRecord | null> {
  try {
    const db = await openDB();
    if (!isMediaCacheScopeCurrent(scope)) return null;
    // A readonly read: showing cached media must not wait for a write transaction. The LRU
    // timestamp is touched afterwards, off the display path (see touchMediaMeta).
    const result = await new Promise<{ record: CacheRecord | null; meta?: MetaRecord }>(
      (resolve, reject) => {
        const tx = db.transaction([META_STORE, DATA_STORE], 'readonly');
        tx.onabort = () => reject(tx.error);

        const metaReq = tx.objectStore(META_STORE).get(key);
        metaReq.onerror = () => reject(metaReq.error);
        metaReq.onsuccess = () => {
          const meta = metaReq.result as MetaRecord | undefined;
          if (!meta) {
            resolve({ record: null });
            return;
          }
          const dataReq = tx.objectStore(DATA_STORE).get(key);
          dataReq.onerror = () => reject(dataReq.error);
          dataReq.onsuccess = () => {
            const data = dataReq.result as ArrayBuffer | undefined;
            // Meta without data is stale bookkeeping, reported via `meta` so it can be dropped.
            resolve({
              record: data ? { data, mimeType: meta.mimeType } : null,
              meta,
            });
          };
        };
      }
    );
    if (!result.record) {
      if (result.meta) void deleteMediaMeta(db, key);
      return null;
    }
    void touchMediaMeta(db, result.meta!);
    return isMediaCacheScopeCurrent(scope) ? result.record : null;
  } catch {
    return null;
  }
}

/** Best-effort LRU timestamp update after a cache hit; never awaited by the reader. */
async function touchMediaMeta(db: IDBDatabase, meta: MetaRecord): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ ...meta, lastAccess: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // A later write refreshes the timestamp anyway.
  }
}

async function deleteMediaMeta(db: IDBDatabase, key: string): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Stale metadata is harmless; the next write of the key replaces it.
  }
}

export async function setCachedMedia(
  key: string,
  data: ArrayBuffer,
  mimeType: string,
  scope: MediaCacheScope = captureMediaCacheScope()
): Promise<void> {
  if (data.byteLength > MAX_CACHE_BYTES) return;
  if (!isMediaCacheScopeCurrent(scope)) return;
  try {
    const db = await openDB();
    if (!isMediaCacheScopeCurrent(scope)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([META_STORE, DATA_STORE], 'readwrite');
      const meta: MetaRecord = {
        key,
        mimeType,
        size: data.byteLength,
        lastAccess: Date.now(),
      };
      tx.objectStore(DATA_STORE).put(data, key);
      tx.objectStore(META_STORE).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    if (!isMediaCacheScopeCurrent(scope)) return;

    await enforceCacheLimitsCoalesced(db, key);
  } catch {
    // Non-critical - next access will re-download and re-decrypt
  }
}

// One limit scan at a time: a burst of downloads would otherwise each re-read every meta record
// while a scan is already running. A write that lands during a scan is picked up by the next one.
function enforceCacheLimitsCoalesced(db: IDBDatabase, keepKey: string): Promise<void> {
  if (enforceInFlight) return enforceInFlight;
  enforceInFlight = enforceCacheLimits(db, keepKey)
    .catch(() => {})
    .finally(() => {
      enforceInFlight = null;
    });
  return enforceInFlight;
}

async function enforceCacheLimits(db: IDBDatabase, keepKey: string): Promise<void> {
  const metas = await readAllMeta(db);

  let totalBytes = metas.reduce((sum, meta) => sum + (meta.size || 0), 0);
  if (metas.length <= MAX_CACHE_ENTRIES && totalBytes <= MAX_CACHE_BYTES) return;

  metas.sort((a, b) => a.lastAccess - b.lastAccess);
  const evict: string[] = [];
  for (const meta of metas) {
    if (evict.length + 1 >= metas.length) break;
    if (totalBytes <= MAX_CACHE_BYTES && metas.length - evict.length <= MAX_CACHE_ENTRIES) break;
    if (meta.key === keepKey) continue;
    evict.push(meta.key);
    totalBytes -= meta.size || 0;
  }
  if (evict.length === 0) return;

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([META_STORE, DATA_STORE], 'readwrite');
    for (const key of evict) {
      tx.objectStore(META_STORE).delete(key);
      tx.objectStore(DATA_STORE).delete(key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function readAllMeta(db: IDBDatabase): Promise<MetaRecord[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readonly');
    const out: MetaRecord[] = [];
    const req = tx.objectStore(META_STORE).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        out.push(cursor.value as MetaRecord);
        cursor.continue();
      } else {
        resolve(out);
      }
    };
    req.onerror = () => reject(req.error);
  });
}
