import {
  ItemManifest,
  CHUNK_PLAIN,
  calculateChunkCount,
  hexToBytes,
  bytesToHex,
  decryptThumbnail,
  deriveSubkey,
  decryptChunk,
  toBufferSource,
} from "@televault/crypto";
import { api } from "../api";

export interface IntegrityIssue {
  itemId: string;
  name: string;
  error: string;
}

export interface IntegrityResult {
  totalChecked: number;
  cleanCount: number;
  corruptCount: number;
  cancelled?: boolean;
  issues: IntegrityIssue[];
}

export interface VerifyLibraryOptions {
  mode?: "sample" | "all" | "manifest_only";
  masterKey?: CryptoKey | null;
  thumbKey?: CryptoKey | null;
  thumbsMap?: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: (checked: number, total: number, currentName: string) => void;
  downloadChunk?: (fileId: string) => Promise<Uint8Array>;
}

export interface CryptoSelfTestResult {
  passed: boolean;
  testsRun: number;
  details: string[];
}

/**
 * Runs RFC 5869 and NIST SP 800-38D Known-Answer Tests (KAT) inside the browser.
 */
export async function runCryptoSelfTests(): Promise<CryptoSelfTestResult> {
  const details: string[] = [];

  try {
    // 1. HKDF-SHA256 (RFC 5869 Test Case 1)
    const ikm = hexToBytes("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b");
    const salt = hexToBytes("000102030405060708090a0b0c");
    const info = hexToBytes("f0f1f2f3f4f5f6f7f8f9");
    const expectedOkm =
      "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865";

    const baseKey = await crypto.subtle.importKey(
      "raw",
      toBufferSource(ikm),
      { name: "HKDF" },
      false,
      ["deriveBits"],
    );

    const okmBuf = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toBufferSource(salt),
        info: toBufferSource(info),
      },
      baseKey,
      42 * 8,
    );

    const actualOkmHex = bytesToHex(new Uint8Array(okmBuf));
    if (actualOkmHex !== expectedOkm) {
      throw new Error("RFC 5869 HKDF-SHA256 test vector mismatch");
    }
    details.push("RFC 5869 HKDF-SHA256: PASSED");

    // 2. AES-256-GCM (NIST SP 800-38D Case 13)
    const keyBytes = hexToBytes(
      "0000000000000000000000000000000000000000000000000000000000000000",
    );
    const ivBytes = hexToBytes("000000000000000000000000");
    const expectedTag = "530f8afbc74536b9a963b4f1c4cb738b";

    const key = await crypto.subtle.importKey(
      "raw",
      toBufferSource(keyBytes),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );

    const ciphertextWithTagBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBufferSource(ivBytes) },
      key,
      new Uint8Array(0),
    );

    const actualTag = bytesToHex(new Uint8Array(ciphertextWithTagBuf));
    if (actualTag !== expectedTag) {
      throw new Error("NIST SP 800-38D AES-GCM test vector mismatch");
    }
    details.push("NIST SP 800-38D AES-256-GCM: PASSED");

    // 3. WebCrypto CSPRNG random generation
    const rand = new Uint8Array(32);
    crypto.getRandomValues(rand);
    if (rand.every((b) => b === 0)) {
      throw new Error("WebCrypto getRandomValues returned all zeros");
    }
    details.push("WebCrypto CSPRNG entropy check: PASSED");

    return { passed: true, testsRun: 3, details };
  } catch (err: any) {
    return {
      passed: false,
      testsRun: details.length,
      details: [...details, `FAILED: ${err.message || "Unknown error"}`],
    };
  }
}

/**
 * Verifies library integrity.
 * In addition to manifest shapes, sizes, and thumbnail decryption, it re-downloads
 * stored chunks through the Worker and verifies the AES-GCM tags against real data.
 * Supports:
 * - mode: 'sample' (tests chunk 0 of each file) or 'all' (tests every chunk)
 * - AbortSignal cancellation
 * - Real-time progress callback
 * - Detailed failure reporting
 */
