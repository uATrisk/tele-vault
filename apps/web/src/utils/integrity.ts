import {
  ItemManifest,
  calculateChunkCount,
  hexToBytes,
  decryptThumbnail,
} from "@televault/crypto";

export interface IntegrityIssue {
  itemId: string;
  name: string;
  error: string;
}

export interface IntegrityResult {
  totalChecked: number;
  cleanCount: number;
  corruptCount: number;
  issues: IntegrityIssue[];
}

export async function verifyLibraryIntegrity(
  items: ItemManifest[],
  thumbKey?: CryptoKey | null,
  thumbsMap: Record<string, string> = {},
  onProgress?: (checked: number, total: number, currentName: string) => void,
): Promise<IntegrityResult> {
  let cleanCount = 0;
  let corruptCount = 0;
  const issues: IntegrityIssue[] = [];

  const total = items.length;

  for (let idx = 0; idx < total; idx++) {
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
      const expectedChunkCount = calculateChunkCount(
        item.size,
        item.chunkSize || 20 * 1024 * 1024,
      );

      if (chunks.length !== expectedChunkCount) {
        issues.push({
          itemId: item.id,
          name: item.name,
          error: `Chunk count mismatch: manifest has ${chunks.length}, expected ${expectedChunkCount}`,
        });
        itemCorrupted = true;
      }

      const totalChunkBytes = chunks.reduce((acc, c) => acc + (c.size || 0), 0);
      if (totalChunkBytes !== item.size) {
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

      // 3. Verify thumbnail decryption if thumbnail is present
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
