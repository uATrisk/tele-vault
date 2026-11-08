import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("SAFETY: Protect Paused & Waiting Uploads from Orphan Cleanup (Part A)", () => {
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

  it("1. A paused upload, older than 1 hour, is NOT deleted, and resume still works after cleanup", async () => {
    const pausedUploadId = "paused-video-upload-123";
    const now = Date.now();
    const twoHoursAgo = now - 2 * 3600 * 1000;

    // Insert chunk 0 for paused upload (created 2 hours ago)
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        pausedUploadId,
        0,
        1001,
        "file-1001",
        twoHoursAgo,
        1024 * 1024,
        twoHoursAgo,
        "vacation.mp4",
      )
      .run();
    mockTelegram.messages.set(1001, { message_id: 1001, text: "chunk0-data" });

    // Client sends keepalive because it is paused
    const keepaliveRes = await worker.fetch(
      new Request("http://localhost/api/uploads/keepalive", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ uploadIds: [pausedUploadId] }),
      }),
      env,
    );
    expect(keepaliveRes.status).toBe(200);
    const keepaliveData = (await keepaliveRes.json()) as any;
    expect(keepaliveData.ok).toBe(true);
    expect(keepaliveData.count).toBe(1);

    // Verify last_seen_at was updated to ~now
    const row = await env.DB.prepare(
      "SELECT last_seen_at FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(pausedUploadId)
      .first<{ last_seen_at: number }>();
    expect(row?.last_seen_at).toBeGreaterThan(now - 5000);

    // Run orphan scan
    const scanRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    const scanData = (await scanRes.json()) as any;
    expect(scanData.ok).toBe(true);
    // Because last_seen_at is fresh, it is NOT detected as an orphan!
    expect(scanData.orphanCount).toBe(0);

    // Execute cleanup
    const cleanRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie },
        body: JSON.stringify({ excludeUploadIds: [pausedUploadId] }),
      }),
      env,
    );
    const cleanData = (await cleanRes.json()) as any;
    expect(cleanData.ok).toBe(true);
    expect(cleanData.deletedCount).toBe(0);

    // Paused chunk in Telegram and pending_chunks MUST still be intact!
    expect(mockTelegram.messages.has(1001)).toBe(true);
    const checkPending = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(pausedUploadId)
      .first<{ count: number }>();
    expect(checkPending?.count).toBe(1);

    // Prove RESUME works: upload chunk 1 and commit item
    const chunk1Data = new Uint8Array([10, 20, 30, 40]);
    const upRes = await worker.fetch(
      new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/octet-stream",
          "Content-Length": chunk1Data.length.toString(),
          "X-Upload-Id": pausedUploadId,
          "X-Chunk-Index": "1",
          "X-File-Name": "vacation.mp4",
        },
        body: chunk1Data,
      }),
      env,
    );
    expect(upRes.status).toBe(200);
    const upData = (await upRes.json()) as any;

    // Commit item with both chunks
    const commitRes = await worker.fetch(
      new Request("http://localhost/api/items", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "item-paused-resumed-ok",
          manifest: "mock-encrypted-manifest",
          uploadId: pausedUploadId,
          chunks: [
            { idx: 0, messageId: 1001, fileId: "file-1001", size: 1024 * 1024 },
            {
              idx: 1,
              messageId: upData.messageId,
              fileId: upData.fileId,
              size: chunk1Data.length,
            },
          ],
        }),
      }),
      env,
    );
    expect(commitRes.status).toBe(200);
    const commitData = (await commitRes.json()) as any;
    expect(commitData.ok).toBe(true);

    // Confirm item chunks exist in chunks table
    const itemChunks = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM chunks WHERE item_id = ?",
    )
      .bind("item-paused-resumed-ok")
      .first<{ count: number }>();
    expect(itemChunks?.count).toBe(2);
  });

  it("2. An upload waiting for the daily reset is NOT deleted", async () => {
    const waitingUploadId = "waiting-daily-reset-upload";
    const now = Date.now();
    const threeHoursAgo = now - 3 * 3600 * 1000;

    // Insert 2 chunks uploaded before daily limit was reached
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        waitingUploadId,
        0,
        2001,
        "file-2001",
        threeHoursAgo,
        2048,
        threeHoursAgo,
        "big_archive.zip",
        waitingUploadId,
        1,
        2002,
        "file-2002",
        threeHoursAgo,
        2048,
        threeHoursAgo,
        "big_archive.zip",
      )
      .run();
    mockTelegram.messages.set(2001, { message_id: 2001, text: "chunk0" });
    mockTelegram.messages.set(2002, { message_id: 2002, text: "chunk1" });

    // Client passes waiting upload in exclude list and periodic keepalive
    const scanRes = await worker.fetch(
      new Request(
        `http://localhost/api/uploads/orphans?exclude=${waitingUploadId}`,
        {
          headers: { Host: "localhost", Cookie: authCookie },
        },
      ),
      env,
    );
    const scanData = (await scanRes.json()) as any;
    expect(scanData.orphanCount).toBe(0);

    // Cleanup with exclusion
    const cleanRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie },
        body: JSON.stringify({ excludeUploadIds: [waitingUploadId] }),
      }),
      env,
    );
    const cleanData = (await cleanRes.json()) as any;
    expect(cleanData.deletedCount).toBe(0);

    // Messages and rows remain 100% intact
    expect(mockTelegram.messages.has(2001)).toBe(true);
    expect(mockTelegram.messages.has(2002)).toBe(true);
    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(waitingUploadId)
      .first<{ count: number }>();
    expect(remaining?.count).toBe(2);
  });

  it("3. A truly abandoned upload IS deleted with file details listed", async () => {
    const abandonedUploadId = "abandoned-crashed-upload";
    const now = Date.now();
    const fortyHoursAgo = now - 40 * 3600 * 1000;

    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        abandonedUploadId,
        0,
        3001,
        "file-3001",
        fortyHoursAgo,
        16384,
        fortyHoursAgo,
        "abandoned_doc.pdf",
        abandonedUploadId,
        1,
        3002,
        "file-3002",
        fortyHoursAgo,
        16384,
        fortyHoursAgo,
        "abandoned_doc.pdf",
      )
      .run();
    mockTelegram.messages.set(3001, { message_id: 3001, text: "abandoned0" });
    mockTelegram.messages.set(3002, { message_id: 3002, text: "abandoned1" });

    // Scan should list this abandoned upload with file name, count, and size
    const scanRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    const scanData = (await scanRes.json()) as any;
    expect(scanData.ok).toBe(true);
    expect(scanData.orphanCount).toBe(2);
    expect(scanData.orphanSizeBytes).toBe(32768);
    expect(scanData.orphans.length).toBe(1);
    expect(scanData.orphans[0].fileName).toBe("abandoned_doc.pdf");
    expect(scanData.orphans[0].chunkCount).toBe(2);
    expect(scanData.orphans[0].sizeBytes).toBe(32768);

    // Execute cleanup
    const cleanRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie },
        body: JSON.stringify({ excludeUploadIds: [] }),
      }),
      env,
    );
    const cleanData = (await cleanRes.json()) as any;
    expect(cleanData.ok).toBe(true);
    expect(cleanData.deletedCount).toBe(2);
    expect(cleanData.deletedBytes).toBe(32768);

    // Verified deleted from Telegram
    expect(mockTelegram.messages.has(3001)).toBe(false);
    expect(mockTelegram.messages.has(3002)).toBe(false);

    // Verified removed from pending_chunks
    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(abandonedUploadId)
      .first<{ count: number }>();
    expect(remaining?.count).toBe(0);
  });

  it("4. Committed items and pinned message 255 are NEVER touched", async () => {
    // Pinned snapshot message 255
    mockTelegram.messages.set(255, {
      message_id: 255,
      text: "pinned-snapshot",
    });

    // Committed item in chunks table
    const committedItemId = "committed-safe-photo";
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(committedItemId, 0, 4001, "file-4001", 50000)
      .run();
    mockTelegram.messages.set(4001, {
      message_id: 4001,
      text: "committed-photo-data",
    });

    // Even if a stray row with message_id 4001 or 255 were in pending_chunks
    const now = Date.now();
    const oldTime = now - 5 * 3600 * 1000;
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        "stray-committed",
        0,
        4001,
        "file-4001",
        oldTime,
        50000,
        oldTime,
        "photo.jpg",
        "stray-pinned",
        0,
        255,
        "file-255",
        oldTime,
        1024,
        oldTime,
        "snapshot",
      )
      .run();

    // Run cleanup
    const cleanRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    const cleanData = (await cleanRes.json()) as any;
    expect(cleanData.ok).toBe(true);

    // Pinned message 255 MUST be intact
    expect(mockTelegram.messages.has(255)).toBe(true);

    // Committed message 4001 MUST be intact
    expect(mockTelegram.messages.has(4001)).toBe(true);
  });
});
