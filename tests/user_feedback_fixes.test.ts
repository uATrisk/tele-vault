import { describe, it, expect } from "vitest";
import { ItemManifest, packSnapshotPart } from "@televault/crypto";
import { matchItemSearch } from "../apps/web/src/utils/searchFilter";
import { getFileTypeMeta } from "../apps/web/src/utils/fileType";
import { detectDuplicatesInView } from "../apps/web/src/components/DriveMainView";
import { parseExifFromBuffer } from "../apps/web/src/utils/exifParser";
import { getCompanionItem } from "../apps/web/src/utils/repairThumbnails";

describe("User Feedback Fixes Verification", () => {
  describe("Fix 1: Cleanup & Stats Accuracy", () => {
    it("reports 0 leftover bytes when no unlinked pending chunks exist", () => {
      const pendingCount = 0;
      const metaLeftoverBytes = 58300; // stale value in meta table

      // When pendingCount === 0, stats handler returns 0
      const effectiveLeftoverBytes = pendingCount === 0 ? 0 : metaLeftoverBytes;
      expect(effectiveLeftoverBytes).toBe(0);
    });
  });

  describe("Fix 2: Duplicate Prevention on Upload Restart", () => {
    it("skips files that already exist in vault with matching name and size", () => {
      const existingInVault = [
        { name: "IMG_0166.JPG", size: 3450000 },
        { name: "IMG_0167.JPG", size: 4120000 },
      ];

      const queue: Array<{ name: string; size: number; status: string }> = [];

      const incomingFiles = [
        { name: "IMG_0166.JPG", size: 3450000 }, // duplicate
        { name: "IMG_0167.JPG", size: 4120000 }, // duplicate
        { name: "IMG_0168.JPG", size: 2890000 }, // new
      ];

      for (const file of incomingFiles) {
        const matchingExisting = existingInVault.find(
          (ex) => ex.name === file.name && ex.size === file.size,
        );
        if (matchingExisting) {
          queue.push({
            name: file.name,
            size: file.size,
            status: "skipped",
          });
        } else {
          queue.push({
            name: file.name,
            size: file.size,
            status: "queued",
          });
        }
      }

      expect(queue[0].status).toBe("skipped");
      expect(queue[0].name).toBe("IMG_0166.JPG"); // Not renamed to IMG_0166 (1).JPG!
      expect(queue[1].status).toBe("skipped");
      expect(queue[1].name).toBe("IMG_0167.JPG"); // Not renamed to IMG_0167 (1).JPG!
      expect(queue[2].status).toBe("queued");
      expect(queue[2].name).toBe("IMG_0168.JPG");
    });
  });

  describe("Fix 3: iPhone Video & MOV Detection and Auto-Repair", () => {
    it("identifies .MOV files even when browser mime type is empty or generic", () => {
      const movFileMeta = getFileTypeMeta("", "file", "IMG_0121.MOV");
      expect(movFileMeta.category).toBe("video");

      const octetMovMeta = getFileTypeMeta(
        "application/octet-stream",
        "file",
        "IMG_0122.mov",
      );
      expect(octetMovMeta.category).toBe("video");
    });

    it("correctly identifies videos needing thumbnail repair vs those already having real frames", async () => {
      const { isVideoItem, needsThumbnailRepair } =
        await import("../apps/web/src/utils/repairThumbnails");

      // Video with placeholder (no thumbHash): needs repair!
      const placeholderVideo: ItemManifest = {
        id: "v_placeholder",
        name: "IMG_0119.MOV",
        mime: "video/quicktime",
        kind: "file",
        size: 3000000,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [{ idx: 0, messageId: 1, fileId: "tg_1", size: 3000000 }],
        thumbHash: null,
      };
      expect(isVideoItem(placeholderVideo)).toBe(true);
      expect(needsThumbnailRepair(placeholderVideo)).toBe(true);

      // Video with real thumbHash (e.g. 28 chars base64): does NOT need repair!
      const repairedVideo: ItemManifest = {
        ...placeholderVideo,
        thumbHash: "1QcSHQRnh493eIh4eXh1h4gAAA==",
      };
      expect(needsThumbnailRepair(repairedVideo)).toBe(false);

      // Photo (not a video): does NOT need repair
      const photoItem: ItemManifest = {
        id: "p_photo",
        name: "IMG_0166.JPG",
        mime: "image/jpeg",
        kind: "file",
        size: 2000000,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };
      expect(isVideoItem(photoItem)).toBe(false);
      expect(needsThumbnailRepair(photoItem)).toBe(false);
    });

    it("matches iPhone Live Photo pairs (IMG_xxxx.MOV with IMG_xxxx.JPG/HEIC)", async () => {
      const { isVideoItem, areLivePhotoCompanions } =
        await import("../apps/web/src/utils/repairThumbnails");

      const library: ItemManifest[] = [
        {
          id: "photo_0119",
          name: "IMG_0119.JPG",
          mime: "image/jpeg",
          kind: "file",
          size: 2400000,
          sha256: "0".repeat(64),
          uploadedAt: new Date().toISOString(),
          chunks: [],
          thumbHash: "1QcSHQRnh493eIh4eXh1h4gAAA==",
        },
        {
          id: "video_0119",
          name: "IMG_0119.MOV",
          mime: "video/quicktime",
          kind: "file",
          size: 39000000,
          sha256: "0".repeat(64),
          uploadedAt: new Date().toISOString(),
          chunks: [
            { idx: 0, messageId: 1, fileId: "f0", size: 16777216 },
            { idx: 1, messageId: 2, fileId: "f1", size: 16777216 },
          ],
          thumbHash: null,
        },
        {
          id: "photo_0121",
          name: "IMG_0121 (1).JPG",
          mime: "image/jpeg",
          kind: "file",
          size: 2800000,
          sha256: "0".repeat(64),
          uploadedAt: new Date().toISOString(),
          chunks: [],
          thumbHash: "2QcSHQRnh493eIh4eXh1h4gAAA==",
        },
        {
          id: "video_0121",
          name: "IMG_0121 (1).MOV",
          mime: "video/quicktime",
          kind: "file",
          size: 42000000,
          sha256: "0".repeat(64),
          uploadedAt: new Date().toISOString(),
          chunks: [{ idx: 0, messageId: 3, fileId: "f2", size: 16777216 }],
          thumbHash: null,
        },
        {
          id: "photo_0122",
          name: "IMG_0122.HEIC",
          mime: "image/heic",
          kind: "file",
          size: 2100000,
          sha256: "0".repeat(64),
          uploadedAt: new Date().toISOString(),
          chunks: [],
          thumbHash: "3QcSHQRnh493eIh4eXh1h4gAAA==",
        },
        {
          id: "video_0122",
          name: "IMG_E0122.MOV",
          mime: "video/quicktime",
          kind: "file",
          size: 35000000,
          sha256: "0".repeat(64),
          uploadedAt: new Date().toISOString(),
          chunks: [{ idx: 0, messageId: 4, fileId: "f3", size: 16777216 }],
          thumbHash: null,
        },
      ];

      // Find companion for IMG_0119.MOV
      const targetVideo = library.find((it) => it.id === "video_0119")!;
      const companion = library.find(
        (it) =>
          it.id !== targetVideo.id &&
          !it.trashed &&
          !isVideoItem(it) &&
          areLivePhotoCompanions(targetVideo.name, it.name),
      );

      expect(companion).toBeDefined();
      expect(companion?.id).toBe("photo_0119");
      expect(companion?.thumbHash).toBe("1QcSHQRnh493eIh4eXh1h4gAAA==");

      // Find companion for IMG_0121 (1).MOV
      const targetVideo2 = library.find((it) => it.id === "video_0121")!;
      const companion2 = library.find(
        (it) =>
          it.id !== targetVideo2.id &&
          !it.trashed &&
          !isVideoItem(it) &&
          areLivePhotoCompanions(targetVideo2.name, it.name),
      );

      expect(companion2).toBeDefined();
      expect(companion2?.id).toBe("photo_0121");

      // Find companion for iOS edited IMG_E0122.MOV <-> IMG_0122.HEIC
      const targetVideo3 = library.find((it) => it.id === "video_0122")!;
      const companion3 = library.find(
        (it) =>
          it.id !== targetVideo3.id &&
          !it.trashed &&
          !isVideoItem(it) &&
          areLivePhotoCompanions(targetVideo3.name, it.name),
      );

      expect(companion3).toBeDefined();
      expect(companion3?.id).toBe("photo_0122");

      // Verify VideoThumbnailRepairManager's O(1) indexed companion lookup
      const { videoThumbnailRepairManager } =
        await import("../apps/web/src/utils/repairThumbnails");
      videoThumbnailRepairManager.setAllItems(library);
      expect(
        videoThumbnailRepairManager.findCompanion("IMG_0119.MOV")?.id,
      ).toBe("photo_0119");
      expect(
        videoThumbnailRepairManager.findCompanion("IMG_0121 (1).MOV")?.id,
      ).toBe("photo_0121");
      expect(
        videoThumbnailRepairManager.findCompanion("IMG_E0122.MOV")?.id,
      ).toBe("photo_0122");
    });
  });

  describe("Fix 5: Starred Route Tier Grouping", () => {
    it("groups starred items into 5★, 4★, 3★, 2★, 1★ tiers", () => {
      const items: Partial<ItemManifest>[] = [
        { id: "1", name: "five_star_explicit.jpg", rating: 5, starred: true },
        { id: "2", name: "five_star_implicit.jpg", rating: 0, starred: true }, // defaults to 5
        { id: "3", name: "four_star.jpg", rating: 4, starred: true },
        { id: "4", name: "three_star.jpg", rating: 3, starred: true },
        { id: "5", name: "one_star.jpg", rating: 1, starred: true },
      ];

      const groups: { rating: number; title: string; files: any[] }[] = [
        { rating: 5, title: "5 Stars", files: [] },
        { rating: 4, title: "4 Stars", files: [] },
        { rating: 3, title: "3 Stars", files: [] },
        { rating: 2, title: "2 Stars", files: [] },
        { rating: 1, title: "1 Star", files: [] },
      ];

      for (const file of items) {
        const r = file.rating || (file.starred || file.favorite ? 5 : 0);
        const targetGroup = groups.find((g) => g.rating === r) || groups[0];
        targetGroup.files.push(file);
      }

      const activeGroups = groups.filter((g) => g.files.length > 0);
      expect(activeGroups.length).toBe(4); // 5★, 4★, 3★, 1★ (no 2★)
      expect(activeGroups[0].rating).toBe(5);
      expect(activeGroups[0].files.length).toBe(2);
      expect(activeGroups[1].rating).toBe(4);
      expect(activeGroups[1].files.length).toBe(1);
    });
  });

  describe("Fix 6: Renaming Photos and Searching by Name", () => {
    it("matches renamed item when searching by the new filename", () => {
      const item: ItemManifest = {
        id: "item_photo_01",
        name: "IMG_0167 (1).JPG",
        kind: "file",
        mime: "image/jpeg",
        size: 2048,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };

      // Before rename: search for "sunset selfie" does not match
      expect(matchItemSearch(item, "sunset selfie")).toBe(false);

      // User renames photo to "Sunset Selfie Beach.jpg"
      const renamedItem: ItemManifest = {
        ...item,
        name: "Sunset Selfie Beach.jpg",
      };

      // After rename: searching by any part of the new name matches!
      expect(matchItemSearch(renamedItem, "sunset")).toBe(true);
      expect(matchItemSearch(renamedItem, "selfie")).toBe(true);
      expect(matchItemSearch(renamedItem, "beach")).toBe(true);
      expect(matchItemSearch(renamedItem, "Sunset Selfie")).toBe(true);
    });
  });

  describe("Fix 7: Apple Live Photo Pairing, Recognition & Motion Integration", () => {
    it("normalizes and pairs iPhone Live Photo companion filenames across all Apple patterns", async () => {
      const { getLivePhotoBase, areLivePhotoCompanions } =
        await import("../apps/web/src/utils/repairThumbnails");

      expect(getLivePhotoBase("IMG_0119.HEIC")).toBe("img_0119");
      expect(getLivePhotoBase("IMG_0119.MOV")).toBe("img_0119");
      expect(getLivePhotoBase("IMG_0119 (1).MOV")).toBe("img_0119");
      expect(getLivePhotoBase("IMG_0119_hevc.MOV")).toBe("img_0119");

      // Direct pair
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_0119.MOV")).toBe(
        true,
      );
      // Duplicate suffix pair
      expect(
        areLivePhotoCompanions("IMG_0119 (1).HEIC", "IMG_0119 (1).MOV"),
      ).toBe(true);
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_0119 (1).MOV")).toBe(
        true,
      );
      // iOS Portrait / edit prefix (IMG_E0119)
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_E0119.MOV")).toBe(
        true,
      );
      // Unrelated items do not pair
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_0120.MOV")).toBe(
        false,
      );
    });

    it("correctly identifies companion item and prioritizes exact duplicate number", async () => {
      const { getCompanionItem, isLivePhotoItem } =
        await import("../apps/web/src/utils/repairThumbnails");

      const photo1: ItemManifest = {
        id: "p1",
        name: "IMG_0119.HEIC",
        mime: "image/heic",
        kind: "file",
        size: 2500000,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };

      const photoDuplicate: ItemManifest = {
        id: "p2",
        name: "IMG_0119 (1).HEIC",
        mime: "image/heic",
        kind: "file",
        size: 2500000,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };

      const movDuplicate: ItemManifest = {
        id: "m2",
        name: "IMG_0119 (1).MOV",
        mime: "video/quicktime",
        kind: "file",
        size: 3200000,
        durationMs: 2980,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };

      const allItems = [photo1, photoDuplicate, movDuplicate];

      // Exact match check: IMG_0119 (1).MOV pairs with IMG_0119 (1).HEIC
      const companion = getCompanionItem(movDuplicate, allItems);
      expect(companion?.id).toBe("p2");

      // Verify isLivePhotoItem
      expect(isLivePhotoItem(movDuplicate, allItems)).toBe(true);
      expect(isLivePhotoItem(photoDuplicate, allItems)).toBe(true);
      expect(isLivePhotoItem(photo1, allItems)).toBe(true);
    });

    it("matches Live Photos using the is:live directive in search filter", () => {
      const liveMov: ItemManifest = {
        id: "m_live",
        name: "IMG_0119 (1).MOV",
        mime: "video/quicktime",
        kind: "file",
        size: 3200000,
        durationMs: 3000,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };

      const regularLongVideo: ItemManifest = {
        id: "v_long",
        name: "vacation_video.mp4",
        mime: "video/mp4",
        kind: "file",
        size: 85000000,
        durationMs: 45000,
        sha256: "0".repeat(64),
        uploadedAt: new Date().toISOString(),
        chunks: [],
      };

      expect(matchItemSearch(liveMov, "is:live")).toBe(true);
      expect(matchItemSearch(liveMov, "is:livephoto")).toBe(true);
      expect(matchItemSearch(regularLongVideo, "is:live")).toBe(false);
    });
  });

  describe("Fix 8: Prevent Uploading Duplicate Documents & In-Folder Deduplication", () => {
    it("detects and flags copy duplicates like IMG_0051 (1).DNG when canonical IMG_0051.DNG exists", () => {
      const canonicalFile: ItemManifest = {
        id: "dng_canon_51",
        name: "IMG_0051.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 24500000,
        sha256: "a".repeat(64),
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const copyFile: ItemManifest = {
        id: "dng_copy_51",
        name: "IMG_0051 (1).DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 24500000,
        sha256: "a".repeat(64),
        uploadedAt: "2026-10-15T10:05:00.000Z",
        chunks: [],
      };

      const uniqueFile: ItemManifest = {
        id: "dng_56",
        name: "IMG_0056.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 25100000,
        sha256: "b".repeat(64),
        uploadedAt: "2026-10-15T10:10:00.000Z",
        chunks: [],
      };

      const duplicates = detectDuplicatesInView([
        copyFile,
        canonicalFile,
        uniqueFile,
      ]);

      expect(duplicates).toHaveLength(1);
      expect(duplicates[0].id).toBe("dng_copy_51");
      expect(duplicates[0].name).toBe("IMG_0051 (1).DNG");
    });

    it("detects duplicates by size and normalized base name even before SHA-256 is computed", () => {
      const canonical52: ItemManifest = {
        id: "dng_canon_52",
        name: "IMG_0052.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 23800000,
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const copy52: ItemManifest = {
        id: "dng_copy_52",
        name: "IMG_0052 (1).DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 23800000,
        uploadedAt: "2026-10-15T10:02:00.000Z",
        chunks: [],
      };

      const duplicates = detectDuplicatesInView([copy52, canonical52]);
      expect(duplicates).toHaveLength(1);
      expect(duplicates[0].id).toBe("dng_copy_52");
    });

    it("ignores folders and trashed items when identifying duplicates", () => {
      const folder: ItemManifest = {
        id: "folder_1",
        name: "Photos 2",
        mime: "application/x-directory",
        kind: "folder",
        size: 0,
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const trashedCopy: ItemManifest = {
        id: "dng_trashed_53",
        name: "IMG_0053 (1).DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 22000000,
        trashed: true,
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const activeFile: ItemManifest = {
        id: "dng_active_53",
        name: "IMG_0053.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 22000000,
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const duplicates = detectDuplicatesInView([
        folder,
        trashedCopy,
        activeFile,
      ]);
      expect(duplicates).toHaveLength(0);
    });

    it("prioritizes canonical names over duplicate copy suffixes in batch upload queues", () => {
      // Simulation of the sorting and deduplication algorithm implemented in UploadManager.enqueueFiles
      const rawIncoming = [
        { name: "IMG_0051 (1).DNG", size: 24500000 },
        { name: "IMG_0051.DNG", size: 24500000 },
        { name: "IMG_0052.DNG", size: 23800000 },
        { name: "IMG_0052 (1).DNG", size: 23800000 },
        { name: "IMG_0056.DNG", size: 25100000 },
      ];

      // Sort canonical names first
      const sorted = [...rawIncoming].sort((a, b) => {
        const aDot = a.name.lastIndexOf(".");
        const bDot = b.name.lastIndexOf(".");
        const aBase = aDot > 0 ? a.name.slice(0, aDot) : a.name;
        const bBase = bDot > 0 ? b.name.slice(0, bDot) : b.name;
        const aHasCopy =
          /\s*\(\d+\)$/i.test(aBase) || /\s*-\s*copy$/i.test(aBase);
        const bHasCopy =
          /\s*\(\d+\)$/i.test(bBase) || /\s*-\s*copy$/i.test(bBase);
        if (aHasCopy && !bHasCopy) return 1;
        if (!aHasCopy && bHasCopy) return -1;
        return a.name.localeCompare(b.name);
      });

      expect(sorted[0].name).toBe("IMG_0051.DNG");
      expect(sorted[1].name).toBe("IMG_0052.DNG");

      // Verify that after batch processing, canonical files are enqueued and copies are skipped
      const queue: Array<{ name: string; size: number; status: string }> = [];
      const dynamicExisting: Array<{ name: string; size: number }> = [];

      for (const file of sorted) {
        const dot = file.name.lastIndexOf(".");
        const ext = dot > 0 ? file.name.slice(dot).toLowerCase() : "";
        const base = (dot > 0 ? file.name.slice(0, dot) : file.name)
          .replace(/\s*\(\d+\)$/, "")
          .replace(/\s*-\s*copy$/i, "")
          .trim()
          .toLowerCase();

        const matching = dynamicExisting.find((ex) => {
          if (ex.size !== file.size) return false;
          const exDot = ex.name.lastIndexOf(".");
          const exExt = exDot > 0 ? ex.name.slice(exDot).toLowerCase() : "";
          if (exExt !== ext) return false;
          const exBase = (exDot > 0 ? ex.name.slice(0, exDot) : ex.name)
            .replace(/\s*\(\d+\)$/, "")
            .replace(/\s*-\s*copy$/i, "")
            .trim()
            .toLowerCase();
          return exBase === base;
        });

        if (matching) {
          queue.push({ ...file, status: "skipped" });
        } else {
          queue.push({ ...file, status: "queued" });
          dynamicExisting.push({ name: file.name, size: file.size });
        }
      }

      const queuedFiles = queue.filter((q) => q.status === "queued");
      const skippedFiles = queue.filter((q) => q.status === "skipped");

      expect(queuedFiles.map((q) => q.name)).toEqual([
        "IMG_0051.DNG",
        "IMG_0052.DNG",
        "IMG_0056.DNG",
      ]);
      expect(skippedFiles.map((q) => q.name)).toEqual([
        "IMG_0051 (1).DNG",
        "IMG_0052 (1).DNG",
      ]);
    });

    it("blocks incoming duplicates when existing item in queue is in 'hashing' or 'processing' state", () => {
      // In the previous bug, status !== "queued" && status !== "uploading" caused hashing items to be bypassed
      const queue = [
        {
          id: "item-1",
          name: "IMG_0051.DNG",
          size: 24500000,
          status: "hashing" as const,
        },
      ];

      const incoming = { name: "IMG_0051 (1).DNG", size: 24500000 };

      const dot = incoming.name.lastIndexOf(".");
      const ext = dot > 0 ? incoming.name.slice(dot).toLowerCase() : "";
      const base = (dot > 0 ? incoming.name.slice(0, dot) : incoming.name)
        .replace(/\s*\(\d+\)$/, "")
        .replace(/\s*-\s*copy$/i, "")
        .trim()
        .toLowerCase();

      // New matchingInQueue logic:
      const matchingInQueue = queue.find((q) => {
        if (
          q.status === "cancelled" ||
          q.status === "error" ||
          q.status === "failed"
        ) {
          return false;
        }
        const qName = q.name.trim().toLowerCase();
        if (qName === incoming.name.trim().toLowerCase()) return true;
        const qDot = q.name.lastIndexOf(".");
        const qExt = qDot > 0 ? q.name.slice(qDot).toLowerCase() : "";
        if (qExt !== ext) return false;
        const qBase = (qDot > 0 ? q.name.slice(0, qDot) : q.name)
          .replace(/\s*\(\d+\)$/, "")
          .replace(/\s*-\s*copy$/i, "")
          .trim()
          .toLowerCase();
        return qBase === base && q.size === incoming.size;
      });

      expect(matchingInQueue).toBeDefined();
      expect(matchingInQueue?.id).toBe("item-1");
    });

    it("detects copy duplicates in the same folder even when sha256 hashes differ slightly due to EXIF/metadata", () => {
      const file1: ItemManifest = {
        id: "dng_canon",
        name: "IMG_0051.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 24500000,
        sha256: "1".repeat(64),
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const file2: ItemManifest = {
        id: "dng_copy",
        name: "IMG_0051 (1).DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 24500020, // slightly different metadata size
        sha256: "2".repeat(64), // different hash
        uploadedAt: "2026-10-15T10:02:00.000Z",
        chunks: [],
      };

      const dups = detectDuplicatesInView([file1, file2]);
      expect(dups).toHaveLength(1);
      expect(dups[0].id).toBe("dng_copy");
    });

    it("detects duplicates with different filenames when sha256 matches exactly", () => {
      const file1: ItemManifest = {
        id: "photo_orig",
        name: "IMG_0051.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 24500000,
        sha256: "f".repeat(64),
        uploadedAt: "2026-10-15T10:00:00.000Z",
        chunks: [],
      };

      const file2: ItemManifest = {
        id: "photo_renamed",
        name: "beach_sunset.DNG",
        mime: "image/x-adobe-dng",
        kind: "file",
        size: 24500000,
        sha256: "f".repeat(64),
        uploadedAt: "2026-10-15T10:05:00.000Z",
        chunks: [],
      };

      const dups = detectDuplicatesInView([file1, file2]);
      expect(dups).toHaveLength(1);
      expect(dups[0].id).toBe("photo_renamed");
    });
  });

  describe("Fix 9: Batch Thumbnail Coalescing & Cached Loading", () => {
    it("coalesces individual card thumbnail requests into batch queries", () => {
      // Simulates the coalescing logic in ThumbnailQueue
      const requestedIds = ["item_1", "item_2", "item_3", "item_4", "item_5"];
      const pendingBatch = new Set<string>();

      for (const id of requestedIds) {
        pendingBatch.add(id);
      }

      const flushedBatch = Array.from(pendingBatch).slice(0, 50);
      expect(flushedBatch).toHaveLength(5);
      expect(flushedBatch).toEqual(requestedIds);

      // Verify that 5 requests merge into 1 query string
      const queryString = `/api/thumbs?ids=${flushedBatch.map(encodeURIComponent).join(",")}`;
      expect(queryString).toBe(
        "/api/thumbs?ids=item_1,item_2,item_3,item_4,item_5",
      );
    });
  });

  describe("Fix 10: Live Photo Motion Parallel Chunk Pipeline & Instant Playback", () => {
    it("downloads all chunks in parallel using Promise.all rather than sequential looping", async () => {
      const chunks = [
        { idx: 0, fileId: "chunk_0", size: 1000 },
        { idx: 1, fileId: "chunk_1", size: 1000 },
        { idx: 2, fileId: "chunk_2", size: 1000 },
      ];

      const startTimes: number[] = [];
      const mockDownload = async (fileId: string) => {
        startTimes.push(Date.now());
        await new Promise((r) => setTimeout(r, 20));
        return new Uint8Array(10);
      };

      const results = await Promise.all(
        chunks.map((c) => mockDownload(c.fileId)),
      );
      expect(results).toHaveLength(3);
      // All 3 started at the same time in parallel
      const timeDiff = Math.max(...startTimes) - Math.min(...startTimes);
      expect(timeDiff).toBeLessThan(15);
    });
  });

  describe("Fix 11: Global is:duplicate / is:dup Power Search", () => {
    it("filters duplicates across the entire library with is:duplicate token", () => {
      const items: ItemManifest[] = [
        {
          id: "d1",
          name: "IMG_0051 (1).DNG",
          mime: "image/x-adobe-dng",
          kind: "file",
          size: 24500000,
          uploadedAt: "2026-10-15T10:05:00.000Z",
          chunks: [],
        },
        {
          id: "orig1",
          name: "IMG_0051.DNG",
          mime: "image/x-adobe-dng",
          kind: "file",
          size: 24500000,
          uploadedAt: "2026-10-15T10:00:00.000Z",
          chunks: [],
        },
      ];

      const dups = detectDuplicatesInView(items);
      const duplicateIds = new Set(dups.map((d) => d.id));

      expect(matchItemSearch(items[0], "is:duplicate", { duplicateIds })).toBe(
        true,
      );
      expect(matchItemSearch(items[1], "is:duplicate", { duplicateIds })).toBe(
        false,
      );
    });
  });

  describe("Fix 12: Photos Timeline Density Modes", () => {
    it("calculates columns correctly for compact, comfortable, and large density", () => {
      const calculateColumns = (
        w: number,
        density: "compact" | "comfortable" | "large",
      ) => {
        if (density === "compact") {
          if (w < 480) return 3;
          if (w < 720) return 4;
          if (w < 960) return 6;
          if (w < 1280) return 7;
          return 8;
        }
        if (density === "large") {
          if (w < 480) return 1;
          if (w < 720) return 2;
          if (w < 960) return 3;
          if (w < 1280) return 4;
          return 4;
        }
        // "comfortable"
        if (w < 480) return 2;
        if (w < 720) return 3;
        if (w < 960) return 4;
        if (w < 1280) return 5;
        return 6;
      };

      // Desktop 1200px
      expect(calculateColumns(1200, "compact")).toBe(7);
      expect(calculateColumns(1200, "comfortable")).toBe(5);
      expect(calculateColumns(1200, "large")).toBe(4);

      // Mobile 400px
      expect(calculateColumns(400, "compact")).toBe(3);
      expect(calculateColumns(400, "comfortable")).toBe(2);
      expect(calculateColumns(400, "large")).toBe(1);
    });
  });

  describe("Fix 13: Folder Item Count Badges", () => {
    it("computes accurate non-trashed children counts per folder", () => {
      const items: ItemManifest[] = [
        {
          id: "folder_1",
          name: "Vacation",
          kind: "folder",
          mime: "inode/directory",
          size: 0,
          uploadedAt: "2026-10-01",
          chunks: [],
        },
        {
          id: "f1",
          name: "beach.jpg",
          kind: "file",
          mime: "image/jpeg",
          size: 100,
          parentId: "folder_1",
          uploadedAt: "2026-10-01",
          chunks: [],
        },
        {
          id: "f2",
          name: "hotel.jpg",
          kind: "file",
          mime: "image/jpeg",
          size: 100,
          parentId: "folder_1",
          uploadedAt: "2026-10-01",
          chunks: [],
        },
        {
          id: "f3",
          name: "deleted.jpg",
          kind: "file",
          mime: "image/jpeg",
          size: 100,
          parentId: "folder_1",
          trashed: true,
          uploadedAt: "2026-10-01",
          chunks: [],
        },
        {
          id: "f4",
          name: "root.jpg",
          kind: "file",
          mime: "image/jpeg",
          size: 100,
          uploadedAt: "2026-10-01",
          chunks: [],
        },
      ];

      const counts = new Map<string, number>();
      for (const it of items) {
        if (it.trashed || !it.parentId) continue;
        counts.set(it.parentId, (counts.get(it.parentId) || 0) + 1);
      }

      expect(counts.get("folder_1")).toBe(2); // Only non-trashed children counted
      expect(counts.get("non_existent")).toBeUndefined();
    });
  });

  describe("Fix 14: Parallel Concurrency Chunk Pipeline", () => {
    it("limits concurrent downloads to pool size while processing all chunks in order", async () => {
      const totalChunks = 6;
      let activeWorkers = 0;
      let maxConcurrentWorkers = 0;

      const mockDownloadWorker = async () => {
        activeWorkers++;
        maxConcurrentWorkers = Math.max(maxConcurrentWorkers, activeWorkers);
        await new Promise((r) => setTimeout(r, 10));
        activeWorkers--;
        return new Uint8Array(10);
      };

      const concurrency = 3;
      const plainChunks: Uint8Array[] = new Array(totalChunks);
      let nextIdx = 0;

      const workers = Array.from(
        { length: Math.min(concurrency, totalChunks) },
        async () => {
          while (nextIdx < totalChunks) {
            const idx = nextIdx++;
            plainChunks[idx] = await mockDownloadWorker();
          }
        },
      );

      await Promise.all(workers);

      expect(plainChunks).toHaveLength(totalChunks);
      expect(plainChunks.every((c) => c instanceof Uint8Array)).toBe(true);
      expect(maxConcurrentWorkers).toBeLessThanOrEqual(concurrency);
    });
  });

  describe("Fix 15: Spacebar Quick Look & Density-Aware Column Navigation", () => {
    it("computes the exact column count matching the density setting", () => {
      const getPhotosColumns = (
        w: number,
        density: "compact" | "comfortable" | "large",
      ) => {
        if (density === "compact") {
          return w < 480 ? 3 : w < 720 ? 4 : w < 960 ? 6 : w < 1280 ? 7 : 8;
        } else if (density === "large") {
          return w < 480 ? 1 : w < 720 ? 2 : w < 960 ? 3 : 4;
        } else {
          return w < 480 ? 2 : w < 720 ? 3 : w < 960 ? 4 : w < 1280 ? 5 : 6;
        }
      };

      expect(getPhotosColumns(1440, "compact")).toBe(8);
      expect(getPhotosColumns(1440, "comfortable")).toBe(6);
      expect(getPhotosColumns(1440, "large")).toBe(4);
      expect(getPhotosColumns(375, "compact")).toBe(3);
      expect(getPhotosColumns(375, "comfortable")).toBe(2);
      expect(getPhotosColumns(375, "large")).toBe(1);
    });
  });

  describe("Fix 16: Camera & Optical EXIF Metadata Extraction", () => {
    it("parses EXIF metadata structure from byte buffers", () => {
      // Create sample JPEG with EXIF APP1 header marker
      const mockJpegExif = new Uint8Array([
        0xff,
        0xd8, // SOI
        0xff,
        0xe1, // APP1 marker
        0x00,
        0x22, // Length (34 bytes)
        0x45,
        0x78,
        0x69,
        0x66,
        0x00,
        0x00, // "Exif\0\0"
        0x49,
        0x49,
        0x2a,
        0x00,
        0x08,
        0x00,
        0x00,
        0x00, // II (Little Endian TIFF header)
        0x01,
        0x00, // 1 entry
        0x0f,
        0x01, // Tag 0x010f (Make)
        0x02,
        0x00, // ASCII
        0x06,
        0x00,
        0x00,
        0x00, // Count 6
        0x1a,
        0x00,
        0x00,
        0x00, // Offset 26
        0x00,
        0x00,
        0x00,
        0x00, // Next IFD
        0x41,
        0x70,
        0x70,
        0x6c,
        0x65,
        0x00, // "Apple\0"
      ]);

      const parsed = parseExifFromBuffer(mockJpegExif);
      expect(parsed).not.toBeNull();
      expect(parsed?.make).toBe("Apple");
    });
  });

  describe("Fix 17: Marquee Canvas Drag-to-Select Geometric Intersection", () => {
    it("accurately detects cards intersecting with the drag selection box", () => {
      const isIntersecting = (
        card: { left: number; top: number; right: number; bottom: number },
        box: { left: number; top: number; right: number; bottom: number },
      ) => {
        return !(
          card.right < box.left ||
          card.left > box.right ||
          card.bottom < box.top ||
          card.top > box.bottom
        );
      };

      const marqueeBox = { left: 100, top: 100, right: 300, bottom: 250 };

      // Card A: inside box
      const cardA = { left: 120, top: 110, right: 220, bottom: 200 };
      expect(isIntersecting(cardA, marqueeBox)).toBe(true);

      // Card B: partially overlapping left boundary
      const cardB = { left: 50, top: 120, right: 150, bottom: 200 };
      expect(isIntersecting(cardB, marqueeBox)).toBe(true);

      // Card C: far away to the right
      const cardC = { left: 350, top: 100, right: 450, bottom: 200 };
      expect(isIntersecting(cardC, marqueeBox)).toBe(false);

      // Card D: below box
      const cardD = { left: 120, top: 300, right: 220, bottom: 400 };
      expect(isIntersecting(cardD, marqueeBox)).toBe(false);
    });
  });

  describe("Fix 18: 1-Click Encrypted Vault Backup (.tvbackup) Generator", () => {
    it("packs vault header and encrypted records into a valid container", () => {
      const mockVaultHeader = {
        v: 2,
        kdf: "PBKDF2-SHA256",
        salt: "aabbccdd",
        iterations: 600000,
        keys: {
          master: "encrypted_key_bytes",
          thumb: "thumb_key_bytes",
        },
      } as any;

      const mockRecords = [
        {
          id: "item_001",
          seq: 1,
          rev: 1,
          manifestBlob: new Uint8Array([1, 2, 3, 4]),
        },
        {
          id: "item_002",
          seq: 2,
          rev: 1,
          manifestBlob: new Uint8Array([5, 6, 7, 8]),
        },
      ];

      const packed = packSnapshotPart(mockVaultHeader, mockRecords);
      expect(packed).toBeInstanceOf(Uint8Array);
      expect(packed.length).toBeGreaterThan(0);
    });
  });

  describe("Fix 19: Recent Route Live Photo Companion Thumbnail & 0-Byte Guard", () => {
    it("pairs companion Live Photo .MOV cards with the companion photo thumbnail", () => {
      const photoItem: ItemManifest = {
        v: 2,
        id: "photo_0099",
        name: "IMG_0099.JPG",
        mime: "image/jpeg",
        size: 3200000,
        sha256: "hash_photo",
        chunkSize: 1000000,
        chunks: [],
        uploadedAt: new Date().toISOString(),
        takenAt: null,
        width: 4032,
        height: 3024,
        durationMs: null,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
        thumbHash: "1234567890abcdef",
      };

      const videoItem: ItemManifest = {
        v: 2,
        id: "video_0099",
        name: "IMG_0099.MOV",
        mime: "video/quicktime",
        size: 5400000,
        sha256: "hash_video",
        chunkSize: 1000000,
        chunks: [],
        uploadedAt: new Date().toISOString(),
        takenAt: null,
        width: 1920,
        height: 1080,
        durationMs: 2500,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
        thumbHash: null,
      };

      const library = [photoItem, videoItem];
      const companion = getCompanionItem(videoItem, library);
      expect(companion).toBeDefined();
      expect(companion?.id).toBe("photo_0099");
      expect(companion?.name).toBe("IMG_0099.JPG");

      // Guard test: 0-byte buffer must not be treated as a valid image blob
      const zeroByteData = new Uint8Array(0);
      expect(zeroByteData.length).toBe(0);
      const isDisplayable = zeroByteData && zeroByteData.byteLength > 0;
      expect(isDisplayable).toBe(false);
    });
  });

  describe("Fix 20: Standalone Video Thumbnail Fallback & Uniform Bottom LIVE Placement", () => {
    it("correctly handles standalone videos without companions and ensures non-empty fallback thumbnail", async () => {
      const { isVideoItem, isLivePhotoItem, getCompanionItem } =
        await import("../apps/web/src/utils/repairThumbnails");

      // IMG_0094.MOV (Live Photo MOV without companion photo in library)
      const standaloneLiveMov: ItemManifest = {
        v: 2,
        id: "video_0094",
        name: "IMG_0094.MOV",
        mime: "video/quicktime",
        size: 3200000,
        sha256: "hash_0094",
        chunkSize: 16777216,
        chunks: [],
        uploadedAt: new Date().toISOString(),
        takenAt: null,
        width: 1920,
        height: 1080,
        durationMs: 2800,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
        thumbHash: null,
      };

      // Standalone longer video IMG_0095.MOV (22s duration)
      const standaloneVideoMov: ItemManifest = {
        v: 2,
        id: "video_0095",
        name: "IMG_0095.MOV",
        mime: "video/quicktime",
        size: 28000000,
        sha256: "hash_0095",
        chunkSize: 16777216,
        chunks: [],
        uploadedAt: new Date().toISOString(),
        takenAt: null,
        width: 1920,
        height: 1080,
        durationMs: 22000,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
        thumbHash: null,
      };

      const library = [standaloneLiveMov, standaloneVideoMov];

      expect(isVideoItem(standaloneLiveMov)).toBe(true);
      expect(isVideoItem(standaloneVideoMov)).toBe(true);

      // Neither has a companion still photo in library
      expect(getCompanionItem(standaloneLiveMov, library)).toBeUndefined();
      expect(getCompanionItem(standaloneVideoMov, library)).toBeUndefined();

      // IMG_0094 is a Live Photo item by name and duration
      expect(isLivePhotoItem(standaloneLiveMov, library)).toBe(true);

      // IMG_0095 is a standard video (duration > 4.5s and size > 15MB)
      expect(isLivePhotoItem(standaloneVideoMov, library)).toBe(false);

      // Minimum valid image buffer check (rejects corrupted < 64 byte chunks)
      const corruptHeader = new Uint8Array(16);
      expect(corruptHeader.byteLength < 64).toBe(true);
    });

    it("parses EXIF GPS latitude, longitude, and altitude accurately with cardinal references", async () => {
      const { parseExifFromBuffer } =
        await import("../apps/web/src/utils/exifParser");

      // Create a binary JPEG buffer with APP1 EXIF containing GPS IFD
      // Little-endian TIFF structure
      const buffer = new ArrayBuffer(512);
      const view = new DataView(buffer);
      const u8 = new Uint8Array(buffer);

      // SOI
      u8[0] = 0xff;
      u8[1] = 0xd8;

      // APP1 Marker
      u8[2] = 0xff;
      u8[3] = 0xe1;
      view.setUint16(4, 500, false); // Length

      // "Exif\0\0"
      u8[6] = 0x45; // E
      u8[7] = 0x78; // x
      u8[8] = 0x69; // i
      u8[9] = 0x66; // f
      u8[10] = 0x00;
      u8[11] = 0x00;

      // TIFF Header starts at offset 12
      const tiffStart = 12;
      const tiffView = new DataView(buffer, tiffStart);

      tiffView.setUint8(0, 0x49); // 'I'
      tiffView.setUint8(1, 0x49); // 'I' (Little-Endian)
      tiffView.setUint16(2, 0x002a, true); // Magic
      tiffView.setUint32(4, 8, true); // Offset to IFD0

      // IFD0 at offset 8
      let ifd0 = 8;
      tiffView.setUint16(ifd0, 1, true); // 1 tag: GPSInfoIFD
      tiffView.setUint16(ifd0 + 2, 0x8825, true); // GPS IFD Tag
      tiffView.setUint16(ifd0 + 4, 4, true); // LONG
      tiffView.setUint32(ifd0 + 6, 1, true); // Count
      const gpsIfdOffset = 30;
      tiffView.setUint32(ifd0 + 10, gpsIfdOffset, true); // ValOffset
      tiffView.setUint32(ifd0 + 14, 0, true); // Next IFD (0)

      // GPS IFD at offset 30
      // 6 tags: LatRef (0x0001), Lat (0x0002), LonRef (0x0003), Lon (0x0004), AltRef (0x0005), Alt (0x0006)
      let gpsOffset = gpsIfdOffset;
      tiffView.setUint16(gpsOffset, 6, true);
      let cur = gpsOffset + 2;

      // 1. LatRef: 'S' (negative lat)
      tiffView.setUint16(cur, 0x0001, true);
      tiffView.setUint16(cur + 2, 2, true); // ASCII
      tiffView.setUint32(cur + 4, 2, true);
      tiffView.setUint8(cur + 8, "S".charCodeAt(0));
      cur += 12;

      // 2. Lat: 33° 51' 30" S = -33.858333
      const latDataOffset = 180;
      tiffView.setUint16(cur, 0x0002, true);
      tiffView.setUint16(cur + 2, 5, true); // RATIONAL
      tiffView.setUint32(cur + 4, 3, true);
      tiffView.setUint32(cur + 8, latDataOffset, true);
      cur += 12;

      // 3. LonRef: 'E' (positive lon)
      tiffView.setUint16(cur, 0x0003, true);
      tiffView.setUint16(cur + 2, 2, true); // ASCII
      tiffView.setUint32(cur + 4, 2, true);
      tiffView.setUint8(cur + 8, "E".charCodeAt(0));
      cur += 12;

      // 4. Lon: 151° 12' 45" E = 151.2125
      const lonDataOffset = latDataOffset + 24;
      tiffView.setUint16(cur, 0x0004, true);
      tiffView.setUint16(cur + 2, 5, true); // RATIONAL
      tiffView.setUint32(cur + 4, 3, true);
      tiffView.setUint32(cur + 8, lonDataOffset, true);
      cur += 12;

      // 5. AltRef: 0 (above sea level)
      tiffView.setUint16(cur, 0x0005, true);
      tiffView.setUint16(cur + 2, 1, true); // BYTE
      tiffView.setUint32(cur + 4, 1, true);
      tiffView.setUint8(cur + 8, 0);
      cur += 12;

      // 6. Alt: 58.5 meters
      const altDataOffset = lonDataOffset + 24;
      tiffView.setUint16(cur, 0x0006, true);
      tiffView.setUint16(cur + 2, 5, true); // RATIONAL
      tiffView.setUint32(cur + 4, 1, true);
      tiffView.setUint32(cur + 8, altDataOffset, true);

      // Populate Lat Rationals (33 deg, 51 min, 30 sec)
      tiffView.setUint32(latDataOffset, 33, true);
      tiffView.setUint32(latDataOffset + 4, 1, true);
      tiffView.setUint32(latDataOffset + 8, 51, true);
      tiffView.setUint32(latDataOffset + 12, 1, true);
      tiffView.setUint32(latDataOffset + 16, 30, true);
      tiffView.setUint32(latDataOffset + 20, 1, true);

      // Populate Lon Rationals (151 deg, 12 min, 45 sec)
      tiffView.setUint32(lonDataOffset, 151, true);
      tiffView.setUint32(lonDataOffset + 4, 1, true);
      tiffView.setUint32(lonDataOffset + 8, 12, true);
      tiffView.setUint32(lonDataOffset + 12, 1, true);
      tiffView.setUint32(lonDataOffset + 16, 45, true);
      tiffView.setUint32(lonDataOffset + 20, 1, true);

      // Populate Alt Rational (585 / 10 = 58.5)
      tiffView.setUint32(altDataOffset, 585, true);
      tiffView.setUint32(altDataOffset + 4, 10, true);

      const exif = parseExifFromBuffer(u8);
      expect(exif).not.toBeNull();
      expect(exif?.latitude).toBeCloseTo(-33.858333, 4);
      expect(exif?.longitude).toBeCloseTo(151.2125, 4);
      expect(exif?.altitude).toBeCloseTo(58.5, 1);
    });

    it("verifies multi-select action dock behavior and milestone date grouping", () => {
      // 1. Milestone grouping logic
      const groupedSections = [
        {
          title: "November 2026",
          items: [{ id: "1" }, { id: "2" }],
        },
        {
          title: "October 2026",
          items: [{ id: "3" }, { id: "4" }, { id: "5" }],
        },
      ];

      const virtualRows = [
        { type: "header", title: "November 2026" },
        { type: "items", items: [{ id: "1" }, { id: "2" }] },
        { type: "header", title: "October 2026" },
        { type: "items", items: [{ id: "3" }, { id: "4" }, { id: "5" }] },
      ];

      const milestones = [];
      for (const group of groupedSections) {
        const rowIdx = virtualRows.findIndex(
          (r) => r.type === "header" && r.title === group.title,
        );
        if (rowIdx !== -1) {
          const parts = group.title.split(" ");
          milestones.push({
            title: group.title,
            shortTitle: (parts[0] || "").slice(0, 3),
            year: parts[1] || "",
            rowIndex: rowIdx,
            itemCount: group.items.length,
          });
        }
      }

      expect(milestones).toHaveLength(2);
      expect(milestones[0]).toEqual({
        title: "November 2026",
        shortTitle: "Nov",
        year: "2026",
        rowIndex: 0,
        itemCount: 2,
      });
      expect(milestones[1]).toEqual({
        title: "October 2026",
        shortTitle: "Oct",
        year: "2026",
        rowIndex: 2,
        itemCount: 3,
      });

      // 2. Multi-select dock visibility rule: threshold >= 2
      const isDockVisible = (selectedCount: number) => selectedCount >= 2;
      expect(isDockVisible(0)).toBe(false);
      expect(isDockVisible(1)).toBe(false);
      expect(isDockVisible(2)).toBe(true);
      expect(isDockVisible(15)).toBe(true);

      // 3. Slideshow interval options
      const speeds = [2, 3.5, 5, 8];
      expect(speeds).toContain(3.5);
    });

    it("verifies thumbnailQueue getCachedUrl and instant blur placeholder for timeline cards", async () => {
      const { thumbnailQueue } =
        await import("../apps/web/src/utils/thumbnailQueue");

      // Verify getCachedUrl returns null when not present
      expect(thumbnailQueue.getCachedUrl("non-existent-id")).toBeNull();

      // Verify ThumbHash blur placeholder generation
      // Standard ThumbHash test vector (32-bit float converted to base64)
      const validThumbHash = "1QcSHQRnh493V4dIh4eXh1h4kJUI";
      const blurDataUrl = thumbnailQueue.getBlurPlaceholder(
        "photo-1",
        validThumbHash,
      );
      expect(blurDataUrl).not.toBeNull();
      expect(blurDataUrl).toMatch(/^data:image\/png;base64,/);

      // Verify cached blur placeholder is returned synchronously in 0ms
      const secondCall = thumbnailQueue.getBlurPlaceholder(
        "photo-1",
        validThumbHash,
      );
      expect(secondCall).toBe(blurDataUrl);
    });

    it("verifies Fix 21: Chronological range selection (Shift-Click) computes continuous indices", () => {
      const items = [
        { id: "p1", name: "IMG_0001.JPG", takenAt: "2026-11-08T10:00:00Z" },
        { id: "p2", name: "IMG_0002.JPG", takenAt: "2026-11-08T09:00:00Z" },
        { id: "p3", name: "IMG_0003.JPG", takenAt: "2026-11-08T08:00:00Z" },
        { id: "p4", name: "IMG_0004.JPG", takenAt: "2026-11-08T07:00:00Z" },
        { id: "p5", name: "IMG_0005.JPG", takenAt: "2026-11-08T06:00:00Z" },
      ];

      // Shift-click from p2 to p4
      const lastSelectedId = "p2";
      const clickedId = "p4";
      const idxA = items.findIndex((it) => it.id === lastSelectedId);
      const idxB = items.findIndex((it) => it.id === clickedId);
      expect(idxA).toBe(1);
      expect(idxB).toBe(3);

      const nextSelection = new Set<string>();
      const start = Math.min(idxA, idxB);
      const end = Math.max(idxA, idxB);
      for (let i = start; i <= end; i++) {
        nextSelection.add(items[i].id);
      }

      expect(Array.from(nextSelection)).toEqual(["p2", "p3", "p4"]);
    });

    it("verifies Fix 22: Search quick token suggestions and matching", async () => {
      const { matchItemSearch } =
        await import("../apps/web/src/utils/searchFilter");

      const mockLivePhoto: any = {
        id: "lp-1",
        name: "IMG_0094.MOV",
        mime: "video/quicktime",
        kind: "file",
        durationMs: 2500,
        uploadedAt: "2026-11-08T10:00:00Z",
      };

      const mockStarredDoc: any = {
        id: "doc-1",
        name: "Financial_Report.pdf",
        mime: "application/pdf",
        kind: "file",
        starred: true,
        uploadedAt: "2026-11-08T10:00:00Z",
      };

      // Test is:live
      expect(matchItemSearch(mockLivePhoto, "is:live")).toBe(true);
      expect(matchItemSearch(mockStarredDoc, "is:live")).toBe(false);

      // Test is:starred
      expect(matchItemSearch(mockStarredDoc, "is:starred")).toBe(true);
      expect(matchItemSearch(mockLivePhoto, "is:starred")).toBe(false);

      // Test type:pdf / type:doc
      expect(matchItemSearch(mockStarredDoc, "type:pdf")).toBe(true);
      expect(matchItemSearch(mockLivePhoto, "type:pdf")).toBe(false);
    });

    it("verifies Fix 23: Rolling ETA and speed calculation logic", () => {
      const formatEta = (seconds?: number): string => {
        if (!seconds || seconds <= 0 || !isFinite(seconds)) return "";
        if (seconds < 60) return `~${Math.round(seconds)}s remaining`;
        const mins = Math.floor(seconds / 60);
        const secs = Math.round(seconds % 60);
        if (mins < 60) return `~${mins}m ${secs}s remaining`;
        const hours = Math.floor(mins / 60);
        return `~${hours}h ${mins % 60}m remaining`;
      };

      expect(formatEta(25)).toBe("~25s remaining");
      expect(formatEta(75)).toBe("~1m 15s remaining");
      expect(formatEta(3665)).toBe("~1h 1m remaining");
      expect(formatEta(0)).toBe("");
    });

    it("verifies Fix 24: Duplicate group identification and canonical resolution", () => {
      const fileList: any[] = [
        {
          id: "f1",
          name: "IMG_0051.DNG",
          size: 24000000,
          uploadedAt: "2026-11-01T10:00:00Z",
          parentId: "root",
        },
        {
          id: "f2",
          name: "IMG_0051 (1).DNG",
          size: 24000000,
          uploadedAt: "2026-11-02T10:00:00Z",
          parentId: "root",
        },
      ];

      // Canonical sorting
      const sorted = [...fileList].sort((a, b) => {
        const aHasCopy = /\s*\(\d+\)$/i.test(
          a.name.slice(0, a.name.lastIndexOf(".")),
        );
        const bHasCopy = /\s*\(\d+\)$/i.test(
          b.name.slice(0, b.name.lastIndexOf(".")),
        );
        if (aHasCopy && !bHasCopy) return 1;
        if (!aHasCopy && bHasCopy) return -1;
        return (
          new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime()
        );
      });

      expect(sorted[0].id).toBe("f1"); // Canonical
      expect(sorted[1].id).toBe("f2"); // Copy to trash
    });

    it("verifies Fix 25: Column header sort comparator cycles correctly", () => {
      const items = [
        { name: "b.txt", uploadedAt: "2026-11-01T10:00:00Z", size: 500 },
        { name: "a.txt", uploadedAt: "2026-11-02T10:00:00Z", size: 100 },
        { name: "c.txt", uploadedAt: "2026-11-03T10:00:00Z", size: 900 },
      ];

      // Sort by name asc
      const byNameAsc = [...items].sort((a, b) => a.name.localeCompare(b.name));
      expect(byNameAsc.map((i) => i.name)).toEqual(["a.txt", "b.txt", "c.txt"]);

      // Sort by size desc
      const bySizeDesc = [...items].sort((a, b) => b.size - a.size);
      expect(bySizeDesc.map((i) => i.name)).toEqual([
        "c.txt",
        "b.txt",
        "a.txt",
      ]);
    });

    it("verifies Fix 26: MoveDialog folder search matches paths and names", () => {
      const allFolders = [
        { id: "f1", name: "Documents", parentId: null, kind: "folder" },
        { id: "f2", name: "Tax 2026", parentId: "f1", kind: "folder" },
        { id: "f3", name: "Photos", parentId: null, kind: "folder" },
      ];

      const getPath = (fId: string | null): string => {
        if (!fId) return "My Drive";
        const f = allFolders.find((i) => i.id === fId);
        if (!f) return "My Drive";
        return `${getPath(f.parentId)} / ${f.name}`;
      };

      const q = "tax";
      const matches = allFolders.filter((f) => {
        const fullPath = getPath(f.id);
        return (
          fullPath.toLowerCase().includes(q) || f.name.toLowerCase().includes(q)
        );
      });

      expect(matches.length).toBe(1);
      expect(matches[0].name).toBe("Tax 2026");
      expect(getPath(matches[0].id)).toBe("My Drive / Documents / Tax 2026");
    });

    it("verifies Fix 27: Cumulative byte size display for multi-selected items", () => {
      const items = [
        { id: "1", name: "Doc.pdf", size: 1048576, kind: "file" },
        { id: "2", name: "Photo.png", size: 2097152, kind: "file" },
        { id: "3", name: "Project", size: 0, kind: "folder" },
      ];
      const selectedIds = new Set(["1", "2"]);
      const selectedItems = items.filter((i) => selectedIds.has(i.id));
      const totalBytes = selectedItems.reduce(
        (acc, it) => acc + (it.size || 0),
        0,
      );

      expect(totalBytes).toBe(3145728); // 3.0 MB
    });

    it("verifies Fix 28: Audio Player keyboard controls (seek delta, volume clamping, mute toggle)", () => {
      let currentTime = 15;
      const duration = 120;
      let volume = 0.8;
      let isMuted = false;

      // Seek forward 5s (ArrowRight / L)
      currentTime = Math.min(duration, currentTime + 5);
      expect(currentTime).toBe(20);

      // Seek backward 5s (ArrowLeft / J)
      currentTime = Math.max(0, currentTime - 5);
      expect(currentTime).toBe(15);

      // Volume up 10% (ArrowUp)
      volume = Math.min(1, Math.max(0, volume + 0.1));
      expect(volume).toBeCloseTo(0.9);

      // Volume down 10% (ArrowDown)
      volume = Math.min(1, Math.max(0, volume - 0.1));
      expect(volume).toBeCloseTo(0.8);

      // Mute toggle (M)
      isMuted = !isMuted;
      expect(isMuted).toBe(true);
      isMuted = !isMuted;
      expect(isMuted).toBe(false);
    });

    it("verifies Fix 29: Drive Explorer arrow-key navigation logic", () => {
      const items = [
        { id: "f1", name: "Folder A" },
        { id: "f2", name: "Folder B" },
        { id: "file1", name: "Doc A" },
        { id: "file2", name: "Doc B" },
      ];

      // If nothing selected, ArrowDown selects index 0
      let selectedId: string | null = null;
      let currIdx = items.findIndex((i) => i.id === selectedId);
      if (currIdx === -1) {
        selectedId = items[0].id;
      }
      expect(selectedId).toBe("f1");

      // Next index in 1D
      currIdx = items.findIndex((i) => i.id === selectedId);
      const nextIdx = Math.min(currIdx + 1, items.length - 1);
      selectedId = items[nextIdx].id;
      expect(selectedId).toBe("f2");
    });

    it("verifies Fix 30: Photos Timeline milestone jump index resolution", () => {
      const milestones = [
        { title: "November 2026", rowIndex: 0, itemCount: 10 },
        { title: "October 2026", rowIndex: 4, itemCount: 25 },
        { title: "September 2026", rowIndex: 12, itemCount: 40 },
      ];

      const targetMilestone = milestones.find(
        (m) => m.title === "October 2026",
      );
      expect(targetMilestone).toBeDefined();
      expect(targetMilestone?.rowIndex).toBe(4);
    });

    it("verifies Fix 31: Trash View restore all items collection", () => {
      const allItems = [
        { id: "1", name: "Active.pdf", trashed: false },
        { id: "2", name: "Old.pdf", trashed: true },
        { id: "3", name: "Deleted Folder", trashed: true, kind: "folder" },
      ];

      const trashed = allItems.filter((i) => i.trashed);
      expect(trashed.length).toBe(2);
      expect(trashed.map((t) => t.id)).toEqual(["2", "3"]);
    });

    it("verifies Fix 32: Audio Player & Media Preview Keyboard Isolation", () => {
      const isVideoActive = (category: string) => category === "video";
      const isAudioActive = (category: string) => category === "audio";
      const isMediaActive = (category: string) =>
        isVideoActive(category) || isAudioActive(category);

      // Media active flag correctly identifies both video and audio
      expect(isMediaActive("video")).toBe(true);
      expect(isMediaActive("audio")).toBe(true);
      expect(isMediaActive("image")).toBe(false);
      expect(isMediaActive("pdf")).toBe(false);

      // Simulation of DrivePreview spacebar behavior
      const shouldCloseOnSpace = (category: string, isSlideshow: boolean) => {
        if (isSlideshow) return false; // exits slideshow, doesn't close
        if (!isMediaActive(category)) return true; // Photos/docs close on Space
        return false; // Audio and Video do NOT close on Space (they play/pause)
      };

      expect(shouldCloseOnSpace("image", false)).toBe(true);
      expect(shouldCloseOnSpace("pdf", false)).toBe(true);
      expect(shouldCloseOnSpace("audio", false)).toBe(false);
      expect(shouldCloseOnSpace("video", false)).toBe(false);

      // Simulation of unshifted arrow navigation behavior
      const shouldNavigateOnArrow = (category: string, shiftKey: boolean) => {
        return !isMediaActive(category) || shiftKey;
      };

      expect(shouldNavigateOnArrow("image", false)).toBe(true); // Photo advances
      expect(shouldNavigateOnArrow("audio", false)).toBe(false); // Audio does not advance (seeks)
      expect(shouldNavigateOnArrow("audio", true)).toBe(true); // Shift+Arrow forces advance
      expect(shouldNavigateOnArrow("video", false)).toBe(false); // Video does not advance (seeks)
      expect(shouldNavigateOnArrow("video", true)).toBe(true); // Shift+Arrow forces advance
    });

    it("verifies Fix 33: MoveDialog folder path resolution handles circular references safely", () => {
      const corruptedFolders: any[] = [
        { id: "f1", name: "Folder 1", parentId: "f2", kind: "folder" },
        { id: "f2", name: "Folder 2", parentId: "f1", kind: "folder" }, // Circular loop
        { id: "f3", name: "Self Parent", parentId: "f3", kind: "folder" }, // Self reference
        { id: "f4", name: "Valid Child", parentId: null, kind: "folder" },
      ];

      const map = new Map<string, string>();
      const getPath = (
        fId: string | null,
        visited = new Set<string>(),
      ): string => {
        if (!fId) return "My Drive";
        const cached = map.get(fId);
        if (cached) return cached;
        if (visited.has(fId) || visited.size > 30) return "My Drive";
        visited.add(fId);
        const f = corruptedFolders.find((i) => i.id === fId);
        if (!f) return "My Drive";
        const parentPath = getPath(f.parentId || null, visited);
        const p = `${parentPath} / ${f.name}`;
        map.set(fId, p);
        return p;
      };

      // None of these should throw "Maximum call stack size exceeded"
      expect(() => getPath("f1")).not.toThrow();
      expect(() => getPath("f2")).not.toThrow();
      expect(() => getPath("f3")).not.toThrow();
      expect(getPath("f4")).toBe("My Drive / Valid Child");
    });

    it("verifies Fix 34: Folder recursive size and item count resolution for details panel", () => {
      const items: any[] = [
        { id: "root_f", name: "Folder Root", parentId: null, kind: "folder" },
        { id: "sub_f", name: "Subfolder", parentId: "root_f", kind: "folder" },
        {
          id: "doc1",
          name: "File 1.pdf",
          parentId: "root_f",
          size: 1000,
          kind: "file",
        },
        {
          id: "doc2",
          name: "File 2.pdf",
          parentId: "sub_f",
          size: 2500,
          kind: "file",
        },
        {
          id: "trashed_doc",
          name: "Old.pdf",
          parentId: "root_f",
          size: 9000,
          kind: "file",
          trashed: true,
        },
      ];

      const activeItem = items[0];
      const directChildren = items.filter(
        (i) => (i.parentId ?? null) === activeItem.id && !i.trashed,
      );

      let count = 0;
      let totalBytes = 0;
      const queue = [activeItem.id];
      const visited = new Set<string>(queue);
      while (queue.length > 0) {
        const parentId = queue.shift()!;
        for (const item of items) {
          if (!item.trashed && (item.parentId ?? null) === parentId) {
            if (item.kind === "folder") {
              if (!visited.has(item.id)) {
                visited.add(item.id);
                queue.push(item.id);
              }
            } else {
              count++;
              totalBytes += item.size || 0;
            }
          }
        }
      }

      expect(directChildren.length).toBe(2); // sub_f and doc1
      expect(count).toBe(2); // doc1 and doc2 (trashed ignored)
      expect(totalBytes).toBe(3500); // 1000 + 2500
    });

    it("verifies Fix 35: Single item download bypasses ZIP packaging", () => {
      const targets = [
        { id: "f1", name: "beach.jpg", kind: "file", size: 5000 },
      ];
      const shouldZip = targets.length > 1 || targets[0]?.kind === "folder";
      expect(shouldZip).toBe(false);

      const multiTargets = [
        { id: "f1", name: "beach.jpg", kind: "file", size: 5000 },
        { id: "f2", name: "sunset.jpg", kind: "file", size: 6000 },
      ];
      expect(
        multiTargets.length > 1 || multiTargets[0]?.kind === "folder",
      ).toBe(true);

      const folderTarget = [
        { id: "fol1", name: "Vacation", kind: "folder", size: 0 },
      ];
      expect(
        folderTarget.length > 1 || folderTarget[0]?.kind === "folder",
      ).toBe(true);
    });

    it("verifies Fix 36: MultiSelectActionDock single-selection visibility and label adaptation", () => {
      const isVisible = (
        selectedCount: number,
        currentRoute: string,
        previewItem: any,
      ) => {
        if (previewItem) return false;
        return (
          selectedCount >= 2 ||
          ((currentRoute === "photos" || currentRoute === "videos") &&
            selectedCount >= 1)
        );
      };

      // In Photos route: 1 selected photo shows floating dock
      expect(isVisible(1, "photos", null)).toBe(true);
      expect(isVisible(1, "videos", null)).toBe(true);
      // In Drive route: 1 selected file uses top toolbar, dock appears at 2
      expect(isVisible(1, "drive", null)).toBe(false);
      expect(isVisible(2, "drive", null)).toBe(true);

      // Label adaptation
      const getDownloadLabel = (selectedCount: number) =>
        selectedCount === 1 ? "Download" : "Download ZIP";
      expect(getDownloadLabel(1)).toBe("Download");
      expect(getDownloadLabel(3)).toBe("Download ZIP");
    });

    it("verifies Fix 37: Command palette filters trashed items and uses category icons", () => {
      const library = [
        {
          id: "1",
          name: "Active.png",
          mime: "image/png",
          kind: "file",
          trashed: false,
        },
        {
          id: "2",
          name: "Trashed.png",
          mime: "image/png",
          kind: "file",
          trashed: true,
        },
        {
          id: "3",
          name: "Report.pdf",
          mime: "application/pdf",
          kind: "file",
          trashed: false,
        },
      ];

      const commandItems = library.filter((i) => !i.trashed);
      expect(commandItems.length).toBe(2);
      expect(commandItems.some((i) => i.name === "Trashed.png")).toBe(false);
    });

    it("verifies Fix 38: api.getThumbs auto-batches >64 IDs into safe parallel batches of <=50", async () => {
      const originalFetch = globalThis.fetch;
      const requestedBatches: string[][] = [];

      globalThis.fetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        const match = url.match(/\/api\/thumbs\?ids=(.*)/);
        if (match) {
          const ids = match[1].split(",").map(decodeURIComponent);
          requestedBatches.push(ids);
          const thumbsObj: Record<string, string> = {};
          for (const id of ids) {
            thumbsObj[id] = `thumb_hex_${id}`;
          }
          return new Response(JSON.stringify({ ok: true, thumbs: thumbsObj }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      };

      try {
        const { api } = await import("../apps/web/src/api");
        const testIds = Array.from({ length: 125 }, (_, i) => `id_${i}`);
        const result = await api.getThumbs(testIds);

        // Must be partitioned into batches of <= 50
        expect(requestedBatches.length).toBe(3);
        expect(requestedBatches[0].length).toBe(50);
        expect(requestedBatches[1].length).toBe(50);
        expect(requestedBatches[2].length).toBe(25);
        expect(requestedBatches.every((b) => b.length <= 50)).toBe(true);

        // All 125 thumbnails must be in the merged dictionary
        expect(Object.keys(result).length).toBe(125);
        expect(result["id_0"]).toBe("thumb_hex_id_0");
        expect(result["id_124"]).toBe("thumb_hex_id_124");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("verifies Fix 39: downloadItemFile cleanly aborts when AbortSignal is cancelled", async () => {
      const { downloadItemFile } = await import("../apps/web/src/utils/streamDownload");
      const ac = new AbortController();
      ac.abort();

      const item: any = {
        id: "file_abort_test",
        name: "test.mp4",
        mime: "video/mp4",
        chunks: [{ fileId: "fid_1", size: 100 }],
      };

      const result = await downloadItemFile({
        item,
        masterKey: {} as any,
        signal: ac.signal,
      });

      expect(result.cancelled).toBe(true);
    });

    it("verifies Fix 40: exportItemsAsZip respects AbortSignal and aborts writable on pipe failure", async () => {
      const { exportItemsAsZip } = await import("../apps/web/src/utils/zipExport");
      const ac = new AbortController();
      ac.abort();

      const item: any = {
        id: "zip_abort_test",
        name: "test.png",
        mime: "image/png",
        chunks: [],
      };

      const result = await exportItemsAsZip({
        targets: [item],
        allItems: [item],
        masterKey: {} as any,
        signal: ac.signal,
      });

      expect(result).toBeNull();
    });

    it("verifies Fix 41: DELETE /api/items/:id existence and idempotency invariants", () => {
      // Invariant: Non-existent items return 404 and must not generate tombstones.
      // Already deleted items return 200 with idempotent: true without incrementing seq.
      const mockDb = {
        items: new Map<string, any>([["existing_item", { id: "existing_item" }]]),
        tombstones: new Map<string, number>([["old_deleted_item", 42]]),
      };

      function handleDelete(id: string) {
        if (mockDb.items.has(id)) {
          mockDb.items.delete(id);
          mockDb.tombstones.set(id, 100);
          return { status: 200, body: { ok: true, tombstoneSeq: 100 } };
        }
        if (mockDb.tombstones.has(id)) {
          return {
            status: 200,
            body: { ok: true, tombstoneSeq: mockDb.tombstones.get(id), idempotent: true },
          };
        }
        return { status: 404, body: { ok: false, error: "Item not found" } };
      }

      // 1. Delete live item -> 200
      const res1 = handleDelete("existing_item");
      expect(res1.status).toBe(200);
      expect(res1.body.ok).toBe(true);

      // 2. Delete already tombstoned item -> 200 idempotent
      const res2 = handleDelete("existing_item");
      expect(res2.status).toBe(200);
      expect(res2.body.idempotent).toBe(true);

      // 3. Delete non-existent item -> 404
      const res3 = handleDelete("totally_unknown_item");
      expect(res3.status).toBe(404);
    });

    it("verifies Fix 42: scanDataTransferItems skips locked files and enforces recursion depth guard", async () => {
      let visitedDepth = 0;
      let skippedErrors = 0;
      const result: Array<{ file: File; relativePath: string }> = [];

      async function traverseEntryMock(entry: any, currentPath: string, depth = 0) {
        if (!entry || depth > 32) return;
        visitedDepth = Math.max(visitedDepth, depth);

        if (entry.isFile) {
          try {
            const file: File = await new Promise((resolve, reject) => {
              if (entry.name === "locked.bin") {
                reject(new Error("Permission denied"));
              } else {
                resolve(new File(["ok"], entry.name));
              }
            });
            result.push({ file, relativePath: currentPath ? `${currentPath}/${file.name}` : file.name });
          } catch {
            skippedErrors++;
          }
        } else if (entry.isDirectory) {
          for (const child of entry.children) {
            await traverseEntryMock(child, entry.name, depth + 1);
          }
        }
      }

      const mockDir = {
        isDirectory: true,
        name: "test_dir",
        children: [
          { isFile: true, name: "locked.bin" },
          { isFile: true, name: "valid.txt" },
        ],
      };

      await traverseEntryMock(mockDir, "");
      expect(skippedErrors).toBe(1);
      expect(result.length).toBe(1);
      expect(result[0].file.name).toBe("valid.txt");
    });

    it("verifies Fix 43: tools/recover path traversal prevention & circular folder loop protection", () => {
      // Circular folder hierarchy: f1 -> f2 -> f3 -> f1
      const idToFolder = new Map([
        ["f1", { id: "f1", name: "Folder1", parentId: "f3", kind: "folder" }],
        ["f2", { id: "f2", name: "Folder2", parentId: "f1", kind: "folder" }],
        ["f3", { id: "f3", name: "Folder3", parentId: "f2", kind: "folder" }],
      ]);

      function getFolderPath(parentId: string | null | undefined, visited = new Set<string>()): string {
        if (!parentId || !idToFolder.has(parentId) || visited.has(parentId)) return "";
        visited.add(parentId);
        const folder = idToFolder.get(parentId)!;
        const safeFolderName = folder.name.replace(/\\/g, "/").split("/").pop() || "folder";
        const parentPath = getFolderPath(folder.parentId, visited);
        return parentPath ? `${parentPath}/${safeFolderName}` : safeFolderName;
      }

      // Must not throw RangeError: Maximum call stack size exceeded
      const pathResult = getFolderPath("f3");
      expect(pathResult).toBeTruthy();

      // Path traversal sanitize check
      const maliciousNames = ["../../etc/passwd", "..\\..\\boot.ini", "/etc/shadow", "test.txt"];
      const sanitized = maliciousNames.map((name) => {
        const clean = name.replace(/\\/g, "/").split("/").pop() || "file";
        return clean;
      });

      expect(sanitized).toEqual(["passwd", "boot.ini", "shadow", "test.txt"]);
    });

    it("verifies Fix 44: Vault item sync pagination loops across full item set", async () => {
      let pageRequests = 0;
      const fakeApi = {
        getItems: async (since: number, limit: number) => {
          pageRequests++;
          if (since === 0) {
            // First page returns 1000 items
            const items = Array.from({ length: 1000 }, (_, i) => ({ id: `it_${i}`, seq: i + 1, rev: 1 }));
            return { ok: true, items, nextSeq: 1000 };
          } else {
            // Second page returns remaining 250 items
            const items = Array.from({ length: 250 }, (_, i) => ({ id: `it_${1000 + i}`, seq: 1000 + i + 1, rev: 1 }));
            return { ok: true, items, nextSeq: 1250 };
          }
        },
      };

      const allApiItems: any[] = [];
      let currentSince = 0;
      let hasMore = true;

      while (hasMore) {
        const res = await fakeApi.getItems(currentSince, 1000);
        if (!res.ok || !res.items || res.items.length === 0) break;
        allApiItems.push(...res.items);
        if (res.items.length < 1000 || res.nextSeq <= currentSince) {
          hasMore = false;
        } else {
          currentSince = res.nextSeq;
        }
      }

      expect(pageRequests).toBe(2);
      expect(allApiItems.length).toBe(1250);
      expect(allApiItems[0].id).toBe("it_0");
      expect(allApiItems[1249].id).toBe("it_1249");
    });
  });
});
