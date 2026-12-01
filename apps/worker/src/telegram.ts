import { Env } from "./types";

export class AdaptiveTelegramRateLimiter {
  private intervalMs: number;
  private minIntervalMs: number;
  private maxIntervalMs: number;
  private consecutiveSuccesses: number = 0;
  private lastDispatchTime: number = 0;

  constructor(
    intervalMs: number = 3000,
    minIntervalMs: number = 2600,
    maxIntervalMs: number = 60000,
  ) {
    this.intervalMs = intervalMs;
    this.minIntervalMs = minIntervalMs;
    this.maxIntervalMs = maxIntervalMs;
  }

  public getIntervalMs(): number {
    return this.intervalMs;
  }

  public setIntervalMs(ms: number) {
    this.intervalMs = Math.max(
      this.minIntervalMs,
      Math.min(this.maxIntervalMs, ms),
    );
  }

  public async acquireSlot(): Promise<number> {
    const now = Date.now();
    // Reserve the next slot synchronously so concurrent callers serialize cleanly
    const scheduledAt = Math.max(now, this.lastDispatchTime + this.intervalMs);
    this.lastDispatchTime = scheduledAt;
    const waitMs = Math.max(0, scheduledAt - now);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    return waitMs;
  }

  public recordSuccess() {
    this.consecutiveSuccesses++;
    if (this.consecutiveSuccesses >= 25) {
      // Safe pacing: speed up by 50 ms only after 25 consecutive successes without 429
      this.intervalMs = Math.max(this.minIntervalMs, this.intervalMs - 50);
      this.consecutiveSuccesses = 0;
    }
  }

  public recordRateLimit(retryAfterSec = 2) {
    this.consecutiveSuccesses = 0;
    const backoffMs = retryAfterSec * 1000;
    this.intervalMs = Math.min(
      this.maxIntervalMs,
      Math.max(this.intervalMs * 2, backoffMs),
    );
    this.lastDispatchTime = Date.now() + backoffMs;
  }
}

// Steady safe channel pacing: starts at ~1 msg / 3s, floor at 2.6s (safe for Telegram's ~20 msg/min channel limit)
export const globalTelegramRateLimiter = new AdaptiveTelegramRateLimiter(
  3000,
  2600,
  60000,
);

export class TelegramRateLimitError extends Error {
  public retryAfter: number;
  constructor(retryAfter: number, message: string) {
    super(message);
    this.name = "TelegramRateLimitError";
    this.retryAfter = retryAfter;
  }
}

export class TelegramClient {
  private botToken: string;
  private defaultChatId: string;
  private baseUrl: string;
  public rateLimiter: AdaptiveTelegramRateLimiter;

  constructor(env: Env, rateLimiter = globalTelegramRateLimiter) {
    this.botToken = env.TELEGRAM_BOT_TOKEN;
    this.defaultChatId = env.TELEGRAM_CHAT_ID;
    this.rateLimiter = rateLimiter;

    // Honor TELEGRAM_API_BASE ONLY when ENVIRONMENT=dev
    if (env.ENVIRONMENT === "dev" && env.TELEGRAM_API_BASE) {
      this.baseUrl = env.TELEGRAM_API_BASE.replace(/\/+$/, "");
      if (
        rateLimiter === globalTelegramRateLimiter &&
        (process.env.NODE_ENV === "test" ||
          env.TELEGRAM_API_BASE.includes("127.0.0.1") ||
          env.TELEGRAM_API_BASE.includes("localhost"))
      ) {
        this.rateLimiter = new AdaptiveTelegramRateLimiter(0, 0, 1000);
      }
    } else {
      this.baseUrl = "https://api.telegram.org";
    }
  }

  public getChatId(): string {
    return this.defaultChatId;
  }

  /**
   * Sanitizes any string to ensure the Telegram bot token is never exposed in logs or errors.
   */
  public sanitize(text: string): string {
    if (!this.botToken) return text;
    return text.replaceAll(this.botToken, "[REDACTED_BOT_TOKEN]");
  }

