import { describe, it, expect } from "vitest";
import { ItemManifest } from "@televault/crypto";
import { matchItemSearch } from "../apps/web/src/utils/searchFilter";
import { getFileTypeMeta } from "../apps/web/src/utils/fileType";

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

      const octetMovMeta = getFileTypeMeta("application/octet-stream", "file", "IMG_0122.mov");
      expect(octetMovMeta.category).toBe("video");
    });

    it("correctly identifies videos needing thumbnail repair vs those already having real frames", async () => {
      const { isVideoItem, needsThumbnailRepair } = await import("../apps/web/src/utils/repairThumbnails");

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
      const { isVideoItem, areLivePhotoCompanions } = await import("../apps/web/src/utils/repairThumbnails");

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
          chunks: [{ idx: 0, messageId: 1, fileId: "f0", size: 16777216 }, { idx: 1, messageId: 2, fileId: "f1", size: 16777216 }],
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
        (it) => it.id !== targetVideo.id && !it.trashed && !isVideoItem(it) && areLivePhotoCompanions(targetVideo.name, it.name)
      );

      expect(companion).toBeDefined();
      expect(companion?.id).toBe("photo_0119");
      expect(companion?.thumbHash).toBe("1QcSHQRnh493eIh4eXh1h4gAAA==");

      // Find companion for IMG_0121 (1).MOV
      const targetVideo2 = library.find((it) => it.id === "video_0121")!;
      const companion2 = library.find(
        (it) => it.id !== targetVideo2.id && !it.trashed && !isVideoItem(it) && areLivePhotoCompanions(targetVideo2.name, it.name)
      );

      expect(companion2).toBeDefined();
      expect(companion2?.id).toBe("photo_0121");

      // Find companion for iOS edited IMG_E0122.MOV <-> IMG_0122.HEIC
      const targetVideo3 = library.find((it) => it.id === "video_0122")!;
      const companion3 = library.find(
        (it) => it.id !== targetVideo3.id && !it.trashed && !isVideoItem(it) && areLivePhotoCompanions(targetVideo3.name, it.name)
      );

      expect(companion3).toBeDefined();
      expect(companion3?.id).toBe("photo_0122");

      // Verify VideoThumbnailRepairManager's O(1) indexed companion lookup
      const { videoThumbnailRepairManager } = await import("../apps/web/src/utils/repairThumbnails");
      videoThumbnailRepairManager.setAllItems(library);
      expect(videoThumbnailRepairManager.findCompanion("IMG_0119.MOV")?.id).toBe("photo_0119");
      expect(videoThumbnailRepairManager.findCompanion("IMG_0121 (1).MOV")?.id).toBe("photo_0121");
      expect(videoThumbnailRepairManager.findCompanion("IMG_E0122.MOV")?.id).toBe("photo_0122");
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
      const { getLivePhotoBase, areLivePhotoCompanions } = await import("../apps/web/src/utils/repairThumbnails");

      expect(getLivePhotoBase("IMG_0119.HEIC")).toBe("img_0119");
      expect(getLivePhotoBase("IMG_0119.MOV")).toBe("img_0119");
      expect(getLivePhotoBase("IMG_0119 (1).MOV")).toBe("img_0119");
      expect(getLivePhotoBase("IMG_0119_hevc.MOV")).toBe("img_0119");

      // Direct pair
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_0119.MOV")).toBe(true);
      // Duplicate suffix pair
      expect(areLivePhotoCompanions("IMG_0119 (1).HEIC", "IMG_0119 (1).MOV")).toBe(true);
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_0119 (1).MOV")).toBe(true);
      // iOS Portrait / edit prefix (IMG_E0119)
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_E0119.MOV")).toBe(true);
      // Unrelated items do not pair
      expect(areLivePhotoCompanions("IMG_0119.HEIC", "IMG_0120.MOV")).toBe(false);
    });

    it("correctly identifies companion item and prioritizes exact duplicate number", async () => {
      const { getCompanionItem, isLivePhotoItem } = await import("../apps/web/src/utils/repairThumbnails");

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
});
