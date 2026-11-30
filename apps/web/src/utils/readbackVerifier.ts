// Standalone Read-Back Verification for individual items (Section 6.1 - Invariant I1)

import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  encryptManifest,
  hexToBytes,
  bytesToHex,
  createIncrementalSha256,
} from "@televault/crypto";
import { api } from "../api";
import { budgetGuard } from "./budgetGuard";

export async function verifyItemReadback(
  item: ItemManifest,
  masterKey: CryptoKey,
  onProgress?: (chunkIndex: number, totalChunks: number) => void,
): Promise<{
  ok: boolean;
  verifiedAt: string;
  rev?: number;
  updatedItem?: ItemManifest;
  error?: string;
}> {
  if (item.kind === "folder") {
    return { ok: true, verifiedAt: new Date().toISOString() };
  }

  const manifestKey = await deriveSubkey(masterKey, "manifest");
  const totalChunks = item.chunks?.length || 0;

  if (totalChunks > 0) {
    const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
    const readbackHasher = createIncrementalSha256();

    for (let idx = 0; idx < totalChunks; idx++) {
      onProgress?.(idx, totalChunks);
      const chunkInfo = item.chunks[idx];

      const ciphertext = await api.downloadChunk(chunkInfo.fileId);
      budgetGuard.recordRequest(1);

      const decrypted = await decryptChunk(
        fileKey,
        hexToBytes(item.id),
        idx,
        totalChunks,
        ciphertext,
      );

      readbackHasher.update(decrypted);
    }

    const readbackSha256 = readbackHasher.digestHex();
    if (readbackSha256.toLowerCase() !== item.sha256.toLowerCase()) {
      throw new Error(
        `Readback verification failed: hash mismatch (got ${readbackSha256}, expected ${item.sha256})`,
      );
    }
  } else if (item.size !== 0) {
    throw new Error("Non-empty file has no chunks to verify");
  } else {
    const emptySha =
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    if (item.sha256 && item.sha256.toLowerCase() !== emptySha) {
      throw new Error("Empty file SHA-256 mismatch");
    }
  }

  const now = new Date().toISOString();
  const expectedRev = item.rev || 1;
  const nextRev = expectedRev + 1;
  const updatedItem: ItemManifest = {
    ...item,
    verifiedAt: now,
    verifyMethod: "readback",
    rev: nextRev,
  };
  item.verifiedAt = now;
  item.verifyMethod = "readback";
  item.rev = nextRev;

  // Rev bump
  const updatedEncrypted = await encryptManifest(
    manifestKey,
    hexToBytes(item.id),
    nextRev,
    updatedItem,
  );

  await api.updateItem(item.id, bytesToHex(updatedEncrypted), expectedRev);
  budgetGuard.recordRequest(1);

  return { ok: true, verifiedAt: now, rev: nextRev, updatedItem };
}
