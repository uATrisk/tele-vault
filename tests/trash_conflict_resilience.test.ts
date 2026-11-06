import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  deriveSubkey,
  encryptManifest,
  decryptManifest,
  hexToBytes,
  bytesToHex,
  ItemManifest,
} from "@televault/crypto";

describe("Trash & Revision Conflict Resilience", () => {
  let masterKey: CryptoKey;
  let manifestKey: CryptoKey;

  beforeEach(async () => {
    manifestKey = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"],
    );
  });

  it("handles 409 revision conflict gracefully by re-encrypting with server's currentRev", async () => {
    const itemId = "a".repeat(32);
    const mockItem: ItemManifest = {
      v: 2,
      id: itemId,
      kind: "file",
      name: "IMG_0053.DNG",
      mime: "image/x-adobe-dng",
      size: 25000000,
      sha256: "0".repeat(64),
      chunkSize: 16777216,
      chunks: [],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      rev: 1,
    };

    // Simulated server database state: server is already at rev = 2 (e.g. due to read-back verification)
    let serverRev = 2;
    let serverTrashed = false;

    // Simulated api.updateItem
    const mockUpdateItem = vi.fn(
      async (
        id: string,
        manifestHex: string,
        expectedRev: number,
      ): Promise<{ ok: boolean; rev: number; seq: number }> => {
        if (expectedRev !== serverRev) {
          const err: any = new Error("Conflict: revision mismatch");
          err.status = 409;
          err.currentRev = serverRev;
          throw err;
        }
        serverRev = expectedRev + 1;
        serverTrashed = true;
        return { ok: true, rev: serverRev, seq: 10 };
      },
    );

    // Client starts with stale assumption: currentRev = 1
    const latestRevs: Record<string, number> = { [itemId]: 1 };

    const updateSingleItemManifest = async (target: ItemManifest) => {
      let currentRev = latestRevs[target.id] || target.rev || 1;

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const nextRev = currentRev + 1;
          const manifestToEncrypt: ItemManifest = {
            ...target,
            rev: nextRev,
          };

          const cipher = await encryptManifest(
            manifestKey,
            hexToBytes(target.id),
            nextRev,
            manifestToEncrypt,
          );

          const res = await mockUpdateItem(
            target.id,
            bytesToHex(cipher),
            currentRev,
          );

          latestRevs[target.id] = res.rev;
          return res.rev;
        } catch (err: any) {
          if (err?.status === 409 || err?.currentRev) {
            currentRev =
              typeof err.currentRev === "number"
                ? err.currentRev
                : currentRev + 1;
            latestRevs[target.id] = currentRev;
            continue;
          }
          throw err;
        }
      }
      throw new Error("Exceeded conflict retries");
    };

    // Client moves item to trash
    const trashedManifest: ItemManifest = {
      ...mockItem,
      trashed: true,
      trashedAt: new Date().toISOString(),
    };

    const finalRev = await updateSingleItemManifest(trashedManifest);

    // Expect the update to have succeeded on attempt 2 after resolving the 409 conflict
    expect(mockUpdateItem).toHaveBeenCalledTimes(2);
    expect(serverTrashed).toBe(true);
    expect(serverRev).toBe(3);
    expect(finalRev).toBe(3);
    expect(latestRevs[itemId]).toBe(3);
  });

  it("handles batch trash: previously succeeded items remain trashed on partial error", async () => {
    const item1Id = "1".repeat(32);
    const item2Id = "2".repeat(32);

    const item1: ItemManifest = {
      v: 2,
      id: item1Id,
      kind: "file",
      name: "IMG_0053.DNG",
      mime: "image/x-adobe-dng",
      size: 1000,
      sha256: "0".repeat(64),
      chunkSize: 1000,
      chunks: [],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      rev: 1,
    };

    const item2: ItemManifest = {
      ...item1,
      id: item2Id,
      name: "IMG_0054.DNG",
    };

    // item1 succeeds, item2 throws non-conflict network error
    const succeededIds = new Set<string>();
    const failedTargets: ItemManifest[] = [];

    const mockUpdate = async (item: ItemManifest) => {
      if (item.id === item2Id) {
        throw new Error("Network timeout");
      }
      succeededIds.add(item.id);
      return 2;
    };

    for (const item of [item1, item2]) {
      const updated: ItemManifest = { ...item, trashed: true };
      try {
        await mockUpdate(updated);
      } catch (err) {
        failedTargets.push(item);
      }
    }

    // Verify item 1 remained succeeded and only item 2 is in failed list
    expect(succeededIds.has(item1Id)).toBe(true);
    expect(failedTargets).toHaveLength(1);
    expect(failedTargets[0].id).toBe(item2Id);
  });
});
