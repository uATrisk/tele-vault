import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
  createIncrementalSha256,
  updateIncrementalHashYielding,
} from "@televault/crypto";
import { api } from "../api";
import { createVideoStreamSession } from "./videoStream";

export const SW_STREAM_DOWNLOAD_THRESHOLD_BYTES = 100 * 1024 * 1024;

export interface StreamDownloadOptions {
  item: ItemManifest;
  masterKey: CryptoKey;
  existingBlob?: Blob | null;
  onProgress?: (part: number, total: number) => void;
  signal?: AbortSignal;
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
 * Fetches & decrypts remaining chunks with bounded concurrency (up to 3 in flight)
 * while delivering decrypted chunks strictly in ascending index order.
 */
async function consumeOrderedChunks(
  totalChunks: number,
  fetchChunk: (idx: number) => Promise<Uint8Array>,
  chunk0Promise: Promise<Uint8Array | null>,
  onChunk: (idx: number, plainBytes: Uint8Array) => Promise<void> | void,
  signal?: AbortSignal,
): Promise<void> {
  if (totalChunks === 0) return;

  const CONCURRENCY = 3;
  const inFlight = new Map<number, Promise<Uint8Array>>();

  const enqueue = (idx: number) => {
    if (idx < totalChunks && !inFlight.has(idx)) {
      const p = fetchChunk(idx);
      p.catch(() => {});
      inFlight.set(idx, p);
    }
  };

  try {
    for (let k = 1; k < Math.min(totalChunks, 1 + CONCURRENCY); k++) {
      enqueue(k);
    }

    const chunk0Bytes = await chunk0Promise;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (!chunk0Bytes) throw new Error("Failed to load initial chunk");
    await onChunk(0, chunk0Bytes);

    for (let idx = 1; idx < totalChunks; idx++) {
      enqueue(idx + CONCURRENCY);
      const p = inFlight.get(idx)!;
      inFlight.delete(idx);
      const currentBytes = await p;
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      await onChunk(idx, currentBytes);
    }
  } finally {
    if (inFlight.size > 0) {
      await Promise.allSettled(inFlight.values());
    }
  }
}

/**
 * Downloads and decrypts a file from Telegram.
 *
 * Performance & Safety Features:
 * 1. Instant Save: If existingBlob is provided (already loaded in viewer), writes directly
 *    to disk without any network requests (0-50ms).
 * 2. Pre-fetching: File picker dialog opens immediately under user gesture while Chunk 0 prefetches.
 * 3. Parallel Pipelining: Downloads up to 3 chunks concurrently while writing and incrementally
 *    hashing chunks strictly in order.
 * 4. Bounded RAM: Streaming path holds at most 3 chunks in memory at any time.
 * 5. Safe Fallback: Browsers without showSaveFilePicker receive sandboxed Blob download.
 */
export async function downloadItemFile({
  item,
  masterKey,
  existingBlob,
  onProgress,
  signal,
  saveFilePicker,
}: StreamDownloadOptions): Promise<StreamDownloadResult> {
  if (signal?.aborted) {
    return { streamed: false, cancelled: true };
  }
  const totalChunks = item.chunks?.length || 0;

  // 1. Resolve File System Access API picker synchronously while user activation is fresh
  const picker =
    saveFilePicker ||
    (typeof window !== "undefined" &&
    typeof (window as any).showSaveFilePicker === "function"
      ? (window as any).showSaveFilePicker.bind(window)
      : null);

  // --- PATH A: Instant Save using already-decrypted memory Blob ---
  if (existingBlob) {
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
        try {
          const buffer = await existingBlob.arrayBuffer();
          await writable.write(new Uint8Array(buffer));
          await writable.close();
          onProgress?.(totalChunks, totalChunks);
          return { streamed: true };
        } catch (err) {
          if (typeof writable.abort === "function") {
            await writable.abort().catch(() => {});
          }
          throw err;
        }
      }
    }

    const isUntrusted = isUntrustedMimeOrExt(item.name, item.mime);
    const safeBlob = isUntrusted
      ? new Blob([existingBlob], { type: "application/octet-stream" })
      : existingBlob;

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

