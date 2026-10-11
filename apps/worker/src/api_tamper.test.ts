import { describe, it, expect, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { Env } from "./types";

describe("API-Level Tamper Tests (PROJECT_BRIEF Section 11 & SEC-04)", () => {
  const SECRET = "test_secret_for_tamper_tests_hmac_32_characters";
  let env: Env;
  let authCookie: string;

  beforeEach(async () => {
    env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: SECRET,
      ENVIRONMENT: "dev",
      TELEGRAM_API_BASE: "http://127.0.0.1:8788",
    };

    const token = await signSession(`uid_${Date.now()}`, SECRET);
    authCookie = `${SESSION_COOKIE_NAME}=${token}`;
  });

  describe("Vault rewrap tampering", () => {
    it("rejects tampered expectedRev conflict on POST /api/vault/rewrap", async () => {
      // 1. Seed initial vault with rev = 1
      await env.DB.prepare(
        "INSERT INTO vault (id, header, rev, created_at) VALUES (1, ?, 1, ?)",
      )
        .bind("{}", Date.now())
        .run();

      // 2. Client submits expectedRev = 0 (stale / tampered rev)
      const res = await worker.fetch(
        new Request("http://localhost/api/vault/rewrap", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            expectedRev: 0,
            header: {
              version: 1,
              salt: "new_salt",
              passphrase_wrapper: "new_wrap",
            },
          }),
        }),
        env,
      );

      expect(res.status).toBe(409);
      const data = (await res.json()) as any;
      expect(data.error).toMatch(/conflict|mismatch/i);
    });

    it("rejects malformed payload on POST /api/vault/rewrap", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/vault/rewrap", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            // Missing expectedRev and header
            tampered_field: "malicious",
          }),
        }),
        env,
      );

      expect(res.status).toBe(400);
    });
  });

  describe("Item commit tampering", () => {
    it("rejects commit with malformed or missing manifest", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/items", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: "item_1",
            // Missing manifest
            chunks: [],
          }),
        }),
        env,
      );

      expect(res.status).toBe(400);
      const data = (await res.json()) as any;
      expect(data.error).toContain("Invalid commit payload");
    });

    it("rejects commit when chunks array is malformed or exceeds limits", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/items", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: "item_tampered",
            manifest: "aabbccdd11223344",
            chunks: "not-an-array", // tampered
          }),
        }),
        env,
      );

      expect(res.status).toBe(400);
      const data = (await res.json()) as any;
      expect(data.error).toContain("Invalid commit payload");
    });
  });

  describe("Restore and Repair tampering", () => {
    it("rejects restore when vault already exists", async () => {
      await env.DB.prepare(
        "INSERT INTO vault (id, header, rev, created_at) VALUES (1, ?, 1, ?)",
      )
        .bind("{}", Date.now())
        .run();

      const res = await worker.fetch(
        new Request("http://localhost/api/restore", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            snapshot: {
              version: 2,
              timestamp: Date.now(),
              vault: {
                salt: "s",
                passphrase_wrapper: "p",
                recovery_wrapper: "r",
              },
              items: [],
              chunks: [],
            },
          }),
        }),
        env,
      );

      expect(res.status).toBe(409);
      const data = (await res.json()) as any;
      expect(data.error).toMatch(/not empty|already exists/i);
    });

    it("rejects repair when chunk metadata payload is malformed or invalid", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/repair/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            item_id: "item_123",
            chunks: [
              { idx: -1, file_id: "", message_id: "not_a_number", size: -50 }, // all fields invalid
            ],
          }),
        }),
        env,
      );

      expect(res.status).toBe(400);
      const data = (await res.json()) as any;
      expect(data.error).toMatch(/invalid chunk/i);
    });
  });
});
