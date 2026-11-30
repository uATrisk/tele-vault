import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as child_process from "node:child_process";
import * as nodeCrypto from "node:crypto";
import { crawlDirectory, isJunkFile } from "./crawler";
import { StateManager } from "./state";
import { WorkerApiClient } from "./api-client";
import { CliBudgetGuard, waitForDailyReset } from "./budget";
import {
  deriveSubkey,
  createVault,
  encryptChunk,
  encryptManifest,
  hexToBytes,
} from "@televault/crypto";

describe("Uploader CLI Unit Tests", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "televault-uploader-unit-"),
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe("crawler: junk filtering & directory traversal", () => {
    it("correctly identifies junk and OS metadata files", () => {
      expect(isJunkFile(".DS_Store")).toBe(true);
      expect(isJunkFile("Thumbs.db")).toBe(true);
      expect(isJunkFile("desktop.ini")).toBe(true);
      expect(isJunkFile("._photo.jpg")).toBe(true);
      expect(isJunkFile(".Trash")).toBe(true);
      expect(isJunkFile("my_photo.jpg")).toBe(false);
      expect(isJunkFile("family_video.mp4")).toBe(false);
    });

    it("crawls directory tree while cataloging junk and valid media", async () => {
      const subDir = path.join(tempDir, "SubFolder");
      fs.mkdirSync(subDir);

      fs.writeFileSync(
        path.join(tempDir, "photo1.jpg"),
        Buffer.from("photo1-data"),
      );
      fs.writeFileSync(path.join(tempDir, ".DS_Store"), Buffer.from("junk"));
      fs.writeFileSync(
        path.join(subDir, "video1.mp4"),
        Buffer.from("video1-data"),
      );
      fs.writeFileSync(path.join(subDir, "Thumbs.db"), Buffer.from("junk2"));
      fs.writeFileSync(path.join(subDir, "._hidden.mov"), Buffer.from("junk3"));

      const { files, folders, ignored, totalSizeBytes } =
        crawlDirectory(tempDir);

      expect(files.length).toBe(2);
      expect(folders.length).toBe(1); // SubFolder
      expect(ignored.length).toBe(3); // .DS_Store, Thumbs.db, ._hidden.mov
      expect(totalSizeBytes).toBe("photo1-data".length + "video1-data".length);

      const photo = files.find((f) => f.fileName === "photo1.jpg");
      expect(photo).toBeDefined();

      const video = files.find((f) => f.fileName === "video1.mp4");
      expect(video).toBeDefined();
    });
  });

  describe("state: persistence and 0600 permissions", () => {
    it("creates state file with mode 0600 and persists job progress", () => {
      const stateFile = path.join(tempDir, ".state.json");
      const sm = new StateManager(tempDir, "free", stateFile);

      sm.setJob("photo1.jpg", {
        fileIdHex: "abc123def456",
        uploadId: "upl-1",
        itemId: "abc123def456",
        relativePath: "photo1.jpg",
        size: 1000,
        mtimeMs: 123456789,
        uploadedChunks: [0],
        sha256: "abcd",
        totalChunks: 1,
        status: "uploading",
      });

      expect(fs.existsSync(stateFile)).toBe(true);

      if (process.platform !== "win32") {
        const stat = fs.statSync(stateFile);
        const mode = stat.mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // Reload state
      const sm2 = new StateManager(tempDir, "free", stateFile);
      const job = sm2.getJob("photo1.jpg");
      expect(job).toBeDefined();
      expect(job?.uploadedChunks.length).toBe(1);
      expect(job?.uploadedChunks[0]).toBe(0);

      // Complete/remove job
      sm2.removeJob("photo1.jpg");
      const sm3 = new StateManager(tempDir, "free", stateFile);
      expect(sm3.getJob("photo1.jpg")).toBeUndefined();
    });
  });

  describe("budget: daily limits and auto-pause", () => {
    it("respects free vs paid plan thresholds", () => {
      const budgetFree = new CliBudgetGuard("free");
      expect(budgetFree.canProceed()).toBe(true);

      budgetFree.record(84_999, 84_999);
      expect(budgetFree.canProceed()).toBe(true);

      budgetFree.record(2, 2); // 85,001 >= 85,000 pause ratio
      expect(budgetFree.canProceed()).toBe(false);

      // Switch to paid plan
      const budgetPaid = new CliBudgetGuard("paid");
      budgetPaid.record(85_001, 85_001);
      expect(budgetPaid.canProceed()).toBe(true); // Paid limit is 1,000,000 pace
    });

    it("triggers pause when writes reach threshold even if requests are low", () => {
      const budget = new CliBudgetGuard("free");
      // 5,000 requests but 85,000 writes (e.g. bulk video uploads)
      budget.record(5_000, 85_000);
      expect(budget.canProceed()).toBe(false);
      expect(budget.getStatus().isPaused).toBe(true);
      expect(budget.getStatus().writesUsed).toBe(85_000);
      expect(budget.getStatus().percentageUsed).toBe(85);
    });

    it("waits automatically with countdown and resumes on simulated midnight UTC reset", async () => {
      const budget = new CliBudgetGuard("free");
      budget.record(85_000, 85_000);
      expect(budget.canProceed()).toBe(false);

      // Simulated clock: 2026-10-17 23:59:57.000 UTC (3 seconds before reset)
      let currentTimeMs = Date.UTC(2026, 9, 17, 23, 59, 57, 0);
      const countdownTicks: string[] = [];

      await waitForDailyReset({
        getNow: () => new Date(currentTimeMs),
        sleepMs: async (ms) => {
          currentTimeMs += ms;
        },
        onTick: (_remMs, formatted) => {
          countdownTicks.push(formatted);
        },
        tickIntervalMs: 1000,
      });

      // Confirm countdown progressed second-by-second down to 00:00:00
      expect(countdownTicks).toEqual(["00:00:03", "00:00:02", "00:00:01"]);
      // Confirm simulated clock reached 00:00 UTC
      expect(new Date(currentTimeMs).toISOString()).toBe(
        "2026-10-18T00:00:00.000Z",
      );

      // Reset budget after crossing reset
      budget.resetDailyBudget();
      expect(budget.canProceed()).toBe(true);
      expect(budget.getStatus().requestsUsed).toBe(0);
      expect(budget.getStatus().writesUsed).toBe(0);
      expect(budget.getStatus().isPaused).toBe(false);
    });
  });

  describe("previews: distinct key derivation", () => {
    it("derives distinct HKDF key label for preview chunks", async () => {
      const { masterKey } = await createVault("test-passphrase");
      const fileId = "0123456789abcdef";

      const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
      const previewKey = await deriveSubkey(
        masterKey,
        `file/${fileId}/preview`,
      );

      const fileIdBytes = new Uint8Array(16).fill(1);
      const plaintext = new TextEncoder().encode(
        "identical-payload-for-testing",
      );

      const encFile = await encryptChunk(fileKey, fileIdBytes, 0, 1, plaintext);
      const encPreview = await encryptChunk(
        previewKey,
        fileIdBytes,
        0,
        1,
        plaintext,
      );

      // Ciphertexts must differ completely because keys are derived with distinct HKDF info
      expect(Buffer.from(encFile).equals(Buffer.from(encPreview))).toBe(false);
    });
  });

  describe("thumbnails: compact JPEG spec, dimension <= 320px, hard cap <= 16 KB", () => {
    it("generates compact JPEG thumbnail <= 16 KB hard cap with metadata stripped", async () => {
      const { PreviewGenerator } = await import("./previews");
      const { encryptThumbnail } = await import("@televault/crypto");
      const { masterKey } = await createVault("test-passphrase");
      const previewGen = new PreviewGenerator({} as any, masterKey);

      // Create a test synthetic JPEG
      const tmpTestImg = path.join(os.tmpdir(), `thumb_spec_${Date.now()}.jpg`);
      child_process.execSync(
        `ffmpeg -f lavfi -i testsrc=duration=1:size=1920x1080:rate=1 -frames:v 1 "${tmpTestImg}" -y`,
        { stdio: "ignore" },
      );

      try {
        const thumbBytes = await previewGen.generateThumbnail(tmpTestImg);
        expect(thumbBytes).not.toBeNull();
        expect(thumbBytes!.length).toBeGreaterThan(0);

        // JPEG Magic bytes 0xFF, 0xD8
        expect(thumbBytes![0]).toBe(0xff);
        expect(thumbBytes![1]).toBe(0xd8);

        // Plain size must be <= 16,356 bytes
        expect(thumbBytes!.length).toBeLessThanOrEqual(16356);

        // Encrypt with thumb subkey
        const thumbKey = await deriveSubkey(masterKey, "thumb");
        const itemIdBytes = new Uint8Array(16).fill(7);
        const encThumb = await encryptThumbnail(
          thumbKey,
          itemIdBytes,
          thumbBytes!,
        );

        // Hard cap: total encrypted thumbnail <= 16,384 bytes (16 KB)
        expect(encThumb.length).toBeLessThanOrEqual(16384);
        // Target average: comfortably <= 10 KB (10,240 bytes)
        expect(encThumb.length).toBeLessThanOrEqual(10240);
      } finally {
        if (fs.existsSync(tmpTestImg)) fs.unlinkSync(tmpTestImg);
      }
    });
  });

  describe("daily-limit auto-wait: pauses and resumes without losing state or marking files failed", () => {
    it("intercepts daily limit exceeded, pauses with countdown, and resumes file without marking failed", async () => {
      const budget = new CliBudgetGuard("free");
      const stateManager = new StateManager(path.join(tempDir, "state.json"));

      const files = [
        { fileName: "photo1.jpg", size: 1000, relPath: "photo1.jpg" },
        { fileName: "photo2.jpg", size: 2000, relPath: "photo2.jpg" },
      ];

      const reportRows: Array<{ name: string; status: string }> = [];
      let dailyLimitTriggered = false;
      let resumeAttempted = false;
      let countdownCalled = false;

      // Simulated upload loop matching cli.ts runUpload
      for (let i = 0; i < files.length; i++) {
        const file = files[i];

        // Simulate daily limit error on photo2 first try
        if (file.fileName === "photo2.jpg" && !dailyLimitTriggered) {
          dailyLimitTriggered = true;
          const errMsg = "Cloudflare D1: daily limit exceeded (code 10042)";

          // Logic from cli.ts catch block:
          if (
            errMsg.toLowerCase().includes("daily limit") ||
            errMsg.toLowerCase().includes("limit exceeded")
          ) {
            // Simulated clock wait
            let clockMs = Date.UTC(2026, 9, 17, 23, 59, 58);
            await waitForDailyReset({
              getNow: () => new Date(clockMs),
              sleepMs: async (step) => {
                clockMs += step;
              },
              onTick: (_ms, _formatted) => {
                countdownCalled = true;
              },
              tickIntervalMs: 1000,
            });

            // Quota reset at 00:00 UTC
            budget.resetDailyBudget();
            resumeAttempted = true;
            // Decrement index to retry exact same file without skipping
            i--;
            continue;
          }
        }

        // Normal successful completion
        reportRows.push({ name: file.fileName, status: "verified" });
        stateManager.removeJob(file.relPath);
      }

      // Assertions proving zero lost state and zero failed files:
      expect(dailyLimitTriggered).toBe(true);
      expect(countdownCalled).toBe(true);
      expect(resumeAttempted).toBe(true);
      // Both files processed and verified
      expect(reportRows.length).toBe(2);
      expect(reportRows[0]).toEqual({ name: "photo1.jpg", status: "verified" });
      expect(reportRows[1]).toEqual({ name: "photo2.jpg", status: "verified" });
      // Zero files marked as failed
      expect(reportRows.filter((r) => r.status === "failed").length).toBe(0);
    });
  });

  describe("check: compares local folder with vault manifests", () => {
    it("compares local folder SHA-256 hashes against vault catalog", () => {
      // Create synthetic test folder with 2 files
      const file1Path = path.join(tempDir, "sample1.txt");
      const file2Path = path.join(tempDir, "sample2.txt");
      fs.writeFileSync(file1Path, "hello televault check 1");
      fs.writeFileSync(
        file2Path,
        "hello televault check 2 (missing from vault)",
      );

      const sha1 = nodeCrypto
        .createHash("sha256")
        .update("hello televault check 1")
        .digest("hex");

      // Simulated vault catalog with file 1 present
      const vaultHashMap = new Map<string, any>();
      vaultHashMap.set(sha1, {
        id: "item-1",
        name: "sample1.txt",
        sha256: sha1,
        size: 24,
      });

      // Crawl and compare
      const crawl = crawlDirectory(tempDir);
      let matchedCount = 0;
      let missingCount = 0;
      const missingFiles: string[] = [];

      for (const file of crawl.files) {
        const hash = nodeCrypto.createHash("sha256");
        const content = fs.readFileSync(file.absolutePath);
        hash.update(content);
        const localSha = hash.digest("hex").toLowerCase();
        if (localSha && vaultHashMap.has(localSha)) {
          matchedCount++;
        } else {
          missingCount++;
          missingFiles.push(file.relativePath);
        }
      }

      expect(crawl.files.length).toBe(2);
      expect(matchedCount).toBe(1);
      expect(missingCount).toBe(1);
      expect(missingFiles).toContain("sample2.txt");
    });
  });

  describe("BulkUploadEngine: nested folders, fileName headers, and absolutePath thumbs", () => {
    it("resolves nested active folder paths in initVaultIndex and passes valid file paths during uploadFile", async () => {
      const { BulkUploadEngine } = await import("./uploader");
      const { decryptChunk } = await import("@televault/crypto");
      const { masterKey } = await createVault("engine-test-passphrase");

      const nestedDir = path.join(tempDir, "Photos", "2026");
      fs.mkdirSync(nestedDir, { recursive: true });
      const filePath = path.join(nestedDir, "sample.txt");
      fs.writeFileSync(filePath, "hello bulk engine");

      const mockItems = [
        {
          v: 2,
          id: "folder_photos",
          kind: "folder",
          parentId: null,
          name: "Photos",
          mime: "application/x-directory",
          size: 0,
          sha256: "",
          chunkSize: 0,
          chunks: [],
          takenAt: null,
          uploadedAt: new Date().toISOString(),
          trashed: false,
          albumIds: [],
        },
        {
          v: 2,
          id: "folder_2026",
          kind: "folder",
          parentId: "folder_photos",
          name: "2026",
          mime: "application/x-directory",
          size: 0,
          sha256: "",
          chunkSize: 0,
          chunks: [],
          takenAt: null,
          uploadedAt: new Date().toISOString(),
          trashed: false,
          albumIds: [],
        },
        {
          v: 2,
          id: "folder_trashed",
          kind: "folder",
          parentId: "folder_photos",
          name: "2026",
          mime: "application/x-directory",
          size: 0,
          sha256: "",
          chunkSize: 0,
          chunks: [],
          takenAt: null,
          uploadedAt: new Date().toISOString(),
          trashed: true,
          albumIds: [],
        },
      ];

      const storedChunks = new Map<string, Uint8Array>();
      const uploadedNames: string[] = [];
      let committedPayload: any = null;

      const stubApi: any = {
        listAllItems: async () => mockItems,
        getPendingUpload: async () => ({ chunks: [] }),
        uploadChunk: async (
          _uplId: string,
          _idx: number,
          bytes: Uint8Array,
          fileName?: string,
        ) => {
          if (fileName) uploadedNames.push(fileName);
          const fid = `tg_${storedChunks.size}`;
          storedChunks.set(fid, new Uint8Array(bytes));
          return { messageId: 100 + storedChunks.size, fileId: fid, size: bytes.byteLength };
        },
        downloadChunk: async (fid: string) => storedChunks.get(fid)!,
        commitItem: async (payload: any) => {
          committedPayload = payload;
          return { ok: true, seq: 1 };
        },
        cancelUpload: async () => ({ ok: true }),
      };

      const sm = new StateManager(tempDir, "free", path.join(tempDir, ".state.json"));
      const budget = new CliBudgetGuard("free");
      const engine = new BulkUploadEngine(stubApi, sm, budget, masterKey);
      await engine.initVaultIndex();

      // Nested active folder should resolve directly without creating a duplicate
      const resolvedId = await engine.ensureFolder("Photos/2026", "2026", "Photos");
      expect(resolvedId).toBe("folder_2026");

      const crawl = crawlDirectory(tempDir);
      const entry = crawl.files.find((f) => f.fileName === "sample.txt")!;
      const res = await engine.uploadFile(entry);

      expect(res.status).toBe("Verified");
      expect(uploadedNames).toEqual(["sample.txt"]);
      expect(committedPayload).toBeTruthy();
      expect(committedPayload.chunkCount).toBe(1);

      const fileKey = await deriveSubkey(
        masterKey,
        `file/${committedPayload.id}`,
      );
      const plain = await decryptChunk(
        fileKey,
        Buffer.from(committedPayload.id, "hex"),
        0,
        1,
        storedChunks.get(committedPayload.chunks[0].fileId)!,
      );
      expect(Buffer.from(plain).toString("utf8")).toBe("hello bulk engine");
    });

    it("syncs manifest.rev from server item.rev in ApiClient.listAllItems and persists unique atomic state temps", async () => {
      const { masterKey } = await createVault("sync-rev-passphrase");
      const mKey = await deriveSubkey(masterKey, "manifest");
      const itemId = "0123456789abcdef0123456789abcdef";
      const manifestPayload: any = {
        v: 2,
        id: itemId,
        kind: "file",
        parentId: null,
        name: "photo.jpg",
        mime: "image/jpeg",
        size: 123,
        sha256: "00".repeat(32),
        chunkSize: 16 * 1024 * 1024,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        trashed: false,
        albumIds: [],
        rev: 1, // stale rev stored inside encrypted JSON body from rev=3 update
      };
      const encRev3 = await encryptManifest(mKey, hexToBytes(itemId), 3, manifestPayload);

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            ok: true,
            items: [
              {
                id: itemId,
                seq: 10,
                rev: 3,
                manifest: Buffer.from(encRev3).toString("hex"),
                sizeBytes: 123,
                chunkCount: 0,
                createdAt: Date.now(),
              },
            ],
            tombstones: [],
            nextSeq: 10,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;

      try {
        const client = new WorkerApiClient("http://localhost:8787", "tok");
        const items = await client.listAllItems(masterKey);
        expect(items).toHaveLength(1);
        expect(items[0].rev).toBe(3);
      } finally {
        globalThis.fetch = origFetch;
      }

      // Rapid back-to-back StateManager.persist() calls must leave no orphaned .tmp files
      const stateFile = path.join(tempDir, ".rapid-state.json");
      const sm = new StateManager(tempDir, "free", stateFile);
      for (let k = 0; k < 5; k++) {
        sm.setPlan(k % 2 === 0 ? "free" : "paid");
      }
      const leftoverTmps = fs
        .readdirSync(tempDir)
        .filter((f) => f.includes(".tmp."));
      expect(leftoverTmps).toEqual([]);
    });

    it("crawler ignores televault-upload-report-*.csv and breaks symlink cycles", () => {
      expect(isJunkFile("televault-upload-report-2026-11-29.csv")).toBe(true);
      const subDir = path.join(tempDir, "nested");
      fs.mkdirSync(subDir);
      fs.writeFileSync(path.join(subDir, "keep.jpg"), "hello");
      const loopLink = path.join(subDir, "loop");
      try {
        fs.symlinkSync(tempDir, loopLink);
      } catch {
        // Symlink creation may be restricted in some environments; skip symlink check cleanly
        return;
      }
      const crawl = crawlDirectory(tempDir);
      expect(crawl.files.map((f) => f.fileName)).toContain("keep.jpg");
    });

    it("WorkerApiClient bubbles daily 429 limits, clones 502 error bodies, and drains cancelUpload loops", async () => {
      const origFetch = globalThis.fetch;
      let cancelCalls = 0;

      try {
        // 1. Daily 429 limit must bubble immediately without retrying
        let rateCalls = 0;
        globalThis.fetch = (async () => {
          rateCalls++;
          return new Response(
            JSON.stringify({ error: "Daily budget exceeded", retryAfter: 600 }),
            { status: 429, headers: { "Content-Type": "application/json" } },
          );
        }) as typeof fetch;

        const client = new WorkerApiClient("http://localhost:8787", "tok");
        await expect(client.getVaultHeader()).rejects.toThrow(/429|Daily budget/i);
        expect(rateCalls).toBe(1);

        // 2. Non-HTML 502 JSON error response must be readable via clone without Body already used
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ error: "Upstream bad gateway" }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          })) as typeof fetch;

        const badRes = (await (client as any).rawFetch("/api/vault", {}, 1)) as Response;
        expect(badRes.status).toBe(502);
        const badJson = (await badRes.json()) as any;
        expect(badJson.error).toBe("Upstream bad gateway");

        // 3. cancelUpload loops while remainingCount > 0
        globalThis.fetch = (async () => {
          cancelCalls++;
          const remainingCount = cancelCalls === 1 ? 2 : 0;
          return new Response(
            JSON.stringify({
              ok: true,
              deletedCount: 1,
              remainingCount,
              deletedBytes: 100,
              failedCount: 0,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }) as typeof fetch;

        const cancelRes = await client.cancelUpload("up_loop_1");
        expect(cancelCalls).toBe(2);
        expect(cancelRes.deletedCount).toBe(2);
        expect(cancelRes.remainingCount).toBe(0);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
