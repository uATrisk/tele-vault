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

  it("POST /api/restore with force=true wipes stale D1 rows after snapshot fetch and restores cleanly", async () => {
    await env.DB.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '1')",
    ).run();
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("snap_item_1", 1, 1, "hex_snap_1", 1024, 1, Date.now())
      .run();
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("snap_item_1", 0, 201, "tg_snap_1_0", 1052)
      .run();

    const snapResult = await buildAndPinSnapshot(env.DB, env);
    expect(snapResult.ok).toBe(true);

    // Add extra stale post-snapshot rows that should be wiped on force restore
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("stale_post_snap", 2, 1, "hex_stale", 9999, 1, Date.now())
      .run();
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("stale_post_snap", 0, 202, "tg_stale_0", 1027)
      .run();
    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("stale_upl", 0, 203, "tg_pending_stale", Date.now(), 512, Date.now())
      .run();

    // Without force -> 409 Conflict
    const conflictRes = await worker.fetch(
      new Request("http://localhost/api/restore", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ force: false }),
      }),
      env,
    );
    expect(conflictRes.status).toBe(409);

    // With force=true -> wipes stale rows & keeps only snapshot items/chunks
    const restoreRes = await worker.fetch(
      new Request("http://localhost/api/restore", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ force: true }),
      }),
      env,
    );
    expect(restoreRes.status).toBe(200);

    const itemsAfter = await env.DB.prepare("SELECT id FROM items").all();
    expect(itemsAfter.results.map((r: any) => r.id)).toEqual(["snap_item_1"]);
    const pendingAfter = await env.DB.prepare(
      "SELECT upload_id FROM pending_chunks",
    ).all();
    expect(pendingAfter.results).toHaveLength(0);
  });

  it("handles non-numeric /api/items params, exposes size on pending upload, and cleans committed preview chunks on PUT", async () => {
    const itemsRes = await worker.fetch(
      new Request("http://localhost/api/items?since=abc&limit=notanumber", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(itemsRes.status).toBe(200);

    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("item_prev_test", 1, 2, "hex_v2", 2048, 1, Date.now())
      .run();
    await env.DB.prepare(
      "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("prev_upl_1", 1000, 777, "tg_prev_777", Date.now(), 4321, Date.now())
      .run();

    const pendingRes = await worker.fetch(
      new Request("http://localhost/api/uploads/prev_upl_1", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as any;
    expect(pendingJson.chunks[0].size).toBe(4321);

    const putRes = await worker.fetch(
      new Request("http://localhost/api/items/item_prev_test", {
        method: "PUT",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          manifest: "hex_v3",
          expectedRev: 2,
          chunks: [
            { idx: 1000, messageId: 777, fileId: "tg_prev_777", size: 4321 },
          ],
        }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);

    const remainingPending = await env.DB.prepare(
      "SELECT * FROM pending_chunks WHERE upload_id = 'prev_upl_1'",
    ).all();
    expect(remainingPending.results).toHaveLength(0);
  });

  it("refreshes stale cached Telegram file_path on 404, evicts chunk caches on DELETE, and validates commit inputs", async () => {
    // 1. Reject invalid chunk payload in POST /api/items and invalid expectedRev in PUT /api/items/:id
    const badPostRes = await worker.fetch(
      new Request("http://localhost/api/items", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "bad_item",
          manifest: "hex_manifest",
          chunks: [{ idx: -1, messageId: 10, fileId: "f1", size: 100 }],
          sizeBytes: 100,
          chunkCount: 1,
        }),
      }),
      env,
    );
    expect(badPostRes.status).toBe(400);

    const badPutRes = await worker.fetch(
      new Request("http://localhost/api/items/nonexistent", {
        method: "PUT",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ manifest: "hex_m", expectedRev: -1 }),
      }),
      env,
    );
    expect(badPutRes.status).toBe(400);

    // 2. Upload real chunk and commit item
    const chunkPayload = new Uint8Array([11, 22, 33, 44, 55]);
    const uploadRes = await worker.fetch(
      new Request("http://localhost/api/chunks", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Length": String(chunkPayload.length),
          "X-Upload-Id": "cache_test_upl",
          "X-Chunk-Index": "0",
        },
        body: chunkPayload,
      }),
      env,
    );
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as any;

    const commitRes = await worker.fetch(
      new Request("http://localhost/api/items", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: "cache_item_1",
          manifest: "616263",
          chunks: [
            {
              idx: 0,
              messageId: uploaded.messageId,
              fileId: uploaded.fileId,
              size: chunkPayload.length,
            },
          ],
          sizeBytes: chunkPayload.length,
          chunkCount: 1,
          uploadId: "cache_test_upl",
        }),
      }),
      env,
    );
    expect(commitRes.status).toBe(200);

    // 3. First GET /api/chunks/:fileId warms chunkExistsCache & filePathCache
    const warmRes = await worker.fetch(
      new Request(`http://localhost/api/chunks/${uploaded.fileId}`, {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(warmRes.status).toBe(200);
    expect(new Uint8Array(await warmRes.arrayBuffer())).toEqual(chunkPayload);

    // 4. Simulate expired cached file_path (first /file/ request returns 404); handler must refresh getFile & succeed
    const origFetch = globalThis.fetch;
    let firstFileDownloadFailed = false;
    let getFileRefreshCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/file/bot") && !firstFileDownloadFailed) {
        firstFileDownloadFailed = true;
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/getFile?")) {
        getFileRefreshCalls++;
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const refreshedRes = await worker.fetch(
        new Request(`http://localhost/api/chunks/${uploaded.fileId}`, {
          headers: { Host: "localhost", Cookie: authCookie },
        }),
        env,
      );
      expect(refreshedRes.status).toBe(200);
      expect(getFileRefreshCalls).toBe(1);
      expect(new Uint8Array(await refreshedRes.arrayBuffer())).toEqual(
        chunkPayload,
      );
    } finally {
      globalThis.fetch = origFetch;
    }

    // 5. DELETE item -> must immediately invalidate chunkExistsCache & filePathCache
    const delRes = await worker.fetch(
      new Request("http://localhost/api/items/cache_item_1", {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(delRes.status).toBe(200);

    const afterDelRes = await worker.fetch(
      new Request(`http://localhost/api/chunks/${uploaded.fileId}`, {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(afterDelRes.status).toBe(404);
  });
});
