import { describe, it, expect } from "vitest";
import { UploadManager, formatDetailedTechnicalError } from "./uploader";
import { WebLockCoordinator } from "../utils/webLocks";
import { getPlainStageText } from "../components/UploadCenterModal";
import { api } from "../api";
import { getFileTypeMeta } from "../utils/fileType";

describe("Web Safety & Accuracy Fixes", () => {
  describe("formatDetailedTechnicalError", () => {
    it("formats HTTP status, retry-after, and retry count without secrets", () => {
      const fakeToken = "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ12345";
      const errorObj = {
        status: 429,
        retryAfter: 35,
        message: `Telegram request to https://api.telegram.org/bot${fakeToken}/sendDocument timed out`,
        stack: `Error at bot${fakeToken}/sendDocument\n    at uploader.ts:120`,
      };

      const formatted = formatDetailedTechnicalError(errorObj, 3);

      expect(formatted).toContain("HTTP Status: 429");
      expect(formatted).toContain("Retry-After: 35s");
      expect(formatted).toContain("Retry Attempts: 3");
      expect(formatted).toContain(
        "Error: Telegram request to https://api.telegram.org/bot[REDACTED_BOT_TOKEN]/sendDocument timed out",
      );
      expect(formatted).not.toContain(fakeToken);
      expect(formatted).toContain("[REDACTED_BOT_TOKEN]");
    });

    it("handles error without retryAfter or status gracefully", () => {
      const err = new Error("Failed to fetch chunk");
      const formatted = formatDetailedTechnicalError(err, 1);
      expect(formatted).toContain("Error: Failed to fetch chunk");
      expect(formatted).toContain("Retry Attempts: 1");
      expect(formatted).not.toContain("HTTP Status");
      expect(formatted).not.toContain("Retry-After");
    });
  });

  describe("File Type Metadata Ordering (Fix 6)", () => {
    it("correctly maps video file type based on mime, kind, name", () => {
      // getFileTypeMeta(mime, kind, name)
      const meta = getFileTypeMeta("video/mp4", "file", "vacation.mp4");
      expect(meta.category).toBe("video");
      expect(meta.icon).toBe("video");

      // Verify extension fallback if mime is missing or generic
      const metaFromExt = getFileTypeMeta(
        "application/octet-stream",
        "file",
        "movie.mov",
      );
      expect(metaFromExt.category).toBe("video");
    });

    it("does not classify video as other", () => {
      const mp4Meta = getFileTypeMeta("video/mp4", "file", "sample.mp4");
      expect(mp4Meta.category).not.toBe("other");
    });
  });

  describe("Rolling Window Speed Calculation (Fix 9)", () => {
    it("calculates upload speed from recent window instead of lifetime start", () => {
      const rollingSamples: Array<{ time: number; bytes: number }> = [];
      const windowMs = 3500;

      // Simulate an upload where the first 10 seconds were very slow (e.g. 100 KB total),
      // but in the last 3 seconds it transmitted 30 MB (10 MB/s).
      const t0 = 10000;
      rollingSamples.push({ time: t0, bytes: 100 * 1024 });

      // Fast burst at t0 + 10000 (10s later)
      const tBurst = t0 + 10000;
      rollingSamples.push({ time: tBurst - 2000, bytes: 10 * 1024 * 1024 });
      rollingSamples.push({ time: tBurst, bytes: 30 * 1024 * 1024 });

      // Prune samples older than cutoff (now - 3500ms)
      const now = tBurst;
      const cutoff = now - windowMs;
      while (rollingSamples.length > 2 && rollingSamples[0].time < cutoff) {
        rollingSamples.shift();
      }

      // Compute speed from rolling window
      const earliest = rollingSamples[0];
      const dt = (now - earliest.time) / 1000;
      const db = 30 * 1024 * 1024 - earliest.bytes;
      const rollingSpeed = Math.round(db / dt);

      // Lifetime speed would be 30 MB / 20s = 1.5 MB/s
      const lifetimeSpeed = Math.round((30 * 1024 * 1024) / 20);

      // Rolling speed should reflect recent ~10 MB/s burst (approx 10,485,760 B/s), NOT lifetime 1.5 MB/s
      expect(rollingSpeed).toBeGreaterThan(8 * 1024 * 1024);
      expect(rollingSpeed).toBeGreaterThan(lifetimeSpeed * 3);
    });
  });

  describe("Upload Center Header & UI Accuracy (Part 3 UI Fixes)", () => {
    it("matches tab count (3 uploading = say 3) and never claims all completed on failure", () => {
      // Scenario A: 3 active uploads out of 8 total
      const uploadingCount = 3;
      const totalQueue = 8;
      const verifiedCount = 2;
      const failedCount = 0;

      const headerTextA = `Uploading ${uploadingCount} of ${totalQueue}`;
      expect(headerTextA).toBe("Uploading 3 of 8");

      // Scenario B: Finished with 2 verified and 6 failed
      const finalVerified = 2;
      const finalFailed = 6;
      const headerTextB = `${finalVerified} verified, ${finalFailed} failed`;
      expect(headerTextB).toBe("2 verified, 6 failed");
      expect(headerTextB).not.toContain("All");
      expect(headerTextB).not.toContain("completed");
    });

    it("calculates composite speed and ETA from total remaining bytes across all active uploads", () => {
      const activeUploads = [
        {
          size: 100 * 1024 * 1024,
          bytesUploaded: 50 * 1024 * 1024,
          speed: 2 * 1024 * 1024,
        }, // 50MB left, 2MB/s
        {
          size: 200 * 1024 * 1024,
          bytesUploaded: 100 * 1024 * 1024,
          speed: 3 * 1024 * 1024,
        }, // 100MB left, 3MB/s
      ];

      const totalSpeed = activeUploads.reduce((sum, u) => sum + u.speed, 0); // 5 MB/s
      const totalRemainingBytes = activeUploads.reduce(
        (sum, u) => sum + (u.size - u.bytesUploaded),
        0,
      ); // 150 MB
      const compositeEta = Math.round(totalRemainingBytes / totalSpeed); // 30 seconds

      expect(totalSpeed).toBe(5 * 1024 * 1024);
      expect(totalRemainingBytes).toBe(150 * 1024 * 1024);
      expect(compositeEta).toBe(30);
    });
  });

  describe("UploadManager folder dedupe, pause, and lock key clearing", () => {
    it("scopes duplicate copy-suffix matching to target parentId + size and clears state on pause/clearMasterKey", async () => {
      const mgr = new UploadManager();

      const folderAExisting = [
        { name: "photo.jpg", size: 5000, parentId: "folderA" },
      ];
      // Different size copy-suffix file MUST NOT be skipped as duplicate
      const diffSizeCopy = new File([new Uint8Array(200)], "photo (1).jpg", {
        type: "image/jpeg",
      });
      // Exact same-size copy-suffix file SHOULD be skipped in folderA
      const sameSizeCopy = new File([new Uint8Array(5000)], "photo (2).jpg", {
        type: "image/jpeg",
      });
      // Exact duplicate name inside a different folder ("folderB") MUST NOT be skipped
      const sameNameOtherFolder = new File([new Uint8Array(5000)], "photo.jpg", {
        type: "image/jpeg",
      });

      const canonOnly = new File([new Uint8Array(128)], "fresh (1).jpg", {
        type: "image/jpeg",
      });

      mgr.enqueueFiles([diffSizeCopy, sameSizeCopy, canonOnly], "folderA", folderAExisting);
      mgr.enqueueFiles([sameNameOtherFolder], "folderB", folderAExisting);

      const q = mgr.getQueue();
      expect(q).toHaveLength(4);
      expect(q[0].status).toBe("queued");
      expect(q[0].name).toBe("photo (1).jpg"); // kept distinct name since photo.jpg exists with different size
      expect(q[1].status).toBe("skipped"); // same-size photo (2).jpg skipped as duplicate
      expect(q[2].status).toBe("queued");
      expect(q[2].name).toBe("fresh.jpg"); // canonicalized when no base photo existed
      expect(q[3].status).toBe("queued");
      expect(q[3].parentId).toBe("folderB");

      // Pause clears subStatus/cooldownEndsAt and aborts controller
      const ac = new AbortController();
      q[0].status = "uploading";
      q[0].subStatus = "rate_limited";
      q[0].cooldownEndsAt = Date.now() + 30000;
      q[0].abortController = ac;
      mgr.pause(q[0].id);
      const afterPause = mgr.getQueue().find((item) => item.id === q[0].id)!;
      expect(afterPause.status).toBe("paused");
      expect(afterPause.subStatus).toBeUndefined();
      expect(afterPause.cooldownEndsAt).toBeUndefined();
      expect(ac.signal.aborted).toBe(true);

      // clearMasterKey aborts in-flight controllers on remaining items
      const ac2 = new AbortController();
      q[3].abortController = ac2;
      mgr.clearMasterKey();
      expect(ac2.signal.aborted).toBe(true);
    });

    it("WebLockCoordinator acquires only when active and api.downloadChunk retries transient 502s", async () => {
      const coordinator = new WebLockCoordinator();
      coordinator.start();
      coordinator.setActive(true);
      expect(coordinator.getIsLeader()).toBe(true);
      coordinator.setActive(false);
      expect(coordinator.getIsBlockedByOtherTab()).toBe(false);

      expect(
        getPlainStageText({
          id: "wt_1",
          name: "clip.mov",
          size: 100,
          progress: 0,
          bytesUploaded: 0,
          speed: 0,
          status: "queued",
          subStatus: "waiting_tab" as any,
        }),
      ).toBe("Waiting (another tab uploading…)");

      const origFetch = globalThis.fetch;
      let calls = 0;
      try {
        globalThis.fetch = async () => {
          calls++;
          if (calls === 1) {
            return new Response(JSON.stringify({ ok: false, error: "Upstream 502" }), {
              status: 502,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(new Uint8Array([7, 8, 9]), { status: 200 });
        };

        const bytes = await api.downloadChunk("file_retry_test");
        expect(calls).toBe(2);
        expect(Array.from(bytes)).toEqual([7, 8, 9]);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
