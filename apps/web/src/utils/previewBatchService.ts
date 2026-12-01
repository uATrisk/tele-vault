// Service for batch generating previews for existing vault videos in the browser
// Supports cancellation, progress reporting, read-back verification, and additive manifest revisions.

import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  encryptChunk,
  encryptManifest,
  hexToBytes,
  bytesToHex,
  sha256Sync,
  createIncrementalSha256,
} from "@televault/crypto";
import { api } from "../api";
import { generateVideoPreviewWithFallback } from "../upload/webcodecsPreview";

export interface PreviewBatchCost {
  videoCount: number;
  totalDownloadBytes: number;
  telegramMessages: number;
  d1Writes: number;
  estimatedPreviewBytes: number;
  estimatedMinutes?: number;
}

export interface PreviewBatchProgress {
  currentIdx: number;
  total: number;
  currentItemName: string;
  stage: string;
  percent: number;
  completedCount: number;
  failedCount: number;
  isPaused: boolean;
}

export function isRealVideoItem(
  item: ItemManifest | { name: string; mime?: string; kind?: string },
): boolean {
  if (item.kind === "folder" || (item as any).trashed) return false;
  const name = (item.name || "").toLowerCase();
  const mime = (item.mime || "").toLowerCase();

  // Exclude images, DNG, HEIC, documents, archives
  const isImageOrDoc =
    /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|ico|tiff|dng|raw|cr2|nef|arw|pdf|docx?|xlsx?|txt|zip|tar|gz|7z)$/i.test(
      name,
    );
  if (isImageOrDoc) return false;

  const isVideoExt =
    /\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|ts|3gp|m2ts|mts)$/i.test(name);
  const isVideoMime = mime.startsWith("video/");

  return isVideoExt || isVideoMime;
}

export function calculatePreviewBatchCost(
  items: ItemManifest[],
  measuredSpeedBytesPerSec: number = 5 * 1024 * 1024,
): {
  eligibleVideos: ItemManifest[];
  cost: PreviewBatchCost;
} {
  const eligibleVideos = items.filter(
    (item) => isRealVideoItem(item) && !item.preview,
  );

  const totalDownloadBytes = eligibleVideos.reduce(
    (sum, i) => sum + (i.size || 0),
    0,
  );
  const videoCount = eligibleVideos.length;
  const speed = Math.max(1024 * 1024, measuredSpeedBytesPerSec);
  const estimatedSeconds = Math.round(totalDownloadBytes / speed);
  const estimatedMinutes = Math.max(1, Math.round(estimatedSeconds / 60));

  return {
    eligibleVideos,
    cost: {
      videoCount,
      totalDownloadBytes,
      telegramMessages: videoCount,
      d1Writes: videoCount * 2,
      estimatedPreviewBytes: videoCount * 3 * 1024 * 1024, // ~3 MB per 360p preview
      estimatedMinutes,
    },
  };
}

