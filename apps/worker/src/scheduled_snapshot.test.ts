import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("BUG-02: Scheduled Cron Snapshot Execution and Meta Tracking", () => {
  let mockTelegram: MockTelegramServer;
  let telegramBaseUrl: string;
  let env: Env;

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

    // Initialize mock vault
    const mockVaultHeader = JSON.stringify({
      v: 1,
      kdfParams: {
        salt: "aaaa",
        iterations: 100000,
        memory: 65536,
        parallelism: 4,
      },
      wrappedMasterKey: { iv: "bbbb", ciphertext: "cccc", tag: "dddd" },
      wrappedRecoveryKey: { iv: "eeee", ciphertext: "ffff", tag: "gggg" },
      rev: 1,
      createdAt: Date.now(),
    });

    await env.DB.prepare(
      "INSERT INTO vault (id, header, rev, created_at) VALUES (1, ?, 1, ?)",
    )
      .bind(mockVaultHeader, Date.now())
      .run();
  });

  it("creates snapshot and updates meta when sequence advanced (seq > last_snapshot_seq)", async () => {
    // 1. Advance seq_counter to 5 and insert dummy item
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '5')",
    ).run();
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("item123", 5, 1, "hex_encrypted_manifest", 1024, 1, Date.now())
      .run();

    // 2. Invoke scheduled handler directly
    const event = {
      scheduledTime: Date.now(),
      cron: "* * * * *",
    } as ScheduledEvent;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    await worker.scheduled(event, env, ctx);

    // 3. Verify D1 meta updated
    const lastSeqRow = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_seq'",
    ).first<{
      value: string;
    }>();
    const lastAtRow = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_at'",
    ).first<{
      value: string;
    }>();
    const lastMsgIdRow = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_msg_id'",
    ).first<{
      value: string;
    }>();

    expect(lastSeqRow?.value).toBe("5");
    expect(lastAtRow?.value).toBeTruthy();
    expect(new Date(lastAtRow!.value).getTime()).toBeGreaterThan(0);
    expect(lastMsgIdRow?.value).toBeTruthy();

    // 4. Verify /api/stats exposes snapshot meta
    const signed = await signSession(`uid_${Date.now()}`, env.SESSION_SECRET);
    const statsRes = await worker.fetch(
      new Request("http://localhost/api/stats", {
        headers: {
          Host: "localhost",
          Cookie: `${SESSION_COOKIE_NAME}=${signed}`,
        },
      }),
      env,
    );
    expect(statsRes.status).toBe(200);
    const statsData = (await statsRes.json()) as any;
    expect(statsData.stats.lastSnapshotSeq).toBe(5);
    expect(statsData.stats.lastSnapshotAt).toBe(lastAtRow?.value);
    expect(statsData.stats.lastSnapshotError).toBeNull();
  });

  it("skips snapshot creation when sequence has not advanced (currentSeq <= lastSnapSeq)", async () => {
    // 1. Set current seq and last snapshot seq equal
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '5')",
    ).run();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_seq', '5')",
    ).run();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_at', '2026-01-01T00:00:00.000Z')",
    ).run();

    // 2. Run scheduled
    const event = {
      scheduledTime: Date.now(),
      cron: "* * * * *",
    } as ScheduledEvent;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    await worker.scheduled(event, env, ctx);

    // 3. Verify last_snapshot_at was NOT touched
    const lastAtRow = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_at'",
    ).first<{
      value: string;
    }>();
    expect(lastAtRow?.value).toBe("2026-01-01T00:00:00.000Z");
  });

  it("handles errors cleanly and records sanitized last_snapshot_error without leaking secrets", async () => {
    // 1. Set invalid telegram endpoint to trigger network error
    const faultyEnv: Env = {
      ...env,
      TELEGRAM_API_BASE: "http://127.0.0.1:9999", // non-existent port
    };

    await faultyEnv.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '10')",
    ).run();
    await faultyEnv.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_seq', '0')",
    ).run();

    const event = {
      scheduledTime: Date.now(),
      cron: "* * * * *",
    } as ScheduledEvent;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    await worker.scheduled(event, faultyEnv, ctx);

    // 2. Check error recorded in meta
    const errRow = await faultyEnv.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_error'",
    ).first<{
      value: string;
    }>();
    expect(errRow?.value).toBeTruthy();
    expect(errRow?.value).not.toContain(faultyEnv.TELEGRAM_BOT_TOKEN);
  });

  it("marks snapshot_dirty on /api/vault/rewrap, rebuilds on scheduled(), and rotates both head and part messages safely", async () => {
    const signed = await signSession(`uid_${Date.now()}`, env.SESSION_SECRET);
    const cookie = `${SESSION_COOKIE_NAME}=${signed}`;

    // 1. Seed initial snapshot via scheduled()
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '3')",
    ).run();
    const event = {
      scheduledTime: Date.now(),
      cron: "* * * * *",
    } as ScheduledEvent;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    await worker.scheduled(event, env, ctx);

    const head1Row = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_msg_id'",
    ).first<{ value: string }>();
    const part1Row = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_part_msg_id'",
    ).first<{ value: string }>();
    const head1Id = parseInt(head1Row!.value, 10);
    const part1Id = parseInt(part1Row!.value, 10);
    expect(head1Id).toBeGreaterThan(0);
    expect(part1Id).toBeGreaterThan(0);
    expect(mockTelegram.messages.has(head1Id)).toBe(true);
    expect(mockTelegram.messages.has(part1Id)).toBe(true);

    // 2. Rewrap vault header (seq_counter does NOT increment, snapshot_dirty must trigger rebuild)
    const rewrapRes = await worker.fetch(
      new Request("http://localhost/api/vault/rewrap", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expectedRev: 1,
          header: {
            v: 1,
            kdfParams: { salt: "new_salt", iterations: 600000 },
            rev: 2,
            createdAt: Date.now(),
          },
        }),
      }),
      env,
    );
    expect(rewrapRes.status).toBe(200);

    const dirtyBefore = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'snapshot_dirty'",
    ).first<{ value: string }>();
    expect(dirtyBefore?.value).toBe("1");

    // 3. Scheduled runs again -> rebuilds snapshot even with seq == last_snapshot_seq, clears dirty flag, deletes old head & part
    await worker.scheduled(event, env, ctx);

    const dirtyAfter = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'snapshot_dirty'",
    ).first<{ value: string }>();
    expect(dirtyAfter).toBeNull();

    const head2Row = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_msg_id'",
    ).first<{ value: string }>();
    const part2Row = await env.DB.prepare(
      "SELECT value FROM meta WHERE key = 'last_snapshot_part_msg_id'",
    ).first<{ value: string }>();
    const head2Id = parseInt(head2Row!.value, 10);
    const part2Id = parseInt(part2Row!.value, 10);
    expect(head2Id).not.toBe(head1Id);
    expect(part2Id).not.toBe(part1Id);
    expect(mockTelegram.messages.has(head1Id)).toBe(false);
    expect(mockTelegram.messages.has(part1Id)).toBe(false);
    expect(mockTelegram.messages.has(head2Id)).toBe(true);
    expect(mockTelegram.messages.has(part2Id)).toBe(true);

    // 4. If pinChatMessage returns ok: false, snapshot must fail and preserve previous snapshot messages
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("pinChatMessage")) {
        return new Response(
          JSON.stringify({ ok: false, description: "Pin failed" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const snapFailRes = await worker.fetch(
        new Request("http://localhost/api/snapshot", {
          method: "POST",
          headers: { Host: "localhost", Cookie: cookie },
        }),
        env,
      );
      expect(snapFailRes.status).toBe(500);
      expect(mockTelegram.messages.has(head2Id)).toBe(true);
      expect(mockTelegram.messages.has(part2Id)).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
