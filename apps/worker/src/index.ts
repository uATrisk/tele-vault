import { Hono, Context } from "hono";
import { Env } from "./types";
import { TelegramClient, TelegramRateLimitError } from "./telegram";
import { runDoctor } from "./doctor";
import {
  authMiddleware,
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginFailure,
  constantTimeCompare,
  extractClientIp,
  setSessionCookie,
  clearSessionCookie,
} from "./auth";
import { buildAndPinSnapshot } from "./snapshot";
import { restoreFromTelegram } from "./restore";
import { APP_VERSION } from "./version";

function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("Invalid hexadecimal string");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function toUint8Array(val: any): Uint8Array {
  if (!val) return new Uint8Array(0);
  if (val instanceof Uint8Array) return val;
  if (val instanceof ArrayBuffer) return new Uint8Array(val);
  if (Array.isArray(val)) return new Uint8Array(val);
  return new Uint8Array(0);
}

const app = new Hono<{ Bindings: Env }>();

// 1. Global Security Headers Middleware (S6)
app.use("*", async (c, next) => {
  await next();
  const res = c.res;
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "no-referrer");
  res.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-XSS-Protection", "0");

  // CSP: Strict same-origin only, frame-ancestors none, no third-party scripts (S5, S6)
  res.headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
  );

  if (c.env.ENVIRONMENT !== "dev") {
    res.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains; preload",
    );
  }

  // Prevent caching of HTML documents so browser always receives latest release
  const reqPath = c.req.path;
  const contentType = res.headers.get("content-type") || "";
  if (
    contentType.includes("text/html") ||
    reqPath === "/" ||
    reqPath === "/index.html" ||
    reqPath.endsWith(".html")
  ) {
    res.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
    res.headers.set("Pragma", "no-cache");
    res.headers.set("Expires", "0");
  }

  // API responses must default to no-store unless explicitly cached
  if (c.req.path.startsWith("/api") && !res.headers.has("Cache-Control")) {
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    res.headers.set("Pragma", "no-cache");
  }
});

// 2. Auth Gate & API Rate Limiting Middleware (gates all /api/* routes)
app.use("/api/*", authMiddleware);

// Global Error Handler: Sanitize errors to ensure bot token and secrets never leak in responses
app.onError((err, c) => {
  let msg = err.message || "Internal Server Error";
  if (c.env?.TELEGRAM_BOT_TOKEN) {
    msg = msg.replaceAll(c.env.TELEGRAM_BOT_TOKEN, "[REDACTED_BOT_TOKEN]");
  }
  if (c.env?.ACCESS_TOKEN) {
    msg = msg.replaceAll(c.env.ACCESS_TOKEN, "[REDACTED_ACCESS_TOKEN]");
  }
  return c.json({ ok: false, error: msg }, 500);
});

/**
 * Decides whether a Telegram message ID is protected and must NEVER be deleted.
 * Invariant: Current pinned snapshot message plus setup message 255.
 */
export function isProtectedMessage(
  messageId: number,
  currentSnapshotMsgId: number | null,
  currentSnapshotPartMsgId: number | null = null,
): boolean {
  if (messageId === 255) return true;
  if (currentSnapshotMsgId !== null && messageId === currentSnapshotMsgId)
    return true;
  if (
    currentSnapshotPartMsgId !== null &&
    messageId === currentSnapshotPartMsgId
  )
    return true;
  return false;
}

async function getProtectedSnapshotIds(db: D1Database): Promise<{
  snapshotMsgId: number | null;
  snapshotPartMsgId: number | null;
}> {
  const rows = await db
    .prepare(
      "SELECT key, value FROM meta WHERE key IN ('last_snapshot_msg_id', 'last_snapshot_part_msg_id')",
    )
    .all<{ key: string; value: string }>();
  const map = Object.fromEntries(
    (rows.results || []).map((r) => [r.key, r.value]),
  );
  const headId = map["last_snapshot_msg_id"]
    ? parseInt(map["last_snapshot_msg_id"], 10)
    : NaN;
  const partId = map["last_snapshot_part_msg_id"]
    ? parseInt(map["last_snapshot_part_msg_id"], 10)
    : NaN;
  return {
    snapshotMsgId: Number.isFinite(headId) ? headId : null,
    snapshotPartMsgId: Number.isFinite(partId) ? partId : null,
  };
}

// 3. Public Endpoints (exempted in authMiddleware)
app.get("/api/health", (c) => c.json({ ok: true }));
app.get("/api/version", (c) =>
  c.json({
    ok: true,
    version: APP_VERSION,
    env: c.env.ENVIRONMENT || "development",
  }),
);

app.post("/api/auth/login", async (c) => {
  // Origin check for login endpoint defense-in-depth (SEC-03)
  const origin = c.req.header("origin");
  if (origin) {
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

  const ip = extractClientIp(c);
  const rateLimit = await checkLoginRateLimit(c.env.DB, ip);
  if (!rateLimit.allowed) {
    return c.json(
      {
        ok: false,
        error: `Too many login attempts. Retry after ${rateLimit.retryAfter}s.`,
      },
      429,
    );
  }

  if (!c.env.ACCESS_TOKEN || !c.env.SESSION_SECRET) {
    return c.json(
      { ok: false, error: "Server authentication is not configured" },
      500,
    );
  }

  const body = (await c.req.json().catch(() => ({}))) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token) {
    await recordLoginFailure(c.env.DB, ip);
    return c.json({ ok: false, error: "Token is required" }, 400);
  }

  const isValid = await constantTimeCompare(body.token, c.env.ACCESS_TOKEN);
  if (!isValid) {
    await recordLoginFailure(c.env.DB, ip);
    return c.json({ ok: false, error: "Invalid access token" }, 401);
  }

  await resetLoginFailure(c.env.DB, ip);
  await setSessionCookie(c);
  return c.json({ ok: true });
});

app.post("/api/auth/logout", (c) => {
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// --- Vault Header Routes ---
app.get("/api/vault", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT header, rev, created_at FROM vault WHERE id = 1",
  ).first<{
    header: string;
    rev: number;
    created_at: number;
  }>();

  if (!row) {
    return c.json({ ok: false, error: "Vault not initialized" }, 404);
  }

  const epochRow = await c.env.DB.prepare(
    "SELECT value FROM meta WHERE key = 'reset_epoch'",
  ).first<{ value: string }>();

  let parsedHeader: any;
  try {
    parsedHeader = JSON.parse(row.header);
  } catch {
    return c.json({ ok: false, error: "Corrupted vault header in database" }, 500);
  }

  return c.json({
    ok: true,
    header: parsedHeader,
    rev: row.rev,
    createdAt: row.created_at,
    resetEpoch: epochRow?.value ? parseInt(epochRow.value, 10) : 0,
  });
});

app.put("/api/vault", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { header?: any };
  if (!body.header || typeof body.header !== "object") {
    return c.json({ ok: false, error: "Vault header is required" }, 400);
  }

  const headerStr = JSON.stringify(body.header);
  if (headerStr.length > 32768) {
    return c.json(
      { ok: false, error: "Vault header exceeds maximum allowed size" },
      400,
    );
  }
  const now = Date.now();

  try {
    const res = await c.env.DB.prepare(
      "INSERT INTO vault (id, header, rev, created_at) VALUES (1, ?, 1, ?)",
    )
      .bind(headerStr, now)
      .run();

    if (!res.success) {
      return c.json({ ok: false, error: "Failed to create vault" }, 500);
    }

    return c.json({ ok: true, rev: 1 });
  } catch (err: any) {
    return c.json({ ok: false, error: "Vault already exists" }, 409);
  }
});

app.post("/api/vault/rewrap", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    header?: any;
    expectedRev?: number;
  };
  if (
    !body.header ||
    typeof body.header !== "object" ||
    Array.isArray(body.header) ||
    typeof body.expectedRev !== "number" ||
    !Number.isInteger(body.expectedRev) ||
    body.expectedRev < 0
  ) {
    return c.json(
      { ok: false, error: "header and expectedRev are required" },
      400,
    );
  }

  const headerStr = JSON.stringify(body.header);
  if (headerStr.length > 32768) {
    return c.json(
      { ok: false, error: "Vault header exceeds maximum allowed size" },
      400,
    );
  }
  const newRev = body.expectedRev + 1;

  const res = await c.env.DB.prepare(
    "UPDATE vault SET header = ?, rev = ? WHERE id = 1 AND rev = ?",
  )
    .bind(headerStr, newRev, body.expectedRev)
    .run();

  if (res.meta.changes === 0) {
    return c.json(
      { ok: false, error: "Conflict: vault revision mismatch" },
      409,
    );
  }

  // Flag snapshot_dirty so cron builds a fresh snapshot containing the rewrapped vault header
  await c.env.DB.prepare(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('snapshot_dirty', '1')",
  )
    .run()
    .catch(() => {});

  return c.json({ ok: true, rev: newRev });
});