    onProgress?.(totalChunks, totalChunks);
    return { streamed: false, blob: safeBlob };
  }

  // --- PATH B: Network Download with Ordered 3-Chunk Concurrency ---
  // Open picker immediately before async key derivation so user gesture never expires
  const pickerPromise: Promise<{ handle: any; aborted: boolean }> = picker
    ? picker({ suggestedName: item.name })
        .then((handle: any) => ({ handle, aborted: false }))
        .catch((err: any) => ({
          handle: null,
          aborted: err?.name === "AbortError",
        }))
    : Promise.resolve({ handle: null, aborted: false });

  const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
  const fileIdBytes = hexToBytes(item.id);

  const fetchAndDecryptChunk = async (idx: number): Promise<Uint8Array> => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const c = item.chunks[idx];
    const cipherBytes = await api.downloadChunk(c.fileId, signal);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return decryptChunk(fileKey, fileIdBytes, idx, totalChunks, cipherBytes);
  };

  let chunk0Error: any = null;
  const chunk0Promise =
    totalChunks > 0
      ? fetchAndDecryptChunk(0).catch((err) => {
          chunk0Error = err;
          return null;
        })
      : Promise.resolve(new Uint8Array(0));

  const pickerResult = await pickerPromise;
  if (pickerResult.aborted) {
    return { streamed: true, cancelled: true };
  }

  const fileHandle = pickerResult.handle;

  function verifyDigestOrThrow(
    hasher: ReturnType<typeof createIncrementalSha256>,
  ) {
    const digest = hasher.digestHex();
    if (item.sha256 && digest !== item.sha256) {
      throw new Error(
        `SHA-256 verification failed on download: expected ${item.sha256}, got ${digest}`,
      );
    }
  }

  let effectiveChunk0Promise = chunk0Promise.then((res) => {
    if (chunk0Error) throw chunk0Error;
    return res;
  });

  if (fileHandle) {
    const writable = await fileHandle.createWritable();
    const hasher = createIncrementalSha256();
    try {
      await consumeOrderedChunks(
        totalChunks,
        fetchAndDecryptChunk,
        effectiveChunk0Promise,
        async (idx, plainBytes) => {
          await updateIncrementalHashYielding(hasher, plainBytes, signal);
          await writable.write(plainBytes);
          onProgress?.(idx + 1, totalChunks);
        },
        signal,
      );

      verifyDigestOrThrow(hasher);
      await writable.close();
      if (totalChunks === 0) onProgress?.(0, 0);
      return { streamed: true };
    } catch (err: any) {
      if (typeof writable.abort === "function") {
        await writable.abort().catch(() => {});
      }
      if (err?.name === "AbortError" || signal?.aborted) {
        return { streamed: true, cancelled: true };
      }
      throw err;
    }
  }

  // --- SW Disk-Streaming Fallback for large files when showSaveFilePicker is unavailable ---
  if (
    totalChunks > 1 &&
    item.size > SW_STREAM_DOWNLOAD_THRESHOLD_BYTES &&
    !isUntrustedMimeOrExt(item.name, item.mime) &&
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    "serviceWorker" in navigator
  ) {
    let preloadedChunk0: Uint8Array | null = null;
    try {
      preloadedChunk0 = await effectiveChunk0Promise;
      if (preloadedChunk0) {
        effectiveChunk0Promise = Promise.resolve(preloadedChunk0);
      }
      const swSession = await createVideoStreamSession(
        item,
        masterKey,
        false,
        onProgress,
        {
          downloadFilename: item.name,
          verifySha256: item.sha256,
          signal,
          preloadedChunk0Plain: preloadedChunk0 ?? undefined,
        },
      );
      if (swSession) {
        try {
          const a = document.createElement("a");
          a.href = swSession.streamUrl;
          a.download = item.name;
          a.rel = "noopener";
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);

          if (swSession.completionPromise) {
            await swSession.completionPromise;
          }
          return { streamed: true };
        } catch (swErr: any) {
          swSession.cleanup();
          if (swErr?.name === "AbortError" || signal?.aborted) {
            return { streamed: true, cancelled: true };
          }
          throw swErr;
        }
      }
    } catch (err: any) {
      if (err?.name === "AbortError" || signal?.aborted) {
        return { streamed: true, cancelled: true };
      }
      throw err;
    }
  }

  // --- Fallback: Parallel-pipelined buffering into Blob when showSaveFilePicker & SW unavailable ---
  let rawBlob: Blob;
  if (totalChunks === 0) {
    rawBlob = new Blob([], { type: item.mime });
  } else {
    try {
      const decryptedChunks: Uint8Array[] = [];
      const hasher = createIncrementalSha256();

      await consumeOrderedChunks(
        totalChunks,
        fetchAndDecryptChunk,
        effectiveChunk0Promise,
        async (idx, plainBytes) => {
          await updateIncrementalHashYielding(hasher, plainBytes, signal);
          decryptedChunks.push(plainBytes);
          onProgress?.(idx + 1, totalChunks);
        },
        signal,
      );

      verifyDigestOrThrow(hasher);
      rawBlob = new Blob(decryptedChunks as unknown as BlobPart[], {
        type: item.mime,
      });
    } catch (fallbackErr: any) {
      if (fallbackErr?.name === "AbortError" || signal?.aborted) {
        return { streamed: false, cancelled: true };
      }
      throw fallbackErr;
    }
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
