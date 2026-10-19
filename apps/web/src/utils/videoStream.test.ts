import { describe, it, expect } from "vitest";
import {
  encryptChunk,
  decryptChunk,
  deriveSubkey,
  createVault,
  unlockVaultWithPassphrase,
  hexToBytes,
  bytesToHex,
  CHUNK_PLAIN,
} from "@televault/crypto";

describe("Progressive Video Streaming & Decryption", () => {
  it("verifies chunk encryption and decryption roundtrip for progressive streaming", async () => {
    const { header, masterKey } = await createVault(
      "test-passphrase-stream-1234",
    );

    const fileIdHex = "0123456789abcdef0123456789abcdef";
    const fileIdBytes = hexToBytes(fileIdHex);
    const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

    // Create 2 simulated chunks (e.g. 1000 bytes each)
    const chunk0Plain = new Uint8Array(1000);
    for (let i = 0; i < chunk0Plain.length; i++) chunk0Plain[i] = (i % 256);

    const chunk1Plain = new Uint8Array(500);
    for (let i = 0; i < chunk1Plain.length; i++) chunk1Plain[i] = ((i + 50) % 256);

    const chunk0Cipher = await encryptChunk(fileKey, fileIdBytes, 0, 2, chunk0Plain);
    const chunk1Cipher = await encryptChunk(fileKey, fileIdBytes, 1, 2, chunk1Plain);

    // Progressive Decryption of Part 1 (chunk 0) alone without waiting for chunk 1:
    const decryptedChunk0 = await decryptChunk(fileKey, fileIdBytes, 0, 2, chunk0Cipher);
    expect(decryptedChunk0.length).toBe(chunk0Plain.length);
    expect(decryptedChunk0).toEqual(chunk0Plain);

    // Range slicing test (e.g. Safari probe range bytes 0-1)
    const safariProbe = decryptedChunk0.subarray(0, 2);
    expect(safariProbe.length).toBe(2);
    expect(safariProbe[0]).toBe(0);
    expect(safariProbe[1]).toBe(1);

    // Decryption of Part 2 (chunk 1) in background:
    const decryptedChunk1 = await decryptChunk(fileKey, fileIdBytes, 1, 2, chunk1Cipher);
    expect(decryptedChunk1.length).toBe(chunk1Plain.length);
    expect(decryptedChunk1).toEqual(chunk1Plain);

    // Test deriveBits export to Service Worker:
    const subkeyLabel = `file/${fileIdHex}`;
    const rawKeyBuf = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new TextEncoder().encode("tv1"),
        info: new TextEncoder().encode(subkeyLabel),
      },
      masterKey,
      256,
    );
    expect(rawKeyBuf.byteLength).toBe(32);

    const importedKey = await crypto.subtle.importKey(
      "raw",
      rawKeyBuf,
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );

    const decryptedByImported = await decryptChunk(
      importedKey,
      fileIdBytes,
      0,
      2,
      chunk0Cipher,
    );
    expect(decryptedByImported).toEqual(chunk0Plain);
  });
});
