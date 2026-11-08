import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("PART B SAFETY & VERIFICATION: Folder Delete from Trash", () => {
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

  it("1. Permanently deleting files purges chunks from Telegram and D1 rows", async () => {
    // Insert item and 2 chunks into D1
    const itemId = "file-photos-01";
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 1, 1, 'hexmanifest', 2048, 2, ?)",
    )
      .bind(itemId, Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, 501, 'fid-501', 1024), (?, 1, 502, 'fid-502', 1024)",
    )
      .bind(itemId, itemId)
      .run();

    await env.DB.prepare(
      "INSERT INTO thumbs (item_id, bytes, thumb_blob) VALUES (?, '', X'010203')",
    )
      .bind(itemId)
      .run();

    // Add messages to mock Telegram
    mockTelegram.messages.set(501, { message_id: 501, text: "chunk0" });
    mockTelegram.messages.set(502, { message_id: 502, text: "chunk1" });

    // Call DELETE /api/items/:id
    const res = await worker.fetch(
      new Request(`http://localhost/api/items/${itemId}`, {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.deletedChunks).toBe(2);
    expect(data.failedMessages).toEqual([]);

    // Verify Telegram messages were deleted
    expect(mockTelegram.messages.has(501)).toBe(false);
    expect(mockTelegram.messages.has(502)).toBe(false);

    // Verify D1 items, chunks, and thumbs are deleted
    const itemRow = await env.DB.prepare("SELECT * FROM items WHERE id = ?")
      .bind(itemId)
      .first();
    expect(itemRow).toBeNull();
    const chunkCount = await env.DB.prepare(
      "SELECT count(*) as c FROM chunks WHERE item_id = ?",
    )
      .bind(itemId)
      .first<{ c: number }>();
    expect(chunkCount?.c).toBe(0);
    const thumbCount = await env.DB.prepare(
      "SELECT count(*) as c FROM thumbs WHERE item_id = ?",
    )
      .bind(itemId)
      .first<{ c: number }>();
    expect(thumbCount?.c).toBe(0);

    // Verify tombstone was recorded
    const tombRow = await env.DB.prepare(
      "SELECT * FROM tombstones WHERE id = ?",
    )
      .bind(itemId)
      .first();
    expect(tombRow).not.toBeNull();
  });

  it("2. Safety Invariant: Never deletes pinned message 255 or snapshot message", async () => {
    // Record snapshot message ID in meta table
    const snapshotMsgId = 777;
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_msg_id', ?)",
    )
      .bind(String(snapshotMsgId))
      .run();

    const itemId = "file-safety-test";
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 2, 1, 'hexmanifest', 1024, 3, ?)",
    )
      .bind(itemId, Date.now())
      .run();

    // Chunks include regular chunk (503), message 255, and snapshotMsgId (777)
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, 503, 'fid-503', 1024), (?, 1, 255, 'fid-255', 1024), (?, 2, 777, 'fid-777', 1024)",
    )
      .bind(itemId, itemId, itemId)
      .run();

    mockTelegram.messages.set(503, { message_id: 503, text: "regular-chunk" });
    mockTelegram.messages.set(255, {
      message_id: 255,
      text: "pinned-root-message-255",
    });
    mockTelegram.messages.set(777, {
      message_id: 777,
      text: "pinned-snapshot-head-777",
    });

    // Call DELETE /api/items/:id
    const res = await worker.fetch(
      new Request(`http://localhost/api/items/${itemId}`, {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);

    // Regular chunk was deleted
    expect(mockTelegram.messages.has(503)).toBe(false);

    // Critical safety: Message 255 and snapshot message 777 MUST STILL EXIST!
    expect(mockTelegram.messages.has(255)).toBe(true);
    expect(mockTelegram.messages.has(777)).toBe(true);
  });

  it("3. Reports failed Telegram deletes without pretending success", async () => {
    const itemId = "file-failed-tg-delete";
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, 3, 1, 'hexmanifest', 1024, 2, ?)",
    )
      .bind(itemId, Date.now())
      .run();

    // Chunk 504 exists, chunk 9999 does not exist in mock Telegram (will fail delete)
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, 504, 'fid-504', 1024), (?, 1, 9999, 'fid-9999', 1024)",
    )
      .bind(itemId, itemId)
      .run();

    mockTelegram.messages.set(504, { message_id: 504, text: "ok-chunk" });

    const res = await worker.fetch(
      new Request(`http://localhost/api/items/${itemId}`, {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.deletedChunks).toBe(1);
    expect(data.failedMessages.length).toBe(1);
    expect(data.failedMessages[0].messageId).toBe(9999);
    expect(data.failedMessages[0].error).toContain("deleteMessage failed");
  });

  it("4. POST /api/messages/delete allows retrying Telegram message deletion safely", async () => {
    mockTelegram.messages.set(601, { message_id: 601, text: "retry-me" });
    mockTelegram.messages.set(255, {
      message_id: 255,
      text: "never-touch-255",
    });

    const res = await worker.fetch(
      new Request("http://localhost/api/messages/delete", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ messageIds: [601, 255] }),
      }),
      env,
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.results).toEqual([
      { messageId: 601, ok: true },
      { messageId: 255, ok: false, error: "Protected system message" },
    ]);
    expect(mockTelegram.messages.has(601)).toBe(false);
    expect(mockTelegram.messages.has(255)).toBe(true);
  });
});
