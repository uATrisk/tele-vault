import { describe, it, expect, beforeAll, vi } from "vitest";
import { verifyLibraryIntegrity } from "./integrity";
import { verifyItemReadback } from "./readbackVerifier";
import { snapshotRehearsalManager } from "./snapshotRehearsal";
import {
  ItemManifest,
  createVault,
  deriveSubkey,
  encryptThumbnail,
  encryptManifest,
  packSnapshotPart,
  hexToBytes,
  bytesToHex,
  sha256Sync,
} from "@televault/crypto";

describe("Integrity Verification (Section 10.3 / 3.2)", () => {
  let thumbKey: CryptoKey;

  beforeAll(async () => {
    const { masterKey } = await createVault(
      "integrity-test-passphrase-12345",
      10_000,
    );
    thumbKey = await deriveSubkey(masterKey, "thumb");
  });

  it("verifies healthy items as clean and detects corrupted items (chunk size mismatch, bad hash, bad thumb tag)", async () => {
    const healthyId = "0123456789abcdef0123456789abcdef";
    const rawThumb = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); // dummy png header
    const encryptedThumb = await encryptThumbnail(
      thumbKey,
      hexToBytes(healthyId),
      rawThumb,
    );
    const thumbHex = bytesToHex(encryptedThumb);

    const healthyItem: ItemManifest = {
      v: 2,
      id: healthyId,
      kind: "file",
      parentId: null,
      name: "healthy-photo.jpg",
      mime: "image/jpeg",
      size: 1024,
      sha256: "a".repeat(64),
      chunkSize: 20 * 1024 * 1024,
      chunks: [
        {
          fileId: "tg_file_healthy_1",
          messageId: 100,
          size: 1024,
        },
      ],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      favorite: false,
      starred: false,
      trashed: false,
      albumIds: [],
    };

    // Corrupted item: sum of chunk sizes does NOT match item size
    const corruptItem: ItemManifest = {
      v: 2,
      id: "fedcba9876543210fedcba9876543210",
      kind: "file",
      parentId: null,
      name: "corrupted-video.mp4",
      mime: "video/mp4",
      size: 5000,
      sha256: "b".repeat(64),
      chunkSize: 20 * 1024 * 1024,
      chunks: [
        {
          fileId: "tg_file_corrupt_1",
          messageId: 101,
          size: 3000, // mismatch! 3000 != 5000
        },
      ],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      favorite: false,
      starred: false,
      trashed: false,
      albumIds: [],
    };

    const progressReports: string[] = [];
    const report = await verifyLibraryIntegrity(
      [healthyItem, corruptItem],
      thumbKey,
      { [healthyId]: thumbHex },
      (checked, total, name) => {
        progressReports.push(`${checked}/${total}: ${name}`);
      },
    );

    expect(report.totalChecked).toBe(2);
    expect(report.cleanCount).toBe(1);
    expect(report.corruptCount).toBe(1);
    expect(report.issues.length).toBeGreaterThanOrEqual(1);
    expect(report.issues[0].itemId).toBe(corruptItem.id);
    expect(report.issues[0].error).toContain("Size mismatch");

    // Verify progress callback fired for every item
    expect(progressReports.length).toBe(2);
    expect(progressReports[0]).toContain("healthy-photo.jpg");
    expect(progressReports[1]).toContain("corrupted-video.mp4");
  });

  it("detects tampered thumbnail ciphertext as corrupted", async () => {
    const itemId = "11223344556677881122334455667788";
    const item: ItemManifest = {
      v: 2,
      id: itemId,
      kind: "file",
      parentId: null,
      name: "tampered-thumb.png",
      mime: "image/png",
      size: 200,
      sha256: "c".repeat(64),
      chunkSize: 16777216,
      chunks: [{ fileId: "tg_file_200", messageId: 200, size: 200 }],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      favorite: false,
      starred: false,
      trashed: false,
      albumIds: [],
    };

    // Valid thumb but corrupted bytes
    const goodThumb = await encryptThumbnail(
      thumbKey,
      hexToBytes(itemId),
      new Uint8Array([1, 2, 3]),
    );
    goodThumb[goodThumb.length - 1] ^= 0xff; // tamper tag!
    const badThumbHex = bytesToHex(goodThumb);

    const report = await verifyLibraryIntegrity([item], thumbKey, {
      [itemId]: badThumbHex,
    });
    expect(report.cleanCount).toBe(0);
    expect(report.corruptCount).toBe(1);
    expect(report.issues[0].error).toContain("Thumbnail decryption failed");
  });

  it("verifies real chunk AES-GCM authentication tags by downloading through Worker", async () => {
    const { masterKey } = await createVault("test-passphrase-gcm", 10_000);
    const itemId = "22334455667788992233445566778899";
    const fileKey = await deriveSubkey(masterKey, `file/${itemId}`);
    const { encryptChunk } = await import("@televault/crypto");

    const chunk0Plain = new TextEncoder().encode("Chunk 0 plain payload");
    const validCipherChunk0 = await encryptChunk(
      fileKey,
      hexToBytes(itemId),
      0,
      1,
      chunk0Plain,
    );

    const item: ItemManifest = {
      v: 2,
      id: itemId,
      kind: "file",
      parentId: null,
      name: "verified-file.txt",
      mime: "text/plain",
      size: chunk0Plain.length,
      sha256: "d".repeat(64),
      chunkSize: 16777216,
      chunks: [
        {
          fileId: "chunk_0_tg",
          messageId: 301,
          size: chunk0Plain.length,
        },
      ],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      favorite: false,
      starred: false,
      trashed: false,
      albumIds: [],
    };

    // 1. Clean verification
    const cleanReport = await verifyLibraryIntegrity([item], {
      mode: "sample",
      masterKey,
      downloadChunk: async () => validCipherChunk0,
    });
    expect(cleanReport.cleanCount).toBe(1);
    expect(cleanReport.corruptCount).toBe(0);

    // 2. Tampered tag on chunk
    const tamperedCipher = new Uint8Array(validCipherChunk0);
    tamperedCipher[tamperedCipher.length - 1] ^= 0xff; // corrupt tag

    const corruptReport = await verifyLibraryIntegrity([item], {
      mode: "sample",
      masterKey,
      downloadChunk: async () => tamperedCipher,
    });
    expect(corruptReport.cleanCount).toBe(0);
    expect(corruptReport.corruptCount).toBe(1);
    expect(corruptReport.issues[0].error).toContain(
      "AES-GCM verification failed",
    );
  });

  it("aborts integrity check immediately when signal is cancelled", async () => {
    const { masterKey } = await createVault("test-passphrase-abort", 10_000);
    const controller = new AbortController();
    controller.abort(); // already aborted

    const item: ItemManifest = {
      v: 2,
      id: "33445566778899003344556677889900",
      name: "aborted-check.bin",
      mime: "application/octet-stream",
      size: 0,
      chunkSize: 16777216,
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      sha256: "e".repeat(64),
      chunks: [],
    };

    const report = await verifyLibraryIntegrity([item], {
      mode: "all",
      masterKey,
      signal: controller.signal,
    });

    expect(report.cancelled).toBe(true);
  });

  it("runs RFC and NIST crypto known-answer tests (KAT)", async () => {
    const { runCryptoSelfTests } = await import("./integrity");
    const katResult = await runCryptoSelfTests();
    expect(katResult.passed).toBe(true);
    expect(katResult.testsRun).toBe(3);
    expect(katResult.details.length).toBe(3);
  });

  it("accepts real encrypted chunk overhead (+28B) and 0-byte empty chunk lists", async () => {
    const encryptedItem: ItemManifest = {
      v: 2,
      id: "44556677889900114455667788990011",
      kind: "file",
      parentId: null,
      name: "real-upload.jpg",
      mime: "image/jpeg",
      size: 2048,
      sha256: "f".repeat(64),
      chunkSize: 16 * 1024 * 1024,
      chunks: [{ fileId: "tg_real_0", messageId: 400, size: 2048 + 28 }],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };
    const emptyItem: ItemManifest = {
      ...encryptedItem,
      id: "55667788990011225566778899001122",
      name: "empty.txt",
      size: 0,
      sha256:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      chunks: [],
    };

    const report = await verifyLibraryIntegrity([encryptedItem, emptyItem], {
      mode: "manifest_only",
    });
    expect(report.cleanCount).toBe(2);
    expect(report.corruptCount).toBe(0);
  });

  it("snapshotRehearsalManager decrypts hex-encoded manifest blobs packed like Worker snapshot.ts", async () => {
    const { header, masterKey } = await createVault(
      "rehearsal-hex-test-passphrase",
      10_000,
    );
    const manifestKey = await deriveSubkey(masterKey, "manifest");
    const itemId = "66778899001122336677889900112233";
    const liveItem: ItemManifest = {
      v: 2,
      id: itemId,
      kind: "file",
      parentId: null,
      name: "snap-photo.jpg",
      mime: "image/jpeg",
      size: 4096,
      sha256: "a".repeat(64),
      chunkSize: 16 * 1024 * 1024,
      chunks: [{ fileId: "tg_s_1", messageId: 10, size: 4096 + 28 }],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };

    const encManifest = await encryptManifest(
      manifestKey,
      hexToBytes(itemId),
      2,
      liveItem,
    );
    const packed = packSnapshotPart(header, [
      {
        id: itemId,
        seq: 1,
        rev: 2,
        manifestBlob: new TextEncoder().encode(bytesToHex(encManifest)),
      },
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        const url = String(input);
        if (url.endsWith("/api/snapshot")) {
          return new Response(
            JSON.stringify({
              ok: true,
              partFileId: "part_hex_1",
              headMessageId: 99,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/chunks/part_hex_1")) {
          return new Response(packed as unknown as BodyInit, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    try {
      const res = await snapshotRehearsalManager.runRehearsal(masterKey, [
        liveItem,
      ]);
      expect(res.passed).toBe(true);
      expect(res.itemCount).toBe(1);
      expect(res.totalBytes).toBe(4096);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("verifyItemReadback bumps revision from item.rev instead of hardcoding 1 -> 2", async () => {
    const { masterKey } = await createVault("readback-rev-passphrase", 10_000);
    const { encryptChunk } = await import("@televault/crypto");
    const itemId = "77889900112233447788990011223344";
    const fileKey = await deriveSubkey(masterKey, `file/${itemId}`);
    const plain = new TextEncoder().encode("rev3 payload");
    const cipher = await encryptChunk(fileKey, hexToBytes(itemId), 0, 1, plain);

    const item: ItemManifest = {
      v: 2,
      rev: 3,
      id: itemId,
      kind: "file",
      parentId: null,
      name: "renamed.txt",
      mime: "text/plain",
      size: plain.length,
      sha256: sha256Sync(plain),
      chunkSize: 16 * 1024 * 1024,
      chunks: [{ fileId: "tg_r3_0", messageId: 12, size: cipher.byteLength }],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };

    let putBody: any = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/chunks/tg_r3_0")) {
          return new Response(cipher as unknown as BodyInit, { status: 200 });
        }
        if (url.includes(`/api/items/${itemId}`) && init?.method === "PUT") {
          putBody = JSON.parse(String(init.body));
          return new Response(
            JSON.stringify({ ok: true, rev: 4, seq: 10 }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    try {
      const res = await verifyItemReadback(item, masterKey);
      expect(res.ok).toBe(true);
      expect(putBody?.expectedRev).toBe(3);
      expect(item.rev).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("snapshotRehearsalManager fails when a live item is missing from the snapshot", async () => {
    const { header, masterKey } = await createVault(
      "rehearsal-missing-pass",
      10_000,
    );
    const { packSnapshotPart, encryptManifest } = await import(
      "@televault/crypto"
    );
    const manifestKey = await deriveSubkey(masterKey, "manifest");
    const liveItemA: ItemManifest = {
      v: 2,
      rev: 1,
      id: "aaaabbbbccccddddaaaabbbbccccdddd",
      kind: "file",
      parentId: null,
      name: "present.jpg",
      mime: "image/jpeg",
      size: 1024,
      sha256: "a".repeat(64),
      chunkSize: 16 * 1024 * 1024,
      chunks: [{ fileId: "f1", messageId: 1, size: 1024 }],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };
    const liveItemB: ItemManifest = {
      ...liveItemA,
      id: "11112222333344441111222233334444",
      name: "missing.jpg",
    };

    const encA = await encryptManifest(
      manifestKey,
      hexToBytes(liveItemA.id),
      1,
      liveItemA,
    );
    const packed = packSnapshotPart(header, [
      {
        id: liveItemA.id,
        seq: 1,
        rev: 1,
        manifestBlob: new TextEncoder().encode(bytesToHex(encA)),
      },
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        const url = String(input);
        if (url.endsWith("/api/snapshot")) {
          return new Response(
            JSON.stringify({
              ok: true,
              partFileId: "part_missing_test",
              headMessageId: 10,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/chunks/part_missing_test")) {
          return new Response(packed as unknown as BodyInit, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    try {
      const res = await snapshotRehearsalManager.runRehearsal(masterKey, [
        liveItemA,
        liveItemB,
      ]);
      expect(res.passed).toBe(false);
      expect(res.error).toContain("missing from snapshot");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("CheckFilesEngine prefers active vault items over trashed items sharing a SHA-256", async () => {
    const { CheckFilesEngine } = await import("./checkFiles");
    const content = new TextEncoder().encode("same-bytes-live-and-trashed");
    const hash = sha256Sync(content);
    const file = new File([content], "photo.txt", { type: "text/plain" });

    const trashedItem: ItemManifest = {
      v: 2,
      rev: 2,
      id: "aaaa1111bbbb2222cccc3333dddd4444",
      kind: "file",
      parentId: null,
      name: "photo.txt",
      mime: "text/plain",
      size: content.byteLength,
      sha256: hash,
      chunkSize: 16 * 1024 * 1024,
      chunks: [{ fileId: "c1", messageId: 1, size: content.byteLength }],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: true,
      albumIds: [],
    };
    const activeItem: ItemManifest = {
      ...trashedItem,
      id: "eeee5555ffff66667777888899990000",
      trashed: false,
      verifiedAt: new Date().toISOString(),
    };

    // Order active BEFORE trashed: previously trashedItem overwrote activeItem in the Map
    const engine = new CheckFilesEngine();
    const res = await engine.runCheck([file], [activeItem, trashedItem]);
    expect(res).toHaveLength(1);
    expect(res[0].status).toBe("verified");
    expect(res[0].vaultItemId).toBe(activeItem.id);
  });
});
