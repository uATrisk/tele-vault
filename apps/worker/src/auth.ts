// Authentication, constant-time compare, session cookies, and rate limiting

import { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { Env } from "./types";

export const SESSION_COOKIE_NAME = "tv_session";
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days in seconds

/**
 * Constant-time comparison of two strings using HMAC-SHA256 digests.
 */
export async function constantTimeCompare(
  a: string,
  b: string,
): Promise<boolean> {
  const enc = new TextEncoder();
  const dummyKey = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const sigA = await crypto.subtle.sign("HMAC", dummyKey, enc.encode(a));
  const sigB = await crypto.subtle.sign("HMAC", dummyKey, enc.encode(b));

  const bufA = new Uint8Array(sigA);
  const bufB = new Uint8Array(sigB);

  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

/**
 * Creates an HMAC-SHA256 signature for a session payload.
 */
export async function signSession(
  payload: string,
  secret: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  const sigHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payload}.${sigHex}`;
}

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes in milliseconds
const MAX_AGE_MS = COOKIE_MAX_AGE * 1000; // 30 days in milliseconds

/**
 * Verifies an HMAC-SHA256 session token.
 * Strictly checks payload format (uid_<digits>), enforces 30-day max age and 5-minute future skew,
 * and verifies signatures in constant time.
 */
export async function verifySession(
  token: string,
  secret: string,
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload] = parts;

  // Validate payload format strictly: must be uid_<timestamp>
  const match = /^uid_(\d+)$/.exec(payload);
  let validTimestamp = false;
  if (match) {
    const ts = Number(match[1]);
    const now = Date.now();
    if (
      !Number.isNaN(ts) &&
      ts <= now + MAX_CLOCK_SKEW_MS &&
      now - ts <= MAX_AGE_MS
    ) {
      validTimestamp = true;
    }
  }

  const validToken = await signSession(payload, secret);
  const signatureMatches = await constantTimeCompare(token, validToken);

  return validTimestamp && signatureMatches;
}

/**
 * D1-backed login rate limiter.
 * Limits to 5 failures per 15 minutes per IP.
 */
export async function checkLoginRateLimit(
  db: D1Database,
  ip: string,
): Promise<{ allowed: boolean; retryAfter?: number }> {
  const now = Date.now();
  const row = await db
    .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
    .bind(`login:${ip}`)
    .first<{ count: number; reset_at: number }>();

  if (row) {
    if (now > row.reset_at) {
      await db
        .prepare("DELETE FROM rate_limits WHERE key = ?")
        .bind(`login:${ip}`)
        .run();
      return { allowed: true };
    }
    if (row.count >= 5) {
      const retryAfterSec = Math.ceil((row.reset_at - now) / 1000);
      return { allowed: false, retryAfter: retryAfterSec };
    }
  }

  return { allowed: true };
}

export async function recordLoginFailure(
  db: D1Database,
  ip: string,
): Promise<void> {
  const now = Date.now();
  const key = `login:${ip}`;
  const row = await db
    .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ count: number; reset_at: number }>();

  if (!row || now > row.reset_at) {
    const resetAt = now + 15 * 60 * 1000;
    await db
      .prepare(
        "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)",
      )
      .bind(key, resetAt)
      .run();
  } else {
    await db
      .prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?")
      .bind(key)
      .run();
  }
}

export async function resetLoginFailure(
  db: D1Database,
  ip: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM rate_limits WHERE key = ?")
    .bind(`login:${ip}`)
    .run();
}

/**
 * D1-backed general API request rate limiter (max 300 requests per 60 seconds per IP).
 */
export async function checkGeneralRateLimit(
  db: D1Database,
  ip: string,
  maxRequests = 300,
): Promise<{ allowed: boolean; retryAfter?: number }> {
  const now = Date.now();
  const key = `api:${ip}`;
  const row = await db
    .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ count: number; reset_at: number }>();

  if (row) {
    if (now > row.reset_at) {
      await db
        .prepare(
          "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)",
        )
        .bind(key, now + 60 * 1000)
        .run();
      return { allowed: true };
    }
    if (row.count >= maxRequests) {
      const retryAfterSec = Math.ceil((row.reset_at - now) / 1000);
      return { allowed: false, retryAfter: retryAfterSec };
    }
    await db
      .prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?")
      .bind(key)
      .run();
    return { allowed: true };
  }

  await db
    .prepare(
      "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)",
    )
    .bind(key, now + 60 * 1000)
    .run();
  return { allowed: true };
}

/**
 * Middleware: Enforces authentication and rate limiting on all protected routes.
 */
export const authMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (
  c,
  next,
) => {
  const path = c.req.path;

  // 1. Strict Origin verification for ALL state-changing requests, including /api/auth/login (CSRF Defense-in-Depth)
  const origin = c.req.header("origin");
  if (origin && ["POST", "PUT", "DELETE", "PATCH"].includes(c.req.method)) {
    try {
      const originHost = new URL(origin).host;
      const reqHost = c.req.header("host");
      if (reqHost && originHost !== reqHost && c.env.ENVIRONMENT !== "dev") {
        return c.json(
          { ok: false, error: "Forbidden: cross-origin request rejected" },
          403,
        );
      }
    } catch {
      return c.json(
        { ok: false, error: "Forbidden: invalid origin header" },
        403,
      );
    }
  }

  // Allow public health and login routes after Origin check
  if (path === "/api/health" || path === "/api/auth/login") {
    return next();
  }

  // 2. General API Rate Limiting per IP backed by D1
  const ip =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for") ||
    "127.0.0.1";
  const maxReq = c.env.ENVIRONMENT === "dev" ? 2000 : 300;
  const rateLimit = await checkGeneralRateLimit(c.env.DB, ip, maxReq);
  if (!rateLimit.allowed) {
    return c.json(
      {
        ok: false,
        error: `Too many requests. Please slow down and retry in ${rateLimit.retryAfter}s.`,
      },
      429,
    );
  }

  // 3. Session Cookie Authentication
  const sessionCookie = getCookie(c, SESSION_COOKIE_NAME);
  if (!sessionCookie) {
    return c.json({ ok: false, error: "Unauthorized: missing session" }, 401);
  }

  const isValid = await verifySession(sessionCookie, c.env.SESSION_SECRET);
  if (!isValid) {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
    return c.json(
      { ok: false, error: "Unauthorized: invalid or expired session" },
      401,
    );
  }

  return next();
};

export async function setSessionCookie(c: Context<{ Bindings: Env }>) {
  const payload = `uid_${Date.now()}`;
  const signed = await signSession(payload, c.env.SESSION_SECRET);

  setCookie(c, SESSION_COOKIE_NAME, signed, {
    path: "/",
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "dev", // Secure in production
    sameSite: "Strict",
    maxAge: COOKIE_MAX_AGE,
  });
}

export function clearSessionCookie(c: Context<{ Bindings: Env }>) {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: "/",
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "dev",
    sameSite: "Strict",
  });
}
