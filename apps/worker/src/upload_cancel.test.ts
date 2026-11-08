import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("DATA-01: Cancel Upload Endpoint (DELETE /api/uploads/:uploadId)", () => {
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

  it("deletes partial chunks from Telegram and removes them from pending_chunks on cancellation", async () => {
    const uploadId = "test-upload-cancel-abc123";
    const chunkData = new Uint8Array([1, 2, 3, 4, 5]);

    // 1. Upload chunk 0
    const res0 = await worker.fetch(
      new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/octet-stream",
          "Content-Length": chunkData.length.toString(),
          "X-Upload-Id": uploadId,
          "X-Chunk-Index": "0",
        },
        body: chunkData,
      }),
      env,
    );
    expect(res0.status).toBe(200);
    const data0 = (await res0.json()) as any;
    expect(data0.ok).toBe(true);
    expect(data0.messageId).toBeGreaterThan(0);

    // 2. Upload chunk 1
    const res1 = await worker.fetch(
      new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/octet-stream",
          "Content-Length": chunkData.length.toString(),
          "X-Upload-Id": uploadId,
          "X-Chunk-Index": "1",
        },
        body: chunkData,
      }),
      env,
    );
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as any;
    expect(data1.ok).toBe(true);
    expect(data1.messageId).toBeGreaterThan(0);

    // Verify 2 rows in pending_chunks
    const pendingBefore = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(uploadId)
      .first<{ count: number }>();
    expect(pendingBefore?.count).toBe(2);

    // Verify mock telegram has these messages
    expect(mockTelegram.messages.has(data0.messageId)).toBe(true);
    expect(mockTelegram.messages.has(data1.messageId)).toBe(true);

    // 3. Cancel upload
    const cancelRes = await worker.fetch(
      new Request(`http://localhost/api/uploads/${uploadId}`, {
        method: "DELETE",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
        },
      }),
      env,
    );

    expect(cancelRes.status).toBe(200);
    const cancelData = (await cancelRes.json()) as any;
    expect(cancelData.ok).toBe(true);
    expect(cancelData.deletedCount).toBe(2);

    // 4. Verify pending_chunks is empty for this uploadId
    const pendingAfter = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(uploadId)
      .first<{ count: number }>();
    expect(pendingAfter?.count).toBe(0);

    // 5. Verify no item was committed in items table
    const itemsCount = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM items",
    ).first<{ count: number }>();
    expect(itemsCount?.count).toBe(0);

    // 6. Verify chunks were deleted from mock Telegram
    expect(mockTelegram.messages.has(data0.messageId)).toBe(false);
    expect(mockTelegram.messages.has(data1.messageId)).toBe(false);
  });

  it("validates uploadId format and rejects invalid inputs with 400", async () => {
    const invalidId = "toolong_".repeat(20);
    const res = await worker.fetch(
      new Request(
        `http://localhost/api/uploads/${encodeURIComponent(invalidId)}`,
        {
          method: "DELETE",
          headers: {
            Host: "localhost",
            Cookie: authCookie,
          },
        },
      ),
      env,
    );
    expect(res.status).toBe(400);
  });

  it("deletes both main chunks and preview chunks (_prev) on upload cancellation", async () => {
    const uploadId = "upload-with-previews-123";
    const prevUploadId = `${uploadId}_prev`;
    const chunkData = new Uint8Array([10, 20, 30]);

    // 1. Upload main chunk
    const resMain = await worker.fetch(
      new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/octet-stream",
          "Content-Length": chunkData.length.toString(),
          "X-Upload-Id": uploadId,
          "X-Chunk-Index": "0",
        },
        body: chunkData,
      }),
      env,
    );
    const dataMain = (await resMain.json()) as any;

    // 2. Upload preview chunk
    const resPrev = await worker.fetch(
      new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/octet-stream",
          "Content-Length": chunkData.length.toString(),
          "X-Upload-Id": prevUploadId,
          "X-Chunk-Index": "1000",
        },
        body: chunkData,
      }),
      env,
    );
    const dataPrev = (await resPrev.json()) as any;

    expect(mockTelegram.messages.has(dataMain.messageId)).toBe(true);
    expect(mockTelegram.messages.has(dataPrev.messageId)).toBe(true);

    // Cancel upload
    const cancelRes = await worker.fetch(
      new Request(`http://localhost/api/uploads/${uploadId}`, {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    const cancelData = (await cancelRes.json()) as any;
    expect(cancelData.ok).toBe(true);
    expect(cancelData.deletedCount).toBe(2);

    // Both main and preview messages deleted from Telegram
    expect(mockTelegram.messages.has(dataMain.messageId)).toBe(false);
    expect(mockTelegram.messages.has(dataPrev.messageId)).toBe(false);

    // Both removed from pending_chunks
    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ? OR upload_id = ?",
    )
      .bind(uploadId, prevUploadId)
      .first<{ count: number }>();
    expect(remaining?.count).toBe(0);
  });

  it("orphan cleanup: ignores uploads < 1h old, leaves committed items untouched, and cleans orphans > 1h old", async () => {
    const activeUploadId = "active-recent-upload";
    const crashUploadId = "crashed-old-upload";
    const committedItemId = "item-committed-safe";

    // 1. Create a committed item chunk in chunks table
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(committedItemId, 0, 7777, "file-7777", 1024)
      .run();
    mockTelegram.messages.set(7777, {
      message_id: 7777,
      text: "committed-data",
    });

    // 2. Insert active recent chunk (< 1 hour old)
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(activeUploadId, 0, 8888, "file-8888", now - 10 * 60 * 1000, 5000)
      .run();
    mockTelegram.messages.set(8888, { message_id: 8888, text: "active-data" });

    // 3. Insert crashed orphan chunk (> 36 hours old, e.g. 40 hours old)
    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(crashUploadId, 0, 9999, "file-9999", now - 40 * 3600 * 1000, 16000)
      .run();
    mockTelegram.messages.set(9999, { message_id: 9999, text: "orphan-data" });

    // 4. Test GET /api/uploads/orphans
    const getRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as any;
    expect(getData.ok).toBe(true);
    // Should find exactly the 1 orphan (> 36 hours old) and NOT the recent active one
    expect(getData.orphanCount).toBe(1);
    expect(getData.orphanSizeBytes).toBe(16000);

    // 5. Test POST /api/uploads/orphans/cleanup
    const postRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(postRes.status).toBe(200);
    const postData = (await postRes.json()) as any;
    expect(postData.ok).toBe(true);
    expect(postData.deletedCount).toBe(1);
    expect(postData.deletedBytes).toBe(16000);

    // Verify orphan message 9999 was deleted from Telegram
    expect(mockTelegram.messages.has(9999)).toBe(false);

    // Verify active message 8888 was NOT deleted from Telegram
    expect(mockTelegram.messages.has(8888)).toBe(true);

    // Verify committed item message 7777 was NEVER touched
    expect(mockTelegram.messages.has(7777)).toBe(true);

    // Verify active upload still exists in pending_chunks
    const activeCheck = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(activeUploadId)
      .first<{ count: number }>();
    expect(activeCheck?.count).toBe(1);
  });
});
