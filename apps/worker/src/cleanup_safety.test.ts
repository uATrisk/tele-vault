import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("PART D: Cleanup Safety — No Automatic Deletion & 36-Hour Rule", () => {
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

  it("1. Cron deletes NOTHING: only counts leftovers and stores stats in meta", async () => {
    const fortyHoursAgo = Date.now() - 40 * 3600 * 1000;
    const sixtyHoursAgo = Date.now() - 60 * 3600 * 1000;

    // Insert pending chunks that are older than 36h
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at) 
       VALUES ('up-old-1', 0, 801, 'fid-801', ?, 1024, ?),
              ('up-old-2', 0, 802, 'fid-802', ?, 2048, ?)`,
    )
      .bind(fortyHoursAgo, fortyHoursAgo, sixtyHoursAgo, sixtyHoursAgo)
      .run();

    mockTelegram.messages.set(801, { message_id: 801, text: "leftover-1" });
    mockTelegram.messages.set(802, { message_id: 802, text: "leftover-2" });

    // Execute scheduled cron handler
    const scheduledEvent = {
      cron: "0 3 * * *",
      scheduledTime: Date.now(),
      type: "cron",
    } as any;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as any;

    await worker.scheduled(scheduledEvent, env, ctx);

    // CRITICAL: Telegram messages MUST STILL EXIST (cron deletes nothing!)
    expect(mockTelegram.messages.has(801)).toBe(true);
    expect(mockTelegram.messages.has(802)).toBe(true);

    // CRITICAL: D1 pending_chunks rows MUST STILL EXIST
    const pendingCount = await env.DB.prepare("SELECT count(*) as c FROM pending_chunks").first<{ c: number }>();
    expect(pendingCount?.c).toBe(2);

    // Meta table records the counted leftovers
    const countRow = await env.DB.prepare("SELECT value FROM meta WHERE key = 'leftover_chunks_count'").first<{ value: string }>();
    expect(countRow?.value).toBe("2");

    const bytesRow = await env.DB.prepare("SELECT value FROM meta WHERE key = 'leftover_chunks_bytes'").first<{ value: string }>();
    expect(bytesRow?.value).toBe("3072");

    const countedAtRow = await env.DB.prepare("SELECT value FROM meta WHERE key = 'leftover_last_counted_at'").first<{ value: string }>();
    expect(countedAtRow?.value).toBeDefined();
  });

  it("2. GET /api/uploads/orphans excludes recent heartbeats (<36h) by default, includes with includePaused36h", async () => {
    const twoHoursAgo = Date.now() - 2 * 3600 * 1000;
    const fortyHoursAgo = Date.now() - 40 * 3600 * 1000;

    // Upload A: paused 2 hours ago (heartbeat in last 36h)
    // Upload B: abandoned 40 hours ago (no heartbeat in last 36h)
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name) 
       VALUES ('up-paused-recent', 0, 901, 'fid-901', ?, 5000, ?, 'recent.mp4'),
              ('up-abandoned-old', 0, 902, 'fid-902', ?, 8000, ?, 'old.mp4')`,
    )
      .bind(twoHoursAgo, twoHoursAgo, fortyHoursAgo, fortyHoursAgo)
      .run();

    // 1. Default request: excludes upload active in last 36 hours
    const defaultRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(defaultRes.status).toBe(200);
    const defaultData = await defaultRes.json() as any;
    expect(defaultData.ok).toBe(true);
    expect(defaultData.orphanCount).toBe(1); // Only old.mp4
    expect(defaultData.orphans).toHaveLength(1);
    expect(defaultData.orphans[0].fileName).toBe("old.mp4");

    // 2. Request with includePaused36h=true: includes both
    const includeRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans?includePaused36h=true", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(includeRes.status).toBe(200);
    const includeData = await includeRes.json() as any;
    expect(includeData.ok).toBe(true);
    expect(includeData.orphanCount).toBe(2);
    const fileNames = includeData.orphans.map((o: any) => o.fileName);
    expect(fileNames).toContain("recent.mp4");
    expect(fileNames).toContain("old.mp4");
  });

  it("3. Manual cleanup respects 36-hour rule and includePaused36h option", async () => {
    const twoHoursAgo = Date.now() - 2 * 3600 * 1000;
    const fortyHoursAgo = Date.now() - 40 * 3600 * 1000;

    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at) 
       VALUES ('up-active', 0, 911, 'fid-911', ?, 1024, ?),
              ('up-stale', 0, 912, 'fid-912', ?, 2048, ?)`,
    )
      .bind(twoHoursAgo, twoHoursAgo, fortyHoursAgo, fortyHoursAgo)
      .run();

    mockTelegram.messages.set(911, { message_id: 911, text: "active-upload" });
    mockTelegram.messages.set(912, { message_id: 912, text: "stale-upload" });

    // Cleanup without includePaused36h: deletes ONLY stale (>36h), protects active (<36h)
    const res1 = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ includePaused36h: false }),
      }),
      env,
    );
    expect(res1.status).toBe(200);
    const data1 = await res1.json() as any;
    expect(data1.ok).toBe(true);
    expect(data1.deletedCount).toBe(1); // Only stale

    // Active upload chunk (911) is STILL in Telegram and D1!
    expect(mockTelegram.messages.has(911)).toBe(true);
    // Stale upload chunk (912) was deleted from Telegram
    expect(mockTelegram.messages.has(912)).toBe(false);

    // Now cleanup with includePaused36h: true: deletes active upload too
    const res2 = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: { Host: "localhost", Cookie: authCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ includePaused36h: true }),
      }),
      env,
    );
    expect(res2.status).toBe(200);
    const data2 = await res2.json() as any;
    expect(data2.ok).toBe(true);
    expect(data2.deletedCount).toBe(1);

    expect(mockTelegram.messages.has(911)).toBe(false);
  });
});