export async function processSingleVideoPreview(
  item: ItemManifest,
  masterKey: CryptoKey,
  onProgress?: (stage: string, pct?: number) => void,
  signal?: AbortSignal,
  customUploadId?: string,
): Promise<ItemManifest> {
  if (signal?.aborted) throw new Error("Cancelled by user");

  // Safety cap: Prevent tab crash on very large files (>250MB). Previews for very large files must be generated at upload time.
  if ((item.size || 0) > 250 * 1024 * 1024) {
    throw new Error(
      "Cannot generate in-browser preview for videos larger than 250 MB to prevent browser tab crash. Please download the original file.",
    );
  }

  onProgress?.("Fetching video from vault...", 10);
  const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
  const fileIdBytes = hexToBytes(item.id);
  const totalChunks = item.chunks.length;
  const decryptedChunks: Uint8Array[] = [];
  let totalBytes = 0;

  const hasher = createIncrementalSha256();
  for (let idx = 0; idx < totalChunks; idx++) {
    if (signal?.aborted) throw new Error("Cancelled by user");
    const c = item.chunks[idx];
    const cipherBytes = await api.downloadChunk(c.fileId, signal);
    const plainBytes = await decryptChunk(
      fileKey,
      fileIdBytes,
      idx,
      totalChunks,
      cipherBytes,
    );
    hasher.update(plainBytes);
    decryptedChunks.push(plainBytes);
    totalBytes += plainBytes.byteLength;
    onProgress?.(
      `Fetching piece ${idx + 1}/${totalChunks}...`,
      10 + Math.round(((idx + 1) / totalChunks) * 20),
    );
  }

  // Verify original file SHA-256 before generating preview
  if (item.sha256) {
    const actualSha = hasher.digestHex();
    if (actualSha !== item.sha256) {
      throw new Error(
        `Original file SHA-256 mismatch: expected ${item.sha256}, got ${actualSha}`,
      );
    }
  }

  if (signal?.aborted) throw new Error("Cancelled by user");

  onProgress?.("Transcoding preview...", 35);
  // Pass Blob directly with proper video MIME type based on extension and metadata
  const ext = (item.name || "").split(".").pop()?.toLowerCase();
  let correctMime = "video/mp4";
  if (ext === "webm") correctMime = "video/webm";
  else if (ext === "mov") correctMime = "video/quicktime";
  else if (ext === "mkv") correctMime = "video/x-matroska";
  else if (item.mime && item.mime.startsWith("video/")) correctMime = item.mime;

  const videoBlob = new Blob(decryptedChunks as unknown as BlobPart[], {
    type: correctMime,
  });
  decryptedChunks.length = 0;

  const prevResult = await generateVideoPreviewWithFallback(
    videoBlob,
    item.name,
    (status, pct) => {
      onProgress?.(status, 35 + Math.round((pct || 0) * 0.35));
    },
    undefined,
    signal,
  );

  if (signal?.aborted) throw new Error("Cancelled by user");

  onProgress?.("Encrypting preview...", 75);
  const previewKey = await deriveSubkey(masterKey, `file/${item.id}/preview`);
  const previewBytes = new Uint8Array(await prevResult.blob.arrayBuffer());
  const encChunk = await encryptChunk(
    previewKey,
    fileIdBytes,
    0,
    1,
    previewBytes,
  );

  onProgress?.("Saving preview to vault...", 85);
  const uploadId = customUploadId || `prev_${item.id}_${Date.now()}`;
  const uploadRes = await api.uploadChunk(
    uploadId,
    1000,
    encChunk,
    undefined,
    `prev_${item.name}.mp4`,
    signal,
  );

  // Read-back verification of preview chunk
  onProgress?.("Verifying preview...", 92);
  let downloadedCipher: Uint8Array;
  let decryptedPreview: Uint8Array;
  let actualPreviewSha: string;
  try {
    downloadedCipher = await api.downloadChunk(uploadRes.fileId, signal);
    decryptedPreview = await decryptChunk(
      previewKey,
      fileIdBytes,
      0,
      1,
      downloadedCipher,
    );
    actualPreviewSha = sha256Sync(decryptedPreview);
    if (actualPreviewSha !== prevResult.sha256) {
      throw new Error("Preview read-back verification failed: SHA-256 mismatch");
    }

    // Update manifest with additive revision
    onProgress?.("Updating vault...", 97);
    const newRev = (item.rev || 1) + 1;
    const updatedItem: ItemManifest = {
      ...item,
      rev: newRev,
      preview: {
        kind: "video",
        mime: prevResult.mime || "video/mp4",
        width: prevResult.width,
        height: prevResult.height,
        durationMs: prevResult.durationMs,
        size: prevResult.size,
        sha256: prevResult.sha256,
        generator: (prevResult.generator as any) || "webcodecs-360p",
        version: 2,
        generatedAt: new Date().toISOString(),
        isSampled: prevResult.isSampled,
        hasAudio: prevResult.hasAudio,
        chunks: [
          {
            idx: 1000,
            messageId: uploadRes.messageId,
            fileId: uploadRes.fileId,
            size: encChunk.byteLength,
          },
        ],
      },
      previewReason: null,
    };

    const manifestKey = await deriveSubkey(masterKey, "manifest");
    const encManifest = await encryptManifest(
      manifestKey,
      fileIdBytes,
      newRev,
      updatedItem,
    );

    await api.updateItem(updatedItem.id, bytesToHex(encManifest), item.rev || 1, [
      {
        idx: 1000,
        messageId: uploadRes.messageId,
        fileId: uploadRes.fileId,
        size: encChunk.byteLength,
      },
    ]);

    onProgress?.("Preview ready", 100);
    return updatedItem;
  } catch (err) {
    try {
      await api.cancelUpload(uploadId);
    } catch {}
    throw err;
  }
}

