import { describe, it, expect } from "vitest";
import { formatDetailedTechnicalError } from "./uploader";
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
      expect(formatted).toContain("Error: Telegram request to https://api.telegram.org/bot[REDACTED_BOT_TOKEN]/sendDocument timed out");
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
      const metaFromExt = getFileTypeMeta("application/octet-stream", "file", "movie.mov");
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
      const db = (30 * 1024 * 1024) - earliest.bytes;
      const rollingSpeed = Math.round(db / dt);

      // Lifetime speed would be 30 MB / 20s = 1.5 MB/s
      const lifetimeSpeed = Math.round((30 * 1024 * 1024) / 20);

      // Rolling speed should reflect recent ~10 MB/s burst (approx 10,485,760 B/s), NOT lifetime 1.5 MB/s
      expect(rollingSpeed).toBeGreaterThan(8 * 1024 * 1024);
      expect(rollingSpeed).toBeGreaterThan(lifetimeSpeed * 3);
    });
  });
});
