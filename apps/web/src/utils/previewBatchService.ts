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
} from "@televault/crypto";
import { api } from "../api";
import { generateWebCodecsPreview } from "../upload/webcodecsPreview";

export interface PreviewBatchCost {
  videoCount: number;
  totalDownloadBytes: number;
  telegramMessages: number;
  d1Writes: number;
  estimatedPreviewBytes: number;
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

export function isRealVideoItem(item: ItemManifest): boolean {
  if (item.kind === "folder" || item.trashed) return false;
  const name = (item.name || "").toLowerCase();
  const mime = (item.mime || "").toLowerCase();

  // Exclude images, DNG, HEIC, documents, archives
  const isImageOrDoc = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|ico|tiff|dng|raw|cr2|nef|arw|pdf|docx?|xlsx?|txt|zip|tar|gz|7z)$/i.test(name);
  if (isImageOrDoc) return false;

  const isVideoExt = /\.(mp4|mov|m4v|mkv|webm|avi|wmv)$/i.test(name);
  const isVideoMime = mime.startsWith("video/");

  return isVideoExt || isVideoMime;
}

export function calculatePreviewBatchCost(items: ItemManifest[]): {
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

  return {
    eligibleVideos,
    cost: {
      videoCount,
      totalDownloadBytes,
      telegramMessages: videoCount,
      d1Writes: videoCount * 2,
      estimatedPreviewBytes: videoCount * 3 * 1024 * 1024, // ~3 MB per 360p preview
    },
  };
}

export async function processSingleVideoPreview(
  item: ItemManifest,
  masterKey: CryptoKey,
  onProgress?: (stage: string, pct?: number) => void,
  signal?: AbortSignal,
): Promise<ItemManifest> {
  if (signal?.aborted) throw new Error("Cancelled by user");

  onProgress?.("Downloading original from Telegram...", 10);
  const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
  const fileIdBytes = hexToBytes(item.id);
  const totalChunks = item.chunks.length;
  const decryptedChunks: Uint8Array[] = [];
  let totalBytes = 0;

  for (let idx = 0; idx < totalChunks; idx++) {
    if (signal?.aborted) throw new Error("Cancelled by user");
    const c = item.chunks[idx];
    const cipherBytes = await api.downloadChunk(c.fileId);
    const plainBytes = await decryptChunk(
      fileKey,
      fileIdBytes,
      idx,
      totalChunks,
      cipherBytes,
    );
    decryptedChunks.push(plainBytes);
    totalBytes += plainBytes.byteLength;
    onProgress?.(
      `Downloaded part ${idx + 1}/${totalChunks}...`,
      10 + Math.round(((idx + 1) / totalChunks) * 20),
    );
  }

  const fullBuffer = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of decryptedChunks) {
    fullBuffer.set(chunk, offset);
    offset += chunk.byteLength;
  }

  // Verify original file SHA-256 before generating preview
  if (item.sha256) {
    const actualSha = sha256Sync(fullBuffer);
    if (actualSha !== item.sha256) {
      throw new Error(`Original file SHA-256 mismatch: expected ${item.sha256}, got ${actualSha}`);
    }
  }

  if (signal?.aborted) throw new Error("Cancelled by user");

  onProgress?.("Transcoding to 360p preview (WebCodecs)...", 35);
  const rawBuffer = fullBuffer.buffer.slice(
    fullBuffer.byteOffset,
    fullBuffer.byteOffset + fullBuffer.byteLength,
  );
  const prevResult = await generateWebCodecsPreview(
    rawBuffer,
    item.name,
    (status, pct) => {
      onProgress?.(status, 35 + Math.round((pct || 0) * 0.35));
    },
  );

  if (signal?.aborted) throw new Error("Cancelled by user");

  onProgress?.("Encrypting preview chunk...", 75);
  const previewKey = await deriveSubkey(masterKey, `file/${item.id}/preview`);
  const previewBytes = new Uint8Array(await prevResult.blob.arrayBuffer());
  const encChunk = await encryptChunk(
    previewKey,
    fileIdBytes,
    0,
    1,
    previewBytes,
  );

  onProgress?.("Uploading preview piece to Telegram...", 85);
  const uploadId = `prev_${item.id}_${Date.now()}`;
  const uploadRes = await api.uploadChunk(
    uploadId,
    1000,
    encChunk,
    undefined,
    `prev_${item.name}.mp4`,
  );

  // Read-back verification of preview chunk
  onProgress?.("Read-back verifying preview integrity...", 92);
  const downloadedCipher = await api.downloadChunk(uploadRes.fileId);
  const decryptedPreview = await decryptChunk(
    previewKey,
    fileIdBytes,
    0,
    1,
    downloadedCipher,
  );
  const actualPreviewSha = sha256Sync(decryptedPreview);
  if (actualPreviewSha !== prevResult.sha256) {
    // Delete bad chunk from Telegram if possible
    try {
      await api.cancelUpload(uploadId);
    } catch {}
    throw new Error("Preview read-back verification failed: SHA-256 mismatch");
  }

  // Update manifest with additive revision
  onProgress?.("Updating vault manifest...", 97);
  const newRev = (item.rev || 1) + 1;
  const updatedItem: ItemManifest = {
    ...item,
    rev: newRev,
    preview: {
      kind: "video",
      mime: "video/mp4",
      width: prevResult.width,
      height: prevResult.height,
      durationMs: prevResult.durationMs,
      size: prevResult.size,
      sha256: prevResult.sha256,
      generator: "webcodecs-360p",
      version: 2,
      generatedAt: new Date().toISOString(),
      isSampled: prevResult.isSampled,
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

  await api.updateItem(
    updatedItem.id,
    bytesToHex(encManifest),
    item.rev || 1,
    [
      {
        idx: 1000,
        messageId: uploadRes.messageId,
        fileId: uploadRes.fileId,
        size: encChunk.byteLength,
      },
    ],
  );

  onProgress?.("Preview ready", 100);
  return updatedItem;
}
