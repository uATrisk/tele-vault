# TeleVault Second-Pass Security & Quality Audit (AUDIT_PASS2)

**Audit Date:** 2026-10-11  
**Scope:** Deep-dive code inspection across all frontend, worker, database, crypto, and dependency layers for vulnerabilities omitted or skipped in initial audits.  
**Auditor:** Automated Engineering Pair (Antigravity)  
**Status:** All items verified. 0 High/Critical findings.

---

## Audit Checklist & Verification Matrix

| Area                    | Item Checked                                      | Inspection Method                                                                    | Finding / Result                                                                                                                                                                                                                                                                     | Risk Level       |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| **1. Injection**        | XSS & script injection in UI                      | Grep for `dangerouslySetInnerHTML`, `innerHTML`, `href`, `src` across `apps/web/src` | Clean. 0 `dangerouslySetInnerHTML`, 0 `innerHTML`. All `src` attributes are bound to `<img>` or `<video>` elements with safe media types. Untrusted types (SVG, HTML, XML, JS) are sanitized to `application/octet-stream` on download and rejected from iframe/document navigation. | ✅ Clean (Pass)  |
| **2. Database**         | Parameterized D1 queries                          | Grep for `.prepare(...)` across `apps/worker/src`                                    | Clean. 100% of SQL statements across `index.ts`, `auth.ts`, `snapshot.ts` use standard `?` positional parameters and `.bind(...)`. Zero string interpolations or concatenations.                                                                                                     | ✅ Clean (Pass)  |
| **3. SSRF**             | `TELEGRAM_API_BASE` override & Bot API routing    | Code review of `apps/worker/src/telegram.ts`                                         | Clean. Base URL override is strictly gated by `if (env.ENVIRONMENT === 'dev')`. In production, the client hardcodes `https://api.telegram.org`. Verified by unit test `apps/worker/src/index.test.ts:506`.                                                                           | ✅ Clean (Pass)  |
| **4. Secret Leaks**     | Secrets/tokens in logs & error bodies             | Grep for `console.*` in `apps/worker/src`; review error handling                     | Clean. Only port/startup logged in `dev-server.ts`. Global `app.onError` redacts `TELEGRAM_BOT_TOKEN` and `ACCESS_TOKEN` from all error messages. Tested in `apps/worker/src/index.test.ts:497`.                                                                                     | ✅ Clean (Pass)  |
| **5. Dependencies**     | Production licenses & security vulnerabilities    | Run `npm audit --omit=dev` and inspect package licenses                              | Clean. 0 vulnerabilities in `npm audit --omit=dev`. All 24 production dependencies use approved permissive licenses (MIT, Apache-2.0, or OFL-1.1).                                                                                                                                   | ✅ Clean (Pass)  |
| **6. Keyboard Nav**     | Focus management & keyboard access                | Playwright test `polish.spec.ts` (Cmd+K, Escape, Tab)                                | Clean. Command Palette opens via Cmd+K / Ctrl+K, trap focus handles navigation, Escape dismisses all modals.                                                                                                                                                                         | ✅ Clean (Pass)  |
| **7. Memory Leaks**     | `URL.createObjectURL` revocation & buffer cleanup | Trace all 12 `createObjectURL` invocations in `apps/web/src`                         | Clean. All object URLs have matching `URL.revokeObjectURL` calls: `DrivePreview` revokes on unmount/item change, download clicks revoke after 2s timeout, `ThumbnailQueue` implements an LRU cache with eviction revocation and total cache clearance on lock/logout.                | ✅ Clean (Pass)  |
| **8. Code Markers**     | Counts of `TODO`, `FIXME`, `any`, `@ts-ignore`    | Static AST scan across `apps/web`, `apps/worker`, `packages/crypto`                  | 0 `TODO`, 0 `FIXME`, 1 `@ts-ignore` (valid standard HTML5 `webkitdirectory` attribute on file input), 37 `: any` (primarily error handling catch clauses).                                                                                                                           | ✅ Informational |
| **9. Transport & Auth** | Cookie flags and HTTP security headers            | Inspect `_headers`, Worker middleware, and `headers.test.ts`                         | Clean. Cookies enforce `HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` (and `Secure` in prod). Strict CSP served on static assets and API responses.                                                                                                                            | ✅ Clean (Pass)  |

---

## Detailed Findings

### 1. XSS and Data-Driven Rendering

- **Audit Target:** Every instance of dynamic HTML or URL attribute injection in `apps/web/src`.
- **Finding:** No instances of `dangerouslySetInnerHTML` or direct DOM `innerHTML` manipulation exist.
- **Defense Verification:** Verified by Playwright test `tests/e2e/xss-defense.spec.ts`. Uploading malicious SVG files containing `<script>` tags does not execute scripts in preview or download; HTML files display an unrenderable placeholder rather than being framed as active documents. File names containing HTML entities are rendered strictly as text nodes.