// --- Chunks Upload & Download ---
app.post("/api/chunks", async (c) => {
  const contentLengthHeader = c.req.header("content-length");
  if (!contentLengthHeader) {
    return c.json({ ok: false, error: "Missing Content-Length header" }, 411);
  }

  const contentLength = parseInt(contentLengthHeader, 10);
  const MAX_CHUNK_BYTES = 17 * 1024 * 1024; // 17 MiB cap
  if (
    isNaN(contentLength) ||
    contentLength <= 0 ||
    contentLength > MAX_CHUNK_BYTES
  ) {
    return c.json(
      {
        ok: false,
        error: "Chunk Content-Length invalid or exceeds 17 MiB limit",
      },
      413,
    );
  }

  const uploadId = c.req.header("x-upload-id");
  if (!uploadId || uploadId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(uploadId)) {
    return c.json(
      {
        ok: false,
        error: "Invalid X-Upload-Id (must be hex/uuid up to 64 chars)",
      },
      400,
    );
  }

  const chunkIndexHeader = c.req.header("x-chunk-index");
  if (chunkIndexHeader === undefined || !/^\d+$/.test(chunkIndexHeader)) {
    return c.json(
      { ok: false, error: "Invalid X-Chunk-Index (must be integer 0 to 1999)" },
      400,
    );
  }

  const chunkIndex = parseInt(chunkIndexHeader, 10);
  if (chunkIndex < 0 || chunkIndex > 1999) {
    return c.json(
      { ok: false, error: "Invalid X-Chunk-Index (must be integer 0 to 1999)" },
      400,
    );
  }

  const chunkBlob = await c.req.blob();
  if (chunkBlob.size > MAX_CHUNK_BYTES) {
    return c.json(
      { ok: false, error: "Chunk body exceeds maximum allowed size (17 MiB)" },
      413,
    );
  }

  // S3 compliance: Upload as random-named binary file with no caption
  const randomFileName = `${crypto.randomUUID()}.bin`;
  const tg = new TelegramClient(c.env);

  let tgResult: { messageId: number; fileId: string; size: number };
  try {
    tgResult = await tg.sendDocument(chunkBlob, randomFileName);
  } catch (err: any) {
    if (err instanceof TelegramRateLimitError || err.retryAfter) {
      const retryAfter = err.retryAfter || 5;
      return c.json(
        {
          ok: false,
          error: `Telegram rate limited: retry after ${retryAfter}s`,
          retryAfter,
        },
        429,
        {
          "Retry-After": String(retryAfter),
        },
      );
    }
    const match = err.message?.match(/retry after (\d+)/i);
    if (match) {
      const retryAfter = parseInt(match[1], 10) || 5;
      return c.json(
        {
          ok: false,
          error: `Telegram rate limited: retry after ${retryAfter}s`,
          retryAfter,
        },
        429,
        {
          "Retry-After": String(retryAfter),
        },
      );
    }
    return c.json(
      {
        ok: false,
        error: tg.sanitize(err.message || "Failed to upload chunk to Telegram"),
      },
      502,
    );
  }

  // Check if a pending chunk already existed at (uploadId, chunkIndex)
  const existingPending = await c.env.DB.prepare(
    "SELECT message_id FROM pending_chunks WHERE upload_id = ? AND idx = ?",
  )
    .bind(uploadId, chunkIndex)
    .first<{ message_id: number }>();

  // Record into pending_chunks
  const now = Date.now();
  const chunkSizeBytes = chunkBlob.size || 0;
  const fileNameHeader = c.req.header("x-file-name");
  let fileName: string | null = null;
  if (fileNameHeader) {
    try {
      fileName = decodeURIComponent(fileNameHeader);
    } catch {
      fileName = fileNameHeader;
    }
    fileName = fileName.replace(/[\r\n\0]/g, "").slice(0, 512) || null;
  }

  await c.env.DB.prepare(
    "INSERT OR REPLACE INTO pending_chunks (upload_id, idx, message_id, file_id, created_at, size_bytes, last_seen_at, file_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      uploadId,
      chunkIndex,
      tgResult.messageId,
      tgResult.fileId,
      now,
      chunkSizeBytes,
      now,
      fileName,
    )
    .run();

  // If a superseded message existed, clean it up from Telegram
  if (existingPending && existingPending.message_id !== tgResult.messageId) {
    const { snapshotMsgId, snapshotPartMsgId } = await getProtectedSnapshotIds(
      c.env.DB,
    );

    if (
      !isProtectedMessage(
        existingPending.message_id,
        snapshotMsgId,
        snapshotPartMsgId,
      )
    ) {
      try {
        await tg.deleteMessage(existingPending.message_id);
      } catch {
        try {
          await c.env.DB.prepare(
            "INSERT OR IGNORE INTO stray_messages (message_id, created_at) VALUES (?, ?)",
          )
            .bind(existingPending.message_id, now)
            .run();
        } catch {}
      }
    }
  }

  return c.json({
    ok: true,
    messageId: tgResult.messageId,
    fileId: tgResult.fileId,
    size: tgResult.size,
  });
});

// --- Upload Safety & Keepalive ---
app.post("/api/uploads/keepalive", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const uploadIds: string[] = Array.isArray(body?.uploadIds)
    ? body.uploadIds
    : [];
  if (uploadIds.length === 0) {
    return c.json({ ok: true, count: 0 });
  }

  const validIds = uploadIds.filter(
    (id) =>
      typeof id === "string" &&
      id.length > 0 &&
      id.length <= 64 &&
      /^[a-zA-Z0-9_-]+$/.test(id),
  );
  if (validIds.length === 0) {
    return c.json({ ok: true, count: 0 });
  }

  const now = Date.now();
  let updatedCount = 0;
  for (const id of validIds) {
    const res = await c.env.DB.prepare(
      "UPDATE pending_chunks SET last_seen_at = ? WHERE upload_id = ? OR upload_id = ?",
    )
      .bind(now, id, `${id}_prev`)
      .run();
    updatedCount += res.meta?.changes ?? 1;
  }

  return c.json({ ok: true, count: updatedCount, lastSeenAt: now });
});

// --- Orphan Uploads Discovery & Cleanup ---
app.get("/api/uploads/orphans", async (c) => {
  const excludeParam = c.req.query("exclude") || "";
  const excludeSet = new Set(
    excludeParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

  const includeRecent =
    c.req.query("includeRecent") === "true" ||
    c.req.query("includePausedRecent") === "true" ||
    c.req.query("includePaused36h") === "true";
  // Part D: By default exclude anything with a heartbeat in the last 6 hours (not 36),
  // unless user ticks "Also include recently paused uploads"
  const cutoffMs = includeRecent ? 5 * 60 * 1000 : 6 * 3600 * 1000;
  const cutoffTime = Date.now() - cutoffMs;
  const fortyEightHoursAgo = Date.now() - 48 * 3600 * 1000;

  // Finds pending_chunks belonging to no committed item and older than cutoff without heartbeat
  const orphanRows = await c.env.DB.prepare(
    `SELECT p.upload_id, p.idx, p.message_id, p.file_id, p.created_at, 
            COALESCE(p.size_bytes, 0) as size_bytes,
            (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) as last_seen_at,
            p.file_name
     FROM pending_chunks p
     LEFT JOIN chunks c ON p.message_id = c.message_id
     WHERE c.message_id IS NULL AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) < ?
     ORDER BY p.created_at ASC`,
  )
    .bind(cutoffTime)
    .all<{
      upload_id: string;
      idx: number;
      message_id: number;
      file_id: string;
      created_at: number;
      size_bytes: number;
      last_seen_at: number;
      file_name: string | null;
    }>();

  const grouped = new Map<
    string,
    {
      uploadId: string;
      fileName: string;
      chunkCount: number;
      sizeBytes: number;
      createdAt: number;
      lastSeenAt: number;
      isOver48Hours: boolean;
    }
  >();

  let totalChunks = 0;
  let totalSizeBytes = 0;
  let over48HoursCount = 0;
  let over48HoursBytes = 0;
  const over48HoursMessageIds: number[] = [];
  let oldestCreatedAt: number | null = null;

  for (const r of orphanRows.results) {
    if (
      excludeSet.has(r.upload_id) ||
      (r.upload_id.endsWith("_prev") &&
        excludeSet.has(r.upload_id.replace(/_prev$/, "")))
    ) {
      continue;
    }

    const chunkBytes = r.size_bytes > 0 ? r.size_bytes : 16777216;
    totalChunks++;
    totalSizeBytes += chunkBytes;

    const isOver48 = r.created_at < fortyEightHoursAgo;
    if (isOver48) {
      over48HoursCount++;
      over48HoursBytes += chunkBytes;
      over48HoursMessageIds.push(r.message_id);
    }
    oldestCreatedAt =
      oldestCreatedAt === null
        ? r.created_at
        : Math.min(oldestCreatedAt, r.created_at);

    const existing = grouped.get(r.upload_id);
    if (!existing) {
      grouped.set(r.upload_id, {
        uploadId: r.upload_id,
        fileName:
          r.file_name ||
          (r.upload_id.endsWith("_prev")
            ? "Preview asset"
            : `Upload ${r.upload_id.slice(0, 10)}...`),
        chunkCount: 1,
        sizeBytes: chunkBytes,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
        isOver48Hours: isOver48,
      });
    } else {
      existing.chunkCount += 1;
      existing.sizeBytes += chunkBytes;
      existing.createdAt = Math.min(existing.createdAt, r.created_at);
      existing.lastSeenAt = Math.max(existing.lastSeenAt, r.last_seen_at);
      if (isOver48) existing.isOver48Hours = true;
      if (!existing.fileName && r.file_name) existing.fileName = r.file_name;
    }
  }

  const hoursRemaining =
    oldestCreatedAt !== null
      ? Math.max(
          0,
          Math.floor(
            (48 * 3600 * 1000 - (Date.now() - oldestCreatedAt)) / 3600000,
          ),
        )
      : 48;

  return c.json({
    ok: true,
    orphanCount: totalChunks,
    orphanSizeBytes: totalSizeBytes,
    over48HoursCount,
    over48HoursBytes,
    over48HoursMessageIds,
    hoursRemaining,
    cutoffMs,
    includePausedRecent: includeRecent,
    includePaused36h: includeRecent,
    orphans: Array.from(grouped.values()),
  });
});

async function syncLeftoverMeta(db: D1Database, cutoffTime?: number) {
  const sixHoursAgo = cutoffTime ?? Date.now() - 6 * 3600 * 1000;
  const leftoverRow = await db
    .prepare(
      `SELECT count(*) as count,
              COALESCE(SUM(COALESCE(p.size_bytes, 16777216)), 0) as size_bytes,
              MIN(p.created_at) as oldest_created_at
       FROM pending_chunks p
       LEFT JOIN chunks c ON p.message_id = c.message_id
       WHERE c.message_id IS NULL AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) < ?`,
    )
    .bind(sixHoursAgo)
    .first<{
      count: number;
      size_bytes: number;
      oldest_created_at: number | null;
    }>();

  const leftoverCount = leftoverRow?.count || 0;
  const leftoverBytes = leftoverRow?.size_bytes || 0;
  const oldestCreatedAt = leftoverRow?.oldest_created_at ?? null;
  const hoursRemaining =
    oldestCreatedAt !== null
      ? Math.max(
          0,
          Math.floor(
            (48 * 3600 * 1000 - (Date.now() - oldestCreatedAt)) / 3600000,
          ),
        )
      : 48;

  await db.batch([
    db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('leftover_chunks_count', ?)",
      )
      .bind(String(leftoverCount)),
    db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('leftover_chunks_bytes', ?)",
      )
      .bind(String(leftoverBytes)),
    db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('leftover_last_counted_at', ?)",
      )
      .bind(new Date().toISOString()),
    db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('leftover_hours_remaining', ?)",
      )
      .bind(String(hoursRemaining)),
  ]);

  return { leftoverCount, leftoverBytes, hoursRemaining };
}

