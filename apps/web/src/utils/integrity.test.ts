import { describe, it, expect, beforeAll } from "vitest";
import { verifyLibraryIntegrity } from "./integrity";
import {
  ItemManifest,
  createVault,
  deriveSubkey,
  encryptThumbnail,
  hexToBytes,
  bytesToHex,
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
});
