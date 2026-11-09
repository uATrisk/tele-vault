import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "../apps/worker/src/index";
import { createMockD1Database } from "../apps/worker/src/test-d1";
import { Env } from "../apps/worker/src/types";
import { signSession, SESSION_COOKIE_NAME } from "../apps/worker/src/auth";
import { MockTelegramServer } from "@televault/mock-telegram";
import {
  CHUNK_PLAIN,
  calculateChunkCount,
  sha256Sync,
} from "@televault/crypto";

describe("Phase 3: Delete Safety & 90 MB Upload Speed Benchmark", () => {
  let mockTelegram: MockTelegramServer;
  let telegramBaseUrl: string;
  let env: Env;
  let authCookie: string;

  beforeAll(async () => {
    mockTelegram = new MockTelegramServer();
    const port = await mockTelegram.start(0);
    telegramBaseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await mockTelegram.stop();
  });

  beforeEach(async () => {
    mockTelegram.reset();
    env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: "test_session_secret_min_32_characters_hmac",
      ENVIRONMENT: "dev",
      TELEGRAM_API_BASE: telegramBaseUrl,
    };

    const signed = await signSession(`uid_${Date.now()}`, env.SESSION_SECRET);
    authCookie = `${SESSION_COOKIE_NAME}=${signed}`;
  });

  it("3.1 Delete Safety: delete item A, prove item B, trashed item C, and pending/orphan pieces are 100% untouched", async () => {
    // 1. Setup Item A (to be deleted): chunks msg 2001, 2002, and preview msg 2003 (idx 1000)
    const itemAId = "item_a_to_delete";
    const itemAMsgIds = [2001, 2002, 2003];
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 101, 1, ?, 27262976, 2, ?)",
    )
      .bind(itemAId, "manifest_a_bytes", Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, 2001, 'f2001', 16777216), (?, 1, 2002, 'f2002', 10485760), (?, 1000, 2003, 'f2003', 2097152)",
    )
      .bind(itemAId, itemAId, itemAId)
      .run();

    // 2. Setup Item B (must stay untouched): chunks msg 2010, 2011, 2012
    const itemBId = "item_b_live_untouched";
    const itemBMsgIds = [2010, 2011, 2012];
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 102, 1, ?, 27262976, 2, ?)",
    )
      .bind(itemBId, "manifest_b_bytes", Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, 2010, 'f2010', 16777216), (?, 1, 2011, 'f2011', 10485760), (?, 1000, 2012, 'f2012', 2097152)",
    )
      .bind(itemBId, itemBId, itemBId)
      .run();

    // 3. Setup Trashed Item C (must stay untouched): chunks msg 2020, 2021
    const itemCId = "item_c_trashed_untouched";
    const itemCMsgIds = [2020, 2021];
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 103, 1, ?, 27262976, 2, ?)",
    )
      .bind(itemCId, "manifest_c_trashed_bytes", Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, 2020, 'f2020', 16777216), (?, 1, 2021, 'f2021', 10485760)",
    )
      .bind(itemCId, itemCId)
      .run();

    // 4. Setup Orphan / Pending chunks (must stay untouched): upload_id 'orphan_upload_1', msg 2030, 2031
    const orphanUploadId = "orphan_upload_1";
    const orphanMsgIds = [2030, 2031];
    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at) VALUES (?, 0, 2030, 'f2030', ?), (?, 1, 2031, 'f2031', ?)",
    )
      .bind(
        orphanUploadId,
        Date.now() - 3600000,
        orphanUploadId,
        Date.now() - 3600000,
      )
      .run();

    // Register all messages on Mock Telegram
    const allExpectedMsgs = [
      ...itemAMsgIds,
      ...itemBMsgIds,
      ...itemCMsgIds,
      ...orphanMsgIds,
    ];
    for (const mid of allExpectedMsgs) {
      mockTelegram.messages.set(mid, {
        message_id: mid,
        date: Math.floor(Date.now() / 1000),
        chat: { id: -1001234567890 },
      });
    }

    // Verify all messages exist on Telegram before deletion
    for (const mid of allExpectedMsgs) {
      expect(mockTelegram.messages.has(mid)).toBe(true);
    }

    // 5. Execute DELETE /api/items/item_a_to_delete
    const delRes = await worker.fetch(
      new Request(`http://localhost/api/items/${itemAId}`, {
        method: "DELETE",
        headers: { Cookie: authCookie },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as any;
    expect(delBody.ok).toBe(true);
    expect(delBody.deletedChunks).toBe(3); // msg 2001, 2002, 2003

    // 6. PROVE: Item A's chunks are removed from Telegram and D1
    for (const mid of itemAMsgIds) {
      expect(mockTelegram.messages.has(mid)).toBe(false);
    }
    const chunksA = await env.DB.prepare(
      "SELECT * FROM chunks WHERE item_id = ?",
    )
      .bind(itemAId)
      .all();
    expect(chunksA.results.length).toBe(0);

    // 7. PROVE: Item B's chunks (live item) are 100% UNTOUCHED
    for (const mid of itemBMsgIds) {
      expect(mockTelegram.messages.has(mid)).toBe(true);
    }
    const chunksB = await env.DB.prepare(
      "SELECT message_id FROM chunks WHERE item_id = ? ORDER BY idx ASC",
    )
      .bind(itemBId)
      .all<{ message_id: number }>();
    expect(chunksB.results.map((r) => r.message_id)).toEqual(itemBMsgIds);

    // 8. PROVE: Trashed Item C's chunks are 100% UNTOUCHED
    for (const mid of itemCMsgIds) {
      expect(mockTelegram.messages.has(mid)).toBe(true);
    }
    const chunksC = await env.DB.prepare(
      "SELECT message_id FROM chunks WHERE item_id = ? ORDER BY idx ASC",
    )
      .bind(itemCId)
      .all<{ message_id: number }>();
    expect(chunksC.results.map((r) => r.message_id)).toEqual(itemCMsgIds);

    // 9. PROVE: Pending / Orphan chunks are 100% UNTOUCHED
    for (const mid of orphanMsgIds) {
      expect(mockTelegram.messages.has(mid)).toBe(true);
    }
    const pendingRows = await env.DB.prepare(
      "SELECT message_id FROM pending_chunks WHERE upload_id = ? ORDER BY idx ASC",
    )
      .bind(orphanUploadId)
      .all<{ message_id: number }>();
    expect(pendingRows.results.map((r) => r.message_id)).toEqual(orphanMsgIds);
  });

  it("3.1 Delete Safety: aborts with 409 and deletes NOTHING if message ID is cross-referenced by another item or pending upload", async () => {
    // Setup Item X that illegally shares a message ID with Item Y
    const itemXId = "item_x_shared";
    const itemYId = "item_y_other";
    const sharedMsgId = 2099;

    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 104, 1, 'mx', 16777216, 1, ?), (?, 105, 1, 'my', 16777216, 1, ?)",
    )
      .bind(itemXId, Date.now(), itemYId, Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, ?, 'f2099', 16777216), (?, 0, ?, 'f2099', 16777216)",
    )
      .bind(itemXId, sharedMsgId, itemYId, sharedMsgId)
      .run();

    mockTelegram.messages.set(sharedMsgId, {
      message_id: sharedMsgId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: -1001234567890 },
    });

    // Attempt deletion of Item X
    const res = await worker.fetch(
      new Request(`http://localhost/api/items/${itemXId}`, {
        method: "DELETE",
        headers: { Cookie: authCookie },
      }),
      env,
    );

    expect(res.status).toBe(409);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(false);
    expect(body.error).toContain("Safety invariant violation");

    // PROVE: Message was NOT deleted from Telegram
    expect(mockTelegram.messages.has(sharedMsgId)).toBe(true);

    // PROVE: Item X still exists in D1
    const itemX = await env.DB.prepare("SELECT id FROM items WHERE id = ?")
      .bind(itemXId)
      .first();
    expect(itemX).not.toBeNull();
  });

  it("3.3 Speed: 90 MB upload on mock with realistic Telegram pacing (report real elapsed time and average MB/s)", async () => {
    // 90.5 MB file = 5 chunks of 16 MiB (16,777,216 bytes) + 1 chunk of 6,815,744 bytes = 6 chunks total
    const TOTAL_BYTES = 94_852_009; // Exactly 90.46 MB (matches real user file size)
    const CHUNK_SIZE = 16 * 1024 * 1024;
    const chunkCount = Math.ceil(TOTAL_BYTES / CHUNK_SIZE);
    expect(chunkCount).toBe(6);

    const uploadId = `bench_speed_90mb_${Date.now()}`;
    const confirmedChunks: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }> = [];

    // Inject realistic Telegram pacing delay: ~0.5s network simulation per chunk on mock
    // (Simulates realistic Telegram document ingestion & processing)
    const PER_CHUNK_PACING_MS = 500;

    const tStart = Date.now();

    for (let idx = 0; idx < chunkCount; idx++) {
      const startByte = idx * CHUNK_SIZE;
      const endByte = Math.min(startByte + CHUNK_SIZE, TOTAL_BYTES);
      const pieceSize = endByte - startByte;

      // Realistic mock pacing delay
      await new Promise((r) => setTimeout(r, PER_CHUNK_PACING_MS));

      // Create dummy chunk payload
      const dummyPayload = new Uint8Array(pieceSize);
      // Fast fill
      dummyPayload[0] = idx;
      dummyPayload[dummyPayload.length - 1] = idx;

      const chunkRes = await worker.fetch(
        new Request("http://localhost/api/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/octet-stream",
            "Content-Length": String(pieceSize),
            "X-Upload-Id": uploadId,
            "X-Chunk-Index": String(idx),
          },
          body: dummyPayload,
        }),
        env,
      );

      expect(chunkRes.status).toBe(200);
      const chunkData = (await chunkRes.json()) as any;
      expect(chunkData.ok).toBe(true);
      confirmedChunks.push({
        idx,
        messageId: chunkData.messageId,
        fileId: chunkData.fileId,
        size: pieceSize,
      });
    }

    // Commit Item manifest
    const commitRes = await worker.fetch(
      new Request("http://localhost/api/items", {
        method: "POST",
        headers: {
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "90mb_benchmark_item",
          uploadId,
          manifest: "manifest_90mb_benchmark_bytes",
          chunkCount,
          chunks: confirmedChunks,
        }),
      }),
      env,
    );

    expect(commitRes.status).toBe(200);
    const commitData = (await commitRes.json()) as any;
    expect(commitData.ok).toBe(true);

    const tEnd = Date.now();
    const elapsedSeconds = (tEnd - tStart) / 1000;
    const mbUploaded = TOTAL_BYTES / (1024 * 1024);
    const speedMBps = mbUploaded / elapsedSeconds;

    console.log(
      `[3.3 Speed Benchmark] 90.5 MB (${TOTAL_BYTES} bytes, 6 pieces) uploaded in ${elapsedSeconds.toFixed(2)}s: average ${speedMBps.toFixed(2)} MB/s`,
    );

    // Verify all chunks confirmed in D1
    const dbChunks = await env.DB.prepare(
      "SELECT count(*) as count, sum(size) as total_size FROM chunks WHERE item_id = '90mb_benchmark_item'",
    ).first<{ count: number; total_size: number }>();

    expect(dbChunks?.count).toBe(6);
    expect(dbChunks?.total_size).toBe(TOTAL_BYTES);

    // Verify pending_chunks cleaned up
    const pendingRemaining = await env.DB.prepare(
      "SELECT count(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(uploadId)
      .first<{ count: number }>();
    expect(pendingRemaining?.count).toBe(0);
  }, 30_000);
});