const handleOrphanCleanup = async (c: Context<{ Bindings: Env }>) => {
  const body = await c.req.json().catch(() => ({}));
  const excludeUploadIds: string[] = Array.isArray(body?.excludeUploadIds)
    ? body.excludeUploadIds
    : [];
  const excludeSet = new Set(excludeUploadIds);
  const includeRecent = Boolean(
    body?.includePausedRecent || body?.includeRecent || body?.includePaused36h,
  );

  const queryLimit = c.req.query("limit");
  const rawLimit = queryLimit || body?.limit;
  const parsedLimit = parseInt(rawLimit?.toString() || "15", 10);
  const limit = Math.min(
    Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 15),
    25,
  );

  // Part D: By default exclude anything with a heartbeat in the last 6 hours (not 36),
  // unless user ticks "Also include recently paused uploads" or clicks cleanup
  const cutoffMs = includeRecent ? 0 : 6 * 3600 * 1000;
  const cutoffTime = Date.now() - cutoffMs;
  const fortyEightHoursAgo = Date.now() - 48 * 3600 * 1000;
  const tg = new TelegramClient(c.env);

  // Protected messages safety invariant: never touch message 255 or current snapshot messages
  const { snapshotMsgId, snapshotPartMsgId } = await getProtectedSnapshotIds(
    c.env.DB,
  );

  // 1. Get total eligible count before this batch
  const countRow = await c.env.DB.prepare(
    `SELECT COUNT(*) as total_count
     FROM pending_chunks p
     LEFT JOIN chunks c ON p.message_id = c.message_id
     WHERE c.message_id IS NULL AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) <= ?`,
  )
    .bind(cutoffTime)
    .first<{ total_count: number }>();
  const totalEligible = countRow?.total_count || 0;

  // 2. Fetch batch of orphan rows
  const orphanRows = await c.env.DB.prepare(
    `SELECT p.upload_id, p.idx, p.message_id, p.file_id, p.created_at, 
            COALESCE(p.size_bytes, 0) as size_bytes,
            (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) as last_seen_at
     FROM pending_chunks p
     LEFT JOIN chunks c ON p.message_id = c.message_id
     WHERE c.message_id IS NULL AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) <= ?
     ORDER BY p.created_at ASC
     LIMIT ?`,
  )
    .bind(cutoffTime, limit)
    .all<{
      upload_id: string;
      idx: number;
      message_id: number;
      file_id: string;
      created_at: number;
      size_bytes: number;
      last_seen_at: number;
    }>();

  let deletedCount = 0;
  let deletedBytes = 0;
  const failedList: Array<{
    messageId: number;
    error: string;
    over48Hours: boolean;
  }> = [];
  const over48HoursList: Array<{
    messageId: number;
    error: string;
  }> = [];

  for (const row of orphanRows.results) {
    if (isProtectedMessage(row.message_id, snapshotMsgId, snapshotPartMsgId))
      continue;
    if (
      excludeSet.has(row.upload_id) ||
      (row.upload_id.endsWith("_prev") &&
        excludeSet.has(row.upload_id.replace(/_prev$/, "")))
    ) {
      continue;
    }

    // Invariant check: verify message does NOT belong to committed items
    const committedCheck = await c.env.DB.prepare(
      "SELECT 1 FROM chunks WHERE message_id = ? LIMIT 1",
    )
      .bind(row.message_id)
      .first();
    if (committedCheck) {
      await c.env.DB.prepare(
        "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
      )
        .bind(row.upload_id, row.idx)
        .run();
      continue;
    }

    // Part D.5: Leftovers already older than 48 hours cannot be removed by Telegram bot API.
    if (row.created_at < fortyEightHoursAgo) {
      const errItem = {
        messageId: row.message_id,
        error: "Can't be removed (older than 2 days)",
        over48Hours: true,
      };
      failedList.push(errItem);
      over48HoursList.push({
        messageId: row.message_id,
        error: "Can't be removed (older than 2 days)",
      });
      // When explicit cleanup is requested, prune the un-deletable record from pending_chunks
      // so the database is kept clean and the user is not stuck with permanent warning banners.
      if (includeRecent) {
        await c.env.DB.prepare(
          "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
        )
          .bind(row.upload_id, row.idx)
          .run();
      }
      continue;
    }

    try {
      await tg.deleteMessage(row.message_id);
      invalidateChunkCaches([row.file_id]);
      await c.env.DB.prepare(
        "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
      )
        .bind(row.upload_id, row.idx)
        .run();
      deletedCount++;
      deletedBytes += row.size_bytes > 0 ? row.size_bytes : 16777216;
    } catch (err: any) {
      if (
        err?.message &&
        /not found|cannot be deleted|message to delete not found/i.test(
          err.message,
        )
      ) {
        invalidateChunkCaches([row.file_id]);
        await c.env.DB.prepare(
          "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
        )
          .bind(row.upload_id, row.idx)
          .run();
        deletedCount++;
        deletedBytes += row.size_bytes > 0 ? row.size_bytes : 16777216;
      } else {
        failedList.push({
          messageId: row.message_id,
          error: err.message || "Failed to delete message",
          over48Hours: false,
        });
      }
    }
  }

  // Sync remaining leftover count & bytes in meta so stats immediately reflect cleanup
  await syncLeftoverMeta(c.env.DB, cutoffTime);

  const remainingCount = Math.max(
    0,
    totalEligible - deletedCount - over48HoursList.length,
  );

  return c.json({
    ok: true,
    deletedCount,
    deletedBytes,
    remainingCount,
    failedCount: failedList.length,
    failedList,
    over48HoursCount: over48HoursList.length,
    over48HoursList,
    notice:
      failedList.length > 0
        ? "Telegram Bot API prevents deleting messages older than 48 hours."
        : null,
  });
};

app.post("/api/uploads/orphans/cleanup", handleOrphanCleanup);
app.post("/api/cleanup/pending-chunks", handleOrphanCleanup);

// Prune stale >48h records from database metadata ONLY after user confirmation (Fix 6)
app.post("/api/cleanup/stale-records", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    messageIds?: number[];
    pruneAllOver48h?: boolean;
  };
  const fortyEightHoursAgo = Date.now() - 48 * 3600 * 1000;
  let prunedCount = 0;

  if (body.pruneAllOver48h) {
    const res = await c.env.DB.prepare(
      "DELETE FROM pending_chunks WHERE created_at < ? AND message_id NOT IN (SELECT message_id FROM chunks)",
    )
      .bind(fortyEightHoursAgo)
      .run();
    prunedCount = res.meta.changes || 0;
  } else if (Array.isArray(body.messageIds) && body.messageIds.length > 0) {
    for (const mid of body.messageIds) {
      if (typeof mid !== "number" || !Number.isInteger(mid) || mid <= 0)
        continue;
      const res = await c.env.DB.prepare(
        "DELETE FROM pending_chunks WHERE message_id = ? AND created_at < ? AND message_id NOT IN (SELECT message_id FROM chunks)",
      )
        .bind(mid, fortyEightHoursAgo)
        .run();
      prunedCount += res.meta.changes || 0;
    }
  }

  await syncLeftoverMeta(c.env.DB);

  return c.json({ ok: true, prunedCount });
});

