import {
  VaultHeader,
  ItemManifest,
  deriveSubkey,
  decryptManifest,
  hexToBytes,
} from "@televault/crypto";

export class ApiError extends Error {
  public status: number;
  public isCloudflareHtml: boolean;
  public retryAfter?: number;

  constructor(
    message: string,
    status: number,
    isCloudflareHtml = false,
    retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.isCloudflareHtml = isCloudflareHtml;
    this.retryAfter = retryAfter;
  }
}

export class WorkerApiClient {
  private baseUrl: string;
  private accessToken?: string;
  private sessionCookie: string | null = null;

  constructor(baseUrl = "http://127.0.0.1:8787", accessToken?: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.accessToken = accessToken;
  }

  public setAccessToken(token: string) {
    this.accessToken = token;
  }

  public async login(): Promise<void> {
    if (!this.accessToken) {
      throw new Error("Access token is required for authentication.");
    }

    const res = await this.rawFetch("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: new URL(this.baseUrl).host,
      },
      body: JSON.stringify({ token: this.accessToken }),
    });

    if (!res.ok) {
      const text = await res.text();
      let errMsg = `Login failed (${res.status})`;
      try {
        const j = JSON.parse(text);
        if (j.error) errMsg = j.error;
      } catch {}
      throw new ApiError(errMsg, res.status);
    }

    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const match = setCookie.match(/(?:tv_session|televault_session)=([^;]+)/);
      if (match) {
        this.sessionCookie = match[1];
      }
    }
  }

  private async rawFetch(
    path: string,
    init?: RequestInit,
    retries = 5,
  ): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    const headers = new Headers(init?.headers);

    if (this.sessionCookie && !headers.has("Cookie")) {
      headers.set("Cookie", `tv_session=${this.sessionCookie}`);
    }

    let attempt = 0;
    while (attempt < retries) {
      attempt++;
      try {
        const res = await fetch(url, {
          ...init,
          headers,
        });

        // Check for 429 Too Many Requests
        if (res.status === 429) {
          let retryAfter = 5;
          const retryHdr = res.headers.get("retry-after");
          const bodyText = await res.clone().text().catch(() => "");
          if (retryHdr) {
            const sec = parseInt(retryHdr, 10);
            if (!isNaN(sec)) retryAfter = sec;
          } else {
            const match = bodyText.match(/retry (?:in|after) (\d+)s/i);
            if (match) retryAfter = parseInt(match[1], 10);
          }

          let quotaErrMsg = `Rate limited (${res.status})`;
          try {
            const j = JSON.parse(bodyText);
            if (j?.error) quotaErrMsg = j.error;
          } catch {}

          // Daily CF budget limits return multi-minute/multi-hour Retry-After;
          // bubble immediately to the caller so waitForDailyReset() can handle them.
          const isDailyQuota =
            retryAfter > 120 ||
            /daily|budget|quota/i.test(quotaErrMsg);
          if (isDailyQuota) {
            throw new ApiError(quotaErrMsg, 429, false, retryAfter);
          }

          if (attempt >= retries) {
            throw new ApiError(quotaErrMsg, 429, false, retryAfter);
          }

          console.warn(
            `[API] 429 Rate limited on ${path}. Waiting ${retryAfter}s (attempt ${attempt}/${retries})...`,
          );
          await new Promise((r) => setTimeout(r, (retryAfter + 1) * 1000));
          continue;
        }

        // Check for Cloudflare Limit / Error HTML pages (clone body so non-HTML 5xx JSON stays readable)
        const contentType = (
          res.headers.get("content-type") || ""
        ).toLowerCase();
        if (
          res.status >= 500 ||
          (!res.ok && contentType.includes("text/html"))
        ) {
          const bodyText = await res.clone().text().catch(() => "");
          if (bodyText.includes("<html") || bodyText.includes("Cloudflare")) {
            if (attempt >= retries) {
              throw new ApiError(
                `Cloudflare error page (HTTP ${res.status}) on ${path}`,
                res.status,
                true,
              );
            }
            const backoffMs = Math.min(
              30000,
              1000 * Math.pow(2, attempt) + Math.random() * 500,
            );
            console.warn(
              `[API] Cloudflare error page / HTTP ${res.status} on ${path}. Backing off ${Math.round(backoffMs)}ms...`,
            );
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
        }

        return res;
      } catch (networkErr: any) {
        if (networkErr instanceof ApiError && networkErr.status === 429) {
          throw networkErr;
        }
        if (attempt >= retries) throw networkErr;
        const backoffMs = 1000 * Math.pow(2, attempt);
        console.warn(
          `[API] Network failure on ${path}: ${networkErr.message}. Retrying in ${backoffMs / 1000}s...`,
        );
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }

    throw new ApiError(
      `Request failed after ${retries} attempts: ${path}`,
      500,
    );
  }

  public async getVaultHeader(): Promise<VaultHeader | null> {
    const res = await this.rawFetch("/api/vault");
    if (res.status === 404) return null;
    if (!res.ok)
      throw new ApiError(`Failed to fetch vault: ${res.status}`, res.status);
    const json = await res.json();
    return json.header || json;
  }

  public async listAllItems(masterKey?: CryptoKey): Promise<ItemManifest[]> {
    let all: any[] = [];
    let since = 0;
    while (true) {
      const res = await this.rawFetch(`/api/items?since=${since}&limit=500`);
      if (!res.ok)
        throw new ApiError(`Failed to list items: ${res.status}`, res.status);
      const json = await res.json();
      const items = json.items || [];
      all.push(...items);
      const tombCount = Array.isArray(json.tombstones)
        ? json.tombstones.length
        : 0;
      const nextSeq =
        typeof json.nextSeq === "number"
          ? json.nextSeq
          : items.length > 0
            ? Math.max(...items.map((i: any) => i.seq || 0))
            : since;
      const hasMore =
        typeof json.hasMore === "boolean"
          ? json.hasMore
          : items.length >= 500 || tombCount >= 500;
      if (!hasMore || nextSeq <= since) break;
      since = nextSeq;
    }

    if (!masterKey) return all as ItemManifest[];

    const manifestKey = await deriveSubkey(masterKey, "manifest");
    const decryptedItems: ItemManifest[] = [];
    for (const item of all) {
      try {
        const manifest = await decryptManifest(
          manifestKey,
          hexToBytes(item.id),
          item.rev ?? 1,
          hexToBytes(item.manifest),
        );
        manifest.rev = item.rev ?? manifest.rev ?? 1;
        decryptedItems.push(manifest);
      } catch {
        // Corrupt or non-matching item manifest
      }
    }
    return decryptedItems;
  }

  public async getPendingUpload(uploadId: string): Promise<{
    chunks: Array<{ idx: number; messageId: number; fileId: string; size?: number }>;
  }> {
    const res = await this.rawFetch(`/api/uploads/${uploadId}`);
    if (res.status === 404) return { chunks: [] };
    if (!res.ok)
      throw new ApiError(
        `Failed to fetch pending upload: ${res.status}`,
        res.status,
      );
    return res.json();
  }

  public async cancelUpload(uploadId: string): Promise<{
    ok: boolean;
    deletedCount?: number;
    deletedBytes?: number;
    failedCount?: number;
    remainingCount?: number;
  }> {
    let totalDeleted = 0;
    let totalBytes = 0;
    let totalFailed = 0;
    let lastRemaining = 0;
    try {
      for (let batch = 0; batch < 200; batch++) {
        const res = await this.rawFetch(
          `/api/uploads/${encodeURIComponent(uploadId)}`,
          {
            method: "DELETE",
          },
        );
        if (!res.ok) {
          return {
            ok: batch > 0 && totalDeleted > 0,
            deletedCount: totalDeleted,
            deletedBytes: totalBytes,
            failedCount: totalFailed,
            remainingCount: lastRemaining,
          };
        }
        const data = (await res.json()) as any;
        totalDeleted += data.deletedCount || 0;
        totalBytes += data.deletedBytes || 0;
        totalFailed += data.failedCount || 0;
        lastRemaining = data.remainingCount ?? 0;
        if (
          lastRemaining <= 0 ||
          ((data.deletedCount || 0) === 0 && (data.over48HoursCount || 0) === 0)
        ) {
          return {
            ok: Boolean(data.ok),
            deletedCount: totalDeleted,
            deletedBytes: totalBytes,
            failedCount: totalFailed,
            remainingCount: lastRemaining,
          };
        }
      }
      return {
        ok: true,
        deletedCount: totalDeleted,
        deletedBytes: totalBytes,
        failedCount: totalFailed,
        remainingCount: lastRemaining,
      };
    } catch {
      return { ok: false };
    }
  }

  public async keepaliveUploads(
    uploadIds: string[],
  ): Promise<{ ok: boolean; count?: number }> {
    if (!uploadIds || uploadIds.length === 0) return { ok: true, count: 0 };
    try {
      const res = await this.rawFetch("/api/uploads/keepalive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadIds }),
      });
      return await res.json().catch(() => ({ ok: false }));
    } catch {
      return { ok: false };
    }
  }

  public async uploadChunk(
    uploadId: string,
    chunkIndex: number,
    chunkBytes: Uint8Array,
    fileName?: string,
  ): Promise<{ messageId: number; fileId: string; size: number }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "X-Upload-Id": uploadId,
      "X-Chunk-Index": String(chunkIndex),
    };
    if (fileName) {
      headers["X-File-Name"] = encodeURIComponent(fileName);
    }

    const res = await this.rawFetch("/api/chunks", {
      method: "POST",
      headers,
      body: chunkBytes as unknown as BodyInit,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ApiError(
        `Chunk upload failed (${res.status}): ${errText}`,
        res.status,
      );
    }

    const data = await res.json();
    return {
      messageId: data.messageId,
      fileId: data.fileId,
      size: data.size,
    };
  }

  public async downloadChunk(fileId: string): Promise<Uint8Array> {
    const res = await this.rawFetch(`/api/chunks/${fileId}`);
    if (!res.ok) {
      throw new ApiError(`Chunk download failed (${res.status})`, res.status);
    }
    const arrayBuf = await res.arrayBuffer();
    return new Uint8Array(arrayBuf);
  }

  public async commitItem(payload: {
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
  }): Promise<{ ok: boolean; seq: number }> {
    const res = await this.rawFetch("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ApiError(
        `Item commit failed (${res.status}): ${errText}`,
        res.status,
      );
    }

    return res.json();
  }

  public async updateItem(
    id: string,
    payload: {
      manifest: string;
      expectedRev: number;
      chunks?: Array<{
        idx: number;
        messageId: number;
        fileId: string;
        size: number;
      }>;
    },
  ): Promise<{ ok: boolean; rev: number; seq: number }> {
    const res = await this.rawFetch(`/api/items/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ApiError(
        `Item update failed (${res.status}): ${errText}`,
        res.status,
      );
    }

    return res.json();
  }
}
