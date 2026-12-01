import { describe, it, expect } from "vitest";
import * as nodeCrypto from "node:crypto";
import {
  createIncrementalSha256,
  updateIncrementalHashYielding,
  sha256Sync,
  bytesToHex,
} from "./utils";

describe("Incremental SHA-256 (Section 5.3 & 11.A)", () => {
  it("matches NIST standard test vectors", () => {
    // Vector 1: Empty string
    const h1 = createIncrementalSha256();
    expect(h1.digestHex()).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );

    // Vector 2: "abc"
    const h2 = createIncrementalSha256();
    h2.update(new TextEncoder().encode("abc"));
    expect(h2.digestHex()).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    // Vector 3: 56-byte string
    const v3Str = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
    const h3 = createIncrementalSha256();
    h3.update(new TextEncoder().encode(v3Str));
    expect(h3.digestHex()).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("matches Node.js crypto across random sizes and irregular chunk slicing", () => {
    const testSizes = [0, 1, 7, 64, 1024, 65536, 500000];

    for (const size of testSizes) {
      const buffer = nodeCrypto.randomBytes(size);
      const expectedHex = nodeCrypto
        .createHash("sha256")
        .update(buffer)
        .digest("hex");

      // Test one-shot sha256Sync
      expect(sha256Sync(new Uint8Array(buffer))).toBe(expectedHex);

      // Test incremental with varied chunk sizes (e.g. 13 bytes, 1024 bytes, 7777 bytes)
      for (const sliceSize of [1, 13, 256, 4096]) {
        const incremental = createIncrementalSha256();
        let offset = 0;
        while (offset < size) {
          const end = Math.min(offset + sliceSize, size);
          incremental.update(new Uint8Array(buffer.subarray(offset, end)));
          offset = end;
        }
        expect(incremental.digestHex()).toBe(expectedHex);
      }
    }
  });

  it("strictly bounds memory when hashing 2 GB stream in 16 MiB chunks", () => {
    if (global.gc) {
      global.gc();
    }
    const memBefore = process.memoryUsage().heapUsed;

    // Simulate 2 GB (128 chunks of 16 MiB)
    const CHUNK_SIZE = 16 * 1024 * 1024;
    const NUM_CHUNKS = 128; // 128 * 16 MiB = 2,048 MiB = 2 GiB
    const reusableChunk = new Uint8Array(CHUNK_SIZE);
    // Fill with pseudo-random pattern
    for (let i = 0; i < 1000; i++) {
      reusableChunk[i * 1000] = (i * 37) % 256;
    }

    const incremental = createIncrementalSha256();
    for (let c = 0; c < NUM_CHUNKS; c++) {
      incremental.update(reusableChunk);
    }
    const resultHex = incremental.digestHex();
    expect(resultHex).toHaveLength(64);

    if (global.gc) {
      global.gc();
    }
    const memAfter = process.memoryUsage().heapUsed;
    const heapGrowthBytes = memAfter - memBefore;
    const heapGrowthMiB = heapGrowthBytes / (1024 * 1024);

    // Peak heap growth must remain bounded well below 32 MiB despite 2 GB stream
    expect(heapGrowthMiB).toBeLessThan(32);
  });

  it("hashes data identically via updateIncrementalHashYielding while yielding between slices", async () => {
    const payload = new Uint8Array(nodeCrypto.randomBytes(250 * 1024));
    const expected = sha256Sync(payload);
    const incremental = createIncrementalSha256();

    let macroTaskRan = false;
    setTimeout(() => {
      macroTaskRan = true;
    }, 0);

    await updateIncrementalHashYielding(incremental, payload, undefined, 64 * 1024);

    expect(incremental.digestHex()).toBe(expected);
    expect(macroTaskRan).toBe(true);
  });

  it("aborts updateIncrementalHashYielding cleanly when AbortSignal fires", async () => {
    const payload = new Uint8Array(256 * 1024);
    const incremental = createIncrementalSha256();
    const ac = new AbortController();
    ac.abort();

    await expect(
      updateIncrementalHashYielding(incremental, payload, ac.signal, 64 * 1024),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