// --- Upload Session Status & Resume (Section 5.1) ---
app.get("/api/uploads/:uploadId", async (c) => {
  const uploadId = c.req.param("uploadId");
  if (
    !uploadId ||
    typeof uploadId !== "string" ||
    uploadId.length > 64 ||
    !/^[a-zA-Z0-9_-]+$/.test(uploadId)
  ) {
    return c.json({ ok: false, error: "Invalid upload ID" }, 400);
  }

  const rows = await c.env.DB.prepare(
    "SELECT idx, message_id, file_id, created_at, COALESCE(size_bytes, 0) as size_bytes FROM pending_chunks WHERE upload_id = ? ORDER BY idx ASC",
  )
    .bind(uploadId)
    .all<{
      idx: number;
      message_id: number;
      file_id: string;
      created_at: number;
      size_bytes: number;
    }>();

  return c.json({
    ok: true,
    uploadId,
    chunks: rows.results.map((r) => ({
      idx: r.idx,
      messageId: r.message_id,
      fileId: r.file_id,
      createdAt: r.created_at,
      size: r.size_bytes,
    })),
  });
});

// Bounded in-memory caches to accelerate chunk serving & eliminate duplicate D1/Telegram lookups
const chunkExistsCache = new Set<string>();
const filePathCache = new Map<string, { path: string; expires: number }>();

function invalidateChunkCaches(fileIds: string[]): void {
  for (const fid of fileIds) {
    if (!fid) continue;
    chunkExistsCache.delete(fid);
    filePathCache.delete(fid);
  }
}

async function batchD1(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 100,
): Promise<D1Result[]> {
  const allResults: D1Result[] = [];
  for (let i = 0; i < statements.length; i += chunkSize) {
    const res = await db.batch(statements.slice(i, i + chunkSize));
    allResults.push(...res);
  }
  return allResults;
}

function getCachedFilePath(fileId: string): string | null {
  const entry = filePathCache.get(fileId);
  if (!entry) return null;
  if (Date.now() > entry.expires) {
    filePathCache.delete(fileId);
    return null;
  }
  return entry.path;
}

function setCachedFilePath(fileId: string, path: string): void {
  if (filePathCache.size > 2000) {
    const oldestKey = filePathCache.keys().next().value;
    if (oldestKey) filePathCache.delete(oldestKey);
  }
  filePathCache.set(fileId, {
    path,
    expires: Date.now() + 50 * 60 * 1000, // 50 min TTL (Telegram paths are valid for at least 1 hour)
  });
}

app.get("/api/chunks/:fileId", async (c) => {
  const fileId = c.req.param("fileId");
  if (!fileId || typeof fileId !== "string" || fileId.length > 128) {
    return c.json({ ok: false, error: "Invalid fileId parameter" }, 400);
  }

  // Confirm fileId exists in chunks, pending_chunks, or active snapshot metadata (memory cache or D1 lookup)
  if (!chunkExistsCache.has(fileId)) {
    const chunkExists = await c.env.DB.prepare(
      `SELECT file_id FROM chunks WHERE file_id = ?
       UNION SELECT file_id FROM pending_chunks WHERE file_id = ?
       UNION SELECT value AS file_id FROM meta WHERE key IN ('last_snapshot_part_file_id', 'last_snapshot_head_file_id') AND value = ?
       LIMIT 1`,
    )
      .bind(fileId, fileId, fileId)
      .first<{ file_id: string }>();

    if (!chunkExists) {
      return c.json({ ok: false, error: "Chunk not found in vault" }, 404);
    }
    if (chunkExistsCache.size > 5000) {
      const oldest = chunkExistsCache.values().next().value;
      if (oldest) chunkExistsCache.delete(oldest);
    }
    chunkExistsCache.add(fileId);
  }

  const tg = new TelegramClient(c.env);

  try {
    let filePath = getCachedFilePath(fileId);
    let downloadRes: Response;

    if (filePath) {
      try {
        downloadRes = await tg.getDownloadStream(filePath);
      } catch (err: any) {
        if (err instanceof TelegramRateLimitError || err?.status === 429) {
          throw err;
        }
        // Invalidate stale cached Telegram file_path and resolve fresh one
        filePathCache.delete(fileId);
        filePath = await tg.getFile(fileId);
        setCachedFilePath(fileId, filePath);
        downloadRes = await tg.getDownloadStream(filePath);
      }
    } else {
      filePath = await tg.getFile(fileId);
      setCachedFilePath(fileId, filePath);
      downloadRes = await tg.getDownloadStream(filePath);
    }

    // Stream directly to client without buffering in Worker memory!
    const responseHeaders: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "private, max-age=31536000, immutable",
    };
    const contentLength = downloadRes.headers.get("content-length");
    if (contentLength) {
      responseHeaders["Content-Length"] = contentLength;
    }

    return new Response(downloadRes.body, {
      status: 200,
      headers: responseHeaders,
    });
  } catch (err: any) {
    if (err instanceof TelegramRateLimitError || err.retryAfter) {
      const retryAfter = err.retryAfter || 5;
      return c.json(
        {
          ok: false,
          error: `Telegram rate limited: retry after ${retryAfter}s`,
          retryAfter,
        },
        429,
        {
          "Retry-After": String(retryAfter),
        },
      );
    }
    const errStatus =
      err?.status === 404 || /wrong file_id|file not found/i.test(err?.message || "")
        ? 404
        : err?.status === 504 || /timed out|abort/i.test(err?.message || "")
          ? 504
          : 502;
    return c.json(
      { ok: false, error: tg.sanitize(err.message || "Chunk download failed") },
      errStatus,
    );
  }
});

// --- Upload Cancellation & Cleanup (DATA-01) ---
const handleCancelUpload = async (
  c: Context<{ Bindings: Env }>,
  uploadId: string,
) => {
  if (
    !uploadId ||
    typeof uploadId !== "string" ||
    uploadId.length > 64 ||
    !/^[a-zA-Z0-9_-]+$/.test(uploadId)
  ) {
    return c.json({ ok: false, error: "Invalid upload ID" }, 400);
  }

  const queryLimit = c.req.query("limit");
  const body = await c.req.json().catch(() => ({}));
  const rawLimit = queryLimit || body?.limit;
  const parsedLimit = parseInt(rawLimit?.toString() || "15", 10);
  const limit = Math.min(
    Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 15),
    25,
  );

  const tg = new TelegramClient(c.env);
  const prevUploadId = `${uploadId}_prev`;
  const fortyEightHoursAgo = Date.now() - 48 * 3600 * 1000;

  // Protected messages safety invariant: never touch message 255 or current snapshot messages
  const { snapshotMsgId, snapshotPartMsgId } = await getProtectedSnapshotIds(
    c.env.DB,
  );

  // 0. Total pending count before batch
  const countRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as count FROM pending_chunks WHERE upload_id = ? OR upload_id = ?",
  )
    .bind(uploadId, prevUploadId)
    .first<{ count: number }>();
  const totalCount = countRow?.count || 0;

  // 1. Fetch pending chunks for this upload (including preview chunks) capped at batch limit
  const pendingRows = await c.env.DB.prepare(
    "SELECT upload_id, idx, message_id, file_id, created_at, COALESCE(size_bytes, 0) as size_bytes FROM pending_chunks WHERE upload_id = ? OR upload_id = ? ORDER BY idx ASC LIMIT ?",
  )
    .bind(uploadId, prevUploadId, limit)
    .all<{
      upload_id: string;
      idx: number;
      message_id: number;
      file_id: string;
      created_at: number;
      size_bytes: number;
    }>();

  let deletedCount = 0;
  let deletedBytes = 0;
  const failedList: Array<{ messageId: number; error: string }> = [];
  const over48HoursList: Array<{ messageId: number; error: string }> = [];

  for (const row of pendingRows.results) {
    // Invariant protection: never delete pinned snapshot or setup message 255
    if (isProtectedMessage(row.message_id, snapshotMsgId, snapshotPartMsgId))
      continue;

    // Safety: verify chunk does not belong to a committed item
    const committedCheck = await c.env.DB.prepare(
      "SELECT 1 FROM chunks WHERE message_id = ? LIMIT 1",
    )
      .bind(row.message_id)
      .first();
    if (committedCheck) {
      await c.env.DB.prepare(
        "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
      )
        .bind(row.upload_id, row.idx)
        .run();
      continue;
    }

    if (row.created_at && row.created_at < fortyEightHoursAgo) {
      const errItem = {
        messageId: row.message_id,
        error: "Can't be removed from Telegram (older than 2 days)",
      };
      failedList.push(errItem);
      over48HoursList.push(errItem);
      continue;
    }

    try {
      await tg.deleteMessage(row.message_id);
      invalidateChunkCaches([row.file_id]);
      await c.env.DB.prepare(
        "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
      )
        .bind(row.upload_id, row.idx)
        .run();
      deletedCount++;
      deletedBytes += row.size_bytes > 0 ? row.size_bytes : 16777216;
    } catch (err: any) {
      failedList.push({
        messageId: row.message_id,
        error: err.message || "Failed to delete message",
      });
    }
  }

  const remainingCount = Math.max(
    0,
    totalCount - deletedCount - over48HoursList.length,
  );

  return c.json({
    ok: failedList.length === 0 || deletedCount > 0,
    deletedCount,
    deletedBytes,
    remainingCount,
    failedCount: failedList.length,
    failedMessages: failedList,
    over48HoursCount: over48HoursList.length,
    over48HoursMessages: over48HoursList,
  });
};

