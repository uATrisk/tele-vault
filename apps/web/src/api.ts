// API client for TeleVault backend

import { VaultHeader, ItemManifest } from "@televault/crypto";

export interface ApiItem {
  id: string;
  seq: number;
  rev: number;
  manifest: string; // hex
  sizeBytes: number;
  chunkCount: number;
  createdAt: number;
}

export interface ApiItemsResponse {
  ok: boolean;
  items: ApiItem[];
  tombstones: Array<{ seq: number; id: string }>;
  nextSeq: number;
  hasMore?: boolean;
}

export interface ApiDoctorResponse {
  ok: boolean;
  report: {
    ok: boolean;
    checks: Array<{
      name: string;
      status: "pass" | "warn" | "fail";
      detail: string;
    }>;
  };
}

export interface ApiStatsResponse {
  ok: boolean;
  stats: {
    itemCount: number;
    totalBytes: number;
    totalChunks: number;
    tombstonesCount: number;
    lastSnapshotAt?: string | null;
    lastSnapshotError?: string | null;
    lastSnapshotSeq?: number;
    leftoverChunksCount?: number;
    leftoverChunksBytes?: number;
    leftoverLastCountedAt?: string | null;
    leftoverHoursRemaining?: number;
  };
}

export class UploadNetworkError extends Error {
  public isTemporary: boolean;
  public retryAfter?: number;
  public status?: number;
  public isTrueNetworkError?: boolean;
  public isRateLimit?: boolean;
  public isServerBusy?: boolean;

  constructor(
    message: string,
    isTemporary = true,
    status?: number,
    retryAfter?: number,
    flags?: {
      isTrueNetworkError?: boolean;
      isRateLimit?: boolean;
      isServerBusy?: boolean;
    },
  ) {
    super(message);
    this.name = "UploadNetworkError";
    this.isTemporary = isTemporary;
    this.status = status;
    this.retryAfter = retryAfter;
    this.isTrueNetworkError = flags?.isTrueNetworkError;
    this.isRateLimit = flags?.isRateLimit;
    this.isServerBusy = flags?.isServerBusy;
  }
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = 30_000, signal: outerSignal, ...rest } = init;
  const controller = new AbortController();
  let timedOut = false;

  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    return await fetch(input, { ...rest, signal: controller.signal });
  } catch (err: any) {
    if (timedOut) {
      throw new UploadNetworkError("Request timed out", true, 0, undefined, {
        isTrueNetworkError: true,
      });
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener("abort", onOuterAbort);
  }
}

async function buildHttpError(
  res: Response,
  prefix: string,
): Promise<UploadNetworkError> {
  const retryAfterHeader = res.headers.get("Retry-After");
  let retryAfter = retryAfterHeader ? parseInt(retryAfterHeader, 10) : undefined;
  const text = await res.text().catch(() => "");
  const isTemporary =
    res.status === 429 || res.status >= 500 || text.includes("<html");
  let errorMsg =
    res.status === 401
      ? `${prefix}: Session expired — please sign in again`
      : `${prefix}: HTTP ${res.status}`;
  try {
    const err = JSON.parse(text);
    if (err.error) errorMsg = err.error;
    if (err.retryAfter && !retryAfter) {
      retryAfter = parseInt(err.retryAfter, 10);
    }
  } catch {
    if (text.includes("1015") || text.includes("rate limit")) {
      errorMsg = "Cloudflare rate limit reached";
    }
  }
  if (!retryAfter && /retry after (\d+)/i.test(errorMsg)) {
    const match = errorMsg.match(/retry after (\d+)/i);
    if (match) retryAfter = parseInt(match[1], 10);
  }
  return new UploadNetworkError(errorMsg, isTemporary, res.status, retryAfter, {
    isRateLimit:
      res.status === 429 ||
      /rate limit|429|busy|too many requests|retry after/i.test(errorMsg),
    isServerBusy: res.status >= 500 && res.status <= 599,
  });
}

