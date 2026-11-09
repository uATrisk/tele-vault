import { decryptThumbnail, hexToBytes } from "@televault/crypto";
import { thumbHashToDataURL } from "thumbhash";
import { api } from "../api";
import { idb } from "../db";

type ThumbnailListener = (url: string) => void;

type ThumbnailFetcher = () => Promise<Uint8Array | null>;

interface QueueItem {
  id: string;
  bytesOrFetcher: Uint8Array | ThumbnailFetcher;
  thumbKey: CryptoKey;
  priority: number;
}

class ThumbnailQueue {
  private cache = new Map<string, string>(); // id -> objectURL
  private blurCache = new Map<string, string>(); // id -> dataURL (ThumbHash)
  private cacheKeys: string[] = []; // LRU tracking
  private maxCacheSize = 500;

  private queue: QueueItem[] = [];
  private activeCount = 0;
  private maxConcurrent = 6;
  private inProgress = new Set<string>();
  private listeners = new Map<string, Set<ThumbnailListener>>();

  // Coalescing batch queue for high-performance multi-thumbnail loading
  private pendingBatchIds = new Set<string>();
  private batchKeys = new Map<string, CryptoKey>();
  private batchTimer: any = null;

  /**
   * Get instant blur placeholder from ThumbHash if available (synchronous)
   */
  public getBlurPlaceholder(
    id: string,
    thumbHash?: string | null,
  ): string | null {
    if (this.blurCache.has(id)) {
      return this.blurCache.get(id)!;
    }
    if (!thumbHash) return null;

    try {
      const binary = atob(thumbHash);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const dataUrl = thumbHashToDataURL(bytes);
      this.blurCache.set(id, dataUrl);
      return dataUrl;
    } catch {
      return null;
    }
  }

  /**
   * Get immediately cached thumbnail objectURL if already decrypted in memory
   */
  public getCachedUrl(id: string): string | null {
    return this.cache.get(id) || null;
  }

  /**
   * Request full thumbnail decryption. Returns unsubscribe function.
   * Supports both batched network fetching and direct byte/fetcher passing.
   * If already cached (memory or IndexedDB), listener is resolved rapidly.
   */
  public request(
    id: string,
    keyOrBytes: CryptoKey | Uint8Array | ThumbnailFetcher,
    keyOrListener?: CryptoKey | ThumbnailListener,
    listenerOrPriority?: ThumbnailListener | number,
    maybePriority = 0,
  ): () => void {
    // Determine calling convention
    const isBatchedCall = typeof keyOrListener === "function";

    if (this.cache.has(id)) {
      // Touch LRU entry: move to end
      const idx = this.cacheKeys.indexOf(id);
      if (idx !== -1) {
        this.cacheKeys.splice(idx, 1);
        this.cacheKeys.push(id);
      }
      const cb = isBatchedCall
        ? (keyOrListener as ThumbnailListener)
        : (listenerOrPriority as ThumbnailListener);
      if (cb) cb(this.cache.get(id)!);
      return () => {};
    }

    if (isBatchedCall) {
      // Called as: request(id, thumbKey, onReady, priority)
      const thumbKey = keyOrBytes as CryptoKey;
      const onReady = keyOrListener as ThumbnailListener;

      if (!this.listeners.has(id)) {
        this.listeners.set(id, new Set());
      }
      this.listeners.get(id)!.add(onReady);

      // Check IndexedDB cache first for instant 0ms load without network
      idb
        .getCachedThumb(id)
        .then((cachedBytes) => {
          if (cachedBytes && (cachedBytes as any).byteLength >= 64) {
            const u8 = new Uint8Array(cachedBytes as any);
            const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
            const blob = new Blob([cachedBytes as BlobPart], {
              type: isJpeg ? "image/jpeg" : "image/webp",
            });
            const url = URL.createObjectURL(blob);
            this.setCache(id, url);
            const ls = this.listeners.get(id);
            if (ls) {
              ls.forEach((fn) => fn(url));
              this.listeners.delete(id);
            }
          } else {
            this.queueBatchId(id, thumbKey);
          }
        })
        .catch(() => {
          this.queueBatchId(id, thumbKey);
        });

      return () => this.cancel(id, onReady);
    }

    // Legacy mode: request(id, bytesOrFetcher, thumbKey, onReady, priority)
    const bytesOrFetcher = keyOrBytes as Uint8Array | ThumbnailFetcher;
    const thumbKey = keyOrListener as CryptoKey;
    const onReady = listenerOrPriority as ThumbnailListener;
    const priority = maybePriority;

    if (!this.listeners.has(id)) {
      this.listeners.set(id, new Set());
    }
    this.listeners.get(id)!.add(onReady);

    if (this.inProgress.has(id)) {
      return () => this.cancel(id, onReady);
    }

    const existingIndex = this.queue.findIndex((q) => q.id === id);
    if (existingIndex !== -1) {
      this.queue[existingIndex].priority = priority;
      this.queue.sort((a, b) => b.priority - a.priority);
      return () => this.cancel(id, onReady);
    }

    this.queue.push({ id, bytesOrFetcher, thumbKey, priority });
    this.queue.sort((a, b) => b.priority - a.priority);
    this.processNext();
    return () => this.cancel(id, onReady);
  }

