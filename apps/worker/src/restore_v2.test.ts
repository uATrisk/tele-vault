import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { buildAndPinSnapshot } from "./snapshot";
import { restoreFromTelegram } from "./restore";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("BUG-03: Snapshot v2 Container with Chunks and Repair Path", () => {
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

  it("v2 round-trip: builds snapshot, wipes D1, restores into empty D1 and reproduces full items & chunks", async () => {
    // 1. Insert 2 files and 3 chunks into D1
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '2')",
    ).run();

    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("file_alpha", 1, 1, "hex_manifest_alpha", 5000000, 2, Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("file_beta", 2, 1, "hex_manifest_beta", 1200000, 1, Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("file_alpha", 0, 101, "tg_chunk_alpha_0", 2500000)
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("file_alpha", 1, 102, "tg_chunk_alpha_1", 2500000)
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("file_beta", 0, 103, "tg_chunk_beta_0", 1200000)
      .run();

    await env.DB.prepare("INSERT INTO tombstones (seq, id) VALUES (?, ?)")
      .bind(99, "deleted_file_gamma")
      .run();

    // 2. Build and pin v2 snapshot
    const snapResult = await buildAndPinSnapshot(env.DB, env);
    expect(snapResult.ok).toBe(true);

    // 3. Wipe D1 completely
    await env.DB.prepare("DELETE FROM vault").run();
    await env.DB.prepare("DELETE FROM items").run();
    await env.DB.prepare("DELETE FROM chunks").run();
    await env.DB.prepare("DELETE FROM tombstones").run();
    await env.DB.prepare("DELETE FROM meta").run();

    // 4. Restore into empty D1 from Telegram pinned snapshot
    const restoreRes = await restoreFromTelegram(
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_CHAT_ID,
      env.DB,
      env.TELEGRAM_API_BASE,
    );

    expect(restoreRes.ok).toBe(true);
    expect(restoreRes.version).toBe(2);
    expect(restoreRes.itemsRestored).toBe(2);
    expect(restoreRes.chunksRestored).toBe(3);
    expect(restoreRes.requiresRepair).toBe(false);

    // 5. Assert D1 rows restored completely
    const restoredItems = await env.DB.prepare(
      "SELECT id, size_bytes, chunk_count FROM items ORDER BY id ASC",
    ).all();
    expect(restoredItems.results).toHaveLength(2);
    expect(restoredItems.results[0]).toMatchObject({
      id: "file_alpha",
      size_bytes: 5000000,
      chunk_count: 2,
    });
    expect(restoredItems.results[1]).toMatchObject({
      id: "file_beta",
      size_bytes: 1200000,
      chunk_count: 1,
    });

    const restoredChunks = await env.DB.prepare(
      "SELECT item_id, idx, file_id, size FROM chunks ORDER BY item_id, idx ASC",
    ).all();
    expect(restoredChunks.results).toHaveLength(3);
    expect(restoredChunks.results[0]).toMatchObject({
      item_id: "file_alpha",
      idx: 0,
      file_id: "tg_chunk_alpha_0",
      size: 2500000,
    });
    expect(restoredChunks.results[1]).toMatchObject({
      item_id: "file_alpha",
      idx: 1,
      file_id: "tg_chunk_alpha_1",
      size: 2500000,
    });
    expect(restoredChunks.results[2]).toMatchObject({
      item_id: "file_beta",
      idx: 0,
      file_id: "tg_chunk_beta_0",
      size: 1200000,
    });

    const restoredTombstones = await env.DB.prepare(
      "SELECT seq, id FROM tombstones",
    ).all();
    expect(restoredTombstones.results).toHaveLength(1);
    expect(restoredTombstones.results[0]).toMatchObject({
      seq: 99,
      id: "deleted_file_gamma",
    });

    // 6. Assert /api/repair/status confirms vault is healthy and needs no repair
    const repairStatusRes = await worker.fetch(
      new Request("http://localhost/api/repair/status", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(repairStatusRes.status).toBe(200);
    const repairStatus = (await repairStatusRes.json()) as any;
    expect(repairStatus.needsRepair).toBe(false);
    expect(repairStatus.chunklessItemIds).toHaveLength(0);
  });

  it("v1 restore path: restores items without chunk mappings, flags chunkless files, and repairs via /api/repair/chunks", async () => {
    // 1. Simulate v1 restore state: items present with chunk_count > 0, but chunks table is empty
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        "legacy_file_1",
        1,
        1,
        "hex_legacy_manifest",
        2000000,
        1,
        Date.now(),
      )
      .run();

    // 2. Call /api/repair/status: must flag chunkless files
    const statusRes = await worker.fetch(
      new Request("http://localhost/api/repair/status", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const statusData = (await statusRes.json()) as any;
    expect(statusData.needsRepair).toBe(true);
    expect(statusData.chunklessItemIds).toContain("legacy_file_1");

    // 3. Post chunk repair via /api/repair/chunks
    const repairPostRes = await worker.fetch(
      new Request("http://localhost/api/repair/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          chunks: [
            {
              itemId: "legacy_file_1",
              idx: 0,
              messageId: 505,
              fileId: "repaired_tg_chunk_file_id",
              size: 2000000,
            },
          ],
        }),
      }),
      env,
    );
    expect(repairPostRes.status).toBe(200);
    const repairPostData = (await repairPostRes.json()) as any;
    expect(repairPostData.repairedCount).toBe(1);

    // 4. Check status again: now clean
    const statusAfterRes = await worker.fetch(
      new Request("http://localhost/api/repair/status", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    const statusAfterData = (await statusAfterRes.json()) as any;
    expect(statusAfterData.needsRepair).toBe(false);
    expect(statusAfterData.chunklessItemIds).toHaveLength(0);
  });
});
