import { ItemManifest } from "@televault/crypto";

export interface StorageCategoryStats {
  bytes: number;
  count: number;
}

export interface StorageBreakdown {
  photos: StorageCategoryStats;
  videos: StorageCategoryStats;
  others: StorageCategoryStats;
  trash: StorageCategoryStats;
  originalsBytes: number;
  previewsBytes: number;
  totalUsed: number;
}

export function isPhotoItem(mime = "", name = ""): boolean {
  const m = mime.toLowerCase();
  const n = name.toLowerCase();
  return (
    m.startsWith("image/") ||
    /\.(jpg|jpeg|png|gif|webp|heic|heif|dng|raw|tiff|bmp|svg|avif)$/i.test(n)
  );
}

export function isVideoItem(mime = "", name = ""): boolean {
  const m = mime.toLowerCase();
  const n = name.toLowerCase();
  return (
    m.startsWith("video/") ||
    /\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|3gp)$/i.test(n)
  );
}

export function calculateStorageBreakdown(
  items: ItemManifest[],
): StorageBreakdown {
  let photosBytes = 0;
  let photosCount = 0;
  let videosBytes = 0;
  let videosCount = 0;
  let othersBytes = 0;
  let othersCount = 0;
  let trashBytes = 0;
  let trashCount = 0;
  let originalsBytes = 0;
  let previewsBytes = 0;

  for (const item of items) {
    if (item.kind === "folder") continue;
    const origSize = item.size || 0;
    const prevSize = item.preview?.size || 0;
    originalsBytes += origSize;
    previewsBytes += prevSize;
    const itemTotal = origSize + prevSize;

    if (item.trashed) {
      trashBytes += itemTotal;
      trashCount++;
    } else if (isPhotoItem(item.mime, item.name)) {
      photosBytes += itemTotal;
      photosCount++;
    } else if (isVideoItem(item.mime, item.name)) {
      videosBytes += itemTotal;
      videosCount++;
    } else {
      othersBytes += itemTotal;
      othersCount++;
    }
  }

  const totalUsed = photosBytes + videosBytes + othersBytes + trashBytes;

  return {
    photos: { bytes: photosBytes, count: photosCount },
    videos: { bytes: videosBytes, count: videosCount },
    others: { bytes: othersBytes, count: othersCount },
    trash: { bytes: trashBytes, count: trashCount },
    originalsBytes,
    previewsBytes,
    totalUsed,
  };
}

/** Hidden internal cap: 1000 TB (never shown in UI) */
export const INTERNAL_CAP_BYTES = 1000 * 1024 * 1024 * 1024 * 1024; // 1,099,511,627,776,000 bytes

/**
 * Calculates sidebar storage bar fill percentage using hidden internal 1000 TB cap.
 * - 0 B -> 0% fill (empty)
 * - >0 B -> min 3% fill so it never looks empty
 * - normal sizes -> small fill, never 100%
 */
export function calculateStorageBarFill(usedBytes: number): number {
  if (usedBytes <= 0) return 0;
  const rawPct = (usedBytes / INTERNAL_CAP_BYTES) * 100;
  return Math.min(100, Math.max(3, rawPct));
}

/**
 * Formats the storage bar label: "X used of ∞" (∞ symbol, never exposes 1000 TB).
 */
export function formatStorageBarLabel(
  usedBytes: number,
  formatBytesFn: (b: number) => string,
): string {
  return `${formatBytesFn(usedBytes)} used of ∞`;
}
