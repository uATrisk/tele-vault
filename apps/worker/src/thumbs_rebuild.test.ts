import { describe, it, expect, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";

describe("Phase 2.3: Rebuild Missing Thumbnails (POST /api/thumbs)", () => {
  let env: Env;
  let authCookie: string;

  beforeEach(async () => {
    env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: "test_session_secret_min_32_characters_hmac",
      ENVIRONMENT: "dev",
      TELEGRAM_API_BASE: "http://127.0.0.1:8788",
    };

    const signed = await signSession(`uid_${Date.now()}`, env.SESSION_SECRET);
    authCookie = `${SESSION_COOKIE_NAME}=${signed}`;

    // Insert dummy item in D1
    await env.DB.prepare(
      "INSERT INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind("item_photo_1", 1, 1, "hex_manifest", 100000, 1, Date.now())
      .run();
  });

  it("rejects POST /api/thumbs with missing fields or non-existent items", async () => {
    // 1. Missing body fields
    const resEmpty = await worker.fetch(
      new Request("http://localhost/api/thumbs", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(resEmpty.status).toBe(400);

    // 2. Non-existent item
    const resNotFound = await worker.fetch(
      new Request("http://localhost/api/thumbs", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          itemId: "non_existent_item",
          bytes: "deadbeef",
        }),
      }),
      env,
    );
    expect(resNotFound.status).toBe(404);
  });

  it("uploads rebuilt thumbnail and makes it available via GET /api/thumbs", async () => {
    // 1. Initially GET /api/thumbs returns empty
    const resInitial = await worker.fetch(
      new Request("http://localhost/api/thumbs?ids=item_photo_1", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(resInitial.status).toBe(200);
    const initialData = (await resInitial.json()) as any;
    expect(initialData.thumbs["item_photo_1"]).toBeUndefined();

    // 2. Upload rebuilt thumbnail
    const resUpload = await worker.fetch(
      new Request("http://localhost/api/thumbs", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          itemId: "item_photo_1",
          bytes: "aabbccddeeff1122334455",
        }),
      }),
      env,
    );
    expect(resUpload.status).toBe(200);
    const uploadData = (await resUpload.json()) as any;
    expect(uploadData.ok).toBe(true);

    // 3. Now GET /api/thumbs returns the uploaded thumbnail
    const resAfter = await worker.fetch(
      new Request("http://localhost/api/thumbs?ids=item_photo_1", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(resAfter.status).toBe(200);
    const afterData = (await resAfter.json()) as any;
    expect(afterData.thumbs["item_photo_1"]).toBe("aabbccddeeff1122334455");
  });
});
