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
});
