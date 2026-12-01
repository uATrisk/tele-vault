import {
  ItemManifest,
  decryptChunk,
  decryptThumbnail,
  encryptThumbnail,
  hexToBytes,
  bytesToHex,
  deriveSubkey,
} from "@televault/crypto";
import { api } from "../api";
import { idb } from "../db";
import {
  extractVideoFrameMultiChunk,
  processMediaFile,
  generatePlaceholderThumb,
} from "../upload/media";

export function isVideoItem(
  item:
    | ItemManifest
    | { name: string; mime?: string; kind?: string; trashed?: boolean },
): boolean {
  if (item.kind === "folder" || item.trashed) return false;
  const name = item.name.toLowerCase();
  const isVidExt = /\.(mp4|mov|webm|m4v|mkv|avi|ogv)$/i.test(name);
  const isVidMime = Boolean(item.mime && item.mime.startsWith("video/"));
  return isVidExt || isVidMime;
}

export function needsThumbnailRepair(item: ItemManifest): boolean {
  if (!isVideoItem(item)) return false;
  // If item has no thumbHash or thumbHash is too short, it is using a fallback placeholder
  if (!item.thumbHash || item.thumbHash.length < 10) return true;
  return false;
}

/**
 * Normalizes filenames for iPhone Live Photo pairing.
 * Live Photos pair a still image (.JPG / .HEIC) with a video (.MOV).
 * Handles iPhone patterns:
 * - IMG_1234.HEIC with IMG_1234.MOV
 * - IMG_E1234.MOV with IMG_1234.HEIC (iOS portrait / edits)
 * - IMG_1234 (1).MOV with IMG_1234 (1).HEIC or IMG_1234.HEIC (duplicates)
 * - IMG_1234_HEVC.MOV with IMG_1234.HEIC (iCloud Windows exports)
 */
export function getLivePhotoBase(name: string): string {
  const dot = name.lastIndexOf(".");
  let base =
    dot > 0
      ? name.slice(0, dot).trim().toLowerCase()
      : name.trim().toLowerCase();
  base = base
    .replace(/\s*\(\d+\)$/, "")
    .replace(/\s*-\s*copy$/i, "")
    .trim();
  base = base.replace(/_hevc$/i, "").trim();
  return base;
}

export function areLivePhotoCompanions(nameA: string, nameB: string): boolean {
  const baseA = getLivePhotoBase(nameA);
  const baseB = getLivePhotoBase(nameB);
  if (baseA === baseB) return true;
  // Normalise iOS edit prefix "img_e1234" <-> "img_1234"
  const normA = baseA.replace(/^img_e(\d+)$/, "img_$1");
  const normB = baseB.replace(/^img_e(\d+)$/, "img_$1");
  return normA === normB;
}

export type CompanionIndex = Map<string, ItemManifest>;

export function buildCompanionIndex(items: ItemManifest[]): CompanionIndex {
  const index = new Map<string, ItemManifest>();
  for (const it of items) {
    if (!it.trashed && !isVideoItem(it)) {
      const base = getLivePhotoBase(it.name);
      index.set(base, it);
      const norm = base.replace(/^img_e(\d+)$/, "img_$1");
      if (!index.has(norm)) {
        index.set(norm, it);
      }
    }
  }
  return index;
}

export function findCompanionFromIndex(
  item: ItemManifest,
  index: CompanionIndex,
): ItemManifest | undefined {
  if (!isVideoItem(item)) return undefined;
  const base = getLivePhotoBase(item.name);
  const direct = index.get(base);
  if (direct) return direct;
  const norm = base.replace(/^img_e(\d+)$/, "img_$1");
  return index.get(norm);
}

export function isLivePhotoFast(
  item: ItemManifest,
  index?: CompanionIndex,
): boolean {
  if (item.trashed) return false;
  if (index && findCompanionFromIndex(item, index)) return true;
  const isMov = /\.mov$/i.test(item.name) || item.mime === "video/quicktime";
  if (isMov) {
    if (item.durationMs && item.durationMs > 0 && item.durationMs <= 4500) {
      return true;
    }
    const base = getLivePhotoBase(item.name);
    if (/^img_(?:e)?\d+$/i.test(base) && item.size <= 15 * 1024 * 1024) {
      return true;
    }
  }
  return false;
}

