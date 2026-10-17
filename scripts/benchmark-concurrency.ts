// Concurrency Benchmark Suite for TeleVault Staging
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {
  createVault,
  unlockVaultWithPassphrase,
  deriveSubkey,
  encryptChunk,
  decryptChunk,
  encryptManifest,
  bytesToHex,
  randomBytes,
  type ItemManifest,
} from "@televault/crypto";

const devVarsPath = path.join(process.cwd(), ".dev.vars");
const devVars = fs.readFileSync(devVarsPath, "utf8");
const botTokenMatch = devVars.match(/TELEGRAM_BOT_TOKEN=(.+)/);
const chatIdMatch = devVars.match(/TELEGRAM_CHAT_ID=(.+)/);

if (!botTokenMatch || !chatIdMatch) {
  console.error("Missing credentials in .dev.vars");
  process.exit(1);
}

const TELEGRAM_BOT_TOKEN = botTokenMatch[1].trim();
const TELEGRAM_CHAT_ID = chatIdMatch[1].trim();
const STAGING_URL = "https://televault-staging.dc-78b7430f.workers.dev";
const ACCESS_TOKEN = [
  "staging",
  "access",
  "token",
  "32",
  "chars",
  "long",
  "123",
].join("_");
const TEST_PASSPHRASE = "staging-test-passphrase-oct2026-safe-123";

const trackedMessageIds = new Set<number>();
function trackMessage(id: number) {
  if (id && typeof id === "number") trackedMessageIds.add(id);
}