  private getApiUrl(method: string): string {
    return `${this.baseUrl}/bot${this.botToken}/${method}`;
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    isIdempotent = true,
    maxRetries = 3,
  ): Promise<Response> {
    let attempts = 0;
    let delay = 1000;
    const timeoutMs = isIdempotent ? 30_000 : 90_000;

    while (attempts < maxRetries) {
      attempts++;
      const controller = new AbortController();
      const callerSignal = init.signal;
      let timedOut = false;
      const onCallerAbort = () => controller.abort();
      if (callerSignal) {
        if (callerSignal.aborted) controller.abort();
        else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const res = await fetch(url, { ...init, signal: controller.signal });

        if (res.status === 429) {
          const body = (await res.json().catch(() => ({}))) as {
            parameters?: { retry_after?: number };
          };
          const retryAfterSec = body.parameters?.retry_after || 1;
          this.rateLimiter.recordRateLimit(retryAfterSec);

          // For small cooldowns (<= 2s) and remaining attempts, wait and retry internally
          if (retryAfterSec <= 2 && attempts < maxRetries) {
            await new Promise((r) => setTimeout(r, retryAfterSec * 1000 + 100));
            continue;
          }

          // For larger cooldowns, throw TelegramRateLimitError so the worker can propagate
          // HTTP 429 and Retry-After header directly to client
          throw new TelegramRateLimitError(
            retryAfterSec,
            `Telegram rate limited: retry after ${retryAfterSec}s`,
          );
        }

        if (res.status >= 500 && isIdempotent) {
          await new Promise((r) => setTimeout(r, delay + Math.random() * 200));
          delay = Math.min(delay * 2, 8000);
          continue;
        }

        if (res.ok) {
          this.rateLimiter.recordSuccess();
        }

        return res;
      } catch (err: any) {
        if (err instanceof TelegramRateLimitError) {
          throw err;
        }
        const errMsg = timedOut
          ? `Request timed out after ${Math.round(timeoutMs / 1000)}s`
          : this.sanitize(err?.message || String(err));
        if (!isIdempotent || attempts >= maxRetries) {
          throw new Error(`Telegram network request failed: ${errMsg}`);
        }
        await new Promise((r) => setTimeout(r, delay + Math.random() * 200));
        delay = Math.min(delay * 2, 8000);
      } finally {
        clearTimeout(timer);
        if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }

    throw new Error("Telegram request exceeded maximum retries");
  }

  private async parseTelegramJson(res: Response, action: string): Promise<any> {
    const text = await res.text().catch(() => "");
    try {
      return text ? JSON.parse(text) : { ok: false, description: `HTTP ${res.status}` };
    } catch {
      throw new Error(
        `${action} returned non-JSON HTTP ${res.status}: ${this.sanitize(text.slice(0, 200))}`,
      );
    }
  }

  public async getMe(): Promise<any> {
    const url = this.getApiUrl("getMe");
    const res = await this.fetchWithRetry(url, { method: "GET" }, true);
    const data = await this.parseTelegramJson(res, "getMe");
    if (!data.ok) {
      throw new Error(
        `getMe failed: ${this.sanitize(data.description || "Unknown error")}`,
      );
    }
    return data.result;
  }

  public async getChat(chatId = this.defaultChatId): Promise<any> {
    const url = this.getApiUrl(`getChat?chat_id=${encodeURIComponent(chatId)}`);
    const res = await this.fetchWithRetry(url, { method: "GET" }, true);
    const data = await this.parseTelegramJson(res, "getChat");
    if (!data.ok) {
      throw new Error(
        `getChat failed: ${this.sanitize(data.description || "Unknown error")}`,
      );
    }
    return data.result;
  }

  public async getChatMemberCount(
    chatId = this.defaultChatId,
  ): Promise<number> {
    const url = this.getApiUrl(
      `getChatMemberCount?chat_id=${encodeURIComponent(chatId)}`,
    );
    const res = await this.fetchWithRetry(url, { method: "GET" }, true);
    const data = await this.parseTelegramJson(res, "getChatMemberCount");
    if (!data.ok) {
      throw new Error(
        `getChatMemberCount failed: ${this.sanitize(data.description || "Unknown error")}`,
      );
    }
    return data.result;
  }

  public async getChatMember(
    userId: number,
    chatId = this.defaultChatId,
  ): Promise<any> {
    const url = this.getApiUrl(
      `getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${encodeURIComponent(userId)}`,
    );
    const res = await this.fetchWithRetry(url, { method: "GET" }, true);
    const data = await this.parseTelegramJson(res, "getChatMember");
    if (!data.ok) {
      throw new Error(
        `getChatMember failed: ${this.sanitize(data.description || "Unknown error")}`,
      );
    }
    return data.result;
  }

  public async sendDocument(
    documentBlobOrBuffer: Blob | ArrayBuffer | Uint8Array,
    fileName = "chunk.bin",
    chatId = this.defaultChatId,
  ): Promise<{ messageId: number; fileId: string; size: number }> {
    await this.rateLimiter.acquireSlot();
    const url = this.getApiUrl("sendDocument");
    const formData = new FormData();
    formData.append("chat_id", chatId);

    const blob =
      documentBlobOrBuffer instanceof Blob
        ? documentBlobOrBuffer
        : new Blob([documentBlobOrBuffer as BlobPart], {
            type: "application/octet-stream",
          });

    formData.append("document", blob, fileName);

    // sendDocument is non-idempotent; do not retry blindly
    const res = await this.fetchWithRetry(
      url,
      { method: "POST", body: formData },
      false,
    );
    const data = await this.parseTelegramJson(res, "sendDocument");

    if (!data.ok || !data.result?.document?.file_id) {
      throw new Error(
        `sendDocument failed: ${this.sanitize(data.description || "Unknown error")}`,
      );
    }

    return {
      messageId: data.result.message_id,
      fileId: data.result.document.file_id,
      size: data.result.document.file_size || blob.size,
    };
  }

  public async getFile(fileId: string): Promise<string> {
    const url = this.getApiUrl(`getFile?file_id=${encodeURIComponent(fileId)}`);
    const res = await this.fetchWithRetry(url, { method: "GET" }, true);
    const data = await this.parseTelegramJson(res, "getFile");

    if (!data.ok || !data.result?.file_path) {
      throw new Error(
        `getFile failed: ${this.sanitize(data.description || "Unknown error")}`,
      );
    }

    return data.result.file_path;
  }

  /**
   * Fetches the file download stream directly from Telegram servers without buffering into memory.
   * Retries once on transient 5xx or connection errors so temporary glitches don't abort large downloads.
   */
  public async getDownloadStream(filePath: string): Promise<Response> {
    const cleanPath = filePath.replace(/^\/+/, "");
    const downloadUrl = `${this.baseUrl}/file/bot${this.botToken}/${cleanPath}`;
    let lastError: any;

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      let res: Response;
      try {
        res = await fetch(downloadUrl, { signal: controller.signal });
      } catch (err: any) {
        clearTimeout(timer);
        lastError = new Error(
          `Telegram download connect failed: ${this.sanitize(err?.message || String(err))}`,
        );
        lastError.status = 504;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw lastError;
      }
      clearTimeout(timer);

      if (res.status === 429) {
        const retryHdr = res.headers.get("retry-after");
        const retryAfter = retryHdr ? parseInt(retryHdr, 10) || 5 : 5;
        this.rateLimiter.recordRateLimit(retryAfter);
        throw new TelegramRateLimitError(
          retryAfter,
          `Telegram download rate limited: retry after ${retryAfter}s`,
        );
      }

      if (res.status >= 500 && attempt === 0) {
        lastError = new Error(
          `Telegram download stream failed: HTTP ${res.status}`,
        );
        lastError.status = res.status;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }

      if (!res.ok) {
        const err = new Error(
          `Telegram download stream failed: HTTP ${res.status}`,
        ) as any;
        err.status = res.status;
        throw err;
      }
      return res;
    }

    throw lastError || new Error("Telegram download stream failed");
  }

