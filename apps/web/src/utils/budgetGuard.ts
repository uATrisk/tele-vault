// Cloudflare Free-Tier Daily Budget Guard (Section 5.5)

const DAILY_REQUEST_LIMIT = 100000;
const PAUSE_THRESHOLD_RATIO = 0.9; // 90% threshold (90,000 requests)
const STORAGE_KEY_PREFIX = "televault_daily_budget_";

export interface BudgetStatus {
  requestsUsed: number;
  requestLimit: number;
  percentageUsed: number;
  isPaused: boolean;
  nextResetIso: string;
  nextResetFormatted: string;
}

function getTodayUtcKey(): string {
  const now = new Date();
  return `${STORAGE_KEY_PREFIX}${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
}

export function getNextResetDate(): Date {
  const now = new Date();
  const tomorrow = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  );
  return tomorrow;
}

let inMemoryRequests = 0;

export class BudgetGuard {
  private listeners: Set<(status: BudgetStatus) => void> = new Set();

  public getUsedRequests(): number {
    try {
      if (typeof localStorage !== "undefined") {
        const key = getTodayUtcKey();
        const val = localStorage.getItem(key);
        if (val) return parseInt(val, 10);
      }
      return inMemoryRequests;
    } catch {
      return inMemoryRequests;
    }
  }

  public recordRequest(count = 1): BudgetStatus {
    try {
      inMemoryRequests += count;
      if (typeof localStorage !== "undefined") {
        const key = getTodayUtcKey();
        localStorage.setItem(key, String(inMemoryRequests));
      }
      const status = this.getStatus();
      this.notify(status);
      return status;
    } catch {
      return this.getStatus();
    }
  }

  public getStatus(): BudgetStatus {
    const used = this.getUsedRequests();
    const pct = Math.min(100, Math.round((used / DAILY_REQUEST_LIMIT) * 100));
    const isPaused = used >= DAILY_REQUEST_LIMIT * PAUSE_THRESHOLD_RATIO;
    const nextReset = getNextResetDate();

    return {
      requestsUsed: used,
      requestLimit: DAILY_REQUEST_LIMIT,
      percentageUsed: pct,
      isPaused,
      nextResetIso: nextReset.toISOString(),
      nextResetFormatted: nextReset.toUTCString(),
    };
  }

  public subscribe(listener: (status: BudgetStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => this.listeners.delete(listener);
  }

  private notify(status: BudgetStatus) {
    for (const l of this.listeners) {
      try {
        l(status);
      } catch {}
    }
  }
}

export const budgetGuard = new BudgetGuard();
