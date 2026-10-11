import { describe, it, expect } from "vitest";
import { signSession, verifySession } from "./auth";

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