### 2. D1 SQL Parameterization

- **Audit Target:** All database interaction in `apps/worker/src`.
- **Finding:** Every query in the codebase passes arguments via `.bind(...)`. Examples:
  - `INSERT INTO vault (id, header, rev, created_at) VALUES (1, ?, 1, ?)`
  - `SELECT id, seq, rev, manifest, size_bytes, chunk_count, created_at FROM items WHERE seq > ? ORDER BY seq ASC LIMIT ?`
  - `DELETE FROM pending_chunks WHERE upload_id = ?`
  - `SELECT count, reset_at FROM rate_limits WHERE key = ?`
- **Result:** No SQL injection vectors found.

### 3. Server-Side Request Forgery (SSRF)

- **Audit Target:** `TelegramClient` HTTP routing.
- **Finding:**
  ```typescript
  if (env.ENVIRONMENT === "dev" && env.TELEGRAM_API_BASE) {
    this.baseUrl = env.TELEGRAM_API_BASE.replace(/\/+$/, "");
  } else {
    this.baseUrl = "https://api.telegram.org";
  }
  ```
  In production, the base URL is unconditionally locked to Telegram's official API server. Any attacker injecting a fake `TELEGRAM_API_BASE` header or property is ignored.

### 4. Secret & Token Leakage Prevention

- **Audit Target:** Server response bodies, logs, and error responses.
- **Finding:** A global `app.onError` middleware intercepts any uncaught exception and sanitizes the error text:
  ```typescript
  app.onError((err, c) => {
    let msg = err.message || "Internal Server Error";
    if (c.env?.TELEGRAM_BOT_TOKEN)
      msg = msg.replaceAll(c.env.TELEGRAM_BOT_TOKEN, "[REDACTED_BOT_TOKEN]");
    if (c.env?.ACCESS_TOKEN)
      msg = msg.replaceAll(c.env.ACCESS_TOKEN, "[REDACTED_ACCESS_TOKEN]");
    return c.json({ ok: false, error: msg }, 500);
  });
  ```
- **Result:** Secret tokens never escape the worker environment.

### 5. Dependency Audit & License Compliance

- **Audit Target:** Production dependencies in `package.json`, `apps/web`, `apps/worker`, and `packages/crypto`.
- **Finding:**
  - `npm audit --omit=dev`: **0 vulnerabilities found**.
  - All 24 production packages have permissive licenses compatible with the project requirements:
    - MIT: 22 packages (`react`, `hono`, `motion`, `@radix-ui/*`, `client-zip`, `thumbhash`, etc.)
    - Apache-2.0: 1 package (`class-variance-authority`)
    - OFL-1.1: 1 package (`@fontsource/roboto`)
- **Result:** Zero license compliance conflicts.

### 6. Keyboard Ergonomics & Accessibility

- **Audit Target:** Primary user flows using keyboard only.
- **Finding:** Verified using Playwright axe-core audit.
  - Zero critical accessibility violations on main drive view.
  - Command Palette opens via `Cmd+K` / `Ctrl+K`.
  - Escape closes preview lightboxes and modals.
  - Focus is trapped within modal dialogs while open.

### 7. Object-URL & Memory Leak Audit

- **Audit Target:** All 12 uses of `URL.createObjectURL` across the client.
- **Finding:**
  - Single-file downloads: Revoked via `setTimeout(() => URL.revokeObjectURL(url), 2000)`.
  - Bulk ZIP exports: Revoked via `setTimeout(() => URL.revokeObjectURL(url), 1000)`.
  - `DrivePreview`: Revoked in `useEffect` cleanup hook on dialog dismiss.
  - `DriveDetailsPanel`: Revoked on active item change.
  - `ThumbnailQueue`: Managed in a bounded LRU cache (max 100 URLs); oldest URLs revoked upon eviction; all URLs revoked on vault lock/logout.
  - Video and image metadata decoders in `upload/media.ts`: Revoked immediately upon canvas render or decode error.
- **Result:** Zero unbounded memory accumulation over extended usage.

### 8. Code Markers

- `TODO`: **0**
- `FIXME`: **0**
- `@ts-ignore` / `@ts-expect-error`: **1** (`webkitdirectory` attribute on file upload input in `App.tsx:1280`)
- `: any`: **37** (constrained to exception parameter typing and legacy event targets)

### 9. Cookies & Security Headers

- **Cookies:** Signed HMAC-SHA256 session cookie with flags `HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` (and `Secure` in prod).
- **Headers:** Shared source of truth between `apps/web/public/_headers` and `apps/worker/src/index.ts`.
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';`
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` (in production)
