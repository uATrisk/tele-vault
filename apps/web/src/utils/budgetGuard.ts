export type CloudflarePlan = "free" | "paid";
const PLAN_STORAGE_KEY = "televault_cf_plan";

export const PLAN_CONFIGS: Record<
  CloudflarePlan,
  { dailyRequestLimit: number; pauseRatio: number }
> = {
  free: {
    dailyRequestLimit: 100_000,
    pauseRatio: 0.85, // 85% safety threshold (85,000 requests / day hard limit)
  },
  paid: {
    dailyRequestLimit: 1_000_000, // Safe daily pace (10M requests & 50M D1 writes / month included)
    pauseRatio: 0.95, // 95% safety threshold (950,000 requests / day)
  },
};

const STORAGE_KEY_PREFIX = "televault_daily_budget_";

export interface BudgetStatus {
  plan: CloudflarePlan;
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
let inMemoryPlan: CloudflarePlan = "free";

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
    const plan = this.getPlan();
    const config = PLAN_CONFIGS[plan];
    const used = this.getUsedRequests();
    const pct = Math.min(
      100,
      Math.round((used / config.dailyRequestLimit) * 100),
    );
    const isPaused = used >= config.dailyRequestLimit * config.pauseRatio;
    const nextReset = getNextResetDate();

    return {
      plan,
      requestsUsed: used,
      requestLimit: config.dailyRequestLimit,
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