export function getCompanionItem(
  item: ItemManifest,
  allItems?: ItemManifest[],
): ItemManifest | undefined {
  if (!allItems || allItems.length === 0) return undefined;
  const isVideo = isVideoItem(item);
  const candidates = allItems.filter(
    (it) =>
      it.id !== item.id &&
      !it.trashed &&
      isVideoItem(it) !== isVideo &&
      areLivePhotoCompanions(item.name, it.name),
  );
  if (candidates.length <= 1) return candidates[0];
  // Prefer exact base name match (e.g. "IMG_0119 (1).MOV" matches "IMG_0119 (1).HEIC")
  const dot = item.name.lastIndexOf(".");
  const exactNameBase = (
    dot > 0 ? item.name.slice(0, dot) : item.name
  ).toLowerCase();
  const exactMatch = candidates.find((c) => {
    const cDot = c.name.lastIndexOf(".");
    const cBase = (cDot > 0 ? c.name.slice(0, cDot) : c.name).toLowerCase();
    return cBase === exactNameBase;
  });
  return exactMatch || candidates[0];
}

export function isLivePhotoItem(
  item: ItemManifest,
  allItems?: ItemManifest[],
): boolean {
  if (item.trashed) return false;
  // If companion exists in library, it is 100% a Live Photo pair
  if (allItems && getCompanionItem(item, allItems)) return true;
  // Standard iPhone Live Photo video heuristics:
  const isMov = /\.mov$/i.test(item.name) || item.mime === "video/quicktime";
  if (isMov) {
    // 1. Duration heuristic: iPhone Live Photo videos are ~2.5 to 3.5 seconds
    if (item.durationMs && item.durationMs > 0 && item.durationMs <= 4500) {
      return true;
    }
    // 2. Name & size heuristic: iPhone camera files (IMG_xxxx or IMG_Exxxx) under 15 MB
    const base = getLivePhotoBase(item.name);
    if (/^img_(?:e)?\d+$/i.test(base) && item.size <= 15 * 1024 * 1024) {
      return true;
    }
  }
  return false;
}

class CappedObjectUrlMap extends Map<string, string> {
  constructor(private readonly maxEntries: number) {
    super();
  }

  override set(key: string, value: string): this {
    const existing = super.get(key);
    if (existing !== undefined) {
      if (existing !== value && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(existing);
        } catch {}
      }
      super.delete(key);
    }
    super.set(key, value);
    while (this.size > this.maxEntries) {
      const oldestKey = this.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = super.get(oldestKey);
      super.delete(oldestKey);
      if (oldestUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(oldestUrl);
        } catch {}
      }
    }
    return this;
  }
}

class VideoThumbnailRepairManager {
  private activeCount = 0;
  private maxConcurrent = 1; // Strictly bound to 1 worker to never choke UI thread or network
  private queue: ItemManifest[] = [];
  private queuedIds = new Set<string>();
  private repairedUrls = new CappedObjectUrlMap(500);
  private failedIds = new Set<string>();
  private listeners = new Map<string, Set<(url: string) => void>>();
  private masterKey: CryptoKey | null = null;
  private thumbKey: CryptoKey | null = null;
  private allItems: ItemManifest[] = [];
  private companionMap = new Map<string, ItemManifest>();

  public isUploadActive(): boolean {
    if (typeof window !== "undefined" && (window as any).uploadManager) {
      try {
        return Boolean((window as any).uploadManager.hasActiveUploads());
      } catch {}
    }
    return false;
  }

  public setKeys(masterKey: CryptoKey | null, thumbKey: CryptoKey | null) {
    this.masterKey = masterKey;
    this.thumbKey = thumbKey;
    if (masterKey && thumbKey && this.queue.length > 0 && !this.isUploadActive()) {
      this.scheduleNext();
    }
  }

