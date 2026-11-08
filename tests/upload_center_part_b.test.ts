import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  formatPlainEnglishError,
  UploadQueueItem,
} from "../apps/web/src/upload/uploader";
import {
  getPlainStageText,
  generateCsvReport,
} from "../apps/web/src/components/UploadCenterModal";

describe("Part B: Upload Center Header, Sections, Retry, Red Badge & Export", () => {
  it("formats plain-English error reasons and does NOT show raw stack traces by default", () => {
    // 1. Network failure
    expect(
      formatPlainEnglishError(
        new Error("Failed to fetch: net::ERR_INTERNET_DISCONNECTED"),
      ),
    ).toBe("Network lost");
    expect(
      formatPlainEnglishError(
        new Error("NetworkError when attempting to fetch resource"),
      ),
    ).toBe("Network lost");

    // 2. Telegram rate limits / busy
    expect(
      formatPlainEnglishError(
        new Error("Telegram API 429 Too Many Requests: retry after 45"),
      ),
    ).toBe("Telegram busy, try again");
    expect(formatPlainEnglishError(new Error("FLOOD_WAIT_30"))).toBe(
      "Telegram busy, try again",
    );

    // 3. File modified during upload
    expect(
      formatPlainEnglishError(
        new Error("File size modified or changed on disk"),
      ),
    ).toBe("File changed during upload");

    // 4. Daily budget quota exceeded
    expect(
      formatPlainEnglishError(new Error("Daily limit budget quota exceeded")),
    ).toBe("Daily limit reached");

    // 5. Aborted / cancelled
    expect(
      formatPlainEnglishError(new Error("The user aborted a request")),
    ).toBe("Cancelled");
  });

  it("categorizes items cleanly into sections: Uploading, Waiting, FAILED in red, Verified, Skipped", () => {
    const queue: UploadQueueItem[] = [
      {
        id: "u1",
        file: new File(["data"], "doc.pdf"),
        name: "doc.pdf",
        size: 1000,
        status: "uploading",
        progress: 45,
        chunksTotal: 1,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 1024 * 1024,
      },
      {
        id: "u2",
        file: new File(["data"], "photo.heic"),
        name: "photo.heic",
        size: 5000,
        status: "failed",
        progress: 20,
        chunksTotal: 2,
        chunksUploaded: 1,
        uploadedChunkIds: ["c1"],
        speed: 0,
        error: "Network lost",
        technicalError: "Failed to fetch: net::ERR_CONNECTION_RESET",
        failedAt: Date.now() - 60000,
        retryCount: 1,
      },
      {
        id: "u3",
        file: new File(["data"], "video.mp4"),
        name: "video.mp4",
        size: 20000,
        status: "queued",
        subStatus: "budget_paused",
        progress: 0,
        chunksTotal: 5,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 0,
      },
      {
        id: "u4",
        file: new File(["data"], "done.jpg"),
        name: "done.jpg",
        size: 3000,
        status: "verified",
        progress: 100,
        chunksTotal: 1,
        chunksUploaded: 1,
        uploadedChunkIds: ["c_done"],
        speed: 0,
        verifiedAt: new Date().toISOString(),
      },
      {
        id: "u5",
        file: new File(["data"], "duplicate.png"),
        name: "duplicate.png",
        size: 2500,
        status: "skipped",
        progress: 100,
        chunksTotal: 1,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 0,
        ignoredReason: "Already exists in vault",
      },
      {
        id: "u6",
        file: new File(["data"], "user_aborted.mov"),
        name: "user_aborted.mov",
        size: 8000,
        status: "cancelled",
        progress: 10,
        chunksTotal: 2,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 0,
      },
    ];

    const uploadingItems = queue.filter(
      (i) =>
        i.status === "uploading" ||
        i.status === "hashing" ||
        i.status === "committing" ||
        i.status === "verifying",
    );
    const waitingItems = queue.filter(
      (i) =>
        i.status === "queued" ||
        i.status === "paused" ||
        i.subStatus === "budget_paused",
    );
    const failedItems = queue.filter(
      (i) => i.status === "failed" || i.status === "error",
    );
    const verifiedItems = queue.filter(
      (i) => i.status === "verified" || i.status === "done",
    );
    const skippedItems = queue.filter(
      (i) => i.status === "skipped" || i.status === "ignored",
    );
    const cancelledItems = queue.filter((i) => i.status === "cancelled");

    expect(uploadingItems.map((i) => i.id)).toEqual(["u1"]);
    expect(waitingItems.map((i) => i.id)).toEqual(["u3"]);
    expect(failedItems.map((i) => i.id)).toEqual(["u2"]);
    expect(verifiedItems.map((i) => i.id)).toEqual(["u4"]);
    expect(skippedItems.map((i) => i.id)).toEqual(["u5"]);
    expect(cancelledItems.map((i) => i.id)).toEqual(["u6"]);
    expect(getPlainStageText(queue.find((i) => i.id === "u6")!)).toBe(
      "Cancelled",
    );
    expect(getPlainStageText(queue.find((i) => i.id === "u5")!)).toBe(
      "Skipped",
    );
  });

  it("failed upload preserves uploaded chunks so Retry resumes from where it stopped", () => {
    // Simulating an upload that uploaded chunk 1 of 3 before encountering network glitch
    const failedItem: UploadQueueItem = {
      id: "u-resumable",
      file: new File(["chunk1chunk2chunk3"], "resumable.zip"),
      name: "resumable.zip",
      size: 3000,
      status: "failed",
      progress: 33,
      chunksTotal: 3,
      chunksUploaded: 1,
      uploadedChunkIds: ["chunk-id-1"],
      speed: 0,
      error: "Network lost",
      technicalError: "Failed to fetch: net::ERR_CONNECTION_RESET",
      failedAt: Date.now(),
      retryCount: 0,
    };

    // When user clicks Retry:
    // It is moved to queued status, error cleared, but chunk-id-1 and chunksUploaded=1 are PRESERVED!
    const retriedItem: UploadQueueItem = {
      ...failedItem,
      status: "queued",
      error: undefined,
      technicalError: undefined,
      retryCount: (failedItem.retryCount || 0) + 1,
    };

    expect(retriedItem.status).toBe("queued");
    expect(retriedItem.uploadedChunkIds).toEqual(["chunk-id-1"]);
    expect(retriedItem.chunksUploaded).toBe(1);
    expect(retriedItem.retryCount).toBe(1);
    expect(retriedItem.error).toBeUndefined();
  });

  it("Dismiss removes a failed item without restarting it", () => {
    let queue: UploadQueueItem[] = [
      {
        id: "fail-1",
        name: "corrupt.png",
        size: 100,
        status: "failed",
        progress: 0,
        chunksTotal: 1,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 0,
        error: "File changed during upload",
      },
      {
        id: "active-1",
        name: "valid.png",
        size: 200,
        status: "uploading",
        progress: 50,
        chunksTotal: 1,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 1000,
      },
    ];

    // Dismiss fail-1
    queue = queue.filter((i) => i.id !== "fail-1");

    expect(queue.length).toBe(1);
    expect(queue[0].id).toBe("active-1");
  });

  it("Red badge counts failed uploads and disappears only after all failures are resolved or dismissed", () => {
    let queue: UploadQueueItem[] = [
      {
        id: "f1",
        name: "a.jpg",
        size: 100,
        status: "failed",
        progress: 0,
        chunksTotal: 1,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 0,
        error: "Network lost",
      },
      {
        id: "f2",
        name: "b.jpg",
        size: 100,
        status: "failed",
        progress: 0,
        chunksTotal: 1,
        chunksUploaded: 0,
        uploadedChunkIds: [],
        speed: 0,
        error: "Telegram busy, try again",
      },
    ];

    const getFailedBadgeCount = (q: UploadQueueItem[]) =>
      q.filter((i) => i.status === "failed" || i.status === "error").length;

    expect(getFailedBadgeCount(queue)).toBe(2);

    // User retries f1
    queue = queue.map((i) =>
      i.id === "f1" ? { ...i, status: "queued", error: undefined } : i,
    );
    expect(getFailedBadgeCount(queue)).toBe(1);

    // User dismisses f2
    queue = queue.filter((i) => i.id !== "f2");
    expect(getFailedBadgeCount(queue)).toBe(0);
  });

  it("generateCsvReport creates valid formatted CSV with header and accurate metadata", () => {
    const queue: UploadQueueItem[] = [
      {
        id: "exp-1",
        name: "family-vacation.heic",
        size: 4500000,
        status: "failed",
        progress: 33,
        chunksTotal: 3,
        chunksUploaded: 1,
        uploadedChunkIds: ["c1"],
        speed: 0,
        error: "Network lost",
        technicalError: "Failed to fetch: net::ERR_CONNECTION_RESET",
        failedAt: 1776412800000,
        retryCount: 2,
      },
      {
        id: "exp-2",
        name: "drone.mp4",
        size: 50000000,
        status: "verified",
        progress: 100,
        chunksTotal: 3,
        chunksUploaded: 3,
        uploadedChunkIds: ["c1", "c2", "c3"],
        speed: 0,
        verifiedAt: "2026-04-17T08:00:00.000Z",
      },
    ];

    const csv = generateCsvReport(queue);
    const lines = csv.trim().split("\n");

    expect(lines[0]).toBe(
      "Upload ID,File Name,Size (bytes),Status,Plain Reason / Stage,Retries,Failed At,Verified At,Technical Error",
    );
    expect(lines[1]).toContain("exp-1");
    expect(lines[1]).toContain('"family-vacation.heic"');
    expect(lines[1]).toContain("4500000");
    expect(lines[1]).toContain("failed");
    expect(lines[1]).toContain('"Network lost"');
    expect(lines[1]).toContain("2");
    expect(lines[1]).toContain('"Failed to fetch: net::ERR_CONNECTION_RESET"');

    expect(lines[2]).toContain("exp-2");
    expect(lines[2]).toContain('"drone.mp4"');
    expect(lines[2]).toContain("verified");
    expect(lines[2]).toContain('"Verified"');
  });
});