export const api = {
  async getPendingUpload(
    uploadId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    uploadId: string;
    chunks: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      createdAt: number;
      size?: number;
    }>;
  }> {
    const res = await fetchWithTimeout(
      `/api/uploads/${encodeURIComponent(uploadId)}`,
      { timeoutMs: 20_000, signal },
    );
    if (!res.ok) {
      throw await buildHttpError(res, "Failed to get upload status");
    }
    return res.json();
  },
  async health(): Promise<boolean> {
    try {
      const res = await fetch("/api/health");
      const data = await res.json();
      return !!data.ok;
    } catch {
      return false;
    }
  },

  async login(
    token: string,
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return { ...data, status: res.status };
  },

  async logout(): Promise<void> {
    await fetch("/api/auth/logout", { method: "POST" });
  },

  async getVault(): Promise<{
    ok: boolean;
    status: number;
    header?: VaultHeader;
    rev?: number;
    resetEpoch?: number;
    error?: string;
  }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("/api/vault", { signal: controller.signal });
      const data = await res.json().catch(() => ({ ok: false }));
      return { ...data, status: res.status };
    } catch (err) {
      return { ok: false, status: 0, error: String(err) };
    } finally {
      clearTimeout(timeout);
    }
  },

  async initVault(
    header: VaultHeader,
  ): Promise<{ ok: boolean; rev?: number; error?: string }> {
    const res = await fetch("/api/vault", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ header }),
    });
    return res.json();
  },

  async rewrapVault(
    header: VaultHeader,
    expectedRev: number,
  ): Promise<{ ok: boolean; rev?: number; error?: string }> {
    const res = await fetch("/api/vault/rewrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ header, expectedRev }),
    });
    return res.json();
  },

  async uploadChunk(
    uploadId: string,
    chunkIndex: number,
    chunkBlob: Blob | Uint8Array,
    onProgress?: (loaded: number, total: number) => void,
    fileName?: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; messageId: number; fileId: string; size: number }> {
    if (typeof XMLHttpRequest !== "undefined") {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          return reject(new UploadNetworkError("Upload aborted", false, 0));
        }

        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/chunks");
        xhr.timeout = 180_000;
        xhr.setRequestHeader("X-Upload-Id", uploadId);
        xhr.setRequestHeader("X-Chunk-Index", chunkIndex.toString());
        if (fileName) {
          xhr.setRequestHeader("X-File-Name", encodeURIComponent(fileName));
        }
        xhr.setRequestHeader("Content-Type", "application/octet-stream");

        let settled = false;
        let lastProgressAt = Date.now();
        let uploadBodyFinished = false;
        let stalled = false;

        const onSignalAbort = () => {
          try {
            xhr.abort();
          } catch {}
        };
        if (signal) {
          signal.addEventListener("abort", onSignalAbort, { once: true });
        }

        // Watchdog detects silent TCP stalls only while the request body is still uploading.
        // Once the body reaches the edge Worker, xhr.timeout handles Telegram sendDocument waits.
        const stallInterval = setInterval(() => {
          if (
            !settled &&
            !uploadBodyFinished &&
            Date.now() - lastProgressAt > 45_000
          ) {
            stalled = true;
            try {
              xhr.abort();
            } catch {}
          }
        }, 10_000);

        const cleanup = () => {
          settled = true;
          clearInterval(stallInterval);
          if (signal) signal.removeEventListener("abort", onSignalAbort);
        };

        if (xhr.upload) {
          xhr.upload.onprogress = (e) => {
            lastProgressAt = Date.now();
            if (e.lengthComputable && e.loaded >= e.total) {
              uploadBodyFinished = true;
            }
            if (onProgress && e.lengthComputable) {
              onProgress(e.loaded, e.total);
            }
          };
          xhr.upload.onloadend = () => {
            uploadBodyFinished = true;
          };
        }

        xhr.onload = () => {
          cleanup();
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              resolve(JSON.parse(xhr.responseText));
            } catch {
              resolve({ ok: true, messageId: 0, fileId: "", size: 0 });
            }
          } else {
            const retryAfterHeader = xhr.getResponseHeader("Retry-After");
            let retryAfter = retryAfterHeader
              ? parseInt(retryAfterHeader, 10)
              : undefined;
            const isTemporary =
              xhr.status === 429 ||
              xhr.status >= 500 ||
              xhr.responseText.includes("<html") ||
              xhr.status === 0;

            let errorMsg =
              xhr.status === 401
                ? "Session expired — please sign in again"
                : `Chunk upload failed (HTTP ${xhr.status})`;
            try {
              const err = JSON.parse(xhr.responseText);
              if (err.error) errorMsg = err.error;
              if (err.retryAfter && !retryAfter) {
                retryAfter = parseInt(err.retryAfter, 10);
              }
            } catch {
              if (
                xhr.responseText.includes("1015") ||
                xhr.responseText.includes("rate limit")
              ) {
                errorMsg = "Cloudflare rate limit reached";
              }
            }

            if (!retryAfter && /retry after (\d+)/i.test(errorMsg)) {
              const match = errorMsg.match(/retry after (\d+)/i);
              if (match) retryAfter = parseInt(match[1], 10);
            }

            const isRateLimit =
              xhr.status === 429 ||
              /rate limit|429|busy|too many requests|retry after/i.test(
                errorMsg,
              );
            const isServerBusy = xhr.status >= 500 && xhr.status <= 599;
            const isTrueNetwork =
              xhr.status === 0 ||
              (typeof navigator !== "undefined" && !navigator.onLine);

            reject(
              new UploadNetworkError(
                errorMsg,
                isTemporary,
                xhr.status,
                retryAfter,
                {
                  isTrueNetworkError: isTrueNetwork,
                  isRateLimit,
                  isServerBusy,
                },
              ),
            );
          }
        };

        xhr.ontimeout = () => {
          cleanup();
          reject(
            new UploadNetworkError("Chunk upload timed out", true, 0, undefined, {
              isTrueNetworkError: true,
            }),
          );
        };

        xhr.onerror = () => {
          cleanup();
          const isTrueNetwork =
            typeof navigator !== "undefined" && !navigator.onLine;
          reject(
            new UploadNetworkError(
              "Network error uploading chunk",
              true,
              0,
              undefined,
              { isTrueNetworkError: isTrueNetwork },
            ),
          );
        };
        xhr.onabort = () => {
          cleanup();
          if (stalled) {
            reject(
              new UploadNetworkError(
                "Chunk upload stalled — retrying",
                true,
                0,
                undefined,
                { isTrueNetworkError: true },
              ),
            );
          } else {
            reject(new UploadNetworkError("Upload aborted", false, 0));
          }
        };

        xhr.send(chunkBlob as any);
      });
    }

    const headers: Record<string, string> = {
      "X-Upload-Id": uploadId,
      "X-Chunk-Index": chunkIndex.toString(),
      "Content-Type": "application/octet-stream",
    };
    if (fileName) {
      headers["X-File-Name"] = encodeURIComponent(fileName);
    }

    const res = await fetchWithTimeout("/api/chunks", {
      method: "POST",
      headers,
      body: chunkBlob as unknown as BodyInit,
      signal,
      timeoutMs: 180_000,
    });
    if (!res.ok) {
      throw await buildHttpError(res, "Chunk upload failed");
    }
    return res.json();
  },

  async downloadChunk(fileId: string, signal?: AbortSignal): Promise<Uint8Array> {
    const MAX_ATTEMPTS = 5;
    let lastErr: any;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      try {
        const res = await fetchWithTimeout(
          `/api/chunks/${encodeURIComponent(fileId)}`,
          { signal, timeoutMs: 90_000 },
        );
        if (!res.ok) {
          throw await buildHttpError(res, "Failed to download chunk");
        }
        const buf = await res.arrayBuffer();
        return new Uint8Array(buf);
      } catch (err: any) {
        if (signal?.aborted || err?.name === "AbortError") {
          throw err;
        }
        lastErr = err;
        const status = err?.status;
        const isRetryable =
          err instanceof UploadNetworkError
            ? err.isTemporary ||
              err.isRateLimit ||
              err.isServerBusy ||
              err.isTrueNetworkError ||
              status === 0 ||
              status === 429 ||
              (typeof status === "number" && status >= 500)
            : /network|failed to fetch|timeout|reset|stream/i.test(
                err?.message || "",
              );

        if (!isRetryable || attempt >= MAX_ATTEMPTS - 1) {
          throw err;
        }

        const waitMs =
          err?.isRateLimit && typeof err?.retryAfter === "number"
            ? Math.min(60_000, (err.retryAfter + 1) * 1000)
            : Math.min(
                15_000,
                1000 * Math.pow(2, attempt) + Math.round(Math.random() * 400),
              );

        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, waitMs);
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    }

    throw lastErr;
  },

  async getItems(since = 0, limit = 500): Promise<ApiItemsResponse> {
    const res = await fetchWithTimeout(`/api/items?since=${since}&limit=${limit}`, {
      timeoutMs: 30_000,
    });
    if (!res.ok) throw await buildHttpError(res, "Failed to fetch items");
    return res.json();
  },

  async commitItem(
    payload: {
      id: string;
      manifest: string;
      thumb?: string;
      chunks: Array<{
        idx: number;
        messageId: number;
        fileId: string;
        size: number;
      }>;
      sizeBytes: number;
      chunkCount: number;
      uploadId?: string;
    },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; seq: number }> {
    const res = await fetchWithTimeout("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
      signal,
    });
    if (!res.ok) throw await buildHttpError(res, "Failed to commit item");
    return res.json();
  },

  async updateItem(
    id: string,
    manifestHex: string,
    expectedRev: number,
    chunks?: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; rev: number; seq: number }> {
    const res = await fetchWithTimeout(`/api/items/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: manifestHex, expectedRev, chunks }),
      timeoutMs: 30_000,
      signal,
    });
    if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(
        data.error || "Conflict (409): Item was modified elsewhere",
      ) as any;
      err.status = 409;
      err.currentRev =
        typeof data.currentRev === "number" ? data.currentRev : undefined;
      throw err;
    }
    if (!res.ok) throw await buildHttpError(res, "Failed to update item");
    return res.json();
  },

  async deleteItem(id: string): Promise<{
    ok: boolean;
    tombstoneSeq?: number;
    deletedChunks?: number;
    failedMessages?: Array<{ messageId: number; error: string }>;
  }> {
    const res = await fetch(`/api/items/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.ok) throw new Error(`Failed to delete item: HTTP ${res.status}`);
    return res.json();
  },

  async deleteTelegramMessages(messageIds: number[]): Promise<{
    ok: boolean;
    results: Array<{ messageId: number; ok: boolean; error?: string }>;
  }> {
    const res = await fetch("/api/messages/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageIds }),
    });
    if (!res.ok)
      throw new Error(`Failed to delete messages: HTTP ${res.status}`);
    return res.json();
  },

  async cancelUpload(
    uploadId: string,
    limit?: number,
  ): Promise<{
    ok: boolean;
    deletedCount?: number;
    deletedBytes?: number;
    remainingCount?: number;
    failedCount?: number;
    failedMessages?: Array<{ messageId: number; error: string }>;
    over48HoursCount?: number;
    over48HoursMessages?: Array<{ messageId: number; error: string }>;
    error?: string;
  }> {
    try {
      const query = limit ? `?limit=${limit}` : "";
      const res = await fetch(
        `/api/uploads/${encodeURIComponent(uploadId)}${query}`,
        {
          method: "DELETE",
        },
      );
      return await res
        .json()
        .catch(() => ({ ok: false, error: "Invalid JSON response" }));
    } catch (err: any) {
      return { ok: false, error: err.message || "Network error" };
    }
  },

  async keepaliveUploads(
    uploadIds: string[],
  ): Promise<{ ok: boolean; count?: number }> {
    if (!uploadIds || uploadIds.length === 0) return { ok: true, count: 0 };
    try {
      const res = await fetch("/api/uploads/keepalive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadIds }),
      });
      return await res.json().catch(() => ({ ok: false }));
    } catch {
      return { ok: false };
    }
  },

  async getOrphanUploads(
    excludeUploadIds: string[] = [],
    includePausedRecent = false,
  ): Promise<{
    ok: boolean;
    orphanCount: number;
    orphanSizeBytes: number;
    over48HoursCount: number;
    over48HoursBytes: number;
    over48HoursMessageIds?: number[];
    hoursRemaining?: number;
    cutoffMs: number;
    includePausedRecent?: boolean;
    orphans: Array<{
      uploadId: string;
      fileName: string;
      chunkCount: number;
      sizeBytes: number;
      createdAt: number;
      lastSeenAt: number;
      isOver48Hours: boolean;
    }>;
  }> {
    try {
      const params = new URLSearchParams();
      if (excludeUploadIds.length > 0) {
        params.set("exclude", excludeUploadIds.join(","));
      }
      if (includePausedRecent) {
        params.set("includePausedRecent", "true");
        params.set("includePaused36h", "true");
      }
      const query = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/uploads/orphans${query}`);
      if (!res.ok) {
        return {
          ok: false,
          orphanCount: 0,
          orphanSizeBytes: 0,
          over48HoursCount: 0,
          over48HoursBytes: 0,
          cutoffMs: 6 * 3600 * 1000,
          orphans: [],
        };
      }
      return await res.json();
    } catch {
      return {
        ok: false,
        orphanCount: 0,
        orphanSizeBytes: 0,
        over48HoursCount: 0,
        over48HoursBytes: 0,
        cutoffMs: 6 * 3600 * 1000,
        orphans: [],
      };
    }
  },

  async cleanupOrphanUploads(
    excludeUploadIds: string[] = [],
    includePausedRecent = false,
    limit?: number,
  ): Promise<{
    ok: boolean;
    deletedCount: number;
    deletedBytes: number;
    remainingCount?: number;
    failedCount: number;
    failedList: Array<{
      messageId: number;
      error: string;
      over48Hours: boolean;
    }>;
    over48HoursCount?: number;
    over48HoursList?: Array<{
      messageId: number;
      error: string;
    }>;
    notice: string | null;
  }> {
    try {
      const query = limit ? `?limit=${limit}` : "";
      const res = await fetch(`/api/uploads/orphans/cleanup${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          excludeUploadIds,
          includePausedRecent,
          includeRecent: includePausedRecent,
          includePaused36h: includePausedRecent,
          limit,
        }),
      });
      if (!res.ok) {
        return {
          ok: false,
          deletedCount: 0,
          deletedBytes: 0,
          failedCount: 0,
          failedList: [],
          notice: "Failed to connect to cleanup endpoint",
        };
      }
      return await res.json();
    } catch (err: any) {
      return {
        ok: false,
        deletedCount: 0,
        deletedBytes: 0,
        failedCount: 0,
        failedList: [],
        notice: err.message || "Failed to execute cleanup",
      };
    }
  },

  async pruneStalePendingChunks(
    messageIds: number[],
  ): Promise<{ ok: boolean; prunedCount: number }> {
    try {
      const res = await fetch("/api/cleanup/stale-records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageIds }),
      });
      return await res.json().catch(() => ({ ok: false, prunedCount: 0 }));
    } catch {
      return { ok: false, prunedCount: 0 };
    }
  },

  async getThumbs(ids: string[]): Promise<Record<string, string>> {
    if (ids.length === 0) return {};
    const BATCH_SIZE = 50;
    if (ids.length <= BATCH_SIZE) {
      const res = await fetch(
        `/api/thumbs?ids=${ids.map(encodeURIComponent).join(",")}`,
      );
      if (!res.ok) return {};
      const data = await res.json();
      return data.thumbs || {};
    }

    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      batches.push(ids.slice(i, i + BATCH_SIZE));
    }

    const batchResults = await Promise.all(
      batches.map(async (batch) => {
        try {
          const res = await fetch(
            `/api/thumbs?ids=${batch.map(encodeURIComponent).join(",")}`,
          );
          if (!res.ok) return {};
          const data = await res.json();
          return (data.thumbs || {}) as Record<string, string>;
        } catch {
          return {};
        }
      }),
    );

    const merged: Record<string, string> = {};
    for (const b of batchResults) {
      Object.assign(merged, b);
    }
    return merged;
  },

  async uploadThumb(itemId: string, bytes: string): Promise<{ ok: boolean }> {
    const res = await fetch("/api/thumbs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, bytes }),
    });
    if (!res.ok)
      throw new Error(`Failed to upload thumbnail: HTTP ${res.status}`);
    return res.json();
  },

  async getStats(): Promise<ApiStatsResponse> {
    const res = await fetch("/api/stats");
    if (!res.ok) throw new Error(`Failed to fetch stats: HTTP ${res.status}`);
    return res.json();
  },

  async getDoctor(): Promise<ApiDoctorResponse> {
    const res = await fetch("/api/doctor");
    if (!res.ok) throw new Error(`Doctor check failed: HTTP ${res.status}`);
    return res.json();
  },

  async createSnapshot(): Promise<{
    ok: boolean;
    headMessageId: number;
    partFileId: string;
  }> {
    const res = await fetch("/api/snapshot", { method: "POST" });
    if (!res.ok)
      throw new Error(`Snapshot creation failed: HTTP ${res.status}`);
    return res.json();
  },

  async getRepairStatus(): Promise<{
    ok: boolean;
    needsRepair: boolean;
    chunklessItemIds: string[];
    totalItems: number;
  }> {
    const res = await fetch("/api/repair/status");
    if (!res.ok)
      throw new Error(`Failed to fetch repair status: HTTP ${res.status}`);
    return res.json();
  },

  async repairChunks(
    chunks: Array<{
      itemId: string;
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }>,
  ): Promise<{ ok: boolean; repairedCount: number }> {
    const res = await fetch("/api/repair/chunks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chunks }),
    });
    if (!res.ok) throw new Error(`Failed to repair chunks: HTTP ${res.status}`);
    return res.json();
  },
};
