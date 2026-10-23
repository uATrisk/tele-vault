import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
  createIncrementalSha256,
} from "@televault/crypto";
import { api } from "../api";

export interface StreamDownloadOptions {
  item: ItemManifest;
  masterKey: CryptoKey;
  existingBlob?: Blob | null;
  onProgress?: (part: number, total: number) => void;
  saveFilePicker?: (options: { suggestedName: string }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Uint8Array) => Promise<void>;
      close: () => Promise<void>;
      abort?: () => Promise<void>;
    }>;
  }>;
}

export interface StreamDownloadResult {
  streamed: boolean;
  cancelled?: boolean;
  blob?: Blob;
}

export function isUntrustedMimeOrExt(name: string, mime: string): boolean {
  return (
    /^(image\/svg\+xml|text\/html|application\/xhtml\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)/i.test(
      mime,
    ) || /\.(svg|html?|xhtml|xml|js|mjs)$/i.test(name)
  );
}

/**
 * Downloads and decrypts a file from Telegram.
 * If showSaveFilePicker is supported (Chromium, Edge), streams decrypted chunks
 * directly to disk chunk-by-chunk, strictly bounding RAM usage to 1 chunk.
 * If unsupported or denied (Safari, Firefox, Mobile), safely falls back to Blob download.
 */
export async function downloadItemFile({
  item,
  masterKey,
  existingBlob,
  onProgress,
  saveFilePicker,
}: StreamDownloadOptions): Promise<StreamDownloadResult> {
  const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
  const fileIdBytes = hexToBytes(item.id);
  const totalChunks = item.chunks?.length || 0;

  // 1. Check if showSaveFilePicker is available
  const picker =
    saveFilePicker ||
    (typeof window !== "undefined" &&
    typeof (window as any).showSaveFilePicker === "function"
      ? (window as any).showSaveFilePicker.bind(window)
      : null);

  if (picker) {
    let fileHandle: any = null;
    try {
      fileHandle = await picker({ suggestedName: item.name });
    } catch (err: any) {
      if (err?.name === "AbortError") {
        return { streamed: true, cancelled: true };
      }
      fileHandle = null;
    }

    if (fileHandle) {
      const writable = await fileHandle.createWritable();
      const hasher = createIncrementalSha256();
      try {
        for (let idx = 0; idx < totalChunks; idx++) {
          const c = item.chunks[idx];
          const cipherBytes = await api.downloadChunk(c.fileId);
          const plainBytes = await decryptChunk(
            fileKey,
            fileIdBytes,
            idx,
            totalChunks,
            cipherBytes,
          );
          hasher.update(plainBytes);
          await writable.write(plainBytes);
          onProgress?.(idx + 1, totalChunks);
        }
        const digest = hasher.digestHex();
        if (item.sha256 && digest !== item.sha256) {
          throw new Error(
            `SHA-256 verification failed on download: expected ${item.sha256}, got ${digest}`,
          );
        }
        await writable.close();
        return { streamed: true };
      } catch (err) {
        if (typeof writable.abort === "function") {
          await writable.abort().catch(() => {});
        }
        throw err;
      }
    }
  }

  // 2. Safe Fallback: buffer chunk-by-chunk into Blob for browsers without showSaveFilePicker
  let rawBlob: Blob;
  if (existingBlob) {
    rawBlob = existingBlob;
  } else {
    const decryptedChunks: Uint8Array[] = [];
    const hasher = createIncrementalSha256();
    for (let idx = 0; idx < totalChunks; idx++) {
      const c = item.chunks[idx];
      const cipherBytes = await api.downloadChunk(c.fileId);
      const plainBytes = await decryptChunk(
        fileKey,
        fileIdBytes,
        idx,
        totalChunks,
        cipherBytes,
      );
      hasher.update(plainBytes);
      decryptedChunks.push(plainBytes);
      onProgress?.(idx + 1, totalChunks);
    }
    const digest = hasher.digestHex();
    if (item.sha256 && digest !== item.sha256) {
      throw new Error(
        `SHA-256 verification failed on download: expected ${item.sha256}, got ${digest}`,
      );
    }
    rawBlob = new Blob(decryptedChunks as unknown as BlobPart[], {
      type: item.mime,
    });
  }
  const isUntrusted = isUntrustedMimeOrExt(item.name, item.mime);
  const safeBlob = isUntrusted
    ? new Blob([rawBlob], { type: "application/octet-stream" })
    : rawBlob;

  if (typeof document !== "undefined") {
    const url = URL.createObjectURL(safeBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = item.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return { streamed: false, blob: safeBlob };
}