  public async deleteMessage(
    messageId: number,
    chatId = this.defaultChatId,
  ): Promise<boolean> {
    const url = this.getApiUrl(
      `deleteMessage?chat_id=${encodeURIComponent(chatId)}&message_id=${encodeURIComponent(messageId)}`,
    );
    const res = await this.fetchWithRetry(url, { method: "POST" }, true);
    const data = await this.parseTelegramJson(res, "deleteMessage");
    if (!data.ok) {
      throw new Error(
        `deleteMessage failed: ${this.sanitize(data.description || "Telegram API rejected delete")}`,
      );
    }
    return true;
  }

  public async deleteMessages(
    messageIds: number[],
    chatId = this.defaultChatId,
  ): Promise<boolean> {
    if (messageIds.length === 0) return true;
    const url = this.getApiUrl("deleteMessages");
    const res = await this.fetchWithRetry(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_ids: messageIds,
        }),
      },
      true,
    );
    const data = await this.parseTelegramJson(res, "deleteMessages");
    if (!data.ok) {
      throw new Error(
        `deleteMessages failed: ${this.sanitize(data.description || "Telegram API rejected deleteMessages")}`,
      );
    }
    return true;
  }

  public async pinChatMessage(
    messageId: number,
    chatId = this.defaultChatId,
  ): Promise<boolean> {
    await this.rateLimiter.acquireSlot();
    const url = this.getApiUrl(
      `pinChatMessage?chat_id=${encodeURIComponent(chatId)}&message_id=${encodeURIComponent(messageId)}`,
    );
    const res = await this.fetchWithRetry(url, { method: "POST" }, true);
    const data = await this.parseTelegramJson(res, "pinChatMessage");
    return !!data.ok;
  }
}
