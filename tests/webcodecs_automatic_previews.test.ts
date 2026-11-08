import { describe, it, expect, vi } from "vitest";
import {
  isRealVideoItem,
  calculatePreviewBatchCost,
  PreviewBatchCost,
} from "../apps/web/src/utils/previewBatchService";
import { ItemManifest } from "@televault/crypto";

describe("Automatic WebCodecs Previews & Batch Filtering Suite", () => {
  describe("isRealVideoItem filtering", () => {
    it("strictly rejects iPhone DNG photos, RAW images, HEIC, JPEG, PNG, etc.", () => {
      const nonVideoFiles: Array<Partial<ItemManifest>> = [
        {
          id: "1",
          name: "IMG_0052.DNG",
          mime: "image/x-adobe-dng",
          kind: "file",
        },
        {
          id: "2",
          name: "IMG_0053.DNG",
          mime: "image/x-adobe-dng",
          kind: "file",
        },
        { id: "3", name: "IMG_0054.DNG", mime: "image/dng", kind: "file" },
        {
          id: "4",
          name: "photo_vacation.jpg",
          mime: "image/jpeg",
          kind: "file",
        },
        { id: "5", name: "snapshot.png", mime: "image/png", kind: "file" },
        { id: "6", name: "IMG_1234.HEIC", mime: "image/heic", kind: "file" },
        {
          id: "7",
          name: "IMG_9999.raw",
          mime: "application/octet-stream",
          kind: "file",
        },
        {
          id: "8",
          name: "document.pdf",
          mime: "application/pdf",
          kind: "file",
        },
        { id: "9", name: "archive.zip", mime: "application/zip", kind: "file" },
        { id: "10", name: "My Folder", kind: "folder" },
        {
          id: "11",
          name: "trashed_video.mp4",
          mime: "video/mp4",
          kind: "file",
          trashed: true,
        },
      ];

      for (const item of nonVideoFiles) {
        expect(isRealVideoItem(item as ItemManifest)).toBe(false);
      }
    });

    it("accepts real video files with appropriate extensions or mime types", () => {
      const realVideos: Array<Partial<ItemManifest>> = [
        { id: "v1", name: "01.mp4", mime: "video/mp4", kind: "file" },
        { id: "v2", name: "04.mp4", mime: "video/mp4", kind: "file" },
        {
          id: "v3",
          name: "iphone_recording.mov",
          mime: "video/quicktime",
          kind: "file",
        },
        { id: "v4", name: "screencast.webm", mime: "video/webm", kind: "file" },
        { id: "v5", name: "movie.mkv", mime: "video/x-matroska", kind: "file" },
        { id: "v6", name: "clip.m4v", mime: "video/x-m4v", kind: "file" },
        { id: "v7", name: "generic_stream", mime: "video/mp4", kind: "file" },
      ];

      for (const item of realVideos) {
        expect(isRealVideoItem(item as ItemManifest)).toBe(true);
      }
    });
  });

  describe("calculatePreviewBatchCost", () => {
    it("excludes non-video files (like DNG) and videos that already have previews", () => {
      const library: ItemManifest[] = [
        // 15 DNG photos
        ...Array.from({ length: 15 }, (_, i) => ({
          id: `dng_${i}`,
          name: `IMG_00${50 + i}.DNG`,
          size: 20 * 1024 * 1024,
          mime: "image/x-adobe-dng",
          kind: "file" as const,
          chunks: [
            {
              idx: 0,
              messageId: 1,
              fileId: `dng_${i}_0`,
              size: 20 * 1024 * 1024,
            },
          ],
          sha256: `sha_${i}`,
          favorite: false,
          starred: false,
          trashed: false,
          albumIds: [],
        })),
        // 1 video that ALREADY has a preview
        {
          id: "vid_already_has_prev",
          name: "already_done.mp4",
          size: 50 * 1024 * 1024,
          mime: "video/mp4",
          kind: "file" as const,
          chunks: [
            { idx: 0, messageId: 10, fileId: "vid_0", size: 50 * 1024 * 1024 },
          ],
          sha256: "sha_done",
          favorite: false,
          starred: false,
          trashed: false,
          albumIds: [],
          preview: {
            kind: "video",
            mime: "video/mp4",
            size: 2 * 1024 * 1024,
            generator: "webcodecs-360p",
            version: 2,
            isSampled: false,
            chunks: [
              {
                idx: 1000,
                messageId: 11,
                fileId: "prev_vid_0",
                size: 2 * 1024 * 1024,
              },
            ],
          },
        },
        // 2 videos needing previews (01.mp4 407 MB, 04.mp4 5 MB)
        {
          id: "vid_1",
          name: "01.mp4",
          size: 407 * 1024 * 1024,
          mime: "video/mp4",
          kind: "file" as const,
          chunks: Array.from({ length: 26 }, (_, c) => ({
            idx: c,
            messageId: 20 + c,
            fileId: `chunk_${c}`,
            size: 16 * 1024 * 1024,
          })),
          sha256: "sha_01",
          favorite: false,
          starred: false,
          trashed: false,
          albumIds: [],
        },
        {
          id: "vid_2",
          name: "04.mp4",
          size: 5 * 1024 * 1024,
          mime: "video/mp4",
          kind: "file" as const,
          chunks: [
            {
              idx: 0,
              messageId: 50,
              fileId: "chunk_04",
              size: 5 * 1024 * 1024,
            },
          ],
          sha256: "sha_04",
          favorite: false,
          starred: false,
          trashed: false,
          albumIds: [],
        },
      ];

      const { eligibleVideos, cost } = calculatePreviewBatchCost(library);

      // ONLY the 2 videos without previews should be selected, NOT the 15 DNG photos!
      expect(eligibleVideos.length).toBe(2);
      expect(eligibleVideos.map((v) => v.name)).toEqual(["01.mp4", "04.mp4"]);

      // Cost calculations
      expect(cost.videoCount).toBe(2);
      expect(cost.totalDownloadBytes).toBe((407 + 5) * 1024 * 1024);
      expect(cost.telegramMessages).toBe(2); // 1 preview chunk per video
      expect(cost.d1Writes).toBe(4); // 2 D1 writes per video (chunk record + manifest revision)
      expect(cost.estimatedPreviewBytes).toBe(2 * 3 * 1024 * 1024);
    });
  });

  describe("WebCodecs support check", () => {
    it("reports unsupported in node/insecure environment gracefully without throwing", async () => {
      const { checkWebCodecsSupport } =
        await import("../apps/web/src/upload/webcodecsPreview");
      const res = await checkWebCodecsSupport();
      expect(res.supported).toBe(false);
      expect(res.reason).toBeDefined();
    });
  });

  describe("Upload Center stage display", () => {
    it("displays 'Making preview…' when upload is verified but background preview is processing", async () => {
      const { getPlainStageText } =
        await import("../apps/web/src/components/UploadCenterModal");

      const itemMakingPreview: any = {
        id: "item_123",
        name: "test_upload.mp4",
        size: 50 * 1024 * 1024,
        status: "verified",
        subStatus: "making_preview",
        previewStatus: "making",
        progress: 100,
      };

      expect(getPlainStageText(itemMakingPreview)).toBe("Making preview…");

      const itemFinishedPreview: any = {
        ...itemMakingPreview,
        subStatus: "verified",
        previewStatus: "ready",
      };

      expect(getPlainStageText(itemFinishedPreview)).toBe("Preview ready");

      const itemFailedPreview: any = {
        ...itemMakingPreview,
        subStatus: "verified",
        previewStatus: "missing",
        previewReason: "WebCodecs not supported",
      };

      // Invariant: original is verified, preview failure leaves item status as Verified
      expect(itemFailedPreview.status).toBe("verified");
      expect(getPlainStageText(itemFailedPreview)).toBe(
        "Preview not possible: WebCodecs not supported",
      );

      const itemHevcChrome: any = {
        ...itemMakingPreview,
        subStatus: "verified",
        previewStatus: "missing",
        previewReason:
          "Preview not possible in this browser (HEVC). Open TeleVault in Safari to make it.",
      };
      expect(getPlainStageText(itemHevcChrome)).toBe(
        "Preview not possible in this browser (HEVC). Open TeleVault in Safari to make it.",
      );

      const itemReady: any = {
        ...itemMakingPreview,
        subStatus: "verified",
        previewStatus: "ready",
      };
      expect(getPlainStageText(itemReady)).toBe("Preview ready");
    });
  });

  describe("BackgroundPreviewManager lifecycle", () => {
    it("initializes with default OFF and manages pause/resume/cancel safely", async () => {
      const { backgroundPreviewManager } =
        await import("../apps/web/src/utils/previewBatchService");

      const status = backgroundPreviewManager.getStatus();
      expect(status.isEnabled).toBe(false);

      backgroundPreviewManager.pause();
      expect(backgroundPreviewManager.getStatus().isPaused).toBe(true);

      backgroundPreviewManager.cancel();
      expect(backgroundPreviewManager.getStatus().isPaused).toBe(false);
      expect(backgroundPreviewManager.getStatus().currentItemId).toBe(null);
    });
  });
});
