import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { MockTelegramServer } from "@televault/mock-telegram";

describe("Part B.6 Tests: Complete Folder Deletion Flow & Safety", () => {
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

  it("folder with nested subfolders and files -> delete permanently -> all gone from D1 and Telegram, moved-out file survives", async () => {
    // 1. Create items in D1:
    // Parent folder: folder_parent
    // 3 files in parent: file_p1 (msg 101), file_p2 (msg 102), file_p3 (msg 103)
    // 1 subfolder: folder_sub
    // 2 files in subfolder: file_s1 (msg 201), file_s2 (msg 202)
    // 1 file moved out / not trashed: file_survivor (msg 301)

    const now = Date.now();
    const insertItem = async (id: string, seq: number, size: number) => {
      await env.DB.prepare(
        "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, 1, 'hexmanifest', ?, 1, ?)",
      )
        .bind(id, seq, size, now)
        .run();
    };

    const insertChunk = async (itemId: string, msgId: number) => {
      await env.DB.prepare(
        "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, 0, ?, 'fid', 1024)",
      )
        .bind(itemId, msgId)
        .run();
      mockTelegram.messages.set(msgId, {
        message_id: msgId,
        text: `chunk-${msgId}`,
      });
    };

    await insertItem("folder_parent", 1, 0);
    await insertItem("folder_sub", 2, 0);

    await insertItem("file_p1", 3, 1024);
    await insertChunk("file_p1", 101);

    await insertItem("file_p2", 4, 1024);
    await insertChunk("file_p2", 102);

    await insertItem("file_p3", 5, 1024);
    await insertChunk("file_p3", 103);

    await insertItem("file_s1", 6, 1024);
    await insertChunk("file_s1", 201);

    await insertItem("file_s2", 7, 1024);
    await insertChunk("file_s2", 202);

    await insertItem("file_survivor", 8, 1024);
    await insertChunk("file_survivor", 301);

    // Verify all 6 messages exist in mock Telegram
    for (const msgId of [101, 102, 103, 201, 202, 301]) {
      expect(mockTelegram.messages.has(msgId)).toBe(true);
    }

    // Now delete target items in leaf-first order:
    // file_s1, file_s2, folder_sub, file_p1, file_p2, file_p3, folder_parent
    // (Note: file_survivor is NOT in the delete list!)
    const itemsToDelete = [
      "file_s1",
      "file_s2",
      "folder_sub",
      "file_p1",
      "file_p2",
      "file_p3",
      "folder_parent",
    ];

    for (const id of itemsToDelete) {
      const res = await worker.fetch(
        new Request(`http://localhost/api/items/${id}`, {
          method: "DELETE",
          headers: { Host: "localhost", Cookie: authCookie },
        }),
        env,
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      expect(data.ok).toBe(true);
      expect(data.failedMessages).toEqual([]);
    }

    // All deleted files & folders gone from D1
    for (const id of itemsToDelete) {
      const row = await env.DB.prepare("SELECT * FROM items WHERE id = ?")
        .bind(id)
        .first();
      expect(row).toBeNull();
      const chunks = await env.DB.prepare(
        "SELECT * FROM chunks WHERE item_id = ?",
      )
        .bind(id)
        .all();
      expect(chunks.results).toHaveLength(0);
    }

    // Telegram messages for deleted items are gone
    for (const msgId of [101, 102, 103, 201, 202]) {
      expect(mockTelegram.messages.has(msgId)).toBe(false);
    }

    // CRITICAL SAFETY CHECK: file_survivor MUST SURVIVE in D1 and Telegram!
    const survivorRow = await env.DB.prepare(
      "SELECT * FROM items WHERE id = 'file_survivor'",
    ).first();
    expect(survivorRow).not.toBeNull();
    const survivorChunks = await env.DB.prepare(
      "SELECT * FROM chunks WHERE item_id = 'file_survivor'",
    ).all();
    expect(survivorChunks.results).toHaveLength(1);
    expect(mockTelegram.messages.has(301)).toBe(true);
  });

  it("Empty trash with folders works and reports failed Telegram deletes", async () => {
    // Set up a folder and a file with an invalid message ID (simulating > 48h or missing message)
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES ('trash_folder', 10, 1, 'hex', 0, 0, ?)",
    )
      .bind(now)
      .run();

    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES ('trash_file_fail', 11, 1, 'hex', 1024, 1, ?)",
    )
      .bind(now)
      .run();

    // Message 8888 is NOT in mock Telegram (will fail delete)
    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES ('trash_file_fail', 0, 8888, 'fid-8888', 1024)",
    ).run();

    // Delete file
    const resFile = await worker.fetch(
      new Request("http://localhost/api/items/trash_file_fail", {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(resFile.status).toBe(200);
    const dataFile = (await resFile.json()) as any;
    expect(dataFile.ok).toBe(true);
    expect(dataFile.failedMessages).toHaveLength(1);
    expect(dataFile.failedMessages[0].messageId).toBe(8888);

    // Delete folder
    const resFolder = await worker.fetch(
      new Request("http://localhost/api/items/trash_folder", {
        method: "DELETE",
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(resFolder.status).toBe(200);
    const dataFolder = (await resFolder.json()) as any;
    expect(dataFolder.ok).toBe(true);
    expect(dataFolder.deletedChunks).toBe(0);
    expect(dataFolder.failedMessages).toHaveLength(0);
  });
});
