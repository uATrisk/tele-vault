import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("PART D & E: Cleanup Safety, 6-Hour Timing, 48-Hour Telegram Limit & Schema Consistency", () => {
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

  afterEach(() => {
    vi.useRealTimers();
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

  it("1. Cron (every 3h) automatically deletes abandoned leftovers at 40h-48h, keeps <40h, protects active/paused <6h heartbeats, and preserves >48h", async () => {
    const baseTime = 1700000000000;
    vi.useFakeTimers();
    vi.setSystemTime(baseTime);

    // Case A: active/paused with recent heartbeat 2 hours ago (<6h) -> NEVER deleted, even if started 44h ago!
    const fortyFourHoursAgo = baseTime - 44 * 3600 * 1000;
    const twoHoursAgo = baseTime - 2 * 3600 * 1000;

    // Case B: abandoned 10 hours ago (>6h), but oldest chunk created 10 hours ago (<40h) -> NOT deleted yet by cron
    const tenHoursAgo = baseTime - 10 * 3600 * 1000;

    // Case C: abandoned 10 hours ago (>6h), oldest chunk created 42 hours ago (>=40h, <48h) -> AUTOMATICALLY DELETED by cron!
    const fortyTwoHoursAgo = baseTime - 42 * 3600 * 1000;

    // Case D: abandoned 50 hours ago (>48h) -> CANNOT be deleted by Telegram, row preserved, marked unremovable
    const fiftyHoursAgo = baseTime - 50 * 3600 * 1000;

    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at) 
       VALUES ('up-active-heartbeat', 0, 801, 'fid-801', ?, 1024, ?),
              ('up-abandoned-10h', 0, 802, 'fid-802', ?, 2048, ?),
              ('up-eligible-42h', 0, 803, 'fid-803', ?, 4096, ?),
              ('up-ancient-50h', 0, 804, 'fid-804', ?, 8192, ?),
              ('up-committed', 0, 805, 'fid-805', ?, 16384, ?)`,
    )
      .bind(
        fortyFourHoursAgo,
        twoHoursAgo,
        tenHoursAgo,
        tenHoursAgo,
        fortyTwoHoursAgo,
        tenHoursAgo,
        fiftyHoursAgo,
        fiftyHoursAgo,
        fortyTwoHoursAgo,
        tenHoursAgo,
      )
      .run();

    // Mark 805 as committed in chunks table
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES ('item-committed', 0, 805, 'fid-805', 16384)",
    ).run();

    mockTelegram.messages.set(801, {
      message_id: 801,
      text: "active-heartbeat",
    });
    mockTelegram.messages.set(802, { message_id: 802, text: "abandoned-10h" });
    mockTelegram.messages.set(803, { message_id: 803, text: "eligible-42h" });
    mockTelegram.messages.set(804, { message_id: 804, text: "ancient-50h" });
    mockTelegram.messages.set(805, { message_id: 805, text: "committed" });

    // Execute scheduled cron handler (every 3 hours)
    const scheduledEvent = {
      cron: "0 */3 * * *",
      scheduledTime: baseTime,
      type: "cron",
    } as any;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as any;

    await worker.scheduled(scheduledEvent, env, ctx);

    // Rule 1: Upload with recent heartbeat (<6h) is NEVER deleted
    expect(mockTelegram.messages.has(801)).toBe(true);

    // Rule 2: Upload abandoned <40h ago is NOT deleted yet
    expect(mockTelegram.messages.has(802)).toBe(true);

    // Rule 3: Upload abandoned >=40h and <48h IS AUTOMATICALLY DELETED
    expect(mockTelegram.messages.has(803)).toBe(false);
    const deletedRow803 = await env.DB.prepare(
      "SELECT 1 FROM pending_chunks WHERE message_id = 803",
    ).first();
    expect(deletedRow803).toBeNull();

    // Rule 4: Upload >=48h cannot be deleted by Telegram; preserved and not pretended deleted
    expect(mockTelegram.messages.has(804)).toBe(true);

    // Rule 5: Committed item is NEVER deleted from Telegram
    expect(mockTelegram.messages.has(805)).toBe(true);

    // Meta table records the counted remaining leftovers (>6h: 802 and 804, total = 2048 + 8192 = 10240 bytes)
    const countRow = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'leftover_chunks_count'",
    ).first<{ value: string }>();
    expect(countRow?.value).toBe("2");

    const bytesRow = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'leftover_chunks_bytes'",
    ).first<{ value: string }>();
    expect(bytesRow?.value).toBe("10240");

    vi.useRealTimers();
  });

  it("2. GET /api/uploads/orphans excludes recent heartbeats (<6h) by default, includes with includeRecent/includePausedRecent", async () => {
    const now = Date.now();
    const twoHoursAgo = now - 2 * 3600 * 1000;
    const eightHoursAgo = now - 8 * 3600 * 1000;

    // Upload A: heartbeat 2 hours ago (<6h)
    // Upload B: abandoned 8 hours ago (>6h)
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name) 
       VALUES ('up-recent-2h', 0, 901, 'fid-901', ?, 5000, ?, 'recent.mp4'),
              ('up-stale-8h', 0, 902, 'fid-902', ?, 8000, ?, 'stale.mp4')`,
    )
      .bind(twoHoursAgo, twoHoursAgo, eightHoursAgo, eightHoursAgo)
      .run();

    // 1. Default request: excludes upload active in last 6 hours
    const defaultRes = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(defaultRes.status).toBe(200);
    const defaultData = (await defaultRes.json()) as any;
    expect(defaultData.ok).toBe(true);
    expect(defaultData.orphanCount).toBe(1); // Only stale.mp4
    expect(defaultData.orphans).toHaveLength(1);
    expect(defaultData.orphans[0].fileName).toBe("stale.mp4");
    expect(defaultData.cutoffMs).toBe(6 * 3600 * 1000);

    // 2. Request with includePausedRecent=true: includes both
    const includeRes = await worker.fetch(
      new Request(
        "http://localhost/api/uploads/orphans?includePausedRecent=true",
        {
          headers: { Host: "localhost", Cookie: authCookie },
        },
      ),
      env,
    );
    expect(includeRes.status).toBe(200);
    const includeData = (await includeRes.json()) as any;
    expect(includeData.ok).toBe(true);
    expect(includeData.orphanCount).toBe(2);
    const fileNames = includeData.orphans.map((o: any) => o.fileName);
    expect(fileNames).toContain("recent.mp4");
    expect(fileNames).toContain("stale.mp4");
  });

  it("3. Manual cleanup: excludes <6h heartbeats by default, and reports >48h chunks as unremovable", async () => {
    const now = Date.now();
    const twoHoursAgo = now - 2 * 3600 * 1000;
    const tenHoursAgo = now - 10 * 3600 * 1000;
    const fiftyHoursAgo = now - 50 * 3600 * 1000;

    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at) 
       VALUES ('up-active-2h', 0, 911, 'fid-911', ?, 1024, ?),
              ('up-stale-10h', 0, 912, 'fid-912', ?, 2048, ?),
              ('up-ancient-50h', 0, 913, 'fid-913', ?, 4096, ?)`,
    )
      .bind(
        twoHoursAgo,
        twoHoursAgo,
        tenHoursAgo,
        tenHoursAgo,
        fiftyHoursAgo,
        fiftyHoursAgo,
      )
      .run();

    mockTelegram.messages.set(911, { message_id: 911, text: "active-2h" });
    mockTelegram.messages.set(912, { message_id: 912, text: "stale-10h" });
    mockTelegram.messages.set(913, { message_id: 913, text: "ancient-50h" });

    // Cleanup without includePausedRecent:
    // - up-active-2h (<6h) is protected and not touched
    // - up-stale-10h (>6h, <48h) is deleted from Telegram and D1
    // - up-ancient-50h (>48h) cannot be deleted by Telegram: reported as unremovable, NOT deleted from Telegram, never pretended deleted
    const res = await worker.fetch(
      new Request("http://localhost/api/uploads/orphans/cleanup", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ includePausedRecent: false }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.deletedCount).toBe(1); // Only 912 was deleted
    expect(data.deletedBytes).toBe(2048);

    // Active upload chunk (911) is STILL in Telegram
    expect(mockTelegram.messages.has(911)).toBe(true);
    // Stale upload chunk (912) was deleted from Telegram
    expect(mockTelegram.messages.has(912)).toBe(false);
    // Ancient upload chunk (913) was NOT deleted from Telegram
    expect(mockTelegram.messages.has(913)).toBe(true);

    // Ancient chunk is reported in failedList with exact message
    expect(data.failedCount).toBe(1);
    expect(data.failedList[0]).toMatchObject({
      messageId: 913,
      error: "Can't be removed (older than 2 days)",
      over48Hours: true,
    });
  });

  it("4. Schema & Type Consistency (Part E.1): pending_chunks stores INTEGER timestamps and queries work reliably", async () => {
    // Check D1 table schema definition for pending_chunks
    const tableInfo = await env.DB.prepare(
      "PRAGMA table_info(pending_chunks)",
    ).all<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: any;
      pk: number;
    }>();

    const columnMap = new Map(
      tableInfo.results.map((c) => [c.name, c.type.toUpperCase()]),
    );
    expect(columnMap.get("created_at")).toBe("INTEGER");
    expect(columnMap.get("last_seen_at")).toBe("INTEGER");

    // Insert rows with numeric epoch timestamps
    const now = Date.now();
    const staleTime = now - 12 * 3600 * 1000;
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at)
       VALUES ('test-numeric-1', 0, 951, 'fid-951', ?, 512, ?),
              ('test-numeric-2', 0, 952, 'fid-952', ?, 1024, NULL)`,
    )
      .bind(staleTime, staleTime, staleTime)
      .run();

    // Run the query with numeric cutoff parameter
    const cutoff = now - 6 * 3600 * 1000;
    const rows = await env.DB.prepare(
      `SELECT p.upload_id, p.message_id
       FROM pending_chunks p
       LEFT JOIN chunks c ON p.message_id = c.message_id
       WHERE c.message_id IS NULL AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) < ?`,
    )
      .bind(cutoff)
      .all<{ upload_id: string; message_id: number }>();

    expect(rows.results.length).toBe(2);
    expect(rows.results.map((r) => r.message_id)).toEqual(
      expect.arrayContaining([951, 952]),
    );
  });

  it("5. Endpoint Aliases (Part E.2): POST /api/upload/cancel and POST /api/cleanup/pending-chunks work identically", async () => {
    const now = Date.now();
    const staleTime = now - 15 * 3600 * 1000;

    // Set up chunks for cancellation and cleanup
    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at)
       VALUES ('up-cancel-alias', 0, 961, 'fid-961', ?, 2048, ?),
              ('up-cleanup-alias', 0, 962, 'fid-962', ?, 4096, ?)`,
    )
      .bind(now, now, staleTime, staleTime)
      .run();

    mockTelegram.messages.set(961, { message_id: 961, text: "cancel-alias" });
    mockTelegram.messages.set(962, { message_id: 962, text: "cleanup-alias" });

    // Test alias 1: POST /api/upload/cancel
    const cancelRes = await worker.fetch(
      new Request("http://localhost/api/upload/cancel", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ uploadId: "up-cancel-alias" }),
      }),
      env,
    );
    expect(cancelRes.status).toBe(200);
    const cancelData = (await cancelRes.json()) as any;
    expect(cancelData.ok).toBe(true);
    expect(cancelData.deletedCount).toBe(1);
    expect(mockTelegram.messages.has(961)).toBe(false);

    // Test alias 2: POST /api/cleanup/pending-chunks
    const cleanupRes = await worker.fetch(
      new Request("http://localhost/api/cleanup/pending-chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ includePausedRecent: false }),
      }),
      env,
    );
    expect(cleanupRes.status).toBe(200);
    const cleanupData = (await cleanupRes.json()) as any;
    expect(cleanupData.ok).toBe(true);
    expect(cleanupData.deletedCount).toBe(1);
    expect(mockTelegram.messages.has(962)).toBe(false);
  });

  it("6. GET /api/stats ignores <6h active uploads while scheduled() prunes stray_messages and expired rate_limits", async () => {
    const baseTime = 1700100000000;
    vi.useFakeTimers();
    vi.setSystemTime(baseTime);
    const freshSigned = await signSession(`uid_${baseTime}`, env.SESSION_SECRET);
    const freshCookie = `${SESSION_COOKIE_NAME}=${freshSigned}`;

    const twoHoursAgo = baseTime - 2 * 3600 * 1000;
    const tenHoursAgo = baseTime - 10 * 3600 * 1000;
    const fiftyHoursAgo = baseTime - 50 * 3600 * 1000;
    const thirtyHoursAgo = baseTime - 30 * 3600 * 1000;

    await env.DB.prepare(
      `INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at)
       VALUES ('up-recent', 0, 971, 'fid-971', ?, 8192, ?),
              ('up-stale', 0, 972, 'fid-972', ?, 10240, ?)`,
    )
      .bind(twoHoursAgo, twoHoursAgo, tenHoursAgo, tenHoursAgo)
      .run();

    // Verify /api/stats only counts the >6h stale chunk (10240 bytes), not the active 2h upload
    const statsRes = await worker.fetch(
      new Request("http://localhost/api/stats", {
        headers: { Host: "localhost", Cookie: freshCookie },
      }),
      env,
    );
    expect(statsRes.status).toBe(200);
    const statsJson = (await statsRes.json()) as any;
    expect(statsJson.stats.leftoverChunksCount).toBe(1);
    expect(statsJson.stats.leftoverChunksBytes).toBe(10240);

    // Seed stray_messages (<48h deletable + >48h ancient) and rate_limits (expired + fresh)
    mockTelegram.messages.set(981, { message_id: 981, text: "stray-recent" });
    mockTelegram.messages.set(982, { message_id: 982, text: "stray-ancient" });

    await env.DB.prepare(
      "INSERT INTO stray_messages (message_id, created_at) VALUES (981, ?), (982, ?)",
    )
      .bind(tenHoursAgo, fiftyHoursAgo)
      .run();

    await env.DB.prepare(
      "INSERT INTO rate_limits (key, count, reset_at) VALUES ('api:old', 10, ?), ('api:fresh', 2, ?)",
    )
      .bind(thirtyHoursAgo, baseTime + 60000)
      .run();

    const event = {
      scheduledTime: baseTime,
      cron: "* * * * *",
    } as ScheduledEvent;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    await worker.scheduled(event, env, ctx);

    // Recent stray deleted from Telegram & DB; >48h stray pruned from DB without touching Telegram
    expect(mockTelegram.messages.has(981)).toBe(false);
    expect(mockTelegram.messages.has(982)).toBe(true);
    const remainingStrays = await env.DB.prepare(
      "SELECT message_id FROM stray_messages",
    ).all();
    expect(remainingStrays.results).toHaveLength(0);

    // Expired rate limit purged, fresh rate limits preserved
    const remainingLimits = await env.DB.prepare(
      "SELECT key FROM rate_limits",
    ).all<{ key: string }>();
    const remainingKeys = remainingLimits.results.map((r) => r.key);
    expect(remainingKeys).not.toContain("api:old");
    expect(remainingKeys).toContain("api:fresh");
  });
});
