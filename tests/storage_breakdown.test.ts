import {
  calculateStorageBreakdown,
  calculateStorageBarFill,
  formatStorageBarLabel,
  INTERNAL_CAP_BYTES,
} from "../apps/web/src/utils/storageBreakdown";
import { formatBytes } from "../apps/web/src/utils/folderTree";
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

  describe("PART B: Sidebar Storage Bar math and labels", () => {
    it("returns 0% fill for 0 B used (empty)", () => {
      expect(calculateStorageBarFill(0)).toBe(0);
      expect(calculateStorageBarFill(-100)).toBe(0);
    });

    it("returns 3% minimum fill when used > 0 so bar is never invisibly empty", () => {
      const twoPointFourMB = 2.4 * 1024 * 1024;
      const fill = calculateStorageBarFill(twoPointFourMB);
      expect(fill).toBe(3);
    });

    it("scales appropriately and never hits 100% for normal storage sizes", () => {
      // 50 GB
      const fiftyGB = 50 * 1024 * 1024 * 1024;
      const fill50GB = calculateStorageBarFill(fiftyGB);
      expect(fill50GB).toBe(3); // (50 GB / 1000 TB is 0.005%, clamped to min 3%)

      // 50 TB (5% of 1000 TB)
      const fiftyTB = 50 * 1024 * 1024 * 1024 * 1024;
      const fill50TB = calculateStorageBarFill(fiftyTB);
      expect(fill50TB).toBeCloseTo(5, 1);

      // Normal sizes never reach 100%
      expect(calculateStorageBarFill(500 * 1024 * 1024 * 1024 * 1024)).toBe(50);
      expect(calculateStorageBarFill(900 * 1024 * 1024 * 1024 * 1024)).toBe(90);
    });

    it("formats label as 'X used of ∞' with infinity symbol and never mentions '1000 TB'", () => {
      const label0 = formatStorageBarLabel(0, formatBytes);
      expect(label0).toBe("0 B used of ∞");
      expect(label0).not.toContain("1000 TB");
      expect(label0).not.toContain("1000TB");

      const label2_4MB = formatStorageBarLabel(2.4 * 1024 * 1024, formatBytes);
      expect(label2_4MB).toBe("2.4 MB used of ∞");
      expect(label2_4MB).toContain("∞");
      expect(label2_4MB).not.toContain("1000 TB");

      const label50GB = formatStorageBarLabel(
        50 * 1024 * 1024 * 1024,
        formatBytes,
      );
      expect(label50GB).toBe("50 GB used of ∞");
      expect(label50GB).toContain("∞");
      expect(label50GB).not.toContain("1000 TB");
    });
  });
});