app.delete("/api/uploads/:uploadId", async (c) => {
  return handleCancelUpload(c, c.req.param("uploadId"));
});

// Endpoint alias for upload cancel (Part E.2)
app.post("/api/upload/cancel", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { uploadId?: string };
  const uploadId = body?.uploadId;
  if (!uploadId || typeof uploadId !== "string") {
    return c.json({ ok: false, error: "uploadId is required" }, 400);
  }
  return handleCancelUpload(c, uploadId);
});

// --- Items (Encrypted Manifests) ---
app.get("/api/items", async (c) => {
  const parsedSince = parseInt(c.req.query("since") || "0", 10);
  const since =
    Number.isFinite(parsedSince) && parsedSince >= 0 ? parsedSince : 0;
  const parsedLimit = parseInt(c.req.query("limit") || "100", 10);
  const limit = Math.min(
    Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 100),
    500,
  );

  const items = await c.env.DB.prepare(
    "SELECT id, seq, rev, manifest, size_bytes, chunk_count, created_at FROM items WHERE seq > ? ORDER BY seq ASC LIMIT ?",
  )
    .bind(since, limit)
    .all<{
      id: string;
      seq: number;
      rev: number;
      manifest: string;
      size_bytes: number;
      chunk_count: number;
      created_at: number;
    }>();

  const tombstones = await c.env.DB.prepare(
    "SELECT seq, id FROM tombstones WHERE seq > ? ORDER BY seq ASC LIMIT ?",
  )
    .bind(since, limit)
    .all<{ seq: number; id: string }>();

  const itemsSaturated = items.results.length === limit;
  const tombsSaturated = tombstones.results.length === limit;

  let filteredItems = items.results;
  let filteredTombstones = tombstones.results;
  let maxSeq = since;

  if (itemsSaturated && tombsSaturated) {
    const lastItemSeq = items.results[items.results.length - 1].seq;
    const lastTombSeq = tombstones.results[tombstones.results.length - 1].seq;
    maxSeq = Math.min(lastItemSeq, lastTombSeq);
    filteredItems = items.results.filter((it) => it.seq <= maxSeq);
    filteredTombstones = tombstones.results.filter((t) => t.seq <= maxSeq);
  } else if (itemsSaturated) {
    maxSeq = items.results[items.results.length - 1].seq;
    filteredTombstones = tombstones.results.filter((t) => t.seq <= maxSeq);
  } else if (tombsSaturated) {
    maxSeq = tombstones.results[tombstones.results.length - 1].seq;
    filteredItems = items.results.filter((it) => it.seq <= maxSeq);
  } else {
    for (const it of items.results) {
      if (it.seq > maxSeq) maxSeq = it.seq;
    }
    for (const t of tombstones.results) {
      if (t.seq > maxSeq) maxSeq = t.seq;
    }
  }

  return c.json({
    ok: true,
    items: filteredItems.map((i) => ({
      id: i.id,
      seq: i.seq,
      rev: i.rev,
      manifest: i.manifest,
      sizeBytes: i.size_bytes,
      chunkCount: i.chunk_count,
      createdAt: i.created_at,
    })),
    tombstones: filteredTombstones,
    nextSeq: maxSeq,
    hasMore: itemsSaturated || tombsSaturated,
  });
});

function isValidChunkInput(ch: any): ch is {
  idx: number;
  messageId: number;
  fileId: string;
  size: number;
} {
  return (
    Boolean(ch) &&
    typeof ch === "object" &&
    Number.isInteger(ch.idx) &&
    ch.idx >= 0 &&
    ch.idx <= 100000 &&
    Number.isInteger(ch.messageId) &&
    ch.messageId > 0 &&
    typeof ch.fileId === "string" &&
    ch.fileId.length > 0 &&
    ch.fileId.length <= 128 &&
    typeof ch.size === "number" &&
    Number.isFinite(ch.size) &&
    ch.size >= 0
  );
}

app.post("/api/items", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    id: string;
    manifest: string; // hex
    thumb?: string; // hex (optional for folders / zero-chunk items)
    chunks: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }>;
    sizeBytes: number;
    chunkCount: number;
    uploadId?: string;
  };

  if (
    !body.id ||
    typeof body.id !== "string" ||
    body.id.length > 64 ||
    !body.manifest ||
    typeof body.manifest !== "string" ||
    body.manifest.length > 131072 ||
    !Array.isArray(body.chunks) ||
    body.chunks.length > 2000 ||
    !body.chunks.every(isValidChunkInput) ||
    (body.thumb !== undefined &&
      body.thumb !== null &&
      typeof body.thumb === "string" &&
      body.thumb.length > 524288)
  ) {
    return c.json({ ok: false, error: "Invalid commit payload" }, 400);
  }

  // Idempotency check (Section 5.2): if item already exists with this ID, return success idempotently
  const existingItem = await c.env.DB.prepare(
    "SELECT id, seq, rev FROM items WHERE id = ?",
  )
    .bind(body.id)
    .first<{ id: string; seq: number; rev: number }>();

  if (existingItem) {
    if (body.uploadId) {
      await c.env.DB.prepare(
        "DELETE FROM pending_chunks WHERE upload_id = ? OR upload_id = ?",
      )
        .bind(body.uploadId, `${body.uploadId}_prev`)
        .run()
        .catch(() => {});
    }
    return c.json({ ok: true, seq: existingItem.seq, idempotent: true });
  }

  // Atomic seq counter increment with retry on concurrent sequence collision
  let retries = 0;
  let newSeq = 0;
  while (retries < 5) {
    try {
      const seqRes = await c.env.DB.prepare(
        "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq_counter' RETURNING value",
      ).first<{ value: string }>();

      newSeq = parseInt(seqRes?.value || "1", 10);
      const now = Date.now();

      const statements: D1PreparedStatement[] = [
        c.env.DB.prepare(
          "INSERT OR REPLACE INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)",
        ).bind(
          body.id,
          newSeq,
          body.manifest,
          body.sizeBytes ?? 0,
          body.chunkCount ?? body.chunks.length,
          now,
        ),
        c.env.DB.prepare("DELETE FROM tombstones WHERE id = ?").bind(body.id),
      ];

      if (body.thumb) {
        if (
          typeof body.thumb === "string" &&
          (!/^[0-9a-fA-F]*$/.test(body.thumb) || body.thumb.length % 2 !== 0)
        ) {
          statements.push(
            c.env.DB.prepare(
              "INSERT OR REPLACE INTO thumbs (item_id, bytes, thumb_blob) VALUES (?, ?, NULL)",
            ).bind(body.id, body.thumb),
          );
        } else {
          const rawBytes =
            typeof body.thumb === "string"
              ? hexToBytes(body.thumb)
              : toUint8Array(body.thumb);
          statements.push(
            c.env.DB.prepare(
              "INSERT OR REPLACE INTO thumbs (item_id, bytes, thumb_blob) VALUES (?, '', ?)",
            ).bind(body.id, rawBytes),
          );
        }
      }

      for (const ch of body.chunks) {
        statements.push(
          c.env.DB.prepare(
            "INSERT OR REPLACE INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
          ).bind(body.id, ch.idx, ch.messageId, ch.fileId, ch.size),
        );
        statements.push(
          c.env.DB.prepare(
            "DELETE FROM pending_chunks WHERE message_id = ?",
          ).bind(ch.messageId),
        );
      }

      if (body.uploadId) {
        statements.push(
          c.env.DB.prepare(
            "DELETE FROM pending_chunks WHERE upload_id = ? OR upload_id = ?",
          ).bind(body.uploadId, `${body.uploadId}_prev`),
        );
      }

      await batchD1(c.env.DB, statements, 100);
      return c.json({ ok: true, seq: newSeq });
    } catch (err: any) {
      if (
        err.message &&
        (err.message.includes("UNIQUE") || err.message.includes("constraint"))
      ) {
        retries++;
        await new Promise((r) => setTimeout(r, Math.random() * 50 + 20));
        continue;
      }
      return c.json({ ok: false, error: err.message || "Commit failed" }, 500);
    }
  }

  return c.json(
    {
      ok: false,
      error: "Failed to allocate unique sequence after max retries",
    },
    500,
  );
});