  public setAllItems(items: ItemManifest[]) {
    this.allItems = items;
    this.companionMap.clear();
    for (const it of items) {
      if (!it.trashed && !isVideoItem(it)) {
        const base = getLivePhotoBase(it.name);
        this.companionMap.set(base, it);
        const norm = base.replace(/^img_e(\d+)$/, "img_$1");
        if (!this.companionMap.has(norm)) {
          this.companionMap.set(norm, it);
        }
      }
    }
    // When library items are updated/synchronized, clear failedIds so newly matched companions can be processed
    if (this.failedIds.size > 0 && items.length > 0) {
      this.failedIds.clear();
      if (this.masterKey && this.thumbKey) {
        this.processNext();
      }
    }
  }

  public findCompanion(videoName: string): ItemManifest | undefined {
    const base = getLivePhotoBase(videoName);
    const direct = this.companionMap.get(base);
    if (direct) return direct;
    const norm = base.replace(/^img_e(\d+)$/, "img_$1");
    const normMatch = this.companionMap.get(norm);
    if (normMatch) return normMatch;
    return this.allItems.find(
      (it) =>
        !it.trashed &&
        !isVideoItem(it) &&
        areLivePhotoCompanions(videoName, it.name),
    );
  }

  public getRepairedUrl(id: string): string | undefined {
    return this.repairedUrls.get(id);
  }

  public isRepaired(id: string): boolean {
    return this.repairedUrls.has(id);
  }

  public subscribe(id: string, callback: (url: string) => void): () => void {
    if (this.repairedUrls.has(id)) {
      callback(this.repairedUrls.get(id)!);
      return () => {};
    }
    if (!this.listeners.has(id)) {
      this.listeners.set(id, new Set());
    }
    this.listeners.get(id)!.add(callback);
    return () => {
      this.listeners.get(id)?.delete(callback);
    };
  }

  /**
   * High-speed parallel prefetch: gathers all companion thumbnails for visible items
   * and fetches them in a single batch network request, updating UI in one frame.
   */
  public async prefetchBatch(
    items: ItemManifest[],
    onRepaired?: (id: string, url: string) => void,
  ) {
    if (!this.thumbKey) return;
    // Never compete with active uploads
    if (this.isUploadActive()) return;

    const toPair: { video: ItemManifest; companion: ItemManifest }[] = [];

    for (const item of items) {
      if (
        !needsThumbnailRepair(item) ||
        this.repairedUrls.has(item.id) ||
        this.failedIds.has(item.id)
      ) {
        continue;
      }
      const companion = this.findCompanion(item.name);
      if (companion) {
        toPair.push({ video: item, companion });
      }
    }

    if (toPair.length === 0) return;

    // Fast-path: Check IndexedDB cache for companions in parallel
    const needNetworkIds: string[] = [];
    const compThumbMap = new Map<string, Uint8Array>();

    await Promise.all(
      toPair.map(async ({ companion }) => {
        const cached = await idb.getCachedThumb(companion.id).catch(() => null);
        if (
          cached &&
          cached.byteLength > 0 &&
          companion.thumbHash &&
          companion.thumbHash.length >= 10
        ) {
          compThumbMap.set(companion.id, new Uint8Array(cached as any));
        } else {
          needNetworkIds.push(companion.id);
        }
      }),
    );

    // Fetch missing companion thumbnails in ONE single batch network request!
    if (needNetworkIds.length > 0) {
      try {
        const hexMap = await api.getThumbs(needNetworkIds);
        await Promise.all(
          needNetworkIds.map(async (compId) => {
            if (hexMap && hexMap[compId]) {
              try {
                const plain = await decryptThumbnail(
                  this.thumbKey!,
                  hexToBytes(compId),
                  hexToBytes(hexMap[compId]),
                );
                if (plain && plain.length > 0) {
                  compThumbMap.set(compId, plain);
                  await idb.setCachedThumb(compId, plain);
                }
              } catch {}
            }
          }),
        );
      } catch (err) {
        console.debug("[repairThumbnails] Batch getThumbs error:", err);
      }
    }

    // Immediately resolve and apply to videos!
    for (const { video, companion } of toPair) {
      const plainThumb = compThumbMap.get(companion.id);
      if (plainThumb && plainThumb.length > 0) {
        const isJpeg =
          plainThumb.length >= 2 &&
          plainThumb[0] === 0xff &&
          plainThumb[1] === 0xd8;
        const blob = new Blob([plainThumb as BlobPart], {
          type: isJpeg ? "image/jpeg" : "image/webp",
        });
        const url = URL.createObjectURL(blob);
        this.repairedUrls.set(video.id, url);
        if (companion.thumbHash) {
          video.thumbHash = companion.thumbHash;
        }
        this.notifyListeners(video.id, url);
        if (onRepaired) {
          onRepaired(video.id, url);
        }

        // Cache locally in IndexedDB
        idb.setCachedThumb(video.id, plainThumb).catch(() => {});
        idb.set("verified_real_frame_v3_" + video.id, true).catch(() => {});

        // Fire-and-forget sync to server D1 in background (never blocks UI or queue!)
        (async () => {
          try {
            const cipher = await encryptThumbnail(
              this.thumbKey!,
              hexToBytes(video.id),
              plainThumb,
            );
            await api.uploadThumb(video.id, bytesToHex(cipher));
          } catch {}
        })();
      }
    }
  }

