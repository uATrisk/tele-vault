// Streaming off-thread and chunked hashing with bounded memory and IDB cache (Sections 5.3 & 6.2)

import { createIncrementalSha256 } from "@televault/crypto";
import { idb } from "../db";

const HASH_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB slices for smooth hashing without memory spikes

export interface HashProgressCallback {
  (bytesHashed: number, totalBytes: number): void;
}

/**
 * Computes SHA-256 of a File or Blob using bounded chunked streaming.
 * Checks and updates IDB cache for fast re-checks.
 */
export async function streamHashFile(
  file: File,
  options?: {
    useCache?: boolean;
    onProgress?: HashProgressCallback;
    abortSignal?: AbortSignal;
  },
): Promise<string> {
  const useCache = options?.useCache ?? true;
  const cacheKey = `${file.name}:${file.size}:${file.lastModified}`;

  if (useCache) {
    try {
      const cached = await idb.getVerificationCache(cacheKey);
      if (cached) {
        options?.onProgress?.(file.size, file.size);
        return cached;
      }
    } catch {}
  }

  const hasher = createIncrementalSha256();
  let offset = 0;
  const total = file.size;

  while (offset < total) {
    if (options?.abortSignal?.aborted) {
      throw new Error("Hashing aborted");
    }

    const end = Math.min(offset + HASH_CHUNK_SIZE, total);
    const sliceBlob = file.slice(offset, end);
    const sliceBuf = await sliceBlob.arrayBuffer();
    hasher.update(new Uint8Array(sliceBuf));

    offset = end;
    options?.onProgress?.(offset, total);

    // Yield to main thread briefly if large file to ensure UI responsiveness
    if (offset < total && offset % (HASH_CHUNK_SIZE * 4) === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const resultHex = hasher.digestHex();

  if (useCache) {
    try {
      await idb.saveVerificationCache(cacheKey, resultHex);
    } catch {}
  }

  return resultHex;
}