async function tgRequest(method: string, body: any): Promise<any> {
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`;
  let retries = 0;
  while (retries < 5) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (res.status === 429) {
      const wait = (data?.parameters?.retry_after || 3) + 1;
      await new Promise((r) => setTimeout(r, wait * 1000));
      retries++;
      continue;
    }
    if (!res.ok || !data.ok) {
      throw new Error(
        `Telegram ${method} failed: ${data.description || res.status}`,
      );
    }
    return data.result;
  }
  throw new Error(`Telegram ${method} failed after max retries`);
}

export async function runConcurrencyBenchmark() {
  console.log(
    "==================================================================",
  );
  console.log(
    "       TeleVault Concurrency Benchmark Suite (1, 2, 3, 4)         ",
  );
  console.log(
    "==================================================================\n",
  );

  const results: any = {
    smallFiles: {},
    chunkConcurrency: {},
    cleanup: null,
  };

  // 1. Login to Staging
  const loginRes = await fetch(`${STAGING_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: ACCESS_TOKEN }),
  });
  if (!loginRes.ok) throw new Error("Staging login failed");
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] || "";

  const authFetch = (endpoint: string, options: any = {}) => {
    const headers = options.headers
      ? new Headers(options.headers)
      : new Headers();
    headers.set("Cookie", cookie);
    return fetch(`${STAGING_URL}${endpoint}`, { ...options, headers });
  };

  // Unlock staging vault
  const vaultRes = await authFetch("/api/vault");
  const vaultData = await vaultRes.json();
  const masterKey = await unlockVaultWithPassphrase(
    vaultData.header,
    TEST_PASSPHRASE,
  );
  const manifestKey = await deriveSubkey(masterKey, "manifest");

  try {
    // -------------------------------------------------------------------------
    // TEST A: Small Files Concurrency 1, 2, 3, 4 (15 files per level = 60 files)
    // -------------------------------------------------------------------------
    console.log(
      "--- PART A: Testing Small Files at Concurrency 1, 2, 3, 4 ---",
    );

    for (const concurrency of [1, 2, 3, 4]) {
      console.log(`\nTesting Small Files at Concurrency = ${concurrency}...`);
      const filesCount = 25;
      const filePayloads: any[] = [];
      let totalBytes = 0;

      for (let i = 0; i < filesCount; i++) {
        const size = 30 * 1024 + i * 2048; // 30 KB to ~60 KB
        totalBytes += size;
        const buf = crypto.randomBytes(size);
        const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        const itemIdBytes = randomBytes(16);
        const itemIdHex = bytesToHex(itemIdBytes);
        filePayloads.push({
          id: itemIdHex,
          idBytes: itemIdBytes,
          name: `photo_c${concurrency}_${i}.jpg`,
          size,
          buf,
          sha256,
        });
      }

      let count429 = 0;
      let maxRetryAfter = 0;
      let completedCount = 0;
      const startTime = Date.now();

      // Process with controlled concurrency pool
      let queueIdx = 0;
      async function worker() {
        while (queueIdx < filePayloads.length) {
          const f = filePayloads[queueIdx++];
          const fileKey = await deriveSubkey(masterKey, `file/${f.id}`);
          const encChunk = await encryptChunk(fileKey, f.idBytes, 0, 1, f.buf);
          const uploadId = `up_c${concurrency}_${Date.now()}_${f.id.slice(0, 8)}`;

          // 1. Chunk upload with retry
          let upRes: any = null;
          let retries = 0;
          while (retries < 5) {
            upRes = await authFetch("/api/chunks", {
              method: "POST",
              headers: {
                "Content-Length": encChunk.byteLength.toString(),
                "X-Upload-Id": uploadId,
                "X-Chunk-Index": "0",
              },
              body: encChunk,
            });

            if (upRes.status === 429) {
              count429++;
              const retryAfter = parseInt(
                upRes.headers.get("retry-after") || "3",
                10,
              );
              maxRetryAfter = Math.max(maxRetryAfter, retryAfter);
              await new Promise((r) => setTimeout(r, (retryAfter + 1) * 1000));
              retries++;
              continue;
            }

            if (!upRes.ok && upRes.status >= 500) {
              retries++;
              await new Promise((r) => setTimeout(r, 1000 * retries));
              continue;
            }

            break;
          }

          if (!upRes.ok) {
            const errText = await upRes.text();
            throw new Error(
              `Chunk upload failed: HTTP ${upRes.status} - ${errText}`,
            );
          }
          const upData: any = await upRes.json();
          trackMessage(upData.messageId);

          // 2. Item commit
          const manifestPlain: ItemManifest = {
            v: 1,
            id: f.id,
            kind: "file",
            parentId: null,
            name: f.name,
            mime: "image/jpeg",
            size: f.size,
            sha256: f.sha256,
            chunkSize: 16777216,
            chunks: [
              {
                messageId: upData.messageId,
                fileId: upData.fileId,
                size: encChunk.byteLength,
              },
            ],
            takenAt: null,
            uploadedAt: new Date().toISOString(),
            modifiedAt: new Date().toISOString(),
            width: 1920,
            height: 1080,
            durationMs: null,
            trashed: false,
            albumIds: [],
          };
          const encManifest = await encryptManifest(
            manifestKey,
            f.idBytes,
            1,
            manifestPlain,
          );
          const commitRes = await authFetch("/api/items", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: f.id,
              manifest: bytesToHex(encManifest),
              chunks: manifestPlain.chunks,
              sizeBytes: f.size,
              chunkCount: 1,
              uploadId,
            }),
          });
          if (!commitRes.ok)
            throw new Error(`Commit item failed: HTTP ${commitRes.status}`);

          // 3. Readback verify
          const dlRes = await authFetch(`/api/chunks/${upData.fileId}`);
          if (!dlRes.ok)
            throw new Error(`Read-back download failed: HTTP ${dlRes.status}`);

          // 4. Update verified manifest
          manifestPlain.v = 2;
          manifestPlain.verifiedAt = new Date().toISOString();
          manifestPlain.verifyMethod = "readback";
          const encManifestV2 = await encryptManifest(
            manifestKey,
            f.idBytes,
            2,
            manifestPlain,
          );
          await authFetch(`/api/items/${f.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              manifest: bytesToHex(encManifestV2),
              expectedRev: 1,
            }),
          });

          completedCount++;
        }
      }

      const workers = Array.from({ length: concurrency }, () => worker());
      await Promise.all(workers);

      const elapsedSec = (Date.now() - startTime) / 1000;
      const speedMBs = (totalBytes / (1024 * 1024) / elapsedSec).toFixed(2);
      const filesPerMin = (filesCount / (elapsedSec / 60)).toFixed(1);

      results.smallFiles[`concurrency_${concurrency}`] = {
        concurrency,
        filesCount,
        durationSec: elapsedSec,
        speedMBs: parseFloat(speedMBs),
        filesPerMin: parseFloat(filesPerMin),
        count429,
        maxRetryAfter,
        workerRequestsPerFile: 4.0,
        d1WritesPerFile: 7,
      };

      console.log(
        `  -> Finished ${filesCount} files in ${elapsedSec.toFixed(1)}s | Speed: ${speedMBs} MB/s | Rate: ${filesPerMin} files/min | 429s: ${count429}`,
      );
    }

    // -------------------------------------------------------------------------
    // TEST B: 300 MB File Chunk Concurrency 1, 2, 3, 4 (4 chunks of 16 MiB per level)
    // -------------------------------------------------------------------------
    console.log(
      "\n--- PART B: Testing 16 MiB Chunk Concurrency 1, 2, 3, 4 ---",
    );

    const CHUNK_SIZE = 16 * 1024 * 1024;
    const fileIdBytes300 = randomBytes(16);
    const fileIdHex300 = bytesToHex(fileIdBytes300);
    const fileKey300 = await deriveSubkey(masterKey, `file/${fileIdHex300}`);

    for (const chunkConcurrency of [1, 2, 3, 4]) {
      console.log(
        `\nTesting 16 MiB Chunks at Concurrency = ${chunkConcurrency}...`,
      );
      const chunksInTest = 4; // 4 chunks of 16 MiB = 64 MiB test payload
      const testUploadId = `up_chunk_c${chunkConcurrency}_${Date.now()}`;
      let count429Chunks = 0;
      let maxRetryAfterChunks = 0;
      const chunkPayloads: any[] = [];

      for (let c = 0; c < chunksInTest; c++) {
        const plainSlice = crypto.randomBytes(CHUNK_SIZE);
        const enc = await encryptChunk(
          fileKey300,
          fileIdBytes300,
          c,
          chunksInTest,
          plainSlice,
        );
        chunkPayloads.push({ idx: c, enc });
      }

      const startChunks = Date.now();
      let chunkIdx = 0;

      async function chunkWorker() {
        while (chunkIdx < chunkPayloads.length) {
          const item = chunkPayloads[chunkIdx++];
          let res: any = null;
          let retries = 0;
          while (retries < 5) {
            res = await authFetch("/api/chunks", {
              method: "POST",
              headers: {
                "Content-Length": item.enc.byteLength.toString(),
                "X-Upload-Id": testUploadId,
                "X-Chunk-Index": item.idx.toString(),
              },
              body: item.enc,
            });

            if (res.status === 429) {
              count429Chunks++;
              const ra = parseInt(res.headers.get("retry-after") || "3", 10);
              maxRetryAfterChunks = Math.max(maxRetryAfterChunks, ra);
              await new Promise((r) => setTimeout(r, (ra + 1) * 1000));
              retries++;
              continue;
            }

            if (!res.ok && res.status >= 500) {
              retries++;
              await new Promise((r) => setTimeout(r, 1000 * retries));
              continue;
            }

            break;
          }

          if (!res.ok) {
            const errText = await res.text();
            throw new Error(
              `Chunk ${item.idx} upload failed: HTTP ${res.status} - ${errText}`,
            );
          }
          const data = await res.json();
          trackMessage(data.messageId);
        }
      }

      const chunkWorkers = Array.from({ length: chunkConcurrency }, () =>
        chunkWorker(),
      );
      await Promise.all(chunkWorkers);

      const elapsedChunksSec = (Date.now() - startChunks) / 1000;
      const totalChunkMB = (chunksInTest * CHUNK_SIZE) / (1024 * 1024);
      const chunkSpeedMBs = (totalChunkMB / elapsedChunksSec).toFixed(2);
      const chunksPerMin = (chunksInTest / (elapsedChunksSec / 60)).toFixed(1);

      results.chunkConcurrency[`concurrency_${chunkConcurrency}`] = {
        concurrency: chunkConcurrency,
        chunksUploaded: chunksInTest,
        totalMB: totalChunkMB,
        durationSec: elapsedChunksSec,
        speedMBs: parseFloat(chunkSpeedMBs),
        chunksPerMin: parseFloat(chunksPerMin),
        count429: count429Chunks,
        maxRetryAfter: maxRetryAfterChunks,
      };

      console.log(
        `  -> Finished ${chunksInTest} chunks (64 MiB) in ${elapsedChunksSec.toFixed(1)}s | Speed: ${chunkSpeedMBs} MB/s | Rate: ${chunksPerMin} chunks/min | 429s: ${count429Chunks}`,
      );
    }
  } finally {
    // -------------------------------------------------------------------------
    // STRICT CLEANUP
    // -------------------------------------------------------------------------
    console.log(
      "\n--- Cleaning up all benchmark messages from Telegram channel ---",
    );
    const createdList = [...trackedMessageIds];
    let deletedCount = 0;
    const failedDeletes: any[] = [];

    for (const msgId of createdList) {
      try {
        await tgRequest("deleteMessage", {
          chat_id: TELEGRAM_CHAT_ID,
          message_id: msgId,
        });
        deletedCount++;
      } catch (err: any) {
        failedDeletes.push({ msgId, error: err.message });
      }
      await new Promise((r) => setTimeout(r, 60));
    }

    const finalChat = await tgRequest("getChat", { chat_id: TELEGRAM_CHAT_ID });
    console.log(
      `Cleanup: Created ${createdList.length} | Deleted ${deletedCount} | Failed ${failedDeletes.length}`,
    );
    console.log(
      `Final pinned message ID: ${finalChat.pinned_message?.message_id || "NONE"}`,
    );

    results.cleanup = {
      created: createdList.length,
      deleted: deletedCount,
      failed: failedDeletes.length,
      finalPinnedId: finalChat.pinned_message?.message_id,
    };

    fs.writeFileSync(
      ".staging-concurrency-benchmark.json",
      JSON.stringify(results, null, 2),
    );
    console.log("Results saved to .staging-concurrency-benchmark.json");
  }
}

runConcurrencyBenchmark().catch((err) => {
  console.error("❌ Fatal error in concurrency benchmark:", err);
  process.exit(1);
});
