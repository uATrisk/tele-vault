import { describe, it, expect } from "vitest";
import { calculateStorageBreakdown } from "../apps/web/src/utils/storageBreakdown";
import { ItemManifest } from "@televault/crypto";

describe("STORAGE INDICATOR: Real storage calculations (Part E)", () => {
  it("computes 0 bytes used when vault has 0 files", () => {
    const breakdown = calculateStorageBreakdown([]);
    expect(breakdown.totalUsed).toBe(0);
    expect(breakdown.photos.bytes).toBe(0);
    expect(breakdown.photos.count).toBe(0);
    expect(breakdown.videos.bytes).toBe(0);
    expect(breakdown.videos.count).toBe(0);
    expect(breakdown.others.bytes).toBe(0);
    expect(breakdown.others.count).toBe(0);
    expect(breakdown.trash.bytes).toBe(0);
    expect(breakdown.trash.count).toBe(0);
  });

  it("computes real data: originals + previews across photos, videos, and other files", () => {
    const items: ItemManifest[] = [
      // 1. Photo with preview: 5 MB original + 500 KB preview
      {
        v: 2,
        id: "photo-1",
        name: "sunset.heic",
        mime: "image/heic",
        size: 5_000_000,
        sha256: "hash1",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: 4000,
        height: 3000,
        durationMs: null,
        trashed: false,
        albumIds: [],
        preview: {
          kind: "image",
          mime: "image/jpeg",
          width: 1920,
          height: 1440,
          size: 500_000,
          sha256: "prevhash1",
          chunks: [],
          generator: "web",
          version: 1,
          generatedAt: new Date().toISOString(),
        },
      },
      // 2. Video with preview: 50 MB original + 3 MB preview
      {
        v: 2,
        id: "video-1",
        name: "drone.mp4",
        mime: "video/mp4",
        size: 50_000_000,
        sha256: "hash2",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: 1920,
        height: 1080,
        durationMs: 30000,
        trashed: false,
        albumIds: [],
        preview: {
          kind: "video",
          mime: "video/mp4",
          width: 1280,
          height: 720,
          size: 3_000_000,
          sha256: "prevhash2",
          chunks: [],
          generator: "web",
          version: 1,
          generatedAt: new Date().toISOString(),
        },
      },
      // 3. Other file (PDF): 2 MB original (no preview)
      {
        v: 2,
        id: "doc-1",
        name: "manual.pdf",
        mime: "application/pdf",
        size: 2_000_000,
        sha256: "hash3",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        trashed: false,
        albumIds: [],
      },
      // 4. Folder: size 0, ignored from storage count
      {
        v: 2,
        id: "folder-1",
        kind: "folder",
        name: "Vacation",
        mime: "application/x-directory",
        size: 0,
        sha256: "",
        chunkSize: 0,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        trashed: false,
        albumIds: [],
      },
    ];

    const breakdown = calculateStorageBreakdown(items);

    // Photos: 5,000,000 + 500,000 = 5,500,000
    expect(breakdown.photos.bytes).toBe(5_500_000);
    expect(breakdown.photos.count).toBe(1);

    // Videos: 50,000,000 + 3,000,000 = 53,000,000
    expect(breakdown.videos.bytes).toBe(53_000_000);
    expect(breakdown.videos.count).toBe(1);

    // Others: 2,000,000
    expect(breakdown.others.bytes).toBe(2_000_000);
    expect(breakdown.others.count).toBe(1);

    // Trash: 0
    expect(breakdown.trash.bytes).toBe(0);
    expect(breakdown.trash.count).toBe(0);

    // Total: 5,500,000 + 53,000,000 + 2,000,000 = 60,500,000
    expect(breakdown.totalUsed).toBe(60_500_000);
  });

  it("correctly segregates trashed files into the Trash category with their previews", () => {
    const items: ItemManifest[] = [
      // Trashed photo (10 MB + 1 MB preview)
      {
        v: 2,
        id: "trashed-photo",
        name: "old.jpg",
        mime: "image/jpeg",
        size: 10_000_000,
        sha256: "thash1",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: 1000,
        height: 1000,
        durationMs: null,
        trashed: true,
        albumIds: [],
        preview: {
          kind: "image",
          mime: "image/jpeg",
          width: 500,
          height: 500,
          size: 1_000_000,
          sha256: "tprev1",
          chunks: [],
          generator: "web",
          version: 1,
          generatedAt: new Date().toISOString(),
        },
      },
      // Non-trashed photo (4 MB)
      {
        v: 2,
        id: "live-photo",
        name: "live.png",
        mime: "image/png",
        size: 4_000_000,
        sha256: "lhash1",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: 800,
        height: 600,
        durationMs: null,
        trashed: false,
        albumIds: [],
      },
    ];

    const breakdown = calculateStorageBreakdown(items);

    // Live photo: 4 MB
    expect(breakdown.photos.bytes).toBe(4_000_000);
    expect(breakdown.photos.count).toBe(1);

    // Trash: 10 MB + 1 MB = 11 MB
    expect(breakdown.trash.bytes).toBe(11_000_000);
    expect(breakdown.trash.count).toBe(1);

    // Total: 15 MB
    expect(breakdown.totalUsed).toBe(15_000_000);
  });
});
