export type CloudflarePlan = "free" | "paid";
const PLAN_STORAGE_KEY = "televault_cf_plan";

export const PLAN_CONFIGS: Record<
  CloudflarePlan,
  {
    dailyRequestLimit: number;
    dailyWritesLimit: number;
    pauseRatio: number;
  }
> = {
  free: {
    dailyRequestLimit: 100_000,
    dailyWritesLimit: 100_000,
    pauseRatio: 0.85, // 85% safety threshold (85,000 requests/writes hard limit)
  },
  paid: {
    dailyRequestLimit: 1_000_000, // Safe daily pace (10M requests & 50M D1 writes / month included)
    dailyWritesLimit: 1_666_666, // 50M D1 writes / 30 days
    pauseRatio: 0.95, // 95% safety threshold
  },
};

const STORAGE_KEY_PREFIX = "televault_daily_budget_";

export interface BudgetStatus {
  plan: CloudflarePlan;
  requestsUsed: number;
  requestLimit: number;
  writesUsed: number;
  writesLimit: number;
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

let inMemoryDateKey = getTodayUtcKey();
let inMemoryRequests = 0;
let inMemoryWrites = 0;
let inMemoryPlan: CloudflarePlan = "free";

function syncMemoryDate() {
  const today = getTodayUtcKey();
  if (today !== inMemoryDateKey) {
    inMemoryDateKey = today;
    inMemoryRequests = 0;
    inMemoryWrites = 0;
  }
}

export class BudgetGuard {
  private listeners: Set<(status: BudgetStatus) => void> = new Set();

  public getPlan(): CloudflarePlan {
    try {
      if (typeof localStorage !== "undefined") {
        const p = localStorage.getItem(PLAN_STORAGE_KEY);
        if (p === "paid" || p === "free") return p;
      }
      return inMemoryPlan;
    } catch {
      return inMemoryPlan;
    }
  }

  public setPlan(plan: CloudflarePlan): void {
    inMemoryPlan = plan;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(PLAN_STORAGE_KEY, plan);
      }
    } catch {}
    this.notify(this.getStatus());
  }

  public getUsedRequests(): number {
    syncMemoryDate();
    try {
      if (typeof localStorage !== "undefined") {
        const key = inMemoryDateKey + "_req";
        const val = localStorage.getItem(key);
        if (val !== null) {
          const parsed = parseInt(val, 10);
          return Number.isFinite(parsed) ? parsed : 0;
        }
        return 0;
      }
      return inMemoryRequests;
    } catch {
      return inMemoryRequests;
    }
  }

  public getUsedWrites(): number {
    syncMemoryDate();
    try {
      if (typeof localStorage !== "undefined") {
        const key = inMemoryDateKey + "_writes";
        const val = localStorage.getItem(key);
        if (val !== null) {
          const parsed = parseInt(val, 10);
          return Number.isFinite(parsed) ? parsed : 0;
        }
        return 0;
      }
      return inMemoryWrites;
    } catch {
      return inMemoryWrites;
    }
  }

  public record(requests = 1, writes = 0): BudgetStatus {
    return this.recordRequest(requests, writes);
  }

  public recordRequest(count = 1, writes = 0): BudgetStatus {
    try {
      const baseRequests = this.getUsedRequests();
      const baseWrites = this.getUsedWrites();
      inMemoryRequests = baseRequests + count;
      inMemoryWrites = baseWrites + writes;
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(inMemoryDateKey + "_req", String(inMemoryRequests));
        localStorage.setItem(
          inMemoryDateKey + "_writes",
          String(inMemoryWrites),
        );
      }
      const status = this.getStatus();
      this.notify(status);
      return status;
    } catch {
      return this.getStatus();
    }
  }

  public getStatus(): BudgetStatus {
    const plan = this.getPlan();
    const config = PLAN_CONFIGS[plan];
    const reqUsed = this.getUsedRequests();
    const writesUsed = this.getUsedWrites();

    const reqPct = (reqUsed / config.dailyRequestLimit) * 100;
    const writePct = (writesUsed / config.dailyWritesLimit) * 100;
    const pct = Math.min(100, Math.round(Math.max(reqPct, writePct)));

    const isPaused =
      reqUsed >= config.dailyRequestLimit * config.pauseRatio ||
      writesUsed >= config.dailyWritesLimit * config.pauseRatio;
    const nextReset = getNextResetDate();

    return {
      plan,
      requestsUsed: reqUsed,
      requestLimit: config.dailyRequestLimit,
      writesUsed,
      writesLimit: config.dailyWritesLimit,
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
