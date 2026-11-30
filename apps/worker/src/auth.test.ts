import { describe, it, expect } from "vitest";
import { constantTimeCompare, signSession, verifySession } from "./auth";

describe("SEC-01: verifySession security and strict expiration", () => {
  const SECRET = "test_secret_for_session_verification_hmac_32_chars";

  it("accepts a freshly created valid session token", async () => {
    const payload = `uid_${Date.now()}`;
    const token = await signSession(payload, SECRET);
    const valid = await verifySession(token, SECRET);
    expect(valid).toBe(true);
  });

  it("rejects an expired session token older than 30 days", async () => {
    const thirtyOneDaysAgo = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const payload = `uid_${thirtyOneDaysAgo}`;
    const token = await signSession(payload, SECRET);
    const valid = await verifySession(token, SECRET);
    expect(valid).toBe(false);
  });

  it("rejects a session token with timestamp more than 5 minutes in the future", async () => {
    const tenMinutesFuture = Date.now() + 10 * 60 * 1000;
    const payload = `uid_${tenMinutesFuture}`;
    const token = await signSession(payload, SECRET);
    const valid = await verifySession(token, SECRET);
    expect(valid).toBe(false);
  });

  it("accepts a session token with acceptable clock skew (< 5 minutes in the future)", async () => {
    const twoMinutesFuture = Date.now() + 2 * 60 * 1000;
    const payload = `uid_${twoMinutesFuture}`;
    const token = await signSession(payload, SECRET);
    const valid = await verifySession(token, SECRET);
    expect(valid).toBe(true);
  });

  it("rejects a tampered token signature", async () => {
    const payload = `uid_${Date.now()}`;
    const token = await signSession(payload, SECRET);
    const tampered = token.slice(0, -4) + "0000";
    const valid = await verifySession(tampered, SECRET);
    expect(valid).toBe(false);
  });

  it("rejects a tampered token payload with original signature", async () => {
    const payload = `uid_${Date.now()}`;
    const token = await signSession(payload, SECRET);
    const [, sig] = token.split(".");
    const tampered = `uid_${Date.now() - 1000}.${sig}`;
    const valid = await verifySession(tampered, SECRET);
    expect(valid).toBe(false);
  });

  it("rejects malformed tokens", async () => {
    expect(await verifySession("not_a_valid_token", SECRET)).toBe(false);
    expect(await verifySession("a.b.c", SECRET)).toBe(false);
    expect(await verifySession("", SECRET)).toBe(false);

    // Malformed payload structure
    const badPayloadToken = await signSession("uid_notanumber", SECRET);
    expect(await verifySession(badPayloadToken, SECRET)).toBe(false);

    const wrongPrefixToken = await signSession(`admin_${Date.now()}`, SECRET);
    expect(await verifySession(wrongPrefixToken, SECRET)).toBe(false);
  });
});

import { checkGeneralRateLimit } from "./auth";
import { createMockD1Database } from "./test-d1";
import worker from "./index";
import { Env } from "./types";

describe("SEC-01 / PERF: General Rate Limiter Production vs Dev Thresholds", () => {
  it("strictly enforces 300 requests/minute default in checkGeneralRateLimit", async () => {
    const db = createMockD1Database(":memory:");
    const ip = "203.0.113.10";

    // 300 requests must all be allowed
    for (let i = 1; i <= 300; i++) {
      const res = await checkGeneralRateLimit(db, ip);
      expect(res.allowed).toBe(true);
    }

    // 301st request must be rate limited
    const res301 = await checkGeneralRateLimit(db, ip);
    expect(res301.allowed).toBe(false);
    expect(res301.retryAfter).toBeGreaterThan(0);
  });

  it("proves worker authMiddleware enforces 300 in production and 2000 in dev", async () => {
    const sessionSecret = "test_session_secret_min_32_characters_hmac";
    const validSession = await signSession(`uid_${Date.now()}`, sessionSecret);

    const prodEnv: Env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: sessionSecret,
      ENVIRONMENT: "production",
    };

    const ip = "198.51.100.55";

    // Fast-forward D1 count to 300 for this IP
    const now = Date.now();
    await prodEnv.DB.prepare(
      "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 300, ?)",
    )
      .bind(`api:${ip}`, now + 60000)
      .run();

    // In production: the 301st request must receive 429
    const prodRes = await worker.fetch(
      new Request("http://localhost/api/items", {
        headers: {
          Host: "localhost",
          Cookie: `televault_session=${validSession}`,
          "cf-connecting-ip": ip,
        },
      }),
      prodEnv,
    );
    expect(prodRes.status).toBe(429);
    const prodJson = (await prodRes.json()) as any;
    expect(prodJson.error).toContain("Too many requests");

    // In dev: ENVIRONMENT = 'dev', count 300 is well within 2000 limit -> not 429
    const devEnv: Env = {
      ...prodEnv,
      DB: createMockD1Database(":memory:"),
      ENVIRONMENT: "dev",
    };
    await devEnv.DB.prepare(
      "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 300, ?)",
    )
      .bind(`api:${ip}`, now + 60000)
      .run();

    const devRes = await worker.fetch(
      new Request("http://localhost/api/items", {
        headers: {
          Host: "localhost",
          Cookie: `televault_session=${validSession}`,
          "cf-connecting-ip": ip,
        },
      }),
      devEnv,
    );
    expect(devRes.status).not.toBe(429);
  });

  it("validates constantTimeCompare lengths, empty secrets in verifySession, and login input types", async () => {
    expect(await constantTimeCompare("abc", "abcd")).toBe(false);
    expect(await constantTimeCompare("abcd", "abc")).toBe(false);
    expect(await constantTimeCompare("same_secret", "same_secret")).toBe(true);
    expect(await constantTimeCompare("", "")).toBe(true);

    // Empty secret or token must return false cleanly without WebCrypto DataError
    expect(await verifySession("uid_1.sig", "")).toBe(false);
    expect(await verifySession("", "secret")).toBe(false);

    const db = createMockD1Database(":memory:");
    const baseEnv: Env = {
      DB: db,
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token",
      SESSION_SECRET: "test_session_secret_min_32_characters_hmac",
      ENVIRONMENT: "dev",
    };

    // Non-string login token returns 400 (not 500 TypeError)
    const badLoginRes = await worker.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { Host: "localhost", "Content-Type": "application/json" },
        body: JSON.stringify({ token: 12345 }),
      }),
      baseEnv,
    );
    expect(badLoginRes.status).toBe(400);

    // Unconfigured SESSION_SECRET returns 500 cleanly instead of crashing HMAC sign
    const unconfiguredRes = await worker.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { Host: "localhost", "Content-Type": "application/json" },
        body: JSON.stringify({ token: "test_access_token" }),
      }),
      { ...baseEnv, SESSION_SECRET: "" },
    );
    expect(unconfiguredRes.status).toBe(500);
  });
});