export async function verifyLibraryIntegrity(
  items: ItemManifest[],
  optionsOrThumbKey?: VerifyLibraryOptions | CryptoKey | null,
  legacyThumbsMap: Record<string, string> = {},
  legacyOnProgress?: (
    checked: number,
    total: number,
    currentName: string,
  ) => void,
): Promise<IntegrityResult> {
  let opts: VerifyLibraryOptions;

  if (
    optionsOrThumbKey &&
    typeof optionsOrThumbKey === "object" &&
    !("algorithm" in optionsOrThumbKey)
  ) {
    opts = optionsOrThumbKey as VerifyLibraryOptions;
  } else {
    opts = {
      mode: "manifest_only",
      thumbKey: optionsOrThumbKey as CryptoKey | null | undefined,
      thumbsMap: legacyThumbsMap,
      onProgress: legacyOnProgress,
    };
  }

  const {
    mode = "sample",
    masterKey,
    thumbKey,
    thumbsMap = {},
    signal,
    onProgress,
    downloadChunk = api.downloadChunk.bind(api),
  } = opts;

  let cleanCount = 0;
  let corruptCount = 0;
  const issues: IntegrityIssue[] = [];

  const total = items.length;

  for (let idx = 0; idx < total; idx++) {
    if (signal?.aborted) {
      return {
        totalChecked: idx,
        cleanCount,
        corruptCount,
        cancelled: true,
        issues,
      };
    }

    const item = items[idx];
    onProgress?.(idx + 1, total, item.name);

    let itemCorrupted = false;

    // 1. Verify manifest basic fields
    if (!item.id || !item.name) {
      issues.push({
        itemId: item.id || `unknown-${idx}`,
        name: item.name || "unnamed",
        error: "Missing ID or name",
      });
      itemCorrupted = true;
    }

    // 2. Non-folder files must have valid chunks and sizes
    if (item.kind !== "folder") {
      const chunks = item.chunks || [];
      const isZeroByteEmpty = item.size === 0 && chunks.length === 0;
      const expectedChunkCount = calculateChunkCount(
        item.size,
        item.chunkSize || CHUNK_PLAIN,
      );

      if (!isZeroByteEmpty && chunks.length !== expectedChunkCount) {
        issues.push({
          itemId: item.id,
          name: item.name,
          error: `Chunk count mismatch: manifest has ${chunks.length}, expected ${expectedChunkCount}`,
        });
        itemCorrupted = true;
      }

      const totalChunkBytes = chunks.reduce((acc, c) => acc + (c.size || 0), 0);
      const CHUNK_OVERHEAD = 28; // 12-byte IV + 16-byte AES-GCM tag per encrypted chunk
      const matchesPlainSize = totalChunkBytes === item.size;
      const matchesEncryptedSize =
        chunks.length > 0 &&
        totalChunkBytes === item.size + chunks.length * CHUNK_OVERHEAD;
      if (!matchesPlainSize && !matchesEncryptedSize) {
        issues.push({
          itemId: item.id,
          name: item.name,
          error: `Size mismatch: sum of chunk sizes (${totalChunkBytes}) does not equal manifest size (${item.size})`,
        });
        itemCorrupted = true;
      }

      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        const c = chunks[cIdx];
        if (!c.fileId || typeof c.fileId !== "string") {
          issues.push({
            itemId: item.id,
            name: item.name,
            error: `Chunk ${cIdx} has missing or invalid Telegram fileId`,
          });
          itemCorrupted = true;
        }
      }

      // Check SHA-256 format
      if (!item.sha256 || !/^[0-9a-fA-F]{64}$/.test(item.sha256)) {
        issues.push({
          itemId: item.id,
          name: item.name,
          error: `Invalid or missing SHA-256 hash: ${item.sha256}`,
        });
        itemCorrupted = true;
      }

      // 3. Verify real chunk AES-GCM authentication tags by downloading through Worker
      if (
        masterKey &&
        chunks.length > 0 &&
        (mode === "sample" || mode === "all")
      ) {
        const chunksToCheck =
          mode === "sample"
            ? [0] // In sample mode, check chunk 0
            : chunks.map((_, i) => i); // In all mode, check every chunk

        try {
          const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
          const fileIdBytes = hexToBytes(item.id);

          for (const cIdx of chunksToCheck) {
            if (signal?.aborted) {
              return {
                totalChecked: idx,
                cleanCount,
                corruptCount,
                cancelled: true,
                issues,
              };
            }

            const c = chunks[cIdx];
            try {
              const cipherBytes = await downloadChunk(c.fileId);
              await decryptChunk(
                fileKey,
                fileIdBytes,
                cIdx,
                chunks.length,
                cipherBytes,
              );
            } catch (chunkErr: any) {
              issues.push({
                itemId: item.id,
                name: item.name,
                error: `Chunk ${cIdx} AES-GCM verification failed: ${chunkErr?.message || "tag mismatch or corrupted ciphertext"}`,
              });
              itemCorrupted = true;
              break; // Stop checking further chunks for this corrupted file
            }
          }
        } catch (keyErr: any) {
          issues.push({
            itemId: item.id,
            name: item.name,
            error: `Key derivation failed: ${keyErr?.message || "error"}`,
          });
          itemCorrupted = true;
        }
      }

      // 4. Verify thumbnail decryption if thumbnail is present
      const thumbHex = thumbsMap[item.id];
      if (thumbHex && thumbKey) {
        try {
          const thumbBytes = hexToBytes(thumbHex);
          await decryptThumbnail(thumbKey, hexToBytes(item.id), thumbBytes);
        } catch {
          issues.push({
            itemId: item.id,
            name: item.name,
            error:
              "Thumbnail decryption failed (corrupted ciphertext or tag mismatch)",
          });
          itemCorrupted = true;
        }
      }
    }

    if (itemCorrupted) {
      corruptCount++;
    } else {
      cleanCount++;
    }
  }

  return {
    totalChecked: total,
    cleanCount,
    corruptCount,
    issues,
  };
}
