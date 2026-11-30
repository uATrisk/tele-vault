import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import worker from "../apps/worker/src/index";
import { createMockD1Database } from "../apps/worker/src/test-d1";
import { Env } from "../apps/worker/src/types";
import { buildAndPinSnapshot } from "../apps/worker/src/snapshot";
import { signSession, SESSION_COOKIE_NAME } from "../apps/worker/src/auth";
import { MockTelegramServer } from "@televault/mock-telegram";
import { parseRestoreArgs, isLocalHostname } from "./restore";

describe("BUG-04: Disaster Recovery Restore CLI & Endpoint (POST /api/restore)", () => {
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

  it("correctly parses --force CLI flag", () => {
    expect(parseRestoreArgs(["node", "scripts/restore.ts"]).force).toBe(false);
    expect(
      parseRestoreArgs(["node", "scripts/restore.ts", "--force"]).force,
    ).toBe(true);
  });

  it("refuses restore with 409 when D1 is not empty and force is false", async () => {
    // Insert item to make D1 non-empty
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("item1", 1, 1, "hex_manifest", 1000, 1, Date.now())
      .run();

    const res = await worker.fetch(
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

    expect(res.status).toBe(409);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(false);
    expect(data.error).toContain("not empty");
  });

  it("allows restore into empty D1 or with force=true, returning restored counts", async () => {
    // 1. Create snapshot in Telegram first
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

    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("item_restore_1", 1, 1, "hex_manifest", 5000, 1, Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("item_restore_1", 0, 888, "file_tg_888", 5000)
      .run();

    await buildAndPinSnapshot(env.DB, env);

    // 2. Clear D1 to simulate lost database
    await env.DB.prepare("DELETE FROM items").run();
    await env.DB.prepare("DELETE FROM chunks").run();
    await env.DB.prepare("DELETE FROM vault").run();

    // 3. Request restore
    const res = await worker.fetch(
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

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.itemsRestored).toBe(1);
    expect(data.chunksRestored).toBe(1);
    expect(data.version).toBe(2);
  });

  it("correctly parses --remote and --yes CLI flags", () => {
    const base = ["node", "scripts/restore.ts"];
    expect(parseRestoreArgs(base).remote).toBe(false);
    expect(parseRestoreArgs(base).yes).toBe(false);
    expect(parseRestoreArgs([...base, "--remote"]).remote).toBe(true);
    expect(parseRestoreArgs([...base, "--yes"]).yes).toBe(true);
    expect(parseRestoreArgs([...base, "--remote", "--yes"]).remote).toBe(true);
    expect(parseRestoreArgs([...base, "--remote", "--yes"]).yes).toBe(true);
  });

  it("isLocalHostname strictly matches loopback hosts and rejects remote spoofs", () => {
    expect(isLocalHostname("http://127.0.0.1:8787")).toBe(true);
    expect(isLocalHostname("http://localhost:8787")).toBe(true);
    expect(isLocalHostname("http://[::1]:8787")).toBe(true);
    expect(isLocalHostname("https://localhost.evil.example")).toBe(false);
    expect(isLocalHostname("https://127.0.0.1.nip.io")).toBe(false);
    expect(isLocalHostname("not-a-url")).toBe(false);
  });
});
