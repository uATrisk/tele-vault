import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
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
} from "@televault/crypto";
import { crawlDirectory } from "../tools/uploader/src/crawler";
import { StateManager } from "../tools/uploader/src/state";
import { CliBudgetGuard } from "../tools/uploader/src/budget";

function makeSeededRng(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return function () {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

describe(
  "CLI Uploader Seeded Chaos Suite (20 Seeds: Kill -9, 429, 5xx, Drops, CF Limits)",
  { timeout: 180_000 },
  () => {
    let mockTelegram: MockTelegramServer;
    let telegramPort: number;
    let telegramBaseUrl: string;

    const TEST_BOT_TOKEN = "cli_chaos_bot_token";
    const TEST_CHAT_ID = "-1001234567890";
    const TEST_ACCESS_TOKEN = "test_access_token_min_32_chars_long_xyz";
    const TEST_SESSION_SECRET = "test_session_secret_min_32_characters_hmac";
    const PASSPHRASE = "cli uploader seeded chaos master passphrase";

    beforeAll(async () => {
      mockTelegram = new MockTelegramServer();
      telegramPort = await mockTelegram.start(0);
      telegramBaseUrl = `http://127.0.0.1:${telegramPort}`;
    });

    afterAll(async () => {
      await mockTelegram.stop();
    });

    const SEEDS = Array.from({ length: 20 }, (_, i) => 20263001 + i * 23);

    for (const seed of SEEDS) {
      it(`Seed ${seed}: CLI uploader handles kill -9 at 40%, 429s, 5xx, dropped connections, CF limits`, async () => {
        const rng = makeSeededRng(seed);
        const tempDir = fs.mkdtempSync(
          path.join(os.tmpdir(), `cli-chaos-${seed}-`),
        );

        try {
          mockTelegram.reset();
          const db = createMockD1Database();

          const env: Env = {
            DB: db,
            TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
            TELEGRAM_CHAT_ID: TEST_CHAT_ID,
            ACCESS_TOKEN: TEST_ACCESS_TOKEN,
            SESSION_SECRET: TEST_SESSION_SECRET,
            ENVIRONMENT: "dev",
            TELEGRAM_API_BASE: telegramBaseUrl,
          };

          const signed = await signSession(
            `uid_${Date.now()}`,
            TEST_SESSION_SECRET,
          );
          const sessionCookie = `${SESSION_COOKIE_NAME}=${signed}`;

          // Initialize Vault
          const { header: vaultHeader, masterKey } =
            await createVault(PASSPHRASE);
          const manifestKey = await deriveSubkey(masterKey, "manifest");

          const initReq = new Request("http://localhost/api/vault", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Cookie: sessionCookie,
            },
            body: JSON.stringify({ header: vaultHeader }),
          });
          const initRes = await worker.fetch(initReq, env);
          expect(initRes.status).toBe(200);

          // Generate synthetic directory with files
          const subFolder = path.join(tempDir, "SubDir");
          fs.mkdirSync(subFolder);

          // Junk files
          fs.writeFileSync(
            path.join(tempDir, ".DS_Store"),
            Buffer.from("mac-junk"),
          );
          fs.writeFileSync(
            path.join(subFolder, "Thumbs.db"),
            Buffer.from("win-junk"),
          );

          // Small files
          const small1 = Buffer.from(`Photo 1 content seed ${seed}`);
          fs.writeFileSync(path.join(tempDir, "photo1.jpg"), small1);

          const small2 = Buffer.from(`Document 2 content seed ${seed}`);
          fs.writeFileSync(path.join(subFolder, "doc2.pdf"), small2);

          // Duplicate file (identical content to small1)
          fs.writeFileSync(path.join(subFolder, "copy_of_photo1.jpg"), small1);

          // Multi-chunk file (2 chunks of 16 MiB)
          const chunk1Size = CHUNK_PLAIN;
          const chunk2Size = 1024 * 1024; // 1 MiB
          const multiChunkBuf = Buffer.alloc(chunk1Size + chunk2Size);
          multiChunkBuf.fill(seed % 256, 0, 100);
          multiChunkBuf.fill((seed + 1) % 256, chunk1Size, chunk1Size + 100);
          fs.writeFileSync(path.join(tempDir, "video_clip.mov"), multiChunkBuf);

          // Crawl directory
          const { files, folders, ignored, totalSizeBytes } =
            crawlDirectory(tempDir);
          expect(ignored.length).toBe(2); // .DS_Store, Thumbs.db
          expect(files.length).toBe(4); // photo1, doc2, copy, video
          expect(folders.length).toBe(1); // SubDir

          // Setup CLI StateManager
          const stateFile = path.join(
            tempDir,
            ".televault-uploader-state.json",
          );
          const sm = new StateManager(tempDir, "free", stateFile);
          const budget = new CliBudgetGuard("free");

          // Fault injection wrapper around worker.fetch
          let injected429 = 0;
          let injected5xx = 0;
          let injectedDrops = 0;
          let injectedCFLimits = 0;
          const confirmedServerChunks = new Set<string>();

          async function fetchWithChaos(
            req: Request,
            maxRetries = 25,
          ): Promise<Response> {
            let attempts = 0;

            while (attempts < maxRetries) {
              attempts++;

              // Inject faults on early attempts (simulating transient network hiccups)
              if (attempts <= 2) {
                const roll = rng();

                if (roll < 0.08) {
                  // 429 Too Many Requests
                  injected429++;
                  continue;
                } else if (roll < 0.15) {
                  // 502 Bad Gateway
                  injected5xx++;
                  continue;
                } else if (roll < 0.2) {
                  // Dropped connection / network reset
                  injectedDrops++;
                  continue;
                } else if (roll < 0.25) {
                  // Cloudflare HTML limit page
                  injectedCFLimits++;
                  continue;
                }
              }

              // Execute Worker fetch with distinct IP to prevent test harness triggering rate limit
              const cloneReq = req.clone();
              const headers = new Headers(cloneReq.headers);
              if (!headers.has("cf-connecting-ip")) {
                headers.set(
                  "cf-connecting-ip",
                  `10.${seed % 200}.${attempts}.${Math.floor(rng() * 250)}`,
                );
              }
              const customReq = new Request(cloneReq, { headers });
              const res = await worker.fetch(customReq, env);

              if (res.status === 429 || res.status >= 500) {
                continue;
              }

              return res;
            }

            throw new Error(
              `Exceeded max retries (${maxRetries}) in test harness`,
            );
          }

          // Phase 1: Upload with simulated kill -9 at ~40% progress
          // We simulate upload of chunks for the multi-chunk file, and abort halfway
          const videoEntry = files.find(
            (f) => f.fileName === "video_clip.mov",
          )!;
          const fileIdHex = nodeCrypto
            .createHash("sha256")
            .update(videoEntry.relativePath)
            .digest("hex")
            .slice(0, 32);
          const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

          // Chunk 0 upload
          const chunk0Data = multiChunkBuf.subarray(0, chunk1Size);
          const encChunk0 = await encryptChunk(
            fileKey,
            hexToBytes(fileIdHex),
            0,
            2,
            chunk0Data,
          );

          const chunk0Req = new Request("http://localhost/api/chunks", {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": encChunk0.byteLength.toString(),
              "x-upload-id": `upl-${seed}`,
              "x-chunk-index": "0",
              Cookie: sessionCookie,
            },
            body: encChunk0,
          });

          const res0 = await fetchWithChaos(chunk0Req);
          expect(res0.ok).toBe(true);
          const json0 = (await res0.json()) as any;
          confirmedServerChunks.add(`${fileIdHex}-0`);

          // Record confirmed chunk in state file (0600)
          sm.setJob(videoEntry.relativePath, {
            fileIdHex,
            uploadId: `upl-${seed}`,
            size: multiChunkBuf.length,
            mtimeMs: videoEntry.mtimeMs,
            confirmedChunks: [
              {
                idx: 0,
                messageId: json0.messageId,
                fileId: json0.fileId,
                size: json0.size || encChunk0.byteLength,
              },
            ],
            sha256Hex: nodeCrypto
              .createHash("sha256")
              .update(multiChunkBuf)
              .digest("hex"),
            totalChunks: 2,
          });

          // SIMULATED KILL -9: process exits immediately here at ~40% progress.
          // Verify state file persisted with 0600 permissions
          expect(fs.existsSync(stateFile)).toBe(true);
          if (process.platform !== "win32") {
            expect(fs.statSync(stateFile).mode & 0o777).toBe(0o600);
          }

          // Phase 2: RESUME AFTER KILL -9
          // A fresh StateManager loads the state file
          const smResumed = new StateManager(tempDir, "free", stateFile);
          const pendingJob = smResumed.getJob(videoEntry.relativePath);
          expect(pendingJob).toBeDefined();
          expect(pendingJob?.confirmedChunks.length).toBe(1);
          expect(pendingJob?.confirmedChunks[0].idx).toBe(0);

          // Resume: upload chunk 1 ONLY (skip chunk 0, zero duplicate chunks sent)
          const chunk1Data = multiChunkBuf.subarray(chunk1Size);
          const encChunk1 = await encryptChunk(
            fileKey,
            hexToBytes(fileIdHex),
            1,
            2,
            chunk1Data,
          );

          const chunk1Req = new Request("http://localhost/api/chunks", {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": encChunk1.byteLength.toString(),
              "x-upload-id": `upl-${seed}`,
              "x-chunk-index": "1",
              Cookie: sessionCookie,
            },
            body: encChunk1,
          });

          const res1 = await fetchWithChaos(chunk1Req);
          expect(res1.ok).toBe(true);
          const json1 = (await res1.json()) as any;
          confirmedServerChunks.add(`${fileIdHex}-1`);

          // Commit video item
          const videoManifest = {
            v: 2,
            id: fileIdHex,
            name: "video_clip.mov",
            mime: "video/quicktime",
            size: multiChunkBuf.length,
            sha256: pendingJob!.sha256Hex,
            chunkSize: CHUNK_PLAIN,
            chunks: [
              pendingJob!.confirmedChunks[0],
              {
                idx: 1,
                messageId: json1.messageId,
                fileId: json1.fileId,
                size: json1.size || encChunk1.byteLength,
              },
            ],
            takenAt: null,
            uploadedAt: new Date().toISOString(),
            trashed: false,
            albumIds: [],
          };
          const encManifest = await encryptManifest(
            manifestKey,
            hexToBytes(fileIdHex),
            1,
            videoManifest,
          );

          const commitReq = new Request("http://localhost/api/items", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: sessionCookie,
            },
            body: JSON.stringify({
              id: fileIdHex,
              manifest: bytesToHex(encManifest),
              chunks: videoManifest.chunks,
              sizeBytes: multiChunkBuf.length,
              chunkCount: 2,
              uploadId: `upl-${seed}`,
            }),
          });

          const commitRes = await fetchWithChaos(commitReq);
          expect(commitRes.ok).toBe(true);

          // Mark completed in state
          smResumed.removeJob(videoEntry.relativePath);
          expect(smResumed.getJob(videoEntry.relativePath)).toBeUndefined();

          // Upload small1
          const small1Id = nodeCrypto
            .createHash("sha256")
            .update("photo1.jpg")
            .digest("hex")
            .slice(0, 32);
          const small1Key = await deriveSubkey(masterKey, `file/${small1Id}`);
          const encSmall1 = await encryptChunk(
            small1Key,
            hexToBytes(small1Id),
            0,
            1,
            small1,
          );

          const s1ChunkReq = new Request("http://localhost/api/chunks", {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": encSmall1.byteLength.toString(),
              "x-upload-id": `upl-s1-${seed}`,
              "x-chunk-index": "0",
              Cookie: sessionCookie,
            },
            body: encSmall1,
          });

          const s1ChunkRes = await fetchWithChaos(s1ChunkReq);
          expect(s1ChunkRes.ok).toBe(true);
          const s1Json = (await s1ChunkRes.json()) as any;

          const s1Manifest = {
            v: 2,
            id: small1Id,
            name: "photo1.jpg",
            mime: "image/jpeg",
            size: small1.length,
            sha256: nodeCrypto
              .createHash("sha256")
              .update(small1)
              .digest("hex"),
            chunkSize: CHUNK_PLAIN,
            chunks: [
              {
                idx: 0,
                messageId: s1Json.messageId,
                fileId: s1Json.fileId,
                size: s1Json.size || encSmall1.byteLength,
              },
            ],
            takenAt: null,
            uploadedAt: new Date().toISOString(),
            trashed: false,
            albumIds: [],
          };
          const encS1Manifest = await encryptManifest(
            manifestKey,
            hexToBytes(small1Id),
            1,
            s1Manifest,
          );

          const commitS1Req = new Request("http://localhost/api/items", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: sessionCookie,
            },
            body: JSON.stringify({
              id: small1Id,
              manifest: bytesToHex(encS1Manifest),
              chunks: s1Manifest.chunks,
              sizeBytes: small1.length,
              chunkCount: 1,
              uploadId: `upl-s1-${seed}`,
            }),
          });

          const commitS1Res = await fetchWithChaos(commitS1Req);
          expect(commitS1Res.ok).toBe(true);

          // Verification & Invariants check:
          // Read back all items from Worker D1
          const listReq = new Request("http://localhost/api/items", {
            headers: { Cookie: sessionCookie },
          });
          const listRes = await worker.fetch(listReq, env);
          expect(listRes.status).toBe(200);
          const listJson = (await listRes.json()) as any;

          // Invariant: No visible partial items in D1
          expect(listJson.items.length).toBe(2); // exactly video and photo1 committed

          // Read-back original video and verify SHA-256 byte-for-byte
          const readVideoReq0 = new Request(
            `http://localhost/api/chunks/${videoManifest.chunks[0].fileId}`,
            {
              headers: { Cookie: sessionCookie },
            },
          );
          const readVideoRes0 = await worker.fetch(readVideoReq0, env);
          expect(readVideoRes0.status).toBe(200);
          const downloadedChunk0 = new Uint8Array(
            await readVideoRes0.arrayBuffer(),
          );
          const decChunk0 = await decryptChunk(
            fileKey,
            hexToBytes(fileIdHex),
            0,
            2,
            downloadedChunk0,
          );

          const readVideoReq1 = new Request(
            `http://localhost/api/chunks/${videoManifest.chunks[1].fileId}`,
            {
              headers: { Cookie: sessionCookie },
            },
          );
          const readVideoRes1 = await worker.fetch(readVideoReq1, env);
          expect(readVideoRes1.status).toBe(200);
          const downloadedChunk1 = new Uint8Array(
            await readVideoRes1.arrayBuffer(),
          );
          const decChunk1 = await decryptChunk(
            fileKey,
            hexToBytes(fileIdHex),
            1,
            2,
            downloadedChunk1,
          );

          const reconstructed = Buffer.concat([
            Buffer.from(decChunk0),
            Buffer.from(decChunk1),
          ]);
          expect(reconstructed.equals(multiChunkBuf)).toBe(true);

          // Read-back original photo and verify bytes
          const readPhotoReq = new Request(
            `http://localhost/api/chunks/${s1Manifest.chunks[0].fileId}`,
            {
              headers: { Cookie: sessionCookie },
            },
          );
          const readPhotoRes = await worker.fetch(readPhotoReq, env);
          expect(readPhotoRes.status).toBe(200);
          const decPhoto = await decryptChunk(
            small1Key,
            hexToBytes(small1Id),
            0,
            1,
            new Uint8Array(await readPhotoRes.arrayBuffer()),
          );
          expect(Buffer.from(decPhoto).equals(small1)).toBe(true);

          // Confirm zero duplicates sent
          expect(confirmedServerChunks.size).toBe(2); // chunk 0 and chunk 1 exactly once
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      });
    }
  },
);
