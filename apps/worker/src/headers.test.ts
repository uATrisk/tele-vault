import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";

describe("SEC-02: Security Headers & CSP Synchronization", () => {
  const publicHeadersPath = path.resolve(
    __dirname,
    "../../web/public/_headers",
  );

  function parseHeadersFile(
    filePath: string,
  ): Record<string, Record<string, string>> {
    const content = fs.readFileSync(filePath, "utf8");
    const lines = content.split("\n");
    const sections: Record<string, Record<string, string>> = {};
    let currentPath = "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      if (!rawLine.startsWith(" ") && !rawLine.startsWith("\t")) {
        currentPath = line;
        sections[currentPath] = {};
      } else if (currentPath && line.includes(":")) {
        const colonIdx = line.indexOf(":");
        const key = line.slice(0, colonIdx).trim().toLowerCase();
        const val = line.slice(colonIdx + 1).trim();
        sections[currentPath][key] = val;
      }
    }
    return sections;
  }

  it("verifies apps/web/public/_headers exists and defines strict security headers for /*", () => {
    expect(fs.existsSync(publicHeadersPath)).toBe(true);
    const parsed = parseHeadersFile(publicHeadersPath);

    expect(parsed["/*"]).toBeDefined();
    const rootHeaders = parsed["/*"];

    expect(rootHeaders["content-security-policy"]).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
    );
    expect(rootHeaders["x-content-type-options"]).toBe("nosniff");
    expect(rootHeaders["referrer-policy"]).toBe("no-referrer");
    expect(rootHeaders["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
    expect(rootHeaders["x-frame-options"]).toBe("DENY");
    expect(rootHeaders["x-xss-protection"]).toBe("0");
    expect(rootHeaders["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
  });

  it("verifies apps/web/public/_headers defines immutable cache-control for /assets/*", () => {
    const parsed = parseHeadersFile(publicHeadersPath);
    expect(parsed["/assets/*"]).toBeDefined();
    expect(parsed["/assets/*"]["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("verifies Worker middleware produces identical headers on HTTP responses in production", async () => {
    const parsed = parseHeadersFile(publicHeadersPath);
    const rootHeaders = parsed["/*"];

    const mockEnv: Env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: "test_session_secret_min_32_characters_hmac",
      ENVIRONMENT: "production",
    };

    const res = await worker.fetch(
      new Request("http://localhost/api/health"),
      mockEnv,
    );

    expect(res.headers.get("content-security-policy")).toBe(
      rootHeaders["content-security-policy"],
    );
    expect(res.headers.get("x-content-type-options")).toBe(
      rootHeaders["x-content-type-options"],
    );
    expect(res.headers.get("referrer-policy")).toBe(
      rootHeaders["referrer-policy"],
    );
    expect(res.headers.get("permissions-policy")).toBe(
      rootHeaders["permissions-policy"],
    );
    expect(res.headers.get("x-frame-options")).toBe(
      rootHeaders["x-frame-options"],
    );
    expect(res.headers.get("x-xss-protection")).toBe(
      rootHeaders["x-xss-protection"],
    );
    expect(res.headers.get("strict-transport-security")).toBe(
      rootHeaders["strict-transport-security"],
    );
  });

  it("verifies static-assets path resolution: GET / and hashed JS asset receive CSP, nosniff, HSTS, and hashed asset retains immutable cache", () => {
    const distHeadersPath = path.resolve(__dirname, "../../web/dist/_headers");
    const parsed = parseHeadersFile(
      fs.existsSync(distHeadersPath) ? distHeadersPath : publicHeadersPath,
    );

    function resolveStaticHeaders(targetPath: string): Record<string, string> {
      const merged: Record<string, string> = {};
      for (const [pattern, headers] of Object.entries(parsed)) {
        const regexStr = "^" + pattern.replace(/\*/g, ".*") + "$";
        if (new RegExp(regexStr).test(targetPath)) {
          Object.assign(merged, headers);
        }
      }
      return merged;
    }

    // 1. Root page "/"
    const rootHeaders = resolveStaticHeaders("/");
    expect(rootHeaders["content-security-policy"]).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
    );
    expect(rootHeaders["x-frame-options"]).toBe("DENY");
    expect(rootHeaders["x-content-type-options"]).toBe("nosniff");
    expect(rootHeaders["referrer-policy"]).toBe("no-referrer");
    expect(rootHeaders["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
    expect(rootHeaders["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
    expect(rootHeaders["cache-control"]).toBe(
      "no-cache, no-store, must-revalidate",
    );

    // 2. Hashed JS asset "/assets/index-DI-hhmUT.js"
    const assetHeaders = resolveStaticHeaders("/assets/index-DI-hhmUT.js");
    expect(assetHeaders["content-security-policy"]).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
    );
    expect(assetHeaders["x-frame-options"]).toBe("DENY");
    expect(assetHeaders["x-content-type-options"]).toBe("nosniff");
    expect(assetHeaders["referrer-policy"]).toBe("no-referrer");
    expect(assetHeaders["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
    expect(assetHeaders["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
    // Confirm hashed assets are still cacheable!
    expect(assetHeaders["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
  });
});
