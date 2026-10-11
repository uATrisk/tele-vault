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
): Promise<{ ok: boolean; verifiedAt: string; error?: string }> {
  if (item.kind === "folder" || !item.chunks || item.chunks.length === 0) {
    return { ok: true, verifiedAt: new Date().toISOString() };
  }

  const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
  const manifestKey = await deriveSubkey(masterKey, "manifest");
  const totalChunks = item.chunks.length;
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

  const now = new Date().toISOString();
  item.verifiedAt = now;
  item.verifyMethod = "readback";

  // Rev bump
  const updatedEncrypted = await encryptManifest(
    manifestKey,
    hexToBytes(item.id),
    2,
    item,
  );

  await api.updateItem(item.id, bytesToHex(updatedEncrypted), 1);
  budgetGuard.recordRequest(1);

  return { ok: true, verifiedAt: now };
}
