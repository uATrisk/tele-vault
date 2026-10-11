import { describe, it, expect, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";

describe("SEC-03: D1-backed Rate Limiting and Origin Checks on Login", () => {
  let env: Env;

  beforeEach(() => {
    env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: "test_session_secret_min_32_characters_hmac",
      ENVIRONMENT: "production",
      TELEGRAM_API_BASE: "http://127.0.0.1:8788",
    };
  });

  describe("Origin Header Validation on /api/auth/login", () => {
    it("rejects cross-origin POST /api/auth/login with 403 in production", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            Host: "localhost",
            Origin: "https://evil-attacker-site.com",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: "correct_access_token_min_32_chars_123",
          }),
        }),
        env,
      );

      expect(res.status).toBe(403);
      const json = (await res.json()) as any;
      expect(json.error).toContain("Forbidden");
    });

    it("rejects malformed Origin header with 403", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            Host: "localhost",
            Origin: "not-a-valid-url://",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: "correct_access_token_min_32_chars_123",
          }),
        }),
        env,
      );

      expect(res.status).toBe(403);
    });

    it("permits same-origin POST /api/auth/login", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            Host: "localhost",
            Origin: "http://localhost",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: "test_access_token_min_32_chars_long_xyz",
          }),
        }),
        env,
      );

      expect(res.status).toBe(200);
    });
  });

  describe("D1-backed Login Failure Rate Limiter", () => {
    it("locks out IP after 5 failed login attempts with 429 and persists in D1", async () => {
      const ip = "198.51.100.42";

      for (let i = 1; i <= 5; i++) {
        const res = await worker.fetch(
          new Request("http://localhost/api/auth/login", {
            method: "POST",
            headers: {
              Host: "localhost",
              Origin: "http://localhost",
              "cf-connecting-ip": ip,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ token: "wrong_password_attempt" }),
          }),
          env,
        );
        expect(res.status).toBe(401);
      }

      // Check D1 table has recorded 5 failures
      const row = await env.DB.prepare(
        "SELECT count FROM rate_limits WHERE key = ?",
      )
        .bind(`login:${ip}`)
        .first<{ count: number }>();
      expect(row?.count).toBe(5);

      // 6th attempt should be blocked with 429
      const blockedRes = await worker.fetch(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            Host: "localhost",
            Origin: "http://localhost",
            "cf-connecting-ip": ip,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: "test_access_token_min_32_chars_long_xyz",
          }),
        }),
        env,
      );
      expect(blockedRes.status).toBe(429);
      const json = (await blockedRes.json()) as any;
      expect(json.error).toContain("Too many login attempts");
    });

    it("resets login failure counter in D1 upon successful login", async () => {
      const ip = "198.51.100.99";

      // Record 3 failures
      for (let i = 1; i <= 3; i++) {
        await worker.fetch(
          new Request("http://localhost/api/auth/login", {
            method: "POST",
            headers: {
              Host: "localhost",
              Origin: "http://localhost",
              "cf-connecting-ip": ip,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ token: "wrong" }),
          }),
          env,
        );
      }

      let row = await env.DB.prepare(
        "SELECT count FROM rate_limits WHERE key = ?",
      )
        .bind(`login:${ip}`)
        .first<{ count: number }>();
      expect(row?.count).toBe(3);

      // Now succeed
      const successRes = await worker.fetch(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            Host: "localhost",
            Origin: "http://localhost",
            "cf-connecting-ip": ip,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: "test_access_token_min_32_chars_long_xyz",
          }),
        }),
        env,
      );
      expect(successRes.status).toBe(200);

      // D1 row should now be deleted
      row = await env.DB.prepare("SELECT count FROM rate_limits WHERE key = ?")
        .bind(`login:${ip}`)
        .first<{ count: number }>();
      expect(row).toBeNull();
    });
  });
});