app.put("/api/items/:id", async (c) => {
  const id = c.req.param("id");
  if (!id || typeof id !== "string" || id.length > 64) {
    return c.json({ ok: false, error: "Invalid item ID" }, 400);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    manifest: string;
    expectedRev: number;
    chunks?: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }>;
  };

  if (
    !body.manifest ||
    typeof body.manifest !== "string" ||
    body.manifest.length > 131072 ||
    typeof body.expectedRev !== "number" ||
    !Number.isInteger(body.expectedRev) ||
    body.expectedRev < 0 ||
    (body.chunks !== undefined &&
      (!Array.isArray(body.chunks) ||
        body.chunks.length > 2000 ||
        !body.chunks.every(isValidChunkInput)))
  ) {
    return c.json(
      { ok: false, error: "Invalid manifest, expectedRev, or chunks payload" },
      400,
    );
  }

  let retries = 0;
  let newSeq = 0;
  const newRev = body.expectedRev + 1;

  while (retries < 5) {
    try {
      const seqRes = await c.env.DB.prepare(
        "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq_counter' RETURNING value",
      ).first<{ value: string }>();
      newSeq = parseInt(seqRes?.value || "1", 10);

      const statements: D1PreparedStatement[] = [
        c.env.DB.prepare(
          "UPDATE items SET manifest = ?, rev = ?, seq = ? WHERE id = ? AND rev = ?",
        ).bind(body.manifest, newRev, newSeq, id, body.expectedRev),
      ];

      if (Array.isArray(body.chunks)) {
        for (const ch of body.chunks) {
          statements.push(
            c.env.DB.prepare(
              "INSERT OR REPLACE INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
            ).bind(id, ch.idx, ch.messageId, ch.fileId, ch.size),
          );
          statements.push(
            c.env.DB.prepare(
              "DELETE FROM pending_chunks WHERE message_id = ?",
            ).bind(ch.messageId),
          );
        }
      }

      const results =
        statements.length <= 100
          ? await c.env.DB.batch(statements)
          : await c.env.DB.batch([statements[0]]);
      if (results[0].meta.changes === 0) {
        const existing = await c.env.DB.prepare(
          "SELECT rev FROM items WHERE id = ?",
        )
          .bind(id)
          .first<{ rev: number }>();

        if (!existing) {
          return c.json({ ok: false, error: "Item not found" }, 404);
        }

        return c.json(
          {
            ok: false,
            error: "Conflict: revision mismatch",
            currentRev: existing.rev,
          },
          409,
        );
      }

      if (statements.length > 100) {
        await batchD1(c.env.DB, statements.slice(1), 100);
      }

      return c.json({ ok: true, rev: newRev, seq: newSeq });
    } catch (err: any) {
      if (
        String(err?.message || "").includes(
          "UNIQUE constraint failed: items.seq",
        ) &&
        retries < 4
      ) {
        retries++;
        await new Promise((r) =>
          setTimeout(r, 20 * Math.pow(2, retries) + Math.random() * 20),
        );
        continue;
      }
      throw err;
    }
  }

  return c.json(
    { ok: false, error: "Failed to update item sequence after retries" },
    500,
  );
});

app.delete("/api/items/:id", async (c) => {
  const id = c.req.param("id");
  if (!id || typeof id !== "string" || id.length > 64) {
    return c.json({ ok: false, error: "Invalid item ID" }, 400);
  }

  // Verify item exists before creating tombstones or touching seq counter
  const existingItem = await c.env.DB.prepare(
    "SELECT id FROM items WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string }>();

  if (!existingItem) {
    // Check if already deleted (idempotent delete)
    const existingTombstone = await c.env.DB.prepare(
      "SELECT seq FROM tombstones WHERE id = ?",
    )
      .bind(id)
      .first<{ seq: number }>();

    if (existingTombstone) {
      return c.json({
        ok: true,
        tombstoneSeq: existingTombstone.seq,
        deletedChunks: 0,
        failedMessages: [],
        idempotent: true,
      });
    }

    return c.json({ ok: false, error: "Item not found" }, 404);
  }

  const tg = new TelegramClient(c.env);

  // Protected messages safety invariant: never touch message 255 or snapshot messages
  const { snapshotMsgId, snapshotPartMsgId } = await getProtectedSnapshotIds(
    c.env.DB,
  );

  // 1. Fetch chunks to delete Telegram messages
  const chunkRows = await c.env.DB.prepare(
    "SELECT message_id, file_id, idx FROM chunks WHERE item_id = ?",
  )
    .bind(id)
    .all<{ message_id: number; file_id: string; idx: number }>();

  const messageIds = chunkRows.results.map((r) => r.message_id);

  // Safety invariant check (Requirement 2.1):
  // Ensure NO message ID is referenced by ANY other live or trashed item in chunks table.
  // Chunk queries in batches of 90 to stay strictly under D1/SQLite 100-bind-parameter limit.
  if (messageIds.length > 0) {
    for (let i = 0; i < messageIds.length; i += 90) {
      const slice = messageIds.slice(i, i + 90);
      const placeholders = slice.map(() => "?").join(",");
      const sharedChunks = await c.env.DB.prepare(
        `SELECT item_id, message_id FROM chunks WHERE message_id IN (${placeholders}) AND item_id != ?`,
      )
        .bind(...slice, id)
        .all<{ item_id: string; message_id: number }>();

      if (sharedChunks.results && sharedChunks.results.length > 0) {
        return c.json(
          {
            ok: false,
            error: `Safety invariant violation: message #${sharedChunks.results[0].message_id} is referenced by another item (${sharedChunks.results[0].item_id}). Deletion aborted.`,
          },
          409,
        );
      }
    }
  }

  // Delete Telegram messages for this item, tracking failures without pretending they succeeded
  const failedMessages: Array<{ messageId: number; error: string }> = [];
  let deletedChunks = 0;

  const validChunks = chunkRows.results.filter(
    (ch) => !isProtectedMessage(ch.message_id, snapshotMsgId, snapshotPartMsgId),
  );
  const validMessageIds = validChunks.map((ch) => ch.message_id);

  if (validMessageIds.length > 0) {
    try {
      // Fast path: batch delete messages using Telegram's deleteMessages API (up to 100 at a time)
      for (let i = 0; i < validMessageIds.length; i += 100) {
        const batch = validMessageIds.slice(i, i + 100);
        await tg.deleteMessages(batch);
      }
      deletedChunks += validMessageIds.length;
    } catch {
      // Fallback: delete in parallel if deleteMessages fails or is unsupported
      const deletePromises = validChunks.map(async (ch) => {
        try {
          await tg.deleteMessage(ch.message_id);
          deletedChunks++;
        } catch (err: any) {
          const errStr = err?.message || String(err);
          failedMessages.push({ messageId: ch.message_id, error: errStr });
        }
      });
      await Promise.all(deletePromises);
    }
  }

  // 2. Increment seq and record tombstone
  const seqRes = await c.env.DB.prepare(
    "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq_counter' RETURNING value",
  ).first<{ value: string }>();
  const tombstoneSeq = parseInt(seqRes?.value || "1", 10);

  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT OR REPLACE INTO tombstones (seq, id) VALUES (?, ?)",
    ).bind(tombstoneSeq, id),
    c.env.DB.prepare("DELETE FROM chunks WHERE item_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM thumbs WHERE item_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM items WHERE id = ?").bind(id),
  ]);

  invalidateChunkCaches(chunkRows.results.map((r) => r.file_id));

  return c.json({
    ok: true,
    tombstoneSeq,
    deletedChunks,
    failedMessages,
  });
});

// --- Retry Deleting Telegram Messages Endpoint ---
app.post("/api/messages/delete", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    messageIds?: number[];
  };
  if (
    !Array.isArray(body.messageIds) ||
    body.messageIds.length === 0 ||
    body.messageIds.length > 500
  ) {
    return c.json({ ok: false, error: "messageIds array required" }, 400);
  }
  const tg = new TelegramClient(c.env);
  const { snapshotMsgId, snapshotPartMsgId } = await getProtectedSnapshotIds(
    c.env.DB,
  );

  const results: Array<{ messageId: number; ok: boolean; error?: string }> = [];
  for (const mid of body.messageIds) {
    if (typeof mid !== "number" || !Number.isInteger(mid) || mid <= 0) {
      results.push({
        messageId: mid,
        ok: false,
        error: "Invalid message ID",
      });
      continue;
    }

    if (isProtectedMessage(mid, snapshotMsgId, snapshotPartMsgId)) {
      results.push({
        messageId: mid,
        ok: false,
        error: "Protected system message",
      });
      continue;
    }

    // Safety guard: Verify message does not belong to an active committed file
    const inActiveChunks = await c.env.DB.prepare(
      "SELECT 1 FROM chunks WHERE message_id = ? LIMIT 1",
    )
      .bind(mid)
      .first();
    if (inActiveChunks) {
      results.push({
        messageId: mid,
        ok: false,
        error: "Cannot delete message: belongs to an active committed file",
      });
      continue;
    }

    try {
      await tg.deleteMessage(mid);
      results.push({ messageId: mid, ok: true });
    } catch (err: any) {
      results.push({
        messageId: mid,
        ok: false,
        error: err?.message || String(err),
      });
    }
  }
  return c.json({ ok: true, results });
});

