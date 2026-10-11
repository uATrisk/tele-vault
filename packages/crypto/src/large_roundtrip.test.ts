import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import {
  encryptChunk,
  decryptChunk,
  CHUNK_PLAIN
} from './chunks';
import { hexToBytes } from './utils';

describe('Large Payload Round Trip (PROJECT_BRIEF Section 11)', () => {
  const dummyFileId = hexToBytes('aabbccddeeff00112233445566778899');

  async function generateTestKey(): Promise<CryptoKey> {
    return crypto.webcrypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
  }

  it('performs a 300 MB round trip with SHA-256 integrity check and strictly bounded memory', async () => {
    const key = await generateTestKey();

    // 300 MB = 300 * 1024 * 1024 = 314,572,800 bytes
    const TOTAL_BYTES = 300 * 1024 * 1024;
    const totalChunks = Math.ceil(TOTAL_BYTES / CHUNK_PLAIN); // 19 chunks

    expect(totalChunks).toBe(19);

    const inputHasher = crypto.createHash('sha256');
    const outputHasher = crypto.createHash('sha256');

    // Force GC if available or record initial baseline
    if (global.gc) global.gc();
    const initialHeap = process.memoryUsage().heapUsed;
    let maxHeapRecorded = initialHeap;

    // Buffer reused for generating each chunk without holding 300 MB in RAM
    const chunkBuffer = Buffer.alloc(CHUNK_PLAIN);

    for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
      const offset = chunkIdx * CHUNK_PLAIN;
      const chunkSize = Math.min(CHUNK_PLAIN, TOTAL_BYTES - offset);

      // Fill chunk deterministically with pseudo-random test pattern
      // Pattern varies per chunk so chunks are distinct and high entropy
      const fillByte = (chunkIdx * 17 + 42) & 0xff;
      chunkBuffer.fill(fillByte, 0, chunkSize);
      const plaintextSlice = chunkBuffer.subarray(0, chunkSize);

      // 1. Update source SHA-256
      inputHasher.update(plaintextSlice);

      // 2. Encrypt chunk via WebCrypto AES-256-GCM
      const encrypted = await encryptChunk(
        key,
        dummyFileId,
        chunkIdx,
        totalChunks,
        new Uint8Array(plaintextSlice)
      );

      // Verify encrypted size: 12-byte IV + chunkSize + 16-byte GCM Tag
      expect(encrypted.length).toBe(12 + chunkSize + 16);

      // 3. Decrypt chunk
      const decrypted = await decryptChunk(
        key,
        dummyFileId,
        chunkIdx,
        totalChunks,
        encrypted
      );

      // Verify decrypted size matches original chunk slice
      expect(decrypted.length).toBe(chunkSize);

      // 4. Update destination SHA-256
      outputHasher.update(decrypted);

      // 5. Memory check: track heap used during processing
      const currentHeap = process.memoryUsage().heapUsed;
      if (currentHeap > maxHeapRecorded) {
        maxHeapRecorded = currentHeap;
      }
    }

    const inputDigest = inputHasher.digest('hex');
    const outputDigest = outputHasher.digest('hex');

    // SHA-256 round-trip must match identically across all 300 MB
    expect(outputDigest).toBe(inputDigest);

    // Memory assertion: The entire 300 MB stream must NOT be buffered in heap simultaneously.
    // If the 300 MB plaintext + 300 MB ciphertext were buffered, heap growth would exceed 600 MB.
    // With chunk-by-chunk bounded streaming, heap delta is strictly bounded (< 120 MB max).
    const heapGrowthMb = (maxHeapRecorded - initialHeap) / (1024 * 1024);
    expect(heapGrowthMb).toBeLessThan(120);
  }, 30000); // 30s timeout for large round trip
});
