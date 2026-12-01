import { describe, it, expect, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import { Env } from "./types";

describe("SEC-chunks: Chunk route validation and access gating", () => {
  const SECRET = "test_secret_for_chunks_validation_hmac_32_chars";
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

  describe("POST /api/chunks", () => {
    it("rejects upload with missing Content-Length header", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "X-Upload-Id": "1234567890abcdef",
            "X-Chunk-Index": "0",
          },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      );
      expect(res.status).toBe(411);
    });

    it("rejects upload with Content-Length exceeding 17 MiB", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Length": (18 * 1024 * 1024).toString(),
            "X-Upload-Id": "1234567890abcdef",
            "X-Chunk-Index": "0",
          },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      );
      expect(res.status).toBe(413);
    });

    it("rejects invalid X-Upload-Id (invalid characters or length > 64)", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Length": "3",
            "X-Upload-Id": "upload$invalid!characters",
            "X-Chunk-Index": "0",
          },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      );
      expect(res.status).toBe(400);
    });

    it("rejects invalid X-Chunk-Index (negative or > 1999)", async () => {
      const resNegative = await worker.fetch(
        new Request("http://localhost/api/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Length": "3",
            "X-Upload-Id": "1234567890abcdef",
            "X-Chunk-Index": "-1",
          },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      );
      expect(resNegative.status).toBe(400);

      const resOver = await worker.fetch(
        new Request("http://localhost/api/chunks", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Length": "3",
            "X-Upload-Id": "1234567890abcdef",
            "X-Chunk-Index": "2000",
          },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      );
      expect(resOver.status).toBe(400);
    });

    it("returns HTTP 429 with Retry-After header when Telegram rate limits", async () => {
      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async (input: any, init?: any) => {
          const url = typeof input === "string" ? input : input.url;
          if (url.includes("sendDocument")) {
            return new Response(
              JSON.stringify({
                ok: false,
                error_code: 429,
                description: "Too Many Requests: retry after 25",
                parameters: { retry_after: 25 },
              }),
              {
                status: 429,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
          return originalFetch(input, init);
        };

        const res = await worker.fetch(
          new Request("http://localhost/api/chunks", {
            method: "POST",
            headers: {
              Cookie: authCookie,
              "Content-Length": "3",
              "X-Upload-Id": "1234567890abcdef",
              "X-Chunk-Index": "0",
            },
            body: new Uint8Array([1, 2, 3]),
          }),
          env,
        );

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("25");
        const json = (await res.json()) as any;
        expect(json.retryAfter).toBe(25);
        expect(json.error).toContain("Telegram rate limited");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("GET /api/chunks/:fileId", () => {
    it("returns 404 immediately without calling Telegram if fileId is not in DB", async () => {
      const res = await worker.fetch(
        new Request("http://localhost/api/chunks/unknown_file_id_not_in_db", {
          method: "GET",
          headers: { Cookie: authCookie },
        }),
        env,
      );
      expect(res.status).toBe(404);
      const json = (await res.json()) as any;
      expect(json.error).toContain("Chunk not found");
    });

    it("returns HTTP 502 (retryable) instead of 404 when Telegram file download fails transiently", async () => {
      await env.DB.prepare(
        "INSERT INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes) VALUES (?, ?, ?, ?, ?, ?)",
      )
        .bind("up_502_test", 0, 101, "tg_file_502", Date.now(), 4)
        .run();

      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async (input: any, init?: any) => {
          const url = typeof input === "string" ? input : input.url;
          if (url.includes("/getFile?")) {
            return new Response(
              JSON.stringify({ ok: true, result: { file_path: "documents/chunk.bin" } }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes("/file/bot")) {
            return new Response("Bad Gateway", { status: 502 });
          }
          return originalFetch(input, init);
        };

        const res = await worker.fetch(
          new Request("http://localhost/api/chunks/tg_file_502", {
            method: "GET",
            headers: { Cookie: authCookie },
          }),
          env,
        );
        expect(res.status).toBe(502);
        const json = (await res.json()) as any;
        expect(json.ok).toBe(false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});