  private queueBatchId(id: string, thumbKey: CryptoKey) {
    if (this.cache.has(id) || !this.listeners.has(id)) return;
    this.pendingBatchIds.add(id);
    this.batchKeys.set(id, thumbKey);

    if (!this.batchTimer) {
      const isUploading =
        typeof window !== "undefined" &&
        Boolean((window as any).uploadManager?.hasActiveUploads?.());
      const delay = isUploading ? 80 : 16;
      this.batchTimer = setTimeout(() => this.flushBatch(), delay);
    }
  }

  private async flushBatch() {
    this.batchTimer = null;
    if (this.pendingBatchIds.size === 0) return;

    const isUploading =
      typeof window !== "undefined" &&
      Boolean((window as any).uploadManager?.hasActiveUploads?.());
    const batchLimit = isUploading ? 12 : 50;

    const idsToFetch = Array.from(this.pendingBatchIds).slice(0, batchLimit);
    for (const id of idsToFetch) {
      this.pendingBatchIds.delete(id);
    }

    if (this.pendingBatchIds.size > 0) {
      const delay = isUploading ? 100 : 16;
      this.batchTimer = setTimeout(() => this.flushBatch(), delay);
    }

    try {
      const fetchedHex = await api.getThumbs(idsToFetch);
      await Promise.all(
        idsToFetch.map(async (id) => {
          const hex = fetchedHex[id];
          if (!hex) {
            this.listeners.delete(id);
            this.batchKeys.delete(id);
            return;
          }

          const thumbKey = this.batchKeys.get(id);
          this.batchKeys.delete(id);
          if (!thumbKey) return;

          try {
            const cipherBytes = hexToBytes(hex);
            const plainBytes = await decryptThumbnail(
              thumbKey,
              hexToBytes(id),
              cipherBytes,
            );
            if (!plainBytes || plainBytes.length < 64) {
              this.listeners.delete(id);
              return;
            }
            const isJpeg =
              plainBytes.length >= 2 &&
              plainBytes[0] === 0xff &&
              plainBytes[1] === 0xd8;
            const blob = new Blob([plainBytes as BlobPart], {
              type: isJpeg ? "image/jpeg" : "image/webp",
            });
            const url = URL.createObjectURL(blob);
            this.setCache(id, url);
            await idb.setCachedThumb(id, plainBytes).catch(() => {});

            const ls = this.listeners.get(id);
            if (ls) {
              ls.forEach((fn) => fn(url));
              this.listeners.delete(id);
            }
          } catch (err) {
            console.error(`[thumbnailQueue] Decryption failed for ${id}:`, err);
            this.listeners.delete(id);
          }
        }),
      );
      // Auto-trim IndexedDB thumbnail cache in background to prevent unbounded growth
      idb.trimThumbCache(1000).catch(() => {});
    } catch (err) {
      console.error("[thumbnailQueue] Batch thumbnail fetch failed:", err);
      for (const id of idsToFetch) {
        this.listeners.delete(id);
        this.batchKeys.delete(id);
      }
    }
  }