// --- Batch Thumbnails ---
app.get("/api/thumbs", async (c) => {
  const idsParam = c.req.query("ids") || "";
  const ids = idsParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (ids.length === 0) {
    return c.json({ ok: true, thumbs: {} });
  }

  if (ids.length > 64) {
    return c.json(
      { ok: false, error: "Maximum 64 thumbnail IDs allowed per request" },
      400,
    );
  }

  const placeholders = ids.map(() => "?").join(",");
  const rows = await c.env.DB.prepare(
    `SELECT item_id, bytes, thumb_blob FROM thumbs WHERE item_id IN (${placeholders})`,
  )
    .bind(...ids)
    .all<{ item_id: string; bytes: string | null; thumb_blob: any }>();

  const thumbMap: Record<string, string> = {};
  for (const row of rows.results) {
    if (row.thumb_blob) {
      const u8 = toUint8Array(row.thumb_blob);
      if (u8.length > 0) {
        thumbMap[row.item_id] = bytesToHex(u8);
        continue;
      }
    }
    if (row.bytes) {
      thumbMap[row.item_id] = row.bytes;
    }
  }

  return c.json({ ok: true, thumbs: thumbMap });
});

const handleThumbUpload = async (c: any) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    itemId?: string;
    bytes?: string;
  };

  if (
    !body.itemId ||
    typeof body.itemId !== "string" ||
    !body.bytes ||
    typeof body.bytes !== "string"
  ) {
    return c.json(
      { ok: false, error: "itemId and hex bytes string required" },
      400,
    );
  }

  // Validate itemId shape: max 64 alphanumeric / hyphen / underscore characters
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(body.itemId)) {
    return c.json(
      {
        ok: false,
        error:
          "Invalid itemId format (must be 1-64 alphanumeric/dash/underscore)",
      },
      400,
    );
  }

  // Validate bytes format: must be valid hex characters
  if (!/^[0-9a-fA-F]+$/.test(body.bytes)) {
    return c.json(
      { ok: false, error: "Invalid bytes format (must be valid hexadecimal)" },
      400,
    );
  }

  // Validate size limit: max 256 KiB decoded = 524,288 hex characters
  const MAX_THUMB_HEX_CHARS = 524288;
  if (body.bytes.length > MAX_THUMB_HEX_CHARS) {
    return c.json(
      {
        ok: false,
        error: "Thumbnail exceeds maximum allowable size of 256 KiB",
      },
      400,
    );
  }

  // Validate item exists in D1
  const itemRow = await c.env.DB.prepare("SELECT id FROM items WHERE id = ?")
    .bind(body.itemId)
    .first();

  if (!itemRow) {
    return c.json({ ok: false, error: "Item not found" }, 404);
  }

  const rawBytes = hexToBytes(body.bytes);
  await c.env.DB.prepare(
    "INSERT OR REPLACE INTO thumbs (item_id, bytes, thumb_blob) VALUES (?, '', ?)",
  )
    .bind(body.itemId, rawBytes)
    .run();

  return c.json({ ok: true });
};

app.post("/api/thumbs", handleThumbUpload);
app.post("/api/thumbs/rebuild", handleThumbUpload);

// --- Stats & Doctor ---
app.get("/api/stats", async (c) => {
  const itemStats = await c.env.DB.prepare(
    "SELECT COUNT(*) as count, TOTAL(size_bytes) as total_size, TOTAL(chunk_count) as total_chunks FROM items",
  ).first<{ count: number; total_size: number; total_chunks: number }>();

  const tombstones = await c.env.DB.prepare(
    "SELECT COUNT(*) as count FROM tombstones",
  ).first<{
    count: number;
  }>();

  const metaRows = await c.env.DB.prepare(
    "SELECT key, value FROM meta WHERE key IN ('last_snapshot_at', 'last_snapshot_error', 'last_snapshot_seq', 'leftover_chunks_count', 'leftover_chunks_bytes', 'leftover_last_counted_at', 'leftover_hours_remaining')",
  ).all<{ key: string; value: string }>();
  const metaMap = Object.fromEntries(
    (metaRows.results || []).map((r) => [r.key, r.value]),
  );

  const sixHoursAgo = Date.now() - 6 * 3600 * 1000;
  const pendingRow = await c.env.DB.prepare(
    `SELECT COUNT(*) as count,
            COALESCE(SUM(COALESCE(p.size_bytes, 16777216)), 0) as total_size,
            MIN(p.created_at) as oldest_at
     FROM pending_chunks p
     LEFT JOIN chunks c ON p.message_id = c.message_id
     WHERE c.message_id IS NULL
       AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) < ?`,
  )
    .bind(sixHoursAgo)
    .first<{ count: number; total_size: number; oldest_at: number | null }>();
  const actualPendingCount = pendingRow?.count || 0;

  const leftoverCount = actualPendingCount;
  const leftoverBytes =
    actualPendingCount === 0 ? 0 : pendingRow?.total_size || 0;
  const leftoverHoursRemaining =
    actualPendingCount > 0 && pendingRow?.oldest_at != null
      ? Math.max(
          0,
          Math.floor(
            (48 * 3600 * 1000 - (Date.now() - pendingRow.oldest_at)) / 3600000,
          ),
        )
      : 48;

  return c.json({
    ok: true,
    stats: {
      itemCount: itemStats?.count || 0,
      totalBytes: itemStats?.total_size || 0,
      totalChunks: itemStats?.total_chunks || 0,
      tombstonesCount: tombstones?.count || 0,
      lastSnapshotAt: metaMap["last_snapshot_at"] || null,
      lastSnapshotError: metaMap["last_snapshot_error"] || null,
      lastSnapshotSeq: metaMap["last_snapshot_seq"]
        ? parseInt(metaMap["last_snapshot_seq"], 10)
        : 0,
      leftoverChunksCount: leftoverCount,
      leftoverChunksBytes: leftoverBytes,
      leftoverLastCountedAt: metaMap["leftover_last_counted_at"] || null,
      leftoverHoursRemaining: leftoverHoursRemaining,
    },
  });
});

app.get("/api/budget", async (c) => {
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const nextReset = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
    ),
  );
  const reqRow = await c.env.DB.prepare(
    "SELECT count FROM rate_limits WHERE key = ?",
  )
    .bind(`global_daily_req:${dateStr}`)
    .first<{ count: number }>();
  const writeRow = await c.env.DB.prepare(
    "SELECT count FROM rate_limits WHERE key = ?",
  )
    .bind(`global_daily_write:${dateStr}`)
    .first<{ count: number }>();

  const reqCount = reqRow?.count || 0;
  const writeCount = writeRow?.count || 0;

  return c.json({
    ok: true,
    requests: {
      count: reqCount,
      limit: 95_000,
    },
    writes: {
      count: writeCount,
      limit: 85_000,
    },
    requestsCount: reqCount,
    writesCount: writeCount,
    requestLimit: 95_000,
    writeLimit: 85_000,
    resetAt: nextReset.toISOString(),
  });
});

app.get("/api/doctor", async (c) => {
  const tg = new TelegramClient(c.env);
  const report = await runDoctor(tg);
  return c.json({ ok: report.ok, report });
});

// --- Snapshot Creation Endpoint ---
app.post("/api/snapshot", async (c) => {
  const result = await buildAndPinSnapshot(c.env.DB, c.env);
  if (!result.ok) {
    return c.json(result, 500);
  }
  return c.json(result);
});

// --- Snapshot Repair Endpoints (BUG-03) ---
app.get("/api/repair/status", async (c) => {
  // Find all items that have chunk_count > 0 but 0 entries in chunks table
  const chunklessRows = await c.env.DB.prepare(
    `
    SELECT items.id, items.chunk_count
    FROM items
    LEFT JOIN chunks ON items.id = chunks.item_id
    WHERE items.chunk_count > 0 AND chunks.item_id IS NULL
    GROUP BY items.id
  `,
  ).all<{ id: string; chunk_count: number }>();

  const chunklessItemIds = (chunklessRows.results || []).map((r) => r.id);
  const totalItemsRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as count FROM items",
  ).first<{ count: number }>();

  return c.json({
    ok: true,
    needsRepair: chunklessItemIds.length > 0,
    chunklessItemIds,
    totalItems: totalItemsRow?.count || 0,
  });
});