export class BackgroundPreviewManager {
  private isEnabled = false;
  private isPaused = false;
  private isPausedByUpload = false;
  private currentItemId: string | null = null;
  private currentUploadId: string | null = null;
  private currentAbortController: AbortController | null = null;
  private listeners: Set<() => void> = new Set();
  private isRunning = false;

  constructor() {
    if (typeof window !== "undefined") {
      this.isEnabled = localStorage.getItem("televault_bg_previews") === "true";
    }
  }

  public subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private notify() {
    for (const cb of this.listeners) cb();
  }

  public getStatus() {
    return {
      isEnabled: this.isEnabled,
      isPaused: this.isPaused,
      isPausedByUpload: this.isPausedByUpload,
      currentItemId: this.currentItemId,
      isRunning: this.isRunning,
    };
  }

  public async setEnabled(
    enabled: boolean,
    items: ItemManifest[],
    masterKey: CryptoKey,
  ) {
    this.isEnabled = enabled;
    if (typeof window !== "undefined") {
      localStorage.setItem("televault_bg_previews", String(enabled));
    }
    this.notify();
    if (enabled) {
      this.startLoop(items, masterKey);
    } else {
      this.cancel();
    }
  }

  public pause() {
    this.isPaused = true;
    this.notify();
  }

  public resume(items: ItemManifest[], masterKey: CryptoKey) {
    this.isPaused = false;
    this.notify();
    this.startLoop(items, masterKey);
  }

  public cancel() {
    this.isPaused = false;
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    if (this.currentUploadId) {
      api.cancelUpload(this.currentUploadId).catch(() => {});
      this.currentUploadId = null;
    }
    this.currentItemId = null;
    this.notify();
  }

  public async startLoop(items: ItemManifest[], masterKey: CryptoKey) {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      while (this.isEnabled && !this.isPaused) {
        // Rule 2.2: process one video at a time, only when no upload is running, and pause automatically if an upload starts
        const { uploadManager } = await import("../upload/uploader");
        if (uploadManager.getActiveUploads() > 0) {
          this.isPausedByUpload = true;
          this.notify();
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        this.isPausedByUpload = false;
        this.notify();

        // Find next eligible video
        const eligible = items.find((i) => isRealVideoItem(i) && !i.preview);
        if (!eligible) {
          // All done!
          break;
        }

        this.currentItemId = eligible.id;
        this.currentAbortController = new AbortController();
        const uploadId = `bg_prev_${eligible.id}_${Date.now()}`;
        this.currentUploadId = uploadId;
        this.notify();

        try {
          const updated = await processSingleVideoPreview(
            eligible,
            masterKey,
            undefined,
            this.currentAbortController.signal,
            uploadId,
          );
          Object.assign(eligible, updated);
        } catch (err: any) {
          console.warn(`Background preview failed for ${eligible.name}:`, err);
          if (this.currentUploadId) {
            await api.cancelUpload(this.currentUploadId).catch(() => {});
          }
          if (err?.message?.includes("Cancelled")) {
            break;
          }
        } finally {
          this.currentItemId = null;
          this.currentUploadId = null;
          this.currentAbortController = null;
          this.notify();
        }

        // Brief yield between videos
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      this.isRunning = false;
      this.notify();
    }
  }
}

export const backgroundPreviewManager = new BackgroundPreviewManager();