  public queueItem(item: ItemManifest, onRepaired?: (url: string) => void) {
    if (!needsThumbnailRepair(item)) return;
    if (this.repairedUrls.has(item.id)) {
      if (onRepaired) {
        onRepaired(this.repairedUrls.get(item.id)!);
      }
      return;
    }
    if (this.failedIds.has(item.id)) {
      return;
    }

    if (onRepaired) {
      this.subscribe(item.id, onRepaired);
    }

    if (!this.queuedIds.has(item.id)) {
      this.queuedIds.add(item.id);
      this.queue.push(item);
      this.scheduleNext();
    }
  }

  private scheduleNext() {
    setTimeout(() => {
      this.processNext();
    }, 60);
  }

  private async processNext() {
    if (this.activeCount >= this.maxConcurrent || this.queue.length === 0)
      return;
    if (!this.masterKey || !this.thumbKey) return;

    // Never compete with active user uploads
    if (this.isUploadActive()) {
      return;
    }

    const item = this.queue.shift();
    if (!item) return;

    this.activeCount++;

    try {
      // 1. Check if already repaired in IndexedDB with a verified real frame
      const isFlaggedReal = await idb
        .get("verified_real_frame_v3_" + item.id)
        .catch(() => null);
      if (isFlaggedReal) {
        const cached = await idb.getCachedThumb(item.id);
        if (cached && cached.byteLength > 0) {
          const u8 = new Uint8Array(cached as any);
          const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
          const blob = new Blob([cached as BlobPart], {
            type: isJpeg ? "image/jpeg" : "image/webp",
          });
          const url = URL.createObjectURL(blob);
          this.repairedUrls.set(item.id, url);
          this.notifyListeners(item.id, url);
          this.activeCount--;
          this.scheduleNext();
          return;
        }
      }

      // 2. High-Accuracy Live Photo Companion Pairing
      // iPhone Live Photos always pair a still image (.JPG / .HEIC) with a video (.MOV)
      const companion = this.findCompanion(item.name);

      if (companion) {
        let plainThumb: Uint8Array | null = null;
        const cachedComp = await idb
          .getCachedThumb(companion.id)
          .catch(() => null);
        if (
          cachedComp &&
          cachedComp.byteLength > 0 &&
          companion.thumbHash &&
          companion.thumbHash.length >= 10
        ) {
          plainThumb = new Uint8Array(cachedComp as any);
        } else {
          try {
            const hexMap = await api.getThumbs([companion.id]);
            if (hexMap && hexMap[companion.id]) {
              const cipherThumb = hexToBytes(hexMap[companion.id]);
              plainThumb = await decryptThumbnail(
                this.thumbKey,
                hexToBytes(companion.id),
                cipherThumb,
              );
            }
          } catch {}
        }

        // If companion's thumbnail is not in cache or D1, download companion's chunk 0 and extract it
        if (!plainThumb && companion.chunks && companion.chunks.length > 0) {
          try {
            const compFileKey = await deriveSubkey(
              this.masterKey,
              `file/${companion.id}`,
            );
            const compChunk0 = companion.chunks[0];
            const compCipher0 = await api.downloadChunk(compChunk0.fileId);
            const compPlain0 = await decryptChunk(
              compFileKey,
              hexToBytes(companion.id),
              0,
              companion.chunks.length,
              compCipher0,
            );
            const compFile = new File(
              [compPlain0 as BlobPart],
              companion.name,
              {
                type: companion.mime || "image/jpeg",
              },
            );
            const compMeta = await processMediaFile(compFile);
            if (
              compMeta.thumbnailBytes &&
              compMeta.thumbnailBytes.length > 0 &&
              compMeta.thumbHash
            ) {
              plainThumb = compMeta.thumbnailBytes;
              await idb.setCachedThumb(companion.id, plainThumb);
              const compCipher = await encryptThumbnail(
                this.thumbKey,
                hexToBytes(companion.id),
                plainThumb,
              );
              api
                .uploadThumb(companion.id, bytesToHex(compCipher))
                .catch(() => {});
            }
          } catch (e) {
            console.debug(
              "[repairThumbnails] Companion chunk 0 recovery error:",
              e,
            );
          }
        }

        if (plainThumb && plainThumb.length > 0) {
          // Cache locally in IndexedDB
          await idb.setCachedThumb(item.id, plainThumb);
          await idb
            .set("verified_real_frame_v3_" + item.id, true)
            .catch(() => {});

          const isJpeg =
            plainThumb.length >= 2 &&
            plainThumb[0] === 0xff &&
            plainThumb[1] === 0xd8;
          const blob = new Blob([plainThumb as BlobPart], {
            type: isJpeg ? "image/jpeg" : "image/webp",
          });
          const url = URL.createObjectURL(blob);
          this.repairedUrls.set(item.id, url);
          this.notifyListeners(item.id, url);

          // Fire-and-forget sync to server D1 in background (never blocks UI or queue!)
          (async () => {
            try {
              const videoCipher = await encryptThumbnail(
                this.thumbKey!,
                hexToBytes(item.id),
                plainThumb!,
              );
              await api.uploadThumb(item.id, bytesToHex(videoCipher));
            } catch {}
          })();

          this.activeCount--;
          this.scheduleNext();
          return;
        }
      }

      // 3. Multi-chunk download and WebCodecs extraction:
      // NEVER auto-download raw chunks in the background while uploads are active,
      // and NEVER auto-download chunks for large regular videos (> 15 MB) during grid browsing.
      if (
        !item.chunks ||
        item.chunks.length === 0 ||
        item.size > 15 * 1024 * 1024 ||
        this.isUploadActive()
      ) {
        // Generate an instant rich video slate placeholder thumbnail so it renders immediately without network or CPU load
        try {
          const fallbackBytes = generatePlaceholderThumb(item.name, true);
          if (fallbackBytes && fallbackBytes.length > 0) {
            const blob = new Blob([fallbackBytes as BlobPart], {
              type: "image/webp",
            });
            const objectUrl = URL.createObjectURL(blob);
            this.repairedUrls.set(item.id, objectUrl);
            this.notifyListeners(item.id, objectUrl);
            await idb.setCachedThumb(item.id, fallbackBytes).catch(() => {});
          }
        } catch {}
        this.failedIds.add(item.id);
        this.activeCount--;
        this.scheduleNext();
        return;
      }

      const fileKey = await deriveSubkey(this.masterKey, `file/${item.id}`);

      // Download chunk 0
      const chunk0 = item.chunks[0];
      const cipher0 = await api.downloadChunk(chunk0.fileId);
      const plain0 = await decryptChunk(
        fileKey,
        hexToBytes(item.id),
        0,
        item.chunks.length,
        cipher0,
      );

      let plainLast: Uint8Array | undefined = undefined;
      let lastOffset = 0;

      // If multi-chunk, download the last chunk which contains the moov index atom
      if (item.chunks.length > 1) {
        const lastIdx = item.chunks.length - 1;
        const chunkLast = item.chunks[lastIdx];
        const cipherLast = await api.downloadChunk(chunkLast.fileId);
        plainLast = await decryptChunk(
          fileKey,
          hexToBytes(item.id),
          lastIdx,
          item.chunks.length,
          cipherLast,
        );
        lastOffset = lastIdx * (16 * 1024 * 1024);
      }

      const frameResult = await extractVideoFrameMultiChunk(
        plain0,
        plainLast,
        lastOffset,
        item.name,
      );

      if (frameResult.thumbnailBytes && frameResult.thumbnailBytes.length > 0) {
        // Cache locally in IndexedDB
        await idb.setCachedThumb(item.id, frameResult.thumbnailBytes);
        if (frameResult.isRealFrame) {
          await idb
            .set("verified_real_frame_v3_" + item.id, true)
            .catch(() => {});
        }

        const isJpeg =
          frameResult.thumbnailBytes.length >= 2 &&
          frameResult.thumbnailBytes[0] === 0xff &&
          frameResult.thumbnailBytes[1] === 0xd8;
        const blob = new Blob([frameResult.thumbnailBytes as BlobPart], {
          type: isJpeg ? "image/jpeg" : "image/webp",
        });
        const objectUrl = URL.createObjectURL(blob);
        this.repairedUrls.set(item.id, objectUrl);
        this.notifyListeners(item.id, objectUrl);

        // Fire-and-forget sync to server D1 in background (never blocks UI or queue!)
        (async () => {
          try {
            const cipherThumb = await encryptThumbnail(
              this.thumbKey!,
              hexToBytes(item.id),
              frameResult.thumbnailBytes,
            );
            await api.uploadThumb(item.id, bytesToHex(cipherThumb));
          } catch (err) {
            console.debug(
              "[repairThumbnails] Failed to upload thumb to server:",
              err,
            );
          }
        })();
      } else {
        // Fallback: Generate a rich video slate thumbnail so cards never render empty white
        try {
          const fallbackBytes = generatePlaceholderThumb(item.name, true);
          if (fallbackBytes && fallbackBytes.length > 0) {
            const blob = new Blob([fallbackBytes as BlobPart], {
              type: "image/webp",
            });
            const objectUrl = URL.createObjectURL(blob);
            this.repairedUrls.set(item.id, objectUrl);
            this.notifyListeners(item.id, objectUrl);
            await idb.setCachedThumb(item.id, fallbackBytes).catch(() => {});
          }
        } catch {}
        this.failedIds.add(item.id);
      }
    } catch (err) {
      console.debug(`[repairThumbnails] Repair skipped for ${item.name}:`, err);
      // Fallback: Generate a rich video slate thumbnail so cards never render empty white
      try {
        const fallbackBytes = generatePlaceholderThumb(item.name, true);
        if (fallbackBytes && fallbackBytes.length > 0) {
          const blob = new Blob([fallbackBytes as BlobPart], {
            type: "image/webp",
          });
          const objectUrl = URL.createObjectURL(blob);
          this.repairedUrls.set(item.id, objectUrl);
          this.notifyListeners(item.id, objectUrl);
          await idb.setCachedThumb(item.id, fallbackBytes).catch(() => {});
        }
      } catch {}
      this.failedIds.add(item.id);
    } finally {
      this.activeCount--;
      this.scheduleNext();
    }
  }

  private notifyListeners(id: string, url: string) {
    const subs = this.listeners.get(id);
    if (subs) {
      subs.forEach((fn) => {
        try {
          fn(url);
        } catch {}
      });
      this.listeners.delete(id);
    }
  }
}

export const videoThumbnailRepairManager = new VideoThumbnailRepairManager();
