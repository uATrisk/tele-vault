import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("Safety Fixes: Batched Cleanup, >48h Detection, and Stale Records Pruning", () => {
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

  it("DELETE /api/uploads/:id supports batched deletion with limit and remainingCount", async () => {
    const uploadId = "batch-cancel-test-1";

    // Insert 4 pending chunks directly into pending_chunks
    for (let i = 0; i < 4; i++) {
      const msgId = 1000 + i;
      mockTelegram.messages.set(msgId, {
        message_id: msgId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: -1001234567890 },
      });
      await env.DB.prepare(
        "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(uploadId, i, msgId, `file_${msgId}`, Date.now())
        .run();
    }

    // Cancel with limit = 2
    const res1 = await worker.fetch(
      new Request(`http://localhost/api/uploads/${uploadId}?limit=2`, {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as any;
    expect(body1.ok).toBe(true);
    expect(body1.deletedCount).toBe(2);
    expect(body1.remainingCount).toBe(2);

    // Cancel remaining chunks without limit (defaults to 15, which cleans remaining 2)
    const res2 = await worker.fetch(
      new Request(`http://localhost/api/uploads/${uploadId}`, {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as any;
    expect(body2.ok).toBe(true);
    expect(body2.deletedCount).toBe(2);
    expect(body2.remainingCount).toBe(0);

    // Verify all 4 were deleted from DB
    const remainingInDb = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ?",
    )
      .bind(uploadId)
      .first<{ count: number }>();
    expect(remainingInDb?.count).toBe(0);
  }, 15000);

  it("POST /api/uploads/orphans/cleanup supports limit and reports >48h chunks", async () => {
    const now = Date.now();
    const over48h = now - 50 * 3600 * 1000; // 50 hours ago

    // Insert 5 old chunks (>48h)
    for (let i = 0; i < 5; i++) {
      const msgId = 2000 + i;
      await env.DB.prepare(
        "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(`orphan-old-${i}`, 0, msgId, `file_${msgId}`, over48h)
        .run();
    }

    // Call POST /api/uploads/orphans/cleanup?limit=3 with includeRecent: true
    const res = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup?limit=3", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ includeRecent: true, limit: 3 }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.over48HoursCount).toBe(3);
    expect(Array.isArray(body.over48HoursList)).toBe(true);
    expect(body.over48HoursList.length).toBe(3);
  });

  it("POST /api/cleanup/stale-records prunes DB records for >48h pieces safely", async () => {
    const now = Date.now();
    const over48h = now - 60 * 3600 * 1000;

    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("stale-upload", 0, 99991, "f_99991", over48h)
      .run();

    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("fresh-upload", 0, 99992, "f_99992", now)
      .run();

    // Call POST /api/cleanup/stale-records with messageIds
    const res = await worker.fetch(
      new Request("http://localhost/api/cleanup/stale-records", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ messageIds: [99991] }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.prunedCount).toBe(1);

    // Verify 99991 is gone, but 99992 remains
    const row99991 = await env.DB.prepare(
      "SELECT * FROM pending_chunks WHERE message_id = ?",
    )
      .bind(99991)
      .first();
    expect(row99991).toBeNull();

    const row99992 = await env.DB.prepare(
      "SELECT * FROM pending_chunks WHERE message_id = ?",
    )
      .bind(99992)
      .first();
    expect(row99992).not.toBeNull();
  });
});