app.post("/api/repair/chunks", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    chunks?: Array<{
      itemId: string;
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }>;
  };

  if (
    !body.chunks ||
    !Array.isArray(body.chunks) ||
    body.chunks.length === 0 ||
    body.chunks.length > 2000
  ) {
    return c.json({ ok: false, error: "chunks array required (1-2000)" }, 400);
  }

  const statements: D1PreparedStatement[] = [];
  for (const chunk of body.chunks) {
    if (
      !chunk ||
      typeof chunk.itemId !== "string" ||
      chunk.itemId.length === 0 ||
      chunk.itemId.length > 64 ||
      typeof chunk.idx !== "number" ||
      !Number.isInteger(chunk.idx) ||
      chunk.idx < 0 ||
      chunk.idx > 100000 ||
      typeof chunk.fileId !== "string" ||
      chunk.fileId.length === 0 ||
      chunk.fileId.length > 128 ||
      typeof chunk.messageId !== "number" ||
      !Number.isInteger(chunk.messageId) ||
      chunk.messageId <= 0 ||
      (chunk.size !== undefined &&
        (typeof chunk.size !== "number" ||
          !Number.isFinite(chunk.size) ||
          chunk.size < 0))
    ) {
      return c.json({ ok: false, error: "invalid chunk record" }, 400);
    }
    statements.push(
      c.env.DB.prepare(
        "INSERT OR REPLACE INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
      ).bind(
        chunk.itemId,
        chunk.idx,
        chunk.messageId,
        chunk.fileId,
        chunk.size || 0,
      ),
    );
  }

  await batchD1(c.env.DB, statements, 100);

  return c.json({
    ok: true,
    repairedCount: body.chunks.length,
  });
});

// --- Disaster Recovery Restore Endpoint (BUG-04) ---
app.post("/api/restore", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    force?: boolean;
  };

  const itemRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as count FROM items",
  ).first<{ count: number }>();
  const vaultRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as count FROM vault",
  ).first<{ count: number }>();

  const isNotEmpty = (itemRow?.count || 0) > 0 || (vaultRow?.count || 0) > 0;
  if (isNotEmpty && !body.force) {
    return c.json(
      {
        ok: false,
        error: "Database is not empty. Pass force: true to wipe and restore.",
      },
      409,
    );
  }

  // SAFE RESTORE: Do NOT wipe D1 pre-fetch. We pass body.force to restoreFromTelegram,
  // which will only wipe existing tables AFTER the Telegram snapshot is
  // successfully downloaded and cryptographically verified in memory.
  try {
    const res = await restoreFromTelegram(
      c.env.TELEGRAM_BOT_TOKEN,
      c.env.TELEGRAM_CHAT_ID,
      c.env.DB,
      c.env.TELEGRAM_API_BASE,
      { force: Boolean(body.force) },
    );
    chunkExistsCache.clear();
    filePathCache.clear();
    return c.json({
      ok: true,
      version: res.version,
      itemsRestored: res.itemsRestored,
      chunksRestored: res.chunksRestored,
      requiresRepair: Boolean(res.requiresRepair),
    });
  } catch (err: any) {
    return c.json(
      {
        ok: false,
        error: err?.message || "Restore failed",
      },
      500,
    );
  }
});

export default {
  fetch: app.fetch,

  // Scheduled Cron Handler (Section 8.4)
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    // 1. Snapshot if changes occurred (seq counter or passphrase rewrap dirty flag)
    const snapshotRows = await env.DB.prepare(
      "SELECT key, value FROM meta WHERE key IN ('seq_counter', 'last_snapshot_seq', 'snapshot_dirty')",
    ).all<{ key: string; value: string }>();
    const snapMap = Object.fromEntries(
      (snapshotRows.results || []).map((r) => [r.key, r.value]),
    );

    const currentSeq = parseInt(snapMap["seq_counter"] || "0", 10);
    const lastSnapSeq = parseInt(snapMap["last_snapshot_seq"] || "0", 10);
    const snapshotDirty = snapMap["snapshot_dirty"] === "1";

    if (currentSeq > lastSnapSeq || snapshotDirty) {
      await buildAndPinSnapshot(env.DB, env);
    }

    // 2. Part C Automatic Cleanup (Cron every 3 hours):
    // Delete an upload's Telegram pieces and rows when:
    // (a) Not active, paused, or waiting in any tab/CLI state
    // (b) No heartbeat for 6 hours
    // (c) Oldest chunk was sent 40 hours ago or more (and < 48 hours ago)
    const now = Date.now();
    const sixHoursAgo = now - 6 * 3600 * 1000;
    const fortyHoursAgo = now - 40 * 3600 * 1000;
    const fortyEightHoursAgo = now - 48 * 3600 * 1000;

    const { snapshotMsgId, snapshotPartMsgId } = await getProtectedSnapshotIds(
      env.DB,
    );
    const tg = new TelegramClient(env);

    // Find uploads where oldest chunk was sent >= 40 hours ago and no heartbeat in 6 hours
    const candidateUploads = await env.DB.prepare(
      `SELECT p.upload_id, MIN(p.created_at) as oldest_created_at
       FROM pending_chunks p
       LEFT JOIN chunks c ON p.message_id = c.message_id
       WHERE c.message_id IS NULL
         AND (CASE WHEN p.last_seen_at IS NOT NULL AND p.last_seen_at > 0 THEN p.last_seen_at ELSE p.created_at END) < ?
       GROUP BY p.upload_id
       HAVING MIN(p.created_at) <= ?`,
    )
      .bind(sixHoursAgo, fortyHoursAgo)
      .all<{ upload_id: string; oldest_created_at: number }>();

    for (const cand of candidateUploads.results) {
      const uploadChunks = await env.DB.prepare(
        `SELECT p.upload_id, p.idx, p.message_id, p.file_id, p.created_at, COALESCE(p.size_bytes, 16777216) as size_bytes
         FROM pending_chunks p
         LEFT JOIN chunks c ON p.message_id = c.message_id
         WHERE p.upload_id = ? AND c.message_id IS NULL`,
      )
        .bind(cand.upload_id)
        .all<{
          upload_id: string;
          idx: number;
          message_id: number;
          file_id: string;
          created_at: number;
          size_bytes: number;
        }>();

      for (const row of uploadChunks.results) {
        // Safety: Never touch protected messages (255, snapshot head/part)
        if (
          isProtectedMessage(row.message_id, snapshotMsgId, snapshotPartMsgId)
        ) {
          continue;
        }

        // Safety: Never touch committed items
        const isCommitted = await env.DB.prepare(
          "SELECT 1 FROM chunks WHERE message_id = ? LIMIT 1",
        )
          .bind(row.message_id)
          .first();
        if (isCommitted) {
          await env.DB.prepare(
            "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
          )
            .bind(row.upload_id, row.idx)
            .run();
          continue;
        }

        // Chunks >= 48 hours cannot be deleted by Telegram bot API: skip delete, preserve row
        if (row.created_at < fortyEightHoursAgo) {
          continue;
        }

        // Delete from Telegram and D1
        try {
          await tg.deleteMessage(row.message_id);
          invalidateChunkCaches([row.file_id]);
          await env.DB.prepare(
            "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
          )
            .bind(row.upload_id, row.idx)
            .run();
        } catch (err: any) {
          if (
            err?.message &&
            /not found|cannot be deleted|message to delete not found/i.test(
              err.message,
            )
          ) {
            invalidateChunkCaches([row.file_id]);
            await env.DB.prepare(
              "DELETE FROM pending_chunks WHERE upload_id = ? AND idx = ?",
            )
              .bind(row.upload_id, row.idx)
              .run();
          } else {
            console.error(
              `[Cron Auto-Cleanup] Failed to delete chunk ${row.message_id}:`,
              err,
            );
          }
        }
      }
    }

    // 3. Retry and prune stray_messages left over from interrupted chunk replacements
    try {
      const strayRows = await env.DB.prepare(
        "SELECT message_id, created_at FROM stray_messages LIMIT 50",
      ).all<{ message_id: number; created_at: number }>();

      for (const stray of strayRows.results || []) {
        if (
          isProtectedMessage(stray.message_id, snapshotMsgId, snapshotPartMsgId)
        ) {
          await env.DB.prepare(
            "DELETE FROM stray_messages WHERE message_id = ?",
          )
            .bind(stray.message_id)
            .run();
          continue;
        }
        const inActiveChunks = await env.DB.prepare(
          "SELECT 1 FROM chunks WHERE message_id = ? LIMIT 1",
        )
          .bind(stray.message_id)
          .first();
        if (inActiveChunks || stray.created_at < fortyEightHoursAgo) {
          await env.DB.prepare(
            "DELETE FROM stray_messages WHERE message_id = ?",
          )
            .bind(stray.message_id)
            .run();
          continue;
        }
        try {
          await tg.deleteMessage(stray.message_id);
          await env.DB.prepare(
            "DELETE FROM stray_messages WHERE message_id = ?",
          )
            .bind(stray.message_id)
            .run();
        } catch (err: any) {
          if (
            err?.message &&
            /not found|cannot be deleted|message to delete not found/i.test(
              err.message,
            )
          ) {
            await env.DB.prepare(
              "DELETE FROM stray_messages WHERE message_id = ?",
            )
              .bind(stray.message_id)
              .run();
          }
        }
      }
    } catch {
      // Ignore if stray_messages table does not exist in isolated test fixtures
    }

    // 4. Purge expired rate_limits rows (keep 24h buffer)
    try {
      await env.DB.prepare("DELETE FROM rate_limits WHERE reset_at < ?")
        .bind(now - 24 * 3600 * 1000)
        .run();
    } catch {
      // Ignore if rate_limits table does not exist in isolated test fixtures
    }

    // 5. Count remaining leftovers (>6h without heartbeat) and store in meta for UI reporting
    await syncLeftoverMeta(env.DB, sixHoursAgo);
  },
};
