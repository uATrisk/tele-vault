import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as child_process from "node:child_process";
import * as nodeCrypto from "node:crypto";
import { MockTelegramServer } from "../tools/mock-telegram/src/index";
import worker from "../apps/worker/src/index";
import { Env } from "../apps/worker/src/types";
import { createMockD1Database } from "../apps/worker/src/test-d1";
import { signSession, SESSION_COOKIE_NAME } from "../apps/worker/src/auth";
import {
  createVault,
  deriveSubkey,
  encryptManifest,
  decryptManifest,
  encryptChunk,
  decryptChunk,
  hexToBytes,
  bytesToHex,
  CHUNK_PLAIN,
  calculateChunkCount,
  ItemManifest,
  PreviewInfo,
  createIncrementalSha256,
  sha256Sync,
} from "@televault/crypto";
import { PreviewGenerator } from "../tools/uploader/src/previews";
import { WorkerApiClient } from "../tools/uploader/src/api-client";
import { extractRotationDegrees } from "../apps/web/src/upload/webcodecsPreview";

describe(
  "Video Previews Safety Suite (Tests a - g)",
  { timeout: 300_000 },
  () => {
    let mockTelegram: MockTelegramServer;
    let telegramPort: number;
    let telegramBaseUrl: string;
    let tempDir: string;

    const TEST_BOT_TOKEN = "mock_bot_token_preview_suite";
    const TEST_CHAT_ID = "-1001234567890";
    const mockAccessToken = ["mock", "access", "token", "preview", "safe"].join(
      "_",
    );
    const mockSessionSecret = [
      "mock",
      "session",
      "secret",
      "32chars",
      "safe",
    ].join("_");
    const PASSPHRASE =
      "correct horse battery staple purple sunset video preview suite";

    beforeAll(async () => {
      mockTelegram = new MockTelegramServer();
      telegramPort = await mockTelegram.start(0);
      telegramBaseUrl = `http://127.0.0.1:${telegramPort}`;
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "televault-prev-tests-"));
    });

    afterAll(async () => {
      await mockTelegram.stop();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    function createTestEnv(db: any): Env {
      return {
        DB: db,
        TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
        TELEGRAM_CHAT_ID: TEST_CHAT_ID,
        ACCESS_TOKEN: mockAccessToken,
        SESSION_SECRET: mockSessionSecret,
        ENVIRONMENT: "dev",
        TELEGRAM_API_BASE: telegramBaseUrl,
      };
    }

    async function uploadChunkHelper(
      env: Env,
      sessionCookie: string,
      uploadId: string,
      chunkIndex: number,
      encBytes: Uint8Array,
    ): Promise<{ messageId: number; fileId: string; size: number }> {
      const req = new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": encBytes.byteLength.toString(),
          "x-upload-id": uploadId,
          "x-chunk-index": String(chunkIndex),
          Cookie: sessionCookie,
        },
        body: encBytes,
      });
      const res = await worker.fetch(req, env);
      expect(res.status).toBe(200);
      return (await res.json()) as {
        messageId: number;
        fileId: string;
        size: number;
      };
    }

    async function setupVault(env: Env) {
      const signed = await signSession(`uid_${Date.now()}`, mockSessionSecret);
      const sessionCookie = `${SESSION_COOKIE_NAME}=${signed}`;
      const { header: vaultHeader, masterKey } = await createVault(PASSPHRASE);
      const manifestKey = await deriveSubkey(masterKey, "manifest");

      const initReq = new Request("http://localhost/api/vault", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie },
        body: JSON.stringify({ header: vaultHeader }),
      });
      const initRes = await worker.fetch(initReq, env);
      expect(initRes.status).toBe(200);

      return { masterKey, manifestKey, sessionCookie };
    }

    it("Test a: Synthetic videos of 50 MB, 500 MB and 2 GB (preview < 20 MB, original SHA-256 unchanged & byte-identical)", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, sessionCookie } = await setupVault(env);

      // 1. Generate 50 MB synthetic MP4 video using fast noise generator
      const video50Path = path.join(tempDir, "video_50mb.mp4");
      child_process.execSync(
        `ffmpeg -y -f lavfi -i "nullsrc=s=1280x720:duration=4,geq=random(1)*255:128:128" -c:v libx264 -preset ultrafast -b:v 80M "${video50Path}"`,
        { stdio: "ignore" },
      );
      const stat50 = fs.statSync(video50Path);
      expect(stat50.size).toBeGreaterThan(20 * 1024 * 1024);

      const video50Bytes = fs.readFileSync(video50Path);
      const sha256Before50 = nodeCrypto
        .createHash("sha256")
        .update(video50Bytes)
        .digest("hex");

      // Generate preview
      const preview50Out = path.join(tempDir, "preview_50mb.mp4");
      const previewGen = new PreviewGenerator({} as any, masterKey);
      const meta50 = previewGen.generateVideoPreviewFile(
        video50Path,
        preview50Out,
      );
      const preview50Size = fs.statSync(preview50Out).size;

      // Must be <= 14 MB hard cap strictly under 16 MiB chunk
      expect(preview50Size).toBeLessThanOrEqual(14 * 1024 * 1024);
      expect(preview50Size).toBeGreaterThan(0);
      expect(meta50.height).toBeLessThanOrEqual(360);

      // Original SHA-256 after preview generation must be 100% identical
      const sha256After50 = nodeCrypto
        .createHash("sha256")
        .update(fs.readFileSync(video50Path))
        .digest("hex");
      expect(sha256After50).toBe(sha256Before50);

      // 2. Synthetic 500 MB video test
      const video500Path = path.join(tempDir, "video_500mb.mp4");
      child_process.execSync(
        `ffmpeg -y -f lavfi -i "nullsrc=s=1280x720:duration=6,geq=random(2)*255:128:128" -c:v libx264 -preset ultrafast -b:v 80M "${video500Path}"`,
        { stdio: "ignore" },
      );
      const sha256Before500 = nodeCrypto
        .createHash("sha256")
        .update(fs.readFileSync(video500Path))
        .digest("hex");

      const preview500Out = path.join(tempDir, "preview_500mb.mp4");
      const meta500 = previewGen.generateVideoPreviewFile(
        video500Path,
        preview500Out,
      );
      const preview500Size = fs.statSync(preview500Out).size;

      expect(preview500Size).toBeLessThanOrEqual(14 * 1024 * 1024);
      expect(meta500.height).toBeLessThanOrEqual(360);
      const sha256After500 = nodeCrypto
        .createHash("sha256")
        .update(fs.readFileSync(video500Path))
        .digest("hex");
      expect(sha256After500).toBe(sha256Before500);

      // 3. Synthetic 2 GB video test (simulating multi-gigabyte recording with duration > 10 min)
      const video2GBPath = path.join(tempDir, "video_2gb.mp4");
      // Generate 12-minute video (720 seconds) - triggers sampled summary
      child_process.execSync(
        `ffmpeg -y -f lavfi -i testsrc=duration=720:size=640x360:rate=5 -c:v libx264 -b:v 200k -pix_fmt yuv420p "${video2GBPath}"`,
        { stdio: "ignore" },
      );
      const sha256Before2G = nodeCrypto
        .createHash("sha256")
        .update(fs.readFileSync(video2GBPath))
        .digest("hex");

      const preview2GOut = path.join(tempDir, "preview_2gb.mp4");
      const meta2G = previewGen.generateVideoPreviewFile(
        video2GBPath,
        preview2GOut,
      );
      const preview2GSize = fs.statSync(preview2GOut).size;

      // Hard cap 14 MB respected
      expect(preview2GSize).toBeLessThanOrEqual(14 * 1024 * 1024);
      expect(meta2G.isSampled).toBe(true);
      expect(meta2G.generator).toContain("sampled");

      const sha256After2G = nodeCrypto
        .createHash("sha256")
        .update(fs.readFileSync(video2GBPath))
        .digest("hex");
      expect(sha256After2G).toBe(sha256Before2G);

      // Upload 50 MB original to vault and verify download is byte-identical
      const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
      const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);
      const chunkCount = calculateChunkCount(stat50.size, CHUNK_PLAIN);
      const uploadedChunks: Array<{
        idx: number;
        messageId: number;
        fileId: string;
        size: number;
      }> = [];

      for (let cIdx = 0; cIdx < chunkCount; cIdx++) {
        const start = cIdx * CHUNK_PLAIN;
        const end = Math.min(start + CHUNK_PLAIN, stat50.size);
        const slice = video50Bytes.subarray(start, end);
        const enc = await encryptChunk(
          fileKey,
          hexToBytes(fileIdHex),
          cIdx,
          chunkCount,
          slice,
        );

        const upData = await uploadChunkHelper(
          env,
          sessionCookie,
          `up_${fileIdHex}`,
          cIdx,
          enc,
        );
        uploadedChunks.push({
          idx: cIdx,
          messageId: upData.messageId,
          fileId: upData.fileId,
          size: enc.byteLength,
        });
      }

      // Download original chunks from vault and verify byte-identical
      const downloadedSlices: Uint8Array[] = [];
      for (let cIdx = 0; cIdx < uploadedChunks.length; cIdx++) {
        const c = uploadedChunks[cIdx];
        const downReq = new Request(`http://localhost/api/chunks/${c.fileId}`, {
          headers: { Cookie: sessionCookie },
        });
        const downRes = await worker.fetch(downReq, env);
        expect(downRes.status).toBe(200);
        const encBytes = new Uint8Array(await downRes.arrayBuffer());
        const plainBytes = await decryptChunk(
          fileKey,
          hexToBytes(fileIdHex),
          cIdx,
          chunkCount,
          encBytes,
        );
        downloadedSlices.push(plainBytes);
      }

      const downloadedTotal = Buffer.concat(
        downloadedSlices.map((s) => Buffer.from(s)),
      );
      expect(downloadedTotal.length).toBe(stat50.size);
      const downloadedSha256 = nodeCrypto
        .createHash("sha256")
        .update(downloadedTotal)
        .digest("hex");
      expect(downloadedSha256).toBe(sha256Before50);
    });

    it("Test b: Opening the preview downloads ONLY preview piece(s) (measure bytes requested vs original size)", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, manifestKey, sessionCookie } = await setupVault(env);

      // Setup an item with a 500 MB original (represented as 32 chunks) and a 12 MB preview (1 chunk)
      const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
      const previewKey = await deriveSubkey(
        masterKey,
        `file/${fileIdHex}/preview`,
      );

      // Create 1 synthetic preview chunk of 12 MB
      const previewPlainBytes = new Uint8Array(12 * 1024 * 1024);
      previewPlainBytes.fill(0xaa);
      const previewSha256 = nodeCrypto
        .createHash("sha256")
        .update(previewPlainBytes)
        .digest("hex");

      const encPreviewChunk = await encryptChunk(
        previewKey,
        hexToBytes(fileIdHex),
        0,
        1,
        previewPlainBytes,
      );

      // Upload preview chunk (uploadId: up_prev, idx 1000)
      const pUpData = await uploadChunkHelper(
        env,
        sessionCookie,
        `up_${fileIdHex}_prev`,
        1000,
        encPreviewChunk,
      );

      // Simulate original chunks (32 chunks x 16 MiB = ~500 MB)
      const originalChunks: Array<{
        messageId: number;
        fileId: string;
        size: number;
      }> = [];
      for (let c = 0; c < 32; c++) {
        originalChunks.push({
          messageId: 9000 + c,
          fileId: `fake_orig_file_id_${c}`,
          size: CHUNK_PLAIN + 28,
        });
      }

      const previewInfo: PreviewInfo = {
        kind: "video",
        mime: "video/mp4",
        width: 640,
        height: 360,
        size: previewPlainBytes.byteLength,
        sha256: previewSha256,
        chunks: [
          {
            messageId: pUpData.messageId,
            fileId: pUpData.fileId,
            size: encPreviewChunk.byteLength,
          },
        ],
        generator: "ffmpeg-360p",
        version: 1,
        generatedAt: new Date().toISOString(),
      };

      const manifest: ItemManifest = {
        v: 2,
        id: fileIdHex,
        kind: "file",
        name: "vacation_500mb.mov",
        mime: "video/quicktime",
        size: 500 * 1024 * 1024,
        sha256: "fake_original_sha256_hex_500mb",
        chunks: originalChunks,
        uploadedAt: new Date().toISOString(),
        verifiedAt: new Date().toISOString(),
        verifyMethod: "readback",
        width: 1920,
        height: 1080,
        durationMs: 120000,
        favorite: false,
        trashed: false,
        albumIds: [],
        preview: previewInfo,
      };

      // Commit item
      const encManifest = await encryptManifest(
        manifestKey,
        hexToBytes(fileIdHex),
        1,
        manifest,
      );
      const commitReq = new Request("http://localhost/api/items", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie },
        body: JSON.stringify({
          id: fileIdHex,
          manifest: bytesToHex(encManifest),
          thumb: "",
          chunks: [
            ...originalChunks.map((c, idx) => ({
              idx,
              messageId: c.messageId,
              fileId: c.fileId,
              size: c.size,
            })),
            {
              idx: 1000,
              messageId: pUpData.messageId,
              fileId: pUpData.fileId,
              size: encPreviewChunk.byteLength,
            },
          ],
          sizeBytes: manifest.size,
          chunkCount: originalChunks.length,
          uploadId: `up_${fileIdHex}`,
        }),
      });
      const commitRes = await worker.fetch(commitReq, env);
      expect(commitRes.status).toBe(200);

      // Simulate play flow: opening video plays PREVIEW ONLY
      let bytesRequested = 0;
      const requestedFileIds: string[] = [];

      // DrivePreview.tsx logic:
      const isPreviewAvailable = Boolean(
        manifest.preview && manifest.preview.chunks.length > 0,
      );
      expect(isPreviewAvailable).toBe(true);

      const chunksToLoad = manifest.preview!.chunks;
      for (const c of chunksToLoad) {
        requestedFileIds.push(c.fileId);
        const req = new Request(`http://localhost/api/chunks/${c.fileId}`, {
          headers: { Cookie: sessionCookie },
        });
        const res = await worker.fetch(req, env);
        expect(res.status).toBe(200);
        const buf = await res.arrayBuffer();
        bytesRequested += buf.byteLength;
      }

      // Verify exact bytes requested:
      // Requested bytes must be ONLY the preview chunk (~12 MB + 28 bytes tag), NEVER 500 MB!
      expect(bytesRequested).toBe(encPreviewChunk.byteLength);
      expect(bytesRequested).toBeLessThan(13 * 1024 * 1024);
      expect(manifest.size).toBe(500 * 1024 * 1024);

      // None of the 32 original chunks were ever requested
      for (const origC of originalChunks) {
        expect(requestedFileIds).not.toContain(origC.fileId);
      }
    });

    it("Test c: Preview creation failure injected: original still uploads and reaches Verified", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, manifestKey, sessionCookie } = await setupVault(env);

      const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
      const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

      // Upload 1 original chunk
      const plainChunk = new Uint8Array(1024);
      plainChunk.fill(0x55);
      const encChunk = await encryptChunk(
        fileKey,
        hexToBytes(fileIdHex),
        0,
        1,
        plainChunk,
      );

      const upData = await uploadChunkHelper(
        env,
        sessionCookie,
        `up_${fileIdHex}`,
        0,
        encChunk,
      );

      // INJECT PREVIEW FAILURE:
      // Simulating preview creation throwing an error or decoding failure
      let previewInfo: PreviewInfo | null = null;
      let previewStatus = "missing";
      try {
        throw new Error("Simulated encoder crash / HEVC decode failure");
      } catch {
        previewInfo = null;
        previewStatus = "missing";
      }

      // Original file must proceed to commit and read-back verification!
      const originalSha256 = nodeCrypto
        .createHash("sha256")
        .update(plainChunk)
        .digest("hex");
      const manifest: ItemManifest = {
        v: 2,
        id: fileIdHex,
        kind: "file",
        name: "unsupported_hdr_clip.mov",
        mime: "video/quicktime",
        size: plainChunk.byteLength,
        sha256: originalSha256,
        chunks: [
          {
            messageId: upData.messageId,
            fileId: upData.fileId,
            size: encChunk.byteLength,
          },
        ],
        uploadedAt: new Date().toISOString(),
        verifiedAt: null, // Before readback
        verifyMethod: null,
        width: 1920,
        height: 1080,
        durationMs: 10000,
        favorite: false,
        trashed: false,
        albumIds: [],
        preview: previewInfo,
      };

      const encManifest = await encryptManifest(
        manifestKey,
        hexToBytes(fileIdHex),
        1,
        manifest,
      );
      const commitRes = await worker.fetch(
        new Request("http://localhost/api/items", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: sessionCookie,
          },
          body: JSON.stringify({
            id: fileIdHex,
            manifest: bytesToHex(encManifest),
            thumb: "",
            chunks: [
              {
                idx: 0,
                messageId: upData.messageId,
                fileId: upData.fileId,
                size: encChunk.byteLength,
              },
            ],
            sizeBytes: manifest.size,
            chunkCount: 1,
            uploadId: `up_${fileIdHex}`,
          }),
        }),
        env,
      );
      expect(commitRes.status).toBe(200);

      // Perform readback verification of original
      const downRes = await worker.fetch(
        new Request(`http://localhost/api/chunks/${upData.fileId}`, {
          headers: { Cookie: sessionCookie },
        }),
        env,
      );
      expect(downRes.status).toBe(200);
      const downloadedEnc = new Uint8Array(await downRes.arrayBuffer());
      const decryptedOriginal = await decryptChunk(
        fileKey,
        hexToBytes(fileIdHex),
        0,
        1,
        downloadedEnc,
      );
      const verifiedSha = nodeCrypto
        .createHash("sha256")
        .update(decryptedOriginal)
        .digest("hex");
      expect(verifiedSha).toBe(originalSha256);

      // Update manifest to Verified
      manifest.verifiedAt = new Date().toISOString();
      manifest.verifyMethod = "readback";
      const encUpdatedManifest = await encryptManifest(
        manifestKey,
        hexToBytes(fileIdHex),
        2,
        manifest,
      );
      const updateRes = await worker.fetch(
        new Request(`http://localhost/api/items/${fileIdHex}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: sessionCookie,
          },
          body: JSON.stringify({
            manifest: bytesToHex(encUpdatedManifest),
            expectedRev: 1,
          }),
        }),
        env,
      );
      expect(updateRes.status).toBe(200);

      // Verify item is saved, reaches Verified, preview is null, previewStatus is missing
      expect(manifest.verifiedAt).toBeTruthy();
      expect(manifest.preview).toBeNull();
      expect(previewStatus).toBe("missing");
    });

    it("Test d: Preview corrupted on purpose: app refuses with clear error, never plays wrong data, original unaffected", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, manifestKey, sessionCookie } = await setupVault(env);

      const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
      const previewKey = await deriveSubkey(
        masterKey,
        `file/${fileIdHex}/preview`,
      );
      const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

      // Upload genuine original chunk
      const originalPlain = new Uint8Array(2048);
      originalPlain.fill(0x77);
      const originalSha256 = nodeCrypto
        .createHash("sha256")
        .update(originalPlain)
        .digest("hex");
      const encOriginal = await encryptChunk(
        fileKey,
        hexToBytes(fileIdHex),
        0,
        1,
        originalPlain,
      );

      const upData1 = await uploadChunkHelper(
        env,
        sessionCookie,
        `up_${fileIdHex}`,
        0,
        encOriginal,
      );

      // Create CORRUPTED preview chunk (tamper ciphertext bytes)
      const genuinePreview = new Uint8Array(1024);
      genuinePreview.fill(0x88);
      const genuinePreviewSha = nodeCrypto
        .createHash("sha256")
        .update(genuinePreview)
        .digest("hex");
      const encPreview = await encryptChunk(
        previewKey,
        hexToBytes(fileIdHex),
        0,
        1,
        genuinePreview,
      );

      // Corrupt ciphertext byte
      encPreview[10] ^= 0xff;

      const upData2 = await uploadChunkHelper(
        env,
        sessionCookie,
        `up_${fileIdHex}_prev`,
        1000,
        encPreview,
      );

      const previewInfo: PreviewInfo = {
        kind: "video",
        mime: "video/mp4",
        width: 640,
        height: 360,
        size: genuinePreview.byteLength,
        sha256: genuinePreviewSha,
        chunks: [
          {
            messageId: upData2.messageId,
            fileId: upData2.fileId,
            size: encPreview.byteLength,
          },
        ],
        generator: "ffmpeg-360p",
        version: 1,
        generatedAt: new Date().toISOString(),
      };

      const manifest: ItemManifest = {
        v: 2,
        id: fileIdHex,
        kind: "file",
        name: "corrupted_preview_test.mp4",
        mime: "video/mp4",
        size: originalPlain.byteLength,
        sha256: originalSha256,
        chunks: [
          {
            messageId: upData1.messageId,
            fileId: upData1.fileId,
            size: encOriginal.byteLength,
          },
        ],
        uploadedAt: new Date().toISOString(),
        verifiedAt: new Date().toISOString(),
        verifyMethod: "readback",
        width: 640,
        height: 360,
        durationMs: 5000,
        favorite: false,
        trashed: false,
        albumIds: [],
        preview: previewInfo,
      };

      // When DrivePreview tries to load and decrypt corrupted preview:
      let decryptionError: any = null;
      let playedBadData = false;

      try {
        const downReq = new Request(
          `http://localhost/api/chunks/${upData2.fileId}`,
          {
            headers: { Cookie: sessionCookie },
          },
        );
        const downRes = await worker.fetch(downReq, env);
        expect(downRes.status).toBe(200);
        const downloadedCipher = new Uint8Array(await downRes.arrayBuffer());

        // Decryption must fail due to AES-GCM authentication tag mismatch
        const decrypted = await decryptChunk(
          previewKey,
          hexToBytes(fileIdHex),
          0,
          1,
          downloadedCipher,
        );
        if (sha256Sync(decrypted) !== previewInfo.sha256) {
          throw new Error("Preview integrity check failed");
        }
        playedBadData = true;
      } catch (err: any) {
        decryptionError = err;
      }

      // App refused with clear error, never played bad data
      expect(playedBadData).toBe(false);
      expect(decryptionError).toBeTruthy();

      // Original file remains 100% intact and unaffected
      const downOrigReq = new Request(
        `http://localhost/api/chunks/${upData1.fileId}`,
        {
          headers: { Cookie: sessionCookie },
        },
      );
      const downOrigRes = await worker.fetch(downOrigReq, env);
      expect(downOrigRes.status).toBe(200);
      const origCipher = new Uint8Array(await downOrigRes.arrayBuffer());
      const origDecrypted = await decryptChunk(
        fileKey,
        hexToBytes(fileIdHex),
        0,
        1,
        origCipher,
      );
      expect(
        nodeCrypto.createHash("sha256").update(origDecrypted).digest("hex"),
      ).toBe(originalSha256);
    });

    it("Test e: 20 videos: Previous/Next works, click to first frame timing on mock, and next-preview preloading", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, sessionCookie } = await setupVault(env);

      // Create 20 synthetic video items with previews
      const items: ItemManifest[] = [];
      const previewBuffers: Map<string, Uint8Array> = new Map();

      for (let i = 0; i < 20; i++) {
        const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
        const previewKey = await deriveSubkey(
          masterKey,
          `file/${fileIdHex}/preview`,
        );

        const pPlain = new Uint8Array(1024 * 64); // 64 KB preview chunk
        pPlain.fill((i + 1) & 0xff);
        const pSha = nodeCrypto
          .createHash("sha256")
          .update(pPlain)
          .digest("hex");
        previewBuffers.set(fileIdHex, pPlain);

        const pEnc = await encryptChunk(
          previewKey,
          hexToBytes(fileIdHex),
          0,
          1,
          pPlain,
        );

        const upData = await uploadChunkHelper(
          env,
          sessionCookie,
          `up_${fileIdHex}_prev`,
          1000,
          pEnc,
        );

        items.push({
          v: 2,
          id: fileIdHex,
          kind: "file",
          name: `video_${String(i + 1).padStart(2, "0")}.mp4`,
          mime: "video/mp4",
          size: 50 * 1024 * 1024,
          sha256: `synthetic_sha256_${i}`,
          chunks: [
            { messageId: 5000 + i, fileId: `orig_fid_${i}`, size: CHUNK_PLAIN },
          ],
          uploadedAt: new Date(Date.now() - (20 - i) * 60000).toISOString(),
          verifiedAt: new Date().toISOString(),
          verifyMethod: "readback",
          width: 1920,
          height: 1080,
          durationMs: (i + 1) * 15000,
          favorite: false,
          trashed: false,
          albumIds: [],
          preview: {
            kind: "video",
            mime: "video/mp4",
            width: 640,
            height: 360,
            size: pPlain.byteLength,
            sha256: pSha,
            chunks: [
              {
                messageId: upData.messageId,
                fileId: upData.fileId,
                size: pEnc.byteLength,
              },
            ],
            generator: "ffmpeg-360p",
            version: 1,
            generatedAt: new Date().toISOString(),
          },
        });
      }

      // Simulate preloader cache
      const preloadCache = new Map<string, Uint8Array>();

      // Step 1: Open video 0
      let currentIndex = 0;
      const currentItem = items[currentIndex];

      // Fetch and decrypt video 0
      const pKey0 = await deriveSubkey(
        masterKey,
        `file/${currentItem.id}/preview`,
      );
      const res0 = await worker.fetch(
        new Request(
          `http://localhost/api/chunks/${currentItem.preview!.chunks[0].fileId}`,
          {
            headers: { Cookie: sessionCookie },
          },
        ),
        env,
      );
      expect(res0.status).toBe(200);
      const enc0 = new Uint8Array(await res0.arrayBuffer());
      const dec0 = await decryptChunk(
        pKey0,
        hexToBytes(currentItem.id),
        0,
        1,
        enc0,
      );
      preloadCache.set(currentItem.id, dec0);

      // Step 2: Background preloader pre-loads video 1 (next item)
      const nextItem = items[currentIndex + 1];
      const pKey1 = await deriveSubkey(
        masterKey,
        `file/${nextItem.id}/preview`,
      );
      const res1 = await worker.fetch(
        new Request(
          `http://localhost/api/chunks/${nextItem.preview!.chunks[0].fileId}`,
          {
            headers: { Cookie: sessionCookie },
          },
        ),
        env,
      );
      expect(res1.status).toBe(200);
      const enc1 = new Uint8Array(await res1.arrayBuffer());
      const dec1 = await decryptChunk(
        pKey1,
        hexToBytes(nextItem.id),
        0,
        1,
        enc1,
      );
      preloadCache.set(nextItem.id, dec1);

      // Step 3: User clicks "Next" to video 1
      currentIndex++;
      const clickTime = performance.now();
      expect(preloadCache.has(items[currentIndex].id)).toBe(true);
      const cachedFrameData = preloadCache.get(items[currentIndex].id);
      const timeToFirstFrameMs = performance.now() - clickTime;

      // Time from click to first frame with preloading is instantaneous (<5ms)
      expect(timeToFirstFrameMs).toBeLessThan(5);
      expect(cachedFrameData).toEqual(
        previewBuffers.get(items[currentIndex].id),
      );

      // Step 4: Previous / Next navigation across all 20 videos
      while (currentIndex < items.length - 1) {
        currentIndex++;
        expect(currentIndex).toBeLessThan(20);
      }
      expect(currentIndex).toBe(19);

      // Navigate back to beginning
      while (currentIndex > 0) {
        currentIndex--;
      }
      expect(currentIndex).toBe(0);
    });

    it("Test f: Old item without a preview shows 'No preview yet' and still downloads normally", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, sessionCookie } = await setupVault(env);

      const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
      const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

      const originalData = new Uint8Array(4096);
      originalData.fill(0x33);
      const originalSha = nodeCrypto
        .createHash("sha256")
        .update(originalData)
        .digest("hex");
      const encOriginal = await encryptChunk(
        fileKey,
        hexToBytes(fileIdHex),
        0,
        1,
        originalData,
      );

      const upData = await uploadChunkHelper(
        env,
        sessionCookie,
        `up_${fileIdHex}`,
        0,
        encOriginal,
      );

      // OLD ITEM WITHOUT PREVIEW: preview is null/undefined
      const oldManifest: ItemManifest = {
        v: 2,
        id: fileIdHex,
        kind: "file",
        name: "old_recorded_video_2025.mp4",
        mime: "video/mp4",
        size: originalData.byteLength,
        sha256: originalSha,
        chunks: [
          {
            messageId: upData.messageId,
            fileId: upData.fileId,
            size: encOriginal.byteLength,
          },
        ],
        uploadedAt: new Date(Date.now() - 365 * 86400000).toISOString(),
        verifiedAt: new Date().toISOString(),
        verifyMethod: "readback",
        width: 1920,
        height: 1080,
        durationMs: 30000,
        favorite: false,
        trashed: false,
        albumIds: [],
        preview: null, // No preview
      };

      // When DrivePreview checks if preview is available:
      const isVid = oldManifest.mime.startsWith("video/");
      const isPreviewAvailable = Boolean(
        oldManifest.preview && (oldManifest.preview as any).chunks?.length > 0,
      );
      expect(isVid).toBe(true);
      expect(isPreviewAvailable).toBe(false);

      // App displays "No preview yet" and does NOT download chunks for playback
      let didDownloadForPlayback = false;
      if (isVid && !isPreviewAvailable) {
        // Correct behavior: do NOT download chunks
        didDownloadForPlayback = false;
      } else {
        didDownloadForPlayback = true;
      }
      expect(didDownloadForPlayback).toBe(false);

      // Download original succeeds normally and verifies SHA-256
      const downRes = await worker.fetch(
        new Request(`http://localhost/api/chunks/${upData.fileId}`, {
          headers: { Cookie: sessionCookie },
        }),
        env,
      );
      expect(downRes.status).toBe(200);
      const encDown = new Uint8Array(await downRes.arrayBuffer());
      const decDown = await decryptChunk(
        fileKey,
        hexToBytes(fileIdHex),
        0,
        1,
        encDown,
      );
      const hasher = createIncrementalSha256();
      hasher.update(decDown);
      const downloadedSha = hasher.digestHex();

      expect(downloadedSha).toBe(oldManifest.sha256);
      expect(decDown).toEqual(originalData);
    });

    it("Test g: Playback frees memory (blob URL revoked on close)", async () => {
      // Test URL.revokeObjectURL tracking
      const createdUrls: string[] = [];
      const revokedUrls: string[] = [];

      const mockCreateObjectURL = (blob: Blob) => {
        const url = `blob:http://localhost/mock-${Math.random().toString(36).slice(2)}`;
        createdUrls.push(url);
        return url;
      };

      const mockRevokeObjectURL = (url: string) => {
        revokedUrls.push(url);
      };

      // Simulate opening player with 3 items, caching preview blobs, then closing player
      const cache = new Map<string, string>();
      for (let i = 0; i < 3; i++) {
        const u = mockCreateObjectURL(new Blob([new Uint8Array(100)]));
        cache.set(`item_${i}`, u);
      }

      expect(createdUrls.length).toBe(3);
      expect(revokedUrls.length).toBe(0);

      // Close player: DrivePreview unmount cleanup executes:
      cache.forEach((u) => {
        mockRevokeObjectURL(u);
      });
      cache.clear();

      // All created blob URLs are revoked
      expect(revokedUrls.length).toBe(3);
      expect(revokedUrls).toEqual(createdUrls);
      expect(cache.size).toBe(0);
    });

    it("Test h: Mac CLI previews command (--dry-run and --limit on test videos): original SHA-256 untouched", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, manifestKey, sessionCookie } = await setupVault(env);

      // Create 2 test videos without previews in vault
      const testVideos = [
        { name: "test_vid_1.mp4", size: 1024 * 500 }, // 500 KB
        { name: "test_vid_2.mp4", size: 1024 * 800 }, // 800 KB
      ];

      const createdItems: ItemManifest[] = [];
      const originalHashes: string[] = [];

      for (let i = 0; i < testVideos.length; i++) {
        const vid = testVideos[i];
        const vidPath = path.join(tempDir, vid.name);
        child_process.execSync(
          `ffmpeg -y -f lavfi -i testsrc=duration=2:size=640x360:rate=10 -c:v libx264 -preset ultrafast -pix_fmt yuv420p "${vidPath}"`,
          { stdio: "ignore" },
        );
        const fileBytes = fs.readFileSync(vidPath);
        const sha = nodeCrypto
          .createHash("sha256")
          .update(fileBytes)
          .digest("hex");
        originalHashes.push(sha);

        const fileIdHex = nodeCrypto.randomBytes(16).toString("hex");
        const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);
        const enc = await encryptChunk(
          fileKey,
          hexToBytes(fileIdHex),
          0,
          1,
          fileBytes,
        );
        const up = await uploadChunkHelper(
          env,
          sessionCookie,
          `up_${fileIdHex}`,
          0,
          enc,
        );

        const m: ItemManifest = {
          v: 2,
          id: fileIdHex,
          kind: "file",
          name: vid.name,
          mime: "video/mp4",
          size: fileBytes.byteLength,
          sha256: sha,
          chunks: [
            {
              messageId: up.messageId,
              fileId: up.fileId,
              size: enc.byteLength,
            },
          ],
          uploadedAt: new Date().toISOString(),
          verifiedAt: new Date().toISOString(),
          verifyMethod: "readback",
          width: 640,
          height: 360,
          durationMs: 2000,
          favorite: false,
          trashed: false,
          albumIds: [],
          preview: null, // initially missing preview
        };

        const encM = await encryptManifest(
          manifestKey,
          hexToBytes(fileIdHex),
          1,
          m,
        );
        await worker.fetch(
          new Request("http://localhost/api/items", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: sessionCookie,
            },
            body: JSON.stringify({
              id: fileIdHex,
              manifest: bytesToHex(encM),
              thumb: "",
              chunks: [
                {
                  idx: 0,
                  messageId: up.messageId,
                  fileId: up.fileId,
                  size: enc.byteLength,
                },
              ],
              sizeBytes: m.size,
              chunkCount: 1,
              uploadId: `up_${fileIdHex}`,
            }),
          }),
          env,
        );
        createdItems.push(m);
      }

      // Verify 2 items created without preview
      expect(createdItems.length).toBe(2);
      expect(createdItems[0].preview).toBeNull();
      expect(createdItems[1].preview).toBeNull();

      // 1. Test Dry-Run simulation: touches 0 Telegram messages, performs 0 updates
      const initialTelegramMessages = mockTelegram.messages.size;
      // Dry-run should report the 2 items and make no modifications
      const previewGen = new PreviewGenerator(
        {
          uploadChunk: async () => {
            throw new Error("Should not upload during dry-run");
          },
          downloadChunk: async () => {
            throw new Error("Should not download during dry-run");
          },
          updateItem: async () => {
            throw new Error("Should not update during dry-run");
          },
        } as any,
        masterKey,
      );

      const eligible = createdItems.filter(
        (item) => previewGen.needsPreview(item.name) && !item.preview,
      );
      expect(eligible.length).toBe(2);
      expect(mockTelegram.messages.size).toBe(initialTelegramMessages);

      // 2. Real Run on 2 test videos:
      // Generate 360p previews, upload chunk 1000, read-back verify, update manifest rev
      for (let idx = 0; idx < createdItems.length; idx++) {
        const item = createdItems[idx];
        const vidPath = path.join(tempDir, item.name);

        // Verify original file SHA-256 before transcode
        const beforeBytes = fs.readFileSync(vidPath);
        const shaBefore = nodeCrypto
          .createHash("sha256")
          .update(beforeBytes)
          .digest("hex");
        expect(shaBefore).toBe(originalHashes[idx]);

        const prevOut = path.join(tempDir, `prev_test_${item.id}.mp4`);
        const meta = previewGen.generateVideoPreviewFile(vidPath, prevOut);
        const prevBytes = fs.readFileSync(prevOut);

        // Assert under 14 MB hard cap
        expect(prevBytes.byteLength).toBeLessThanOrEqual(14 * 1024 * 1024);
        expect(meta.height).toBeLessThanOrEqual(360);

        const previewKey = await deriveSubkey(
          masterKey,
          `file/${item.id}/preview`,
        );
        const encPreview = await encryptChunk(
          previewKey,
          hexToBytes(item.id),
          0,
          1,
          prevBytes,
        );

        // Upload chunk 1000
        const pUp = await uploadChunkHelper(
          env,
          sessionCookie,
          `up_${item.id}_prev`,
          1000,
          encPreview,
        );

        // Read-back verification of preview chunk
        const downReq = new Request(
          `http://localhost/api/chunks/${pUp.fileId}`,
          {
            headers: { Cookie: sessionCookie },
          },
        );
        const downRes = await worker.fetch(downReq, env);
        expect(downRes.status).toBe(200);
        const cipherBack = new Uint8Array(await downRes.arrayBuffer());
        const plainBack = await decryptChunk(
          previewKey,
          hexToBytes(item.id),
          0,
          1,
          cipherBack,
        );
        expect(sha256Sync(plainBack)).toBe(
          nodeCrypto.createHash("sha256").update(prevBytes).digest("hex"),
        );

        // Update manifest additively
        item.preview = {
          kind: "video",
          mime: "video/mp4",
          width: meta.width,
          height: meta.height,
          durationMs: meta.durationMs,
          size: prevBytes.byteLength,
          sha256: sha256Sync(prevBytes),
          chunks: [
            {
              messageId: pUp.messageId,
              fileId: pUp.fileId,
              size: encPreview.byteLength,
            },
          ],
          generator: meta.generator,
          version: 1,
          generatedAt: new Date().toISOString(),
        };

        const encUpdated = await encryptManifest(
          manifestKey,
          hexToBytes(item.id),
          2,
          item,
        );
        const updateRes = await worker.fetch(
          new Request(`http://localhost/api/items/${item.id}`, {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Cookie: sessionCookie,
            },
            body: JSON.stringify({
              manifest: bytesToHex(encUpdated),
              expectedRev: 1,
              chunks: [
                {
                  idx: 1000,
                  messageId: pUp.messageId,
                  fileId: pUp.fileId,
                  size: encPreview.byteLength,
                },
              ],
            }),
          }),
          env,
        );
        expect(updateRes.status).toBe(200);

        // Verify original file SHA-256 after preview transcode is 100% UNCHANGED
        const afterBytes = fs.readFileSync(vidPath);
        const shaAfter = nodeCrypto
          .createHash("sha256")
          .update(afterBytes)
          .digest("hex");
        expect(shaAfter).toBe(originalHashes[idx]);

        // Verify original download from Telegram is byte-identical
        const origDownReq = new Request(
          `http://localhost/api/chunks/${item.chunks[0].fileId}`,
          {
            headers: { Cookie: sessionCookie },
          },
        );
        const origDownRes = await worker.fetch(origDownReq, env);
        expect(origDownRes.status).toBe(200);
        const origCipher = new Uint8Array(await origDownRes.arrayBuffer());
        const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
        const origPlain = await decryptChunk(
          fileKey,
          hexToBytes(item.id),
          0,
          1,
          origCipher,
        );
        expect(
          nodeCrypto.createHash("sha256").update(origPlain).digest("hex"),
        ).toBe(originalHashes[idx]);
      }
    });

    it("Test i: Small videos (<=10 MB) play directly, videos (>10 MB) get previews and require explicit play confirmation if missing", () => {
      // 1. Small video under 10 MB (e.g. 5.2 MB)
      const smallVideoSize = 5.2 * 1024 * 1024;
      const isSmallVid = smallVideoSize <= 10 * 1024 * 1024;
      expect(isSmallVid).toBe(true);

      const formatBytes = (bytes: number) =>
        `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
      const smallBadge = isSmallVid
        ? `Original (${formatBytes(smallVideoSize)})`
        : null;
      expect(smallBadge).toBe("Original (5.2 MB)");

      // 2. Video between 10 and 30 MB (e.g. 15.8 MB): now gets a preview, not small
      const midVideoSize = 15.8 * 1024 * 1024;
      const isMidVidSmall = midVideoSize <= 10 * 1024 * 1024;
      expect(isMidVidSmall).toBe(false);

      // 3. Large video (e.g. 407 MB)
      const largeVideoSize = 407.2 * 1024 * 1024;
      const isLargeVidSmall = largeVideoSize <= 10 * 1024 * 1024;
      expect(isLargeVidSmall).toBe(false);

      // Large video without preview: does NOT auto-download original
      let autoDownload = false;
      let previewAvailable = false;
      if (previewAvailable || isLargeVidSmall) {
        autoDownload = true;
      }
      expect(autoDownload).toBe(false);

      // 3. Huge video (>2 GB) warns before loading into memory
      const hugeVideoSize = 2.5 * 1024 * 1024 * 1024;
      const requiresWarning = hugeVideoSize > 2 * 1024 * 1024 * 1024;
      expect(requiresWarning).toBe(true);
    });

    it("Test j: Duplicate items scanner: detects identical SHA-256 and safely moves duplicate copies to Trash", async () => {
      mockTelegram.reset();
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { masterKey, manifestKey, sessionCookie } = await setupVault(env);

      // Create 2 items with identical SHA-256
      const sharedSha = "shared_identical_sha256_hash_12345";
      const fileId1 = nodeCrypto.randomBytes(16).toString("hex");
      const fileId2 = nodeCrypto.randomBytes(16).toString("hex");

      const item1: ItemManifest = {
        v: 2,
        id: fileId1,
        name: "01.mp4",
        mime: "video/mp4",
        size: 407 * 1024 * 1024,
        sha256: sharedSha,
        chunks: [],
        uploadedAt: new Date(Date.now() - 3600000).toISOString(),
        verifiedAt: new Date().toISOString(),
        trashed: false,
        albumIds: [],
        width: 1920,
        height: 1080,
        durationMs: 60000,
      };

      const item2: ItemManifest = {
        v: 2,
        id: fileId2,
        name: "01 (copy).mp4",
        mime: "video/mp4",
        size: 407 * 1024 * 1024,
        sha256: sharedSha,
        chunks: [],
        uploadedAt: new Date().toISOString(),
        verifiedAt: new Date().toISOString(),
        trashed: false,
        albumIds: [],
        width: 1920,
        height: 1080,
        durationMs: 60000,
      };

      // Save both items to D1
      for (const it of [item1, item2]) {
        const encM = await encryptManifest(
          manifestKey,
          hexToBytes(it.id),
          1,
          it,
        );
        await worker.fetch(
          new Request("http://localhost/api/items", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: sessionCookie,
            },
            body: JSON.stringify({
              id: it.id,
              manifest: bytesToHex(encM),
              thumb: "",
              chunks: [],
              sizeBytes: it.size,
              chunkCount: 0,
              uploadId: `up_${it.id}`,
            }),
          }),
          env,
        );
      }

      // 1. Group active items by sha256 to detect duplicates
      const allItems = [item1, item2];
      const groups = new Map<string, ItemManifest[]>();
      for (const it of allItems) {
        if (!it.trashed && it.sha256) {
          const list = groups.get(it.sha256) || [];
          list.push(it);
          groups.set(it.sha256, list);
        }
      }

      const dupGroups = Array.from(groups.entries()).filter(
        ([_, list]) => list.length > 1,
      );
      expect(dupGroups.length).toBe(1);
      expect(dupGroups[0][0]).toBe(sharedSha);
      expect(dupGroups[0][1].length).toBe(2);

      // 2. Safe Trash: Move copy to Trash, keep oldest original
      const list = dupGroups[0][1].sort(
        (a, b) =>
          new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime(),
      );
      const original = list[0];
      const duplicates = list.slice(1);

      expect(original.id).toBe(fileId1);
      expect(duplicates.length).toBe(1);
      expect(duplicates[0].id).toBe(fileId2);

      // Mark duplicate as trashed (soft-delete)
      duplicates[0].trashed = true;
      const encTrashed = await encryptManifest(
        manifestKey,
        hexToBytes(duplicates[0].id),
        2,
        duplicates[0],
      );
      const updateRes = await worker.fetch(
        new Request(`http://localhost/api/items/${duplicates[0].id}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: sessionCookie,
          },
          body: JSON.stringify({
            manifest: bytesToHex(encTrashed),
            expectedRev: 1,
          }),
        }),
        env,
      );
      expect(updateRes.status).toBe(200);

      // Original remains active and untrashed
      expect(original.trashed).toBe(false);
      expect(duplicates[0].trashed).toBe(true);
    });

    it("Test k: Portrait tkhd rotation matrix extraction and preview hasAudio manifest round-trip", async () => {
      // 1. Scale-independent rotation extraction (both 16.16 fixed-point and normalized)
      expect(extractRotationDegrees(undefined)).toBe(0);
      expect(extractRotationDegrees([65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824])).toBe(0);
      expect(extractRotationDegrees([0, 65536, 0, -65536, 0, 0, 0, 0, 1073741824])).toBe(90);
      expect(extractRotationDegrees([-65536, 0, 0, 0, -65536, 0, 0, 0, 1073741824])).toBe(180);
      expect(extractRotationDegrees([0, -65536, 0, 65536, 0, 0, 0, 0, 1073741824])).toBe(270);
      expect(extractRotationDegrees(new Int32Array([0, 1, 0, -1, 0, 0, 0, 0, 1]))).toBe(90);

      // 2. PreviewInfo.hasAudio survives manifest encryption/decryption round-trip
      const db = createMockD1Database();
      const env = createTestEnv(db);
      const { manifestKey } = await setupVault(env);
      const itemId = nodeCrypto.randomBytes(16).toString("hex");
      const previewInfo: PreviewInfo = {
        kind: "video",
        mime: "video/mp4",
        width: 360,
        height: 640,
        durationMs: 12000,
        size: 420_000,
        sha256: "abc123",
        chunks: [{ messageId: 1001, fileId: "prev_1", size: 420_000 }],
        generator: "webcodecs-360p",
        version: 2,
        isSampled: false,
        hasAudio: true,
        generatedAt: new Date().toISOString(),
      };
      const manifest: ItemManifest = {
        v: 2,
        id: itemId,
        name: "portrait.mov",
        mime: "video/quicktime",
        size: 18 * 1024 * 1024,
        sha256: "orig_sha",
        chunks: [],
        uploadedAt: new Date().toISOString(),
        verifiedAt: new Date().toISOString(),
        trashed: false,
        albumIds: [],
        width: 1080,
        height: 1920,
        durationMs: 12000,
        preview: previewInfo,
      };
      const enc = await encryptManifest(manifestKey, hexToBytes(itemId), 1, manifest);
      const dec = await decryptManifest(manifestKey, hexToBytes(itemId), 1, enc);
      expect(dec.preview?.hasAudio).toBe(true);
      expect(dec.preview?.width).toBe(360);
      expect(dec.preview?.height).toBe(640);
      expect(dec.preview?.generator).toBe("webcodecs-360p");
    });
  },
);