  /**
   * Cancel pending request if not yet started
   */
  public cancel(id: string, listener?: ThumbnailListener) {
    if (listener && this.listeners.has(id)) {
      this.listeners.get(id)!.delete(listener);
      if (this.listeners.get(id)!.size === 0) {
        this.listeners.delete(id);
      }
    }

    // If no more listeners, remove from queue
    if (!this.listeners.has(id)) {
      this.queue = this.queue.filter((q) => q.id !== id);
    }
  }

  private async processNext() {
    if (this.activeCount >= this.maxConcurrent || this.queue.length === 0) {
      return;
    }

    const item = this.queue.shift();
    if (!item) return;

    this.activeCount++;
    this.inProgress.add(item.id);

    try {
      let cipherBytes: Uint8Array | null = null;
      if (typeof item.bytesOrFetcher === "function") {
        cipherBytes = await item.bytesOrFetcher();
      } else {
        cipherBytes = item.bytesOrFetcher;
      }

      if (!cipherBytes) {
        this.listeners.delete(item.id);
        return;
      }

      const decrypted = await decryptThumbnail(
        item.thumbKey,
        hexToBytes(item.id),
        cipherBytes,
      );
      const isJpeg =
        decrypted.length >= 2 && decrypted[0] === 0xff && decrypted[1] === 0xd8;
      const blob = new Blob([new Uint8Array(decrypted)], {
        type: isJpeg ? "image/jpeg" : "image/webp",
      });
      const url = URL.createObjectURL(blob);

      this.setCache(item.id, url);

      const itemListeners = this.listeners.get(item.id);
      if (itemListeners) {
        itemListeners.forEach((fn) => fn(url));
        this.listeners.delete(item.id);
      }
    } catch {
      // Failed decryption (e.g. corrupt thumb)
      this.listeners.delete(item.id);
    } finally {
      this.inProgress.delete(item.id);
      this.activeCount--;
      this.processNext();
    }
  }

  private setCache(id: string, url: string) {
    if (this.cache.has(id)) {
      const idx = this.cacheKeys.indexOf(id);
      if (idx !== -1) {
        this.cacheKeys.splice(idx, 1);
        this.cacheKeys.push(id);
      }
      return;
    }

    if (this.cacheKeys.length >= this.maxCacheSize) {
      const oldestId = this.cacheKeys.shift();
      if (oldestId && this.cache.has(oldestId)) {
        const oldUrl = this.cache.get(oldestId)!;
        URL.revokeObjectURL(oldUrl);
        this.cache.delete(oldestId);
        this.blurCache.delete(oldestId);
      }
    }

    this.cacheKeys.push(id);
    this.cache.set(id, url);
  }

  /**
   * Check if thumbnail is cached
   */
  public hasCache(id: string): boolean {
    return this.cache.has(id);
  }

  /**
   * Return number of cached items
   */
  public getCacheSize(): number {
    return this.cache.size;
  }

  /**
   * Update max cache size
   */
  public setMaxCacheSize(size: number) {
    this.maxCacheSize = Math.max(1, size);
    while (this.cacheKeys.length > this.maxCacheSize) {
      const oldestId = this.cacheKeys.shift();
      if (oldestId && this.cache.has(oldestId)) {
        const oldUrl = this.cache.get(oldestId)!;
        URL.revokeObjectURL(oldUrl);
        this.cache.delete(oldestId);
        this.blurCache.delete(oldestId);
      }
    }
  }

  /**
   * Clear all cached object URLs on vault lock/logout
   */
  public clear() {
    for (const url of this.cache.values()) {
      URL.revokeObjectURL(url);
    }
    this.cache.clear();
    this.blurCache.clear();
    this.cacheKeys = [];
    this.queue = [];
    this.inProgress.clear();
    this.listeners.clear();
  }
}

export const thumbnailQueue = new ThumbnailQueue();
